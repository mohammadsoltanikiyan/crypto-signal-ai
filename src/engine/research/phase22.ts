// Phase 22 — Mission A/B research library (pure, unit-testable).
//
// A1  frozen direction-label definitions (never modified — new variants are new ids)
// A3  full strategy pipeline as a pure simulator:
//       features(score) → decision → entry → position lifecycle → exit → costs → net
// A5  pre-registered confidence policies (train-quantile + absolute, class-balance gated)
// A6  side handling: one side-symmetric model (P(up)); SPOT LONG-only; FUTURES both
// A7  exits: fixed-horizon · opposite-signal · trailing vol · confidence-flip
// A8  sizing: FIXED · VOLATILITY_TARGET · RISK_PER_TRADE · CONFIDENCE_SCALED
// A9  costs: fees + slippage one-way each side; FUTURES funding on held bars
// B18 drift: PSI with 10k-cells fallback; DriftEvent
// B9-B12 retraining policy (pure, pre-registered, never OOS-tuned)
// B13 lineage record builder; A16 pooled verdict aggregation
// B13-B17 lineage/promotion/rollback records and gates (§I criteria, versioned)
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "../indicators";
import { entryFill, exitFill } from "../labeling";
import { buildFeatureMatrix, MATRIX_FEATURE_NAMES, runWalkForward21 } from "./phase21";
import type { WFConfig21 } from "./phase21";

export const PHASE22_VERSION = "phase22-research-1.0.0";
export const STRATEGY_SIM_VERSION = "strategy-sim-1.0.0";

// ---------------------------------------------------------------------------
// A1 — frozen direction labels (Phase 21 EXP-21-E definitions, unchanged)
// ---------------------------------------------------------------------------

export type DirectionLabelId = "dir-A-forward-N" | "dir-B-sigma-N" | "dir-E-sign";

export interface FrozenDirectionLabel {
  label_id: DirectionLabelId;
  parent_experiment: string;
  definition: string;
  horizonBars: (tf: "1D" | "4H") => number;
  thresholdRule: string;
  embargoBars: (tf: "1D" | "4H") => number;
}

export const FROZEN_DIRECTION_LABELS: FrozenDirectionLabel[] = [
  {
    label_id: "dir-A-forward-N",
    parent_experiment: "EXP-21-E (A-forward-N)",
    definition: "y=1 iff signed net forward return (next open → +N close, direction-mirrored, minus 2×(fees+slippage)) > 1.5× round-trip costs",
    horizonBars: (tf) => (tf === "4H" ? 12 : 5),
    thresholdRule: "fixed 1.5× round-trip costs (frozen 2026-09-16, Phase 21)",
    embargoBars: (tf) => (tf === "4H" ? 13 : 13),
  },
  {
    label_id: "dir-B-sigma-N",
    parent_experiment: "EXP-21-E (B-sigma-N)",
    definition: "y=1 iff signed net forward return > 0.25·σ_N + 1.5× round-trip costs (σ_N = median |log return| over the label window)",
    horizonBars: (tf) => (tf === "4H" ? 12 : 5),
    thresholdRule: "fixed 0.25σ + 1.5×costs (frozen 2026-09-16, Phase 21)",
    embargoBars: () => 13,
  },
  {
    label_id: "dir-E-sign",
    parent_experiment: "EXP-21-E (E-sign)",
    definition: "y=1 iff signed net forward return > 0 (pure direction, no threshold)",
    horizonBars: (tf) => (tf === "4H" ? 12 : 5),
    thresholdRule: "none (frozen 2026-09-16, Phase 21)",
    embargoBars: () => 13,
  },
];

/** Direction label computation — identical math to Phase 21's ablation.ts (§A1: unchanged). */
export function directionLabel(
  candles: Candle[],
  i: number,
  labelId: DirectionLabelId,
  roundTripCost: number,
): { y: 0 | 1; retDir: number } | null {
  const n = candles.length > 9000 ? 12 : 5; // 4H series vs 1D series
  const e = i + 1;
  if (e + n >= candles.length) return null;
  const gross = candles[e + n]!.close / candles[e]!.open - 1; // LONG; mirrored below
  if (labelId === "dir-A-forward-N") {
    const r = gross - roundTripCost;
    return { y: r > 1.5 * roundTripCost ? 1 : 0, retDir: r };
  }
  if (labelId === "dir-B-sigma-N") {
    const rets: number[] = [];
    for (let k = Math.max(1, i - n + 1); k <= i; k++) {
      rets.push(Math.abs(Math.log(candles[k]!.close / candles[k - 1]!.close)));
    }
    rets.sort((a, b) => a - b);
    const sigma = rets.length ? rets[Math.floor(rets.length / 2)]! : 0;
    const r = gross - roundTripCost;
    return { y: r > 0.25 * sigma + 1.5 * roundTripCost ? 1 : 0, retDir: r };
  }
  const r = gross - roundTripCost;
  return { y: r > 0 ? 1 : 0, retDir: r };
}

/** SHORT mirror of a LONG-row label (the model is side-symmetric on P(up)). */
export function mirrorRow(y: 0 | 1, retDir: number, roundTripCost: number): { y: 0 | 1; retDir: number } {
  const gross = retDir + roundTripCost;
  const shortGross = -gross;
  const shortNet = shortGross - roundTripCost;
  return { y: shortNet > 0 ? 1 : 0, retDir: shortNet };
}

// ---------------------------------------------------------------------------
// A7 — exit policies · A8 — sizing policies (pre-registered enums)
// ---------------------------------------------------------------------------

export type ExitPolicy =
  | { kind: "FIXED_HORIZON"; bars: number }
  | { kind: "OPPOSITE_SIGNAL"; maxBars: number }
  | { kind: "TRAILING_VOL"; mult: number; maxBars: number }
  | { kind: "CONFIDENCE_FLIP"; thresh: number; maxBars: number };

export type SizingPolicy =
  | { kind: "FIXED"; fraction: number }
  | { kind: "VOLATILITY_TARGET"; targetVolPct: number; maxFraction: number }
  | { kind: "RISK_PER_TRADE"; riskPct: number; stopAtrMult: number; maxFraction: number }
  | { kind: "CONFIDENCE_SCALED"; baseFraction: number; maxFraction: number };

export interface CostModel {
  feesPct: number; // one-way, fraction
  slippagePct: number; // one-way, fraction
  /** Per-bar funding for held FUTURES bars (fraction of notional, LONG pays +). */
  fundingPerBarPct: number;
}

export const BASE_COSTS: CostModel = { feesPct: 0.0004, slippagePct: 0.0005, fundingPerBarPct: 0 };

// ---------------------------------------------------------------------------
// A3 — pure strategy simulator
// ---------------------------------------------------------------------------

export interface StratTrade {
  side: "LONG" | "SHORT";
  entryIndex: number; // bar whose open filled the entry
  exitIndex: number;
  exitReason: "HORIZON" | "OPPOSITE" | "TRAIL" | "CONF_FLIP" | "END";
  entryFill: number;
  exitFill: number;
  grossPct: number;
  feesPct: number;
  slippagePct: number;
  fundingPct: number;
  netPct: number;
  fraction: number;
  mfePct: number;
  maePct: number;
  confidence: number;
}

export interface StrategyConfig {
  labelId: DirectionLabelId;
  entry: { kind: "NEXT_OPEN" | "CONFIRM"; confirmBars?: number };
  minPUp: number; // LONG if pUp ≥ this
  maxPUp: number; // SHORT if pUp ≤ this (FUTURES only)
  exit: ExitPolicy;
  sizing: SizingPolicy;
  costs: CostModel;
  allowShort: boolean;
  cooldownBars: number;
}

export interface SimResult {
  trades: StratTrade[];
  exposureBars: number;
  barsConsidered: number;
}

const oneWayCost = (c: CostModel) => c.feesPct + c.slippagePct;

function sizeFor(cfg: StrategyConfig, pUp: number, atrPct: number): number {
  const s = cfg.sizing;
  if (s.kind === "FIXED") return Math.min(1, Math.max(0, s.fraction));
  if (s.kind === "VOLATILITY_TARGET") {
    if (atrPct <= 0) return 0;
    return Math.min(s.maxFraction, s.targetVolPct / atrPct);
  }
  if (s.kind === "RISK_PER_TRADE") {
    const stopDist = s.stopAtrMult * atrPct; // % of price
    if (stopDist <= 0) return 0;
    return Math.min(s.maxFraction, s.riskPct / stopDist);
  }
  // CONFIDENCE_SCALED: scale with |pUp − 0.5| (0 at coin-flip, max at extreme)
  const edge = Math.min(0.5, Math.abs(pUp - 0.5)) / 0.5;
  return s.baseFraction + (s.maxFraction - s.baseFraction) * edge;
}

/**
 * Pure strategy simulation over candles with per-bar model scores.
 * scores[i] = P(up) from the frozen direction model at decision bar i (uses bars ≤ i only).
 * Entry at the NEXT bar's open (A4 NEXT_OPEN). Exits per policy (A7). Costs per A9.
 */
export function simulateStrategy(
  candles: Candle[],
  scores: ReadonlyArray<number | null>, // per decision bar; null = no usable score
  atrPct: ReadonlyArray<number>,
  cfg: StrategyConfig,
): SimResult {
  const trades: StratTrade[] = [];
  const rt = 2 * oneWayCost(cfg.costs);
  let i = 0;
  let exposure = 0;
  const n = candles.length;
  const cooldownUntil: { LONG: number; SHORT: number } = { LONG: -1, SHORT: -1 };

  while (i < n - 2) {
    const sc = scores[i]!;
    if (sc == null || !Number.isFinite(sc)) { i++; continue; }
    const wantLong = sc >= cfg.minPUp;
    const wantShort = cfg.allowShort && sc <= cfg.maxPUp;
    if (!wantLong && !wantShort) { i++; continue; }
    const side: "LONG" | "SHORT" = wantLong ? "LONG" : "SHORT";
    if (i < cooldownUntil[side]) { i++; continue; }

    // A4 CONFIRM: require the side still valid `confirmBars` closes later
    let decisionIdx = i;
    if (cfg.entry.kind === "CONFIRM") {
      const cb = cfg.entry.confirmBars ?? 1;
      let ok = true;
      for (let k = 1; k <= cb; k++) {
        const s2 = scores[i + k];
        if (s2 == null) { ok = false; break; }
        if (side === "LONG" ? s2 < cfg.minPUp : s2 > cfg.maxPUp) { ok = false; break; }
      }
      if (!ok) { i++; continue; }
      decisionIdx = i + cb;
    }
    const entryIdx = decisionIdx + 1; // next open after the (final) decision bar
    if (entryIdx >= n - 1) break;
    const fill = entryFill(side, candles[entryIdx]!.open, cfg.costs.slippagePct);

    const tp = 0; // no fixed barriers in direction strategies (A7)
    void tp;
    const trailDist = cfg.exit.kind === "TRAILING_VOL" ? cfg.exit.mult * atrPct[decisionIdx]! : 0;
    let trailExtreme = fill;
    let exitIdx = -1;
    let rawExit = NaN;
    let reason: StratTrade["exitReason"] = "HORIZON";
    const maxBars = cfg.exit.kind === "FIXED_HORIZON" ? cfg.exit.bars : cfg.exit.maxBars;
    let mfe = 0, mae = 0;

    for (let j = entryIdx; j < Math.min(entryIdx + maxBars, n); j++) {
      const bar = candles[j]!;
      const fav = side === "LONG" ? bar.high / fill - 1 : 1 - bar.low / fill;
      const adv = side === "LONG" ? 1 - bar.low / fill : bar.high / fill - 1;
      if (fav > mfe) mfe = fav;
      if (adv > mae) mae = adv;
      if (trailDist > 0) {
        trailExtreme = side === "LONG" ? Math.max(trailExtreme, bar.high) : Math.min(trailExtreme, bar.low);
        const stop = side === "LONG" ? trailExtreme * (1 - trailDist) : trailExtreme * (1 + trailDist);
        if ((side === "LONG" && bar.low <= stop) || (side === "SHORT" && bar.high >= stop)) {
          exitIdx = j; rawExit = stop; reason = "TRAIL"; break;
        }
      }
      // CONFIDENCE_FLIP / OPPOSITE_SIGNAL checked on the bar's decision score
      if (j > entryIdx && j - 1 < scores.length) {
        const s2 = scores[j - 1];
        if (s2 != null) {
          if (cfg.exit.kind === "CONFIDENCE_FLIP" &&
              (side === "LONG" ? s2 < cfg.exit.thresh : s2 > 1 - cfg.exit.thresh)) {
            exitIdx = j; rawExit = bar.open; reason = "CONF_FLIP"; break;
          }
          if (cfg.exit.kind === "OPPOSITE_SIGNAL" &&
              (side === "LONG" ? s2 <= cfg.maxPUp : s2 >= cfg.minPUp)) {
            exitIdx = j; rawExit = bar.open; reason = "OPPOSITE"; break;
          }
        }
      }
    }
    if (exitIdx < 0) {
      // The loop covers bars [entryIdx, entryIdx+maxBars); the vertical barrier
      // is the LAST bar iterated (fallback must not add an extra bar).
      exitIdx = Math.min(entryIdx + maxBars - 1, n - 1);
      rawExit = candles[exitIdx]!.close;
      reason = exitIdx - entryIdx + 1 < maxBars ? "END" : "HORIZON";
    }
    const xf = exitFill(side, rawExit, cfg.costs.slippagePct);
    const gross = side === "LONG" ? xf / fill - 1 : 1 - xf / fill;
    const heldBars = exitIdx - entryIdx + 1;
    // A9 funding: LONG pays positive per-bar rates; SHORT receives (mirrored).
    const funding = cfg.costs.fundingPerBarPct * heldBars * (side === "LONG" ? 1 : -1);
    const net = gross - 2 * oneWayCost(cfg.costs) - funding;
    const fraction = sizeFor(cfg, sc, atrPct[decisionIdx] ?? 0);
    trades.push({
      side,
      entryIndex: entryIdx,
      exitIndex: exitIdx,
      exitReason: reason,
      entryFill: fill,
      exitFill: xf,
      grossPct: gross * 100,
      feesPct: cfg.costs.feesPct * 2 * 100,
      slippagePct: cfg.costs.slippagePct * 2 * 100,
      fundingPct: funding * 100,
      netPct: net * 100,
      fraction,
      mfePct: mfe * 100,
      maePct: mae * 100,
      confidence: sc,
    });
    exposure += heldBars;
    cooldownUntil[side] = exitIdx + cfg.cooldownBars;
    i = exitIdx + 1; // next decision strictly after exit
    void rt;
  }
  return { trades, exposureBars: exposure, barsConsidered: n };
}

// ---------------------------------------------------------------------------
// Strategy metrics (A10) — per-trade and per-bar equity stats
// ---------------------------------------------------------------------------

export interface StrategyMetrics {
  trades: number;
  longs: number;
  shorts: number;
  winRate: number;
  avgNetPct: number;
  medianNetPct: number;
  grossPctTotal: number;
  feesPctTotal: number;
  slippagePctTotal: number;
  fundingPctTotal: number;
  netPctTotal: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  sharpe: number | null;
  exposureShare: number;
  turnover: number;
  avgMfePct: number;
  avgMaePct: number;
  breakEvenPerTradePct: number;
}

export function strategyMetrics(res: SimResult, barsTotal: number): StrategyMetrics {
  const ts = res.trades;
  const nets = ts.map((t) => t.netPct).sort((a, b) => a - b);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const grossWin = ts.filter((t) => t.netPct > 0).reduce((a, t) => a + t.netPct, 0);
  const grossLoss = -ts.filter((t) => t.netPct < 0).reduce((a, t) => a + t.netPct, 0);
  // Per-bar equity on traded bars (position fraction respected)
  let eq = 0, peak = 0, maxDd = 0;
  const perBar: number[] = [];
  const byEntry = new Map<number, StratTrade[]>();
  for (const t of ts) {
    const arr = byEntry.get(t.entryIndex) ?? [];
    arr.push(t);
    byEntry.set(t.entryIndex, arr);
  }
  for (let i = 0; i < barsTotal; i++) {
    let barRet = 0;
    for (const t of byEntry.get(i) ?? []) barRet += t.netPct * t.fraction;
    if (barRet !== 0) perBar.push(barRet);
    eq += barRet;
    peak = Math.max(peak, eq);
    maxDd = Math.min(maxDd, eq - peak);
  }
  const mean = perBar.length ? sum(perBar) / perBar.length : 0;
  const sd = perBar.length > 1 ? Math.sqrt(sum(perBar.map((r) => (r - mean) ** 2)) / (perBar.length - 1)) : 0;
  return {
    trades: ts.length,
    longs: ts.filter((t) => t.side === "LONG").length,
    shorts: ts.filter((t) => t.side === "SHORT").length,
    winRate: ts.length ? ts.filter((t) => t.netPct > 0).length / ts.length : 0,
    avgNetPct: ts.length ? sum(ts.map((t) => t.netPct)) / ts.length : 0,
    medianNetPct: nets.length ? nets[Math.floor(nets.length / 2)]! : 0,
    grossPctTotal: sum(ts.map((t) => t.grossPct)),
    feesPctTotal: sum(ts.map((t) => t.feesPct)),
    slippagePctTotal: sum(ts.map((t) => t.slippagePct)),
    fundingPctTotal: sum(ts.map((t) => t.fundingPct)),
    netPctTotal: sum(ts.map((t) => t.netPct * t.fraction)),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? null : 0,
    maxDrawdownPct: maxDd,
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(perBar.length) : null,
    exposureShare: barsTotal > 0 ? res.exposureBars / barsTotal : 0,
    turnover: ts.length,
    avgMfePct: ts.length ? sum(ts.map((t) => t.mfePct)) / ts.length : 0,
    avgMaePct: ts.length ? sum(ts.map((t) => t.maePct)) / ts.length : 0,
    breakEvenPerTradePct: 2 * (0.0004 + 0.0005) * 100,
  };
}

// ---------------------------------------------------------------------------
// A5 — confidence policies (pre-registered grid; class-balance gate)
// ---------------------------------------------------------------------------

export const PRE_REGISTERED_QUANTILES = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75] as const;

export function classBalanceOk(oosPosRate: number, n: number): boolean {
  return n >= 300 && oosPosRate >= 0.2 && oosPosRate <= 0.8;
}

// ---------------------------------------------------------------------------
// Direction dataset rows (every bar, LONG + mirrored SHORT for FUTURES)
// ---------------------------------------------------------------------------

export interface DirRow {
  scope: string;
  tf: "1D" | "4H";
  symbol: string;
  marketType: "SPOT" | "FUTURES";
  i: number;
  t: number;
  side: "LONG" | "SHORT";
  y: 0 | 1;
  retDir: number;
  x: number[];
}

/**
 * Direction dataset rows — LONG-side only for ALL scopes (§A6): one side-symmetric
 * model learns P(up) from the market direction itself. A SHORT row would carry
 * identical features with a mirrored label — incoherent for training. SHORT
 * exposure is a DECISION derived at strategy time (short when pUp ≤ 1−q, FUTURES only);
 * its economics come from the candle simulator, not from labels.
 */
export function buildDirectionRows(
  candles: Candle[],
  labelId: DirectionLabelId,
  roundTripCost: number,
  meta: { scope: string; tf: "1D" | "4H"; symbol: string; marketType: "SPOT" | "FUTURES" },
): { rows: DirRow[]; atrPct: number[] } {
  const matrix = buildFeatureMatrix(candles);
  const rows: DirRow[] = [];
  for (let i = matrix.firstComplete; i < candles.length - 1; i++) {
    const lab = directionLabel(candles, i, labelId, roundTripCost);
    if (!lab) continue;
    rows.push({
      scope: meta.scope, tf: meta.tf, symbol: meta.symbol, marketType: meta.marketType,
      i, t: matrix.t[i]!, side: "LONG", y: lab.y, retDir: lab.retDir, x: matrix.rows[i]!,
    });
  }
  const atrPct = matrix.rows.map((r) => r[MATRIX_FEATURE_NAMES.indexOf("atrPct")]!);
  return { rows, atrPct };
}

// ---------------------------------------------------------------------------
// B13–B17 — model registry / lineage / promotion / rollback records
// ---------------------------------------------------------------------------

export type ModelStatus = "RESEARCH" | "CANDIDATE" | "CHALLENGER" | "VALIDATED" | "FRAGILE" | "REJECTED" | "CHAMPION";

export interface ModelRegistryRecord {
  model_id: string;
  model_family: "logreg" | "gbm";
  dataset_version: string;
  feature_set: string;
  label_id: DirectionLabelId;
  training_range: [string, string];
  validation_range: [string, string] | null;
  oos_range: [string, string] | null;
  hyperparameters: Record<string, unknown>;
  random_seed: number;
  code_version: string;
  training_timestamp: string;
  row_count: number;
  metrics: Record<string, number | null>;
  status: ModelStatus;
  lineage: LineageRecord;
}

export interface LineageRecord {
  previous_model_id: string | null;
  dataset_version: string;
  feature_version: string;
  label_version: string;
  training_run_id: string;
  new_candles_since_previous: number;
  changes: string[];
}

export interface PromotionCriteria {
  version: string;
  minPooledAuc: number;
  minNetPctPerTrade: number;
  requirePositiveNetCi: boolean;
  minPositiveScopeShare: number;
  maxDrawdownPenaltyPct: number;
  requireCrossAssetConsistency: boolean;
  requireCrossTimeframeConsistency: boolean;
  requireLeakageAuditClean: boolean;
}

export const PROMOTION_CRITERIA_V1: PromotionCriteria = {
  version: "promotion-criteria-1.0.0",
  minPooledAuc: 0.53,
  minNetPctPerTrade: 0.0,
  requirePositiveNetCi: true,
  minPositiveScopeShare: 0.5,
  maxDrawdownPenaltyPct: -50,
  requireCrossAssetConsistency: true,
  requireCrossTimeframeConsistency: true,
  requireLeakageAuditClean: true,
};

export interface PromotionEvidence {
  pooledAuc: number | null;
  netPctPerTrade: number;
  netCi95: [number, number] | null;
  positiveScopeShare: number;
  maxDrawdownPct: number;
  crossAssetConsistent: boolean;
  crossTimeframeConsistent: boolean;
  leakageAuditClean: boolean;
}

export function promotionDecision(
  e: PromotionEvidence,
  c: PromotionCriteria,
): { promoted: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (e.pooledAuc == null || e.pooledAuc < c.minPooledAuc) blockers.push(`pooledAuc < ${c.minPooledAuc}`);
  if (e.netPctPerTrade <= c.minNetPctPerTrade) blockers.push(`netPctPerTrade ≤ ${c.minNetPctPerTrade}`);
  if (c.requirePositiveNetCi && (e.netCi95 == null || e.netCi95[1]! <= 0)) blockers.push("net CI upper bound ≤ 0");
  if (e.positiveScopeShare < c.minPositiveScopeShare) blockers.push(`positiveScopeShare < ${c.minPositiveScopeShare}`);
  if (e.maxDrawdownPct < c.maxDrawdownPenaltyPct) blockers.push("maxDrawdown beyond penalty bound");
  if (c.requireCrossAssetConsistency && !e.crossAssetConsistent) blockers.push("cross-asset consistency failed");
  if (c.requireCrossTimeframeConsistency && !e.crossTimeframeConsistent) blockers.push("cross-timeframe consistency failed");
  if (c.requireLeakageAuditClean && !e.leakageAuditClean) blockers.push("leakage audit not clean");
  return { promoted: blockers.length === 0, blockers };
}

// ---------------------------------------------------------------------------
// B18 — drift monitoring (PSI)
// ---------------------------------------------------------------------------

export interface DriftEvent {
  kind: "FEATURE" | "PREDICTION" | "CLASS" | "PERFORMANCE" | "TRADE_FREQ";
  feature: string | null;
  psi: number | null;
  baseline: number;
  current: number;
  verdict: "OK" | "FLAGGED";
  note: string;
}

const PSI_FLAG = 0.25;

function psiCategorical(base: number[], cur: number[]): number {
  const cats = [...new Set([...base, ...cur])].sort();
  const n1 = base.length || 1, n2 = cur.length || 1;
  let psi = 0;
  for (const c of cats) {
    const p = base.filter((v) => v === c).length / n1;
    const q = cur.filter((v) => v === c).length / n2;
    if (p === 0 || q === 0) continue; // empty cells excluded (documented)
    psi += (q - p) * Math.log(q / p);
  }
  return psi;
}

export function psiNumeric(base: Array<number | null>, cur: Array<number | null>, cells = 10): number {
  const b = base.filter((v): v is number => v != null && Number.isFinite(v)).sort((x, y) => x - y);
  const c = cur.filter((v): v is number => v != null && Number.isFinite(v));
  if (b.length < 50 || c.length < 50) return 0; // insufficient sample → no opinion
  const edges: number[] = [];
  for (let k = 1; k < cells; k++) edges.push(b[Math.floor((k / cells) * b.length)]!);
  const bucket = (v: number) => {
    let k = 0;
    while (k < edges.length && v > edges[k]!) k++;
    return k;
  };
  return psiCategorical(b.map(bucket), c.map(bucket));
}

/** PSI per feature COLUMN: baseColumns[j] / curColumns[j] are the j-th feature's values. */
export function featureDriftEvents(
  featureNames: string[],
  baseColumns: Array<Array<number | null>>,
  curColumns: Array<Array<number | null>>,
): DriftEvent[] {
  const out: DriftEvent[] = [];
  for (let j = 0; j < featureNames.length; j++) {
    const psi = psiNumeric(baseColumns[j] ?? [], curColumns[j] ?? []);
    out.push({
      kind: "FEATURE",
      feature: featureNames[j]!,
      psi,
      baseline: 0,
      current: psi,
      verdict: psi >= PSI_FLAG ? "FLAGGED" : "OK",
      note: psi >= PSI_FLAG ? `PSI ≥ ${PSI_FLAG} — distribution shift, evaluate` : "",
    });
  }
  return out;
}

export function classDriftEvent(basePosRate: number, curPosRate: number): DriftEvent {
  const psi = psiCategorical([0, 1].flatMap((v) => Array(Math.round((v === 0 ? 1 - basePosRate : basePosRate) * 100)).fill(v)),
    [0, 1].flatMap((v) => Array(Math.round((v === 0 ? 1 - curPosRate : curPosRate) * 100)).fill(v)));
  return {
    kind: "CLASS", feature: null, psi, baseline: basePosRate, current: curPosRate,
    verdict: psi >= PSI_FLAG ? "FLAGGED" : "OK",
    note: `positive rate ${basePosRate.toFixed(3)} → ${curPosRate.toFixed(3)}`,
  };
}

// ---------------------------------------------------------------------------
// B9–B12 — retraining policy (pure, pre-registered, never OOS-tuned)
// ---------------------------------------------------------------------------

export interface RetrainState {
  /** Closed candles appended to the scope's archive since the last training run. */
  newCandles: number;
  /** Feature PSI events from B18 on the newest window (count FLAGGED). */
  flaggedFeatureDrifts: number;
  /** Class drift PSI (positive-rate shift). */
  classDriftPsi: number;
  /** Bars since the model's last training anchor. */
  barsSinceTrain: number;
  /** Last run failed (error class, e.g. fetch down) — backoff applies. */
  lastRunFailed: boolean;
  /** Consecutive failed runs (drives exponential backoff). */
  consecutiveFailures: number;
}

export interface RetrainPolicyConfig {
  version: string;
  /** Minimum NEW closed candles before retraining is even considered (§B10). */
  minNewCandles: number;
  /** PSIs at/above this count force an evaluate-first (not auto-retrain). */
  maxFlaggedDrifts: number;
  /** Class-drift PSI above which retraining is FORCED (label distribution moved). */
  classDriftForcePsi: number;
  /** Bars since last train above which a scheduled retrain is allowed. */
  scheduledIntervalBars: number;
  /** Backoff multiplies the minNewCandles threshold per consecutive failure. */
  backoffMultiplier: number;
  maxConsecutiveFailures: number;
}

export const RETRAIN_POLICY_V1: RetrainPolicyConfig = {
  version: "retrain-policy-1.0.0",
  minNewCandles: 60, // ≥ one 4H fold block; below this a retrain sees nothing new
  maxFlaggedDrifts: 3,
  classDriftForcePsi: 0.25,
  scheduledIntervalBars: 180, // ~30 days of 4H bars
  backoffMultiplier: 2,
  maxConsecutiveFailures: 5,
};

export type RetrainDecisionKind =
  | "RETRAIN_NOW"       // policy triggers: data growth + clean drift, or forced by class drift
  | "EVALUATE_FIRST"    // drift flagged — human/analysis gate before weights change
  | "BACKOFF"           // previous failure — wait for more data
  | "SKIP";             // nothing new worth training on

export interface RetrainDecision {
  decision: RetrainDecisionKind;
  reason: string;
  /** Effective new-candle threshold after backoff (recorded for audit). */
  thresholdCandles: number;
}

/**
 * Pre-registered retraining gate. The decision is a pure function of measured
 * state — it cannot see or optimize against any OOS result.
 */
export function retrainDecision(
  s: RetrainState,
  p: RetrainPolicyConfig = RETRAIN_POLICY_V1,
): RetrainDecision {
  const thresholdCandles = s.lastRunFailed
    ? p.minNewCandles * Math.pow(p.backoffMultiplier, Math.min(s.consecutiveFailures, p.maxConsecutiveFailures))
    : p.minNewCandles;
  if (s.lastRunFailed && s.newCandles < thresholdCandles) {
    return { decision: "BACKOFF", reason: `last run failed; ${s.newCandles}/${thresholdCandles} new candles (backoff ×${p.backoffMultiplier})`, thresholdCandles };
  }
  if (s.classDriftPsi >= p.classDriftForcePsi) {
    return { decision: "EVALUATE_FIRST", reason: `class drift PSI ${s.classDriftPsi.toFixed(3)} ≥ ${p.classDriftForcePsi} — label distribution moved`, thresholdCandles };
  }
  if (s.flaggedFeatureDrifts > p.maxFlaggedDrifts) {
    return { decision: "EVALUATE_FIRST", reason: `${s.flaggedFeatureDrifts} flagged feature drifts > ${p.maxFlaggedDrifts}`, thresholdCandles };
  }
  if (s.newCandles >= thresholdCandles) {
    return { decision: "RETRAIN_NOW", reason: `${s.newCandles} new candles ≥ ${thresholdCandles}, drift clean`, thresholdCandles };
  }
  if (s.barsSinceTrain >= p.scheduledIntervalBars && s.newCandles > 0) {
    return { decision: "RETRAIN_NOW", reason: `scheduled interval ${p.scheduledIntervalBars} bars reached with new data`, thresholdCandles };
  }
  return { decision: "SKIP", reason: `${s.newCandles}/${thresholdCandles} new candles; ${s.barsSinceTrain}/${p.scheduledIntervalBars} bars since train`, thresholdCandles };
}

// ---------------------------------------------------------------------------
// B13 — lineage record builder (append-only evolution, never overwrite)
// ---------------------------------------------------------------------------

/**
 * Build the B13 lineage record for a new training run. `previous` is the
 * prior record for the same scope (or null on first train). The record is
 * explicit about WHAT changed so a registry reviewer can diff runs.
 */
export function buildLineage(
  previous: LineageRecord | null,
  current: {
    datasetVersion: string;
    featureVersion: string;
    labelVersion: string;
    trainingRunId: string;
    newCandles: number;
    configChanged: boolean;
  },
): LineageRecord {
  const changes: string[] = [];
  if (!previous) changes.push("initial training run");
  if (previous) {
    if (previous.dataset_version !== current.datasetVersion)
      changes.push(`dataset ${previous.dataset_version} → ${current.datasetVersion}`);
    if (previous.feature_version !== current.featureVersion)
      changes.push(`features ${previous.feature_version} → ${current.featureVersion}`);
    if (previous.label_version !== current.labelVersion)
      changes.push(`labels ${previous.label_version} → ${current.labelVersion}`);
    if (current.configChanged) changes.push("hyperparameters changed");
    if (changes.length === 0) changes.push(`refresh on +${current.newCandles} new candles (no definition change)`);
  }
  return {
    previous_model_id: previous ? previous.training_run_id : null,
    dataset_version: current.datasetVersion,
    feature_version: current.featureVersion,
    label_version: current.labelVersion,
    training_run_id: current.trainingRunId,
    new_candles_since_previous: current.newCandles,
    changes,
  };
}

// ---------------------------------------------------------------------------
// A16 — Mission A pooled verdict (aggregation across scopes, pure)
// ---------------------------------------------------------------------------

export interface ScopeOutcome {
  scope: string;
  avgNetPct: number;
  trades: number;
  auc: number | null;
}

export interface PooledVerdict {
  scopesTested: number;
  scopesPositive: number;
  positiveScopeShare: number;
  aucMean: number | null;
  aucAboveChance: number | null;
  netPerTradePct: number;
  totalTrades: number;
}

/** Aggregate scope outcomes into the §A16 evidence object (no cherry-picking: pass ALL scopes). */
export function pooledVerdict(outcomes: ReadonlyArray<ScopeOutcome>): PooledVerdict {
  const n = outcomes.length;
  const pos = outcomes.filter((o) => o.avgNetPct > 0).length;
  const aucs = outcomes.map((o) => o.auc).filter((v): v is number => v != null);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  return {
    scopesTested: n,
    scopesPositive: pos,
    positiveScopeShare: n > 0 ? pos / n : 0,
    aucMean: aucs.length ? mean(aucs) : null,
    aucAboveChance: aucs.length ? aucs.filter((v) => v > 0.5).length / aucs.length : null,
    netPerTradePct: n > 0 ? mean(outcomes.map((o) => o.avgNetPct)) : 0,
    totalTrades: outcomes.reduce((a, o) => a + o.trades, 0),
  };
}

// NOTE: model factories live in scripts/phase22/ (the CLI layer) — src/ must
// not import from scripts/. The simulator is model-agnostic: it consumes scores.

export const DIRECTION_WF_CONFIG: WFConfig21 = {
  nFolds: 3,
  embargoBars: 14, // direction label horizon ≤ 12 bars (+2 safety) — frozen
  testFraction: 0.4,
  thresholdQuantile: 0.15,
  seed: 42,
};

export { runWalkForward21, MATRIX_FEATURE_NAMES };
