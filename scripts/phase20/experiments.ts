// Phase 20 — STEPS 12–18: reproducible edge-discovery harness.
//
//   bun scripts/phase20/experiments.ts [main|robustness|all]
//
// Pipeline per dataset (BTC/ETH × SPOT/FUTURES × 1D/4H):
//   cached candles (closed-candle policy, gap-free)
//   → historicalCandidates (decision-time engine; full warmup prefix each bar)
//   → triple-barrier labels (params FROZEN a priori — never tuned on results, §18/§21)
//   → dataset rows (buildDataset computes decision-time features; future info
//     exists ONLY inside labels)
//   → purged anchored walk-forward (chronological, expanding train, no shuffle, §20)
//   → ECONOMIC evaluation: every OOF row passing its FOLD's train-only
//     threshold is treated as one trade under the platform cost model
//     (fees + adverse slippage + side-aware futures funding; §24). Risk-based
//     sizing is exercised separately through runBacktest (§25).
//
// Every run appends EXP-20-xxx records to .phase20-data/registry.jsonl —
// append-only, never edited (§34). Deterministic: fixed seeds, no clock reads
// in evaluation logic (§33).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { acquireHistory, inventory } from "./acquire";
import type { Candle } from "../../src/engine/indicators";
import {
  historicalCandidates,
  MIN_VALIDATION_ROWS,
  type PipelineOptions,
} from "../../src/engine/ml/pipeline";
import { buildDataset, type DatasetRow } from "../../src/engine/ml/dataset";
import { runWalkForward, type WalkForwardResult } from "../../src/engine/ml/walkforward";
import { FEATURE_NAMES, computeFeatures } from "../../src/engine/features";
import { assessRegime } from "../../src/engine/regime";
import { labelSignals, type TripleBarrierConfig, type StrategySignal } from "../../src/engine/labeling";
import { runBacktest } from "../../src/engine/backtest";

const ROOT = join(import.meta.dir, "..", "..");
const REGISTRY = join(ROOT, ".phase20-data", "registry.jsonl");

// ---- FROZEN Phase 20 configuration (declared a priori; §18/§21) ----
const LABELING: TripleBarrierConfig = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0005,
  intrabarAssumption: "pessimistic",
};
const BAR_MS: Record<string, number> = { "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000 };
const FUNDING_FRACTION_PER_8H = 0.0001; // 0.01% per 8h — a deliberately mild declared prior
const N_FOLDS = 5;
const RISK_PER_TRADE_PCT = 1; // §25
const BOOTSTRAP_SEED = 20260915;
const BOOTSTRAP_RUNS = 2000;
const STAKE = 10_000; // fixed notional per OOF trade for label-space expectancy

interface Scope {
  symbol: string;
  timeframe: "1D" | "4H";
  marketType: "SPOT" | "FUTURES";
}

const SCOPES: Scope[] = [
  { symbol: "BTC/USDT", timeframe: "1D", marketType: "SPOT" },
  { symbol: "ETH/USDT", timeframe: "1D", marketType: "SPOT" },
  { symbol: "BTC/USDT", timeframe: "4H", marketType: "SPOT" },
  { symbol: "ETH/USDT", timeframe: "4H", marketType: "SPOT" },
  { symbol: "BTC/USDT", timeframe: "1D", marketType: "FUTURES" },
  { symbol: "ETH/USDT", timeframe: "1D", marketType: "FUTURES" },
];

function scopeKey(s: Scope): string {
  return `${s.symbol.replace("/", "")}_${s.timeframe}_${s.marketType}`;
}

function record(exp: {
  hypothesis: string;
  suite: string;
  dataset: string;
  scope?: Scope;
  versions: Record<string, string>;
  labeling?: TripleBarrierConfig;
  folds?: number;
  trainingPeriod?: string;
  oosPeriod?: string;
  oosRows: number;
  predictive: Record<string, unknown>;
  economic: Record<string, unknown>;
  result: "PASS" | "FAIL" | "INCONCLUSIVE";
  decision: string;
}): void {
  appendFileSync(
    REGISTRY,
    JSON.stringify({
      experiment_id: `EXP-20-${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...exp,
    }) + "\n",
  );
  console.log(`[registry] ${exp.suite}/${exp.dataset} → ${exp.result} (oos=${exp.oosRows})`);
}

function dateOf(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Economic evaluation of OOF rows (label space, platform cost model, §24/§28)
// ---------------------------------------------------------------------------
function economicEvaluation(rows: ReadonlyArray<DatasetRow>, passIdx: number[]) {
  const rets = passIdx.map((i) => rows[i].netReturnPct);
  const n = rets.length;
  let wins = 0, losses = 0, timeExits = 0;
  for (const i of passIdx) {
    const o = rows[i].outcome;
    if (o === "TP") wins++;
    else if (o === "SL") losses++;
    else timeExits++;
  }
  const mean = n > 0 ? rets.reduce((a, b) => a + b, 0) / n : 0;
  const sorted = [...rets].sort((a, b) => a - b);
  const median = n > 0 ? sorted[Math.floor(n / 2)]! : 0;

  // Deterministic bootstrap 95% CI on the mean per-trade net return (§28).
  let seed = BOOTSTRAP_SEED;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 0xffffffff;
  };
  let ciLo: number | null = null;
  let ciHi: number | null = null;
  if (n >= 30) {
    const means: number[] = [];
    for (let b = 0; b < BOOTSTRAP_RUNS; b++) {
      let s = 0;
      for (let k = 0; k < n; k++) s += rets[Math.floor(rng() * n)]!;
      means.push(s / n);
    }
    means.sort((a, b) => a - b);
    ciLo = means[Math.floor(0.025 * means.length)]!;
    ciHi = means[Math.floor(0.975 * means.length)]!;
  }

  // Fixed-stake equity path over trades (chronological): drawdown + profit factor.
  let equity = 0, peak = 0, maxDd = 0, gp = 0, gl = 0;
  for (const r of rets) {
    equity += r * STAKE;
    if (equity > peak) peak = equity;
    maxDd = Math.max(maxDd, peak - equity);
    if (r > 0) gp += r;
    else if (r < 0) gl += -r;
  }
  const profitFactor = gl > 0 ? gp / gl : gp > 0 ? Infinity : null;

  return {
    trades: n,
    winRate: n > 0 ? wins / n : 0,
    tpCount: wins,
    slCount: losses,
    timeCount: timeExits,
    meanNetReturnPct: mean,
    medianNetReturnPct: median,
    expectancyPer10kNotional: equity,
    bootstrapCi95: ciLo != null && ciHi != null ? [ciLo, ciHi] : null,
    ciExcludesZero: ciLo != null && ciLo > 0,
    maxDrawdownPer10k: maxDd,
    profitFactor,
    stakeNotional: STAKE,
    costModel: "fees 4bps×2 + slippage 5bps×2 + side-aware funding (futures, declared 0.01%/8h prior)",
    note: "Label-space evaluation: each OOF row = one TP/SL/TIME outcome; costs already inside netReturnPct via the shared exact accounting (labeling-1.1.0).",
  };
}

function wfSummary(wf: WalkForwardResult) {
  return {
    pooledAuc: wf.pooledAuc,
    pooledPrAuc: wf.pooledPrAuc,
    pooledBrier: wf.pooledBrier,
    pooledPrecisionRecallF1: wf.pooledPrecisionRecallF1,
    pooledClassBalance: wf.pooledClassBalance,
    perFold: wf.folds.map((f) => ({
      fold: f.fold,
      trainRows: f.trainRows,
      purgedRows: f.purgedRows,
      testRows: f.testRows,
      testAuc: f.testAuc,
      testBrier: f.testBrier,
      testPositiveRate: f.testPositiveRate,
      threshold: f.threshold,
    })),
  };
}

// ---------------------------------------------------------------------------
// Per-dataset pipeline
// ---------------------------------------------------------------------------
async function prepareDataset(scope: Scope) {
  const { candles, pages, cached } = await acquireHistory(
    scope.symbol, scope.timeframe, scope.marketType, 180,
  );
  const inv = inventory(candles, scope.timeframe);
  if (inv.candleCount < 500) {
    throw new Error(`INSUFFICIENT_DATA: ${scopeKey(scope)} has ${inv.candleCount} candles`);
  }
  const opts: PipelineOptions = {
    marketType: scope.marketType,
    exchange: "okx",
    symbol: scope.symbol,
    timeframe: scope.timeframe,
    barMs: BAR_MS[scope.timeframe]!,
  };
  const candidates = historicalCandidates(opts, candles);
  if (candidates.length < 50) {
    throw new Error(`INSUFFICIENT_CANDIDATES: ${scopeKey(scope)} produced ${candidates.length}`);
  }
  const labeled = labelSignals(candles, candidates, LABELING);
  const ds = buildDataset(candles, candidates, LABELING);
  // buildDataset re-labels internally; verify row/signal alignment:
  if (ds.rows.length === 0) throw new Error(`EMPTY_DATASET: ${scopeKey(scope)}`);
  const byIndex = new Map<number, StrategySignal>();
  for (const s of candidates) byIndex.set(s.index, s);
  const decisionTimes = ds.rows.map((r) => {
    const s = byIndex.get(r.signalIndex);
    return s ? candles[s.index]!.time : NaN;
  });
  if (decisionTimes.some((t) => !Number.isFinite(t))) {
    throw new Error(`DATASET_ALIGNMENT_BROKEN: ${scopeKey(scope)}`);
  }
  void labeled;
  return { candles, candidates, ds, inv, pages, cached, decisionTimes };
}

// ---------------------------------------------------------------------------
// Main suite: predictive + economic + baselines + risk-sized backtest
// ---------------------------------------------------------------------------
async function runMain() {
  for (const scope of SCOPES) {
    const key = scopeKey(scope);
    let prep;
    try {
      prep = await prepareDataset(scope);
    } catch (e) {
      record({
        hypothesis: "Engine features predict triple-barrier outcomes better than chance",
        suite: "main",
        dataset: key,
        versions: { dataset: "dataset-1.0.0", features: "features-3.0.0", labeling: "labeling-1.1.0" },
        oosRows: 0,
        predictive: { error: String(e).slice(0, 160) },
        economic: {},
        result: "INCONCLUSIVE",
        decision: "EDGE NOT DEMONSTRATED — INSUFFICIENT DATA (§11)",
      });
      continue;
    }
    const { candles, candidates, ds, inv, decisionTimes } = prep;
    void candidates;

    // ---- Predictive gate: purged anchored walk-forward (§20) ----
    let wf: WalkForwardResult;
    try {
      wf = runWalkForward(ds.rows, FEATURE_NAMES as unknown as string[], {
        nFolds: N_FOLDS,
        embargoBars: LABELING.maxHoldingBars + 1,
      });
    } catch (e) {
      record({
        hypothesis: "Engine features predict triple-barrier outcomes better than chance",
        suite: "main",
        dataset: key,
        scope,
        versions: { dataset: "dataset-1.0.0", features: "features-3.0.0", labeling: "labeling-1.1.0", walkforward: "walkforward-1.0.0" },
        labeling: LABELING,
        folds: N_FOLDS,
        trainingPeriod: "n/a",
        oosPeriod: "n/a",
        oosRows: 0,
        predictive: { error: String(e).slice(0, 160) },
        economic: {},
        result: "INCONCLUSIVE",
        decision: "Walk-forward could not run — recorded honestly (§8/§40)",
      });
      continue;
    }

    // OOF rows → trades: keep rows whose probability passes ITS FOLD's
    // train-only threshold (no test-set optimization, §21).
    const foldThreshold = new Map<number, number>();
    for (const f of wf.folds) foldThreshold.set(f.fold, f.threshold);
    const passIdx = wf.oof
      .map((r, i) => (r.p >= (foldThreshold.get(r.fold) ?? 1) ? i : -1))
      .filter((i) => i >= 0);
    const econ = economicEvaluation(ds.rows, passIdx);

    const oosRows = wf.oof.length;
    const auc = wf.pooledAuc;
    const result: "PASS" | "FAIL" | "INCONCLUSIVE" =
      auc != null && auc > 0.5 && econ.ciExcludesZero && econ.meanNetReturnPct > 0
        ? "PASS"
        : auc == null || oosRows < MIN_VALIDATION_ROWS
          ? "INCONCLUSIVE"
          : "FAIL";

    const firstTrain = decisionTimes[0] ?? 0;
    const lastOos = decisionTimes[decisionTimes.length - 1] ?? 0;
    record({
      hypothesis: "Engine features predict barrier outcomes better than chance (predictive) AND threshold-passing OOF trades show positive after-cost expectancy (economic)",
      suite: "main",
      dataset: key,
      scope,
      versions: {
        dataset: "dataset-1.0.0", features: "features-3.0.0", labeling: "labeling-1.1.0",
        walkforward: "walkforward-1.0.0", backtest: "backtest-1.1.0", risk: "risk-1.0.0",
      },
      labeling: LABELING,
      folds: N_FOLDS,
      trainingPeriod: `${dateOf(firstTrain)} → ${dateOf(lastOos)}`,
      oosPeriod: `${dateOf(decisionTimes[Math.floor(decisionTimes.length * 0.35)] ?? firstTrain)} → ${dateOf(lastOos)}`,
      oosRows,
      inventory: inv,
      predictive: wfSummary(wf),
      economic: econ,
      result,
      decision:
        result === "PASS"
          ? "Predictive + economic gates passed — escalate to robustness suite"
          : result === "FAIL"
            ? "Evidence does not support edge here — reported as-is (§40)"
            : "EDGE NOT DEMONSTRATED — INSUFFICIENT DATA (§11)",
    });

    // ---- Baselines (§19): same labels, same cost model ----
    const baselineDefs: [string, StrategySignal[]][] = [
      ["buy_hold", candles.length >= 2 ? [{ index: 0, side: "LONG" as const }] : []],
      ["ema_cross_12_26", emaCrossLocal(candles)],
      ["rsi_reversal", rsiLocal(candles)],
      ["random_seed42", randomLocal(candles)],
    ];
    for (const [name, sigs] of baselineDefs) {
      const labeledB = labelSignals(candles, sigs, LABELING);
      const bRows: DatasetRow[] = labeledB.map((l, i) => ({
        signalIndex: sigs[i]!.index,
        side: sigs[i]!.side,
        x: [],
        y: l.netReturnPct > 0 ? 1 : 0,
        netReturnPct: l.netReturnPct,
        outcome: l.outcome,
        decisionTime: candles[sigs[i]!.index]!.time,
        exitIndex: l.exitIndex,
      }));
      const be = economicEvaluation(bRows, bRows.map((_, i) => i));
      record({
        hypothesis: `Baseline "${name}" — the bar any SignalDesk edge must clear after identical costs (§19)`,
        suite: "baseline",
        dataset: key,
        scope,
        versions: { labeling: "labeling-1.1.0" },
        labeling: LABELING,
        oosRows: be.trades,
        predictive: { note: "baseline — no model" },
        economic: be,
        result: "INCONCLUSIVE",
        decision: "Baseline measurement — not an edge claim",
      });
    }

    // ---- Cost-realistic backtest, RISK sizing, ALL strategy signals (§24/§25) ----
    const bt = runBacktest(candles, candidates, {
      ...LABELING,
      initialCapital: 10_000,
      positionFraction: 1,
      leverage: scope.marketType === "FUTURES" ? 3 : 1,
      barMs: BAR_MS[scope.timeframe]!,
      fundingPctPer8h: scope.marketType === "FUTURES" ? FUNDING_FRACTION_PER_8H : 0,
      maxConcurrent: 1,
      sizingModel: "RISK",
      riskPerTradePct: RISK_PER_TRADE_PCT,
    });
    record({
      hypothesis: "Full platform backtest with risk-based sizing over all strategy signals (context metric — includes in-window entries; NOT an OOS estimate)",
      suite: "backtest",
      dataset: key,
      scope,
      versions: { backtest: "backtest-1.1.0", sizing: "RISK", riskPerTradePct: String(RISK_PER_TRADE_PCT) },
      labeling: LABELING,
      oosRows: bt.trades.length,
      predictive: { note: "full backtest — not an OOS estimate" },
      economic: {
        sizingModel: bt.sizingModel,
        totalReturnPct: bt.metrics.totalReturnPct,
        maxDrawdownPct: bt.metrics.maxDrawdownPct,
        tradeCount: bt.trades.length,
        winRate: bt.metrics.winRate,
        expectancyPct: bt.metrics.expectancyPct,
        profitFactor: bt.metrics.profitFactor,
        sharpe: bt.metrics.sharpe,
        turnoverX: bt.metrics.turnoverX,
        totalFeesQuote: bt.metrics.totalFeesQuote,
        totalFundingQuote: bt.metrics.totalFundingQuote,
      },
      result: "INCONCLUSIVE",
      decision: "Context metric — sizing/portfolio path exercised end-to-end",
    });
  }
}

// Local baseline signal builders (imported from baselines.ts would duplicate
// engine import paths used elsewhere; these mirror them exactly, deterministically).
function emaCrossLocal(candles: Candle[]): StrategySignal[] {
  const closes = candles.map((c) => c.close);
  const e = (p: number) => {
    const k = 2 / (p + 1);
    const out: number[] = [];
    let prev: number | undefined;
    for (let i = 0; i < closes.length; i++) {
      prev = prev === undefined ? closes[i]! : closes[i]! * k + prev * (1 - k);
      out.push(prev);
    }
    return out;
  };
  const f = e(12), s = e(26);
  const out: StrategySignal[] = [];
  for (let i = 27; i < candles.length; i++) {
    if (f[i]! > s[i]! && f[i - 1]! <= s[i - 1]!) out.push({ index: i, side: "LONG" });
    if (f[i]! < s[i]! && f[i - 1]! >= s[i - 1]!) out.push({ index: i, side: "SHORT" });
  }
  return out;
}
function rsiLocal(candles: Candle[]): StrategySignal[] {
  const closes = candles.map((c) => c.close);
  const out: StrategySignal[] = [];
  for (let i = 15; i < candles.length; i++) {
    let g = 0, l = 0;
    for (let k = i - 13; k <= i; k++) {
      const d = closes[k]! - closes[k - 1]!;
      if (d >= 0) g += d; else l -= d;
    }
    const rsi = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    if (rsi < 30) out.push({ index: i, side: "LONG" });
    else if (rsi > 70) out.push({ index: i, side: "SHORT" });
  }
  return out;
}
function randomLocal(candles: Candle[]): StrategySignal[] {
  let seed = 42 >>> 0;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 0xffffffff;
  };
  const out: StrategySignal[] = [];
  for (let i = 60; i < candles.length - 1; i++) {
    if (rng() < 0.05) out.push({ index: i, side: rng() < 0.5 ? "LONG" : "SHORT" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Robustness suite (§30): cost/execution sensitivity on the primary datasets
// ---------------------------------------------------------------------------
async function runRobustness() {
  const base: Scope = { symbol: "BTC/USDT", timeframe: "1D", marketType: "SPOT" };
  const { candles, candidates, ds, decisionTimes } = await prepareDataset(base);
  const variants: [string, Partial<TripleBarrierConfig>][] = [
    ["fees_x2", { feesPct: 0.0008 }],
    ["slippage_x3", { slippagePct: 0.0015 }],
    ["tp_2pct", { tpPct: 0.02 }],
    ["tp_5pct", { tpPct: 0.05 }],
    ["sl_1pct", { slPct: 0.01 }],
    ["sl_3pct", { slPct: 0.03 }],
    ["hold_12", { maxHoldingBars: 12 }],
    ["hold_48", { maxHoldingBars: 48 }],
  ];
  for (const [name, over] of variants) {
    const cfg = { ...LABELING, ...over };
    const labeled = labelSignals(candles, candidates, cfg);
    void labeled;
    // Re-derive labels through the pipeline path so features stay decision-time.
    const dsV = buildDataset(candles, candidates, cfg);
    const byIndex = new Map<number, StrategySignal>();
    for (const s of candidates) byIndex.set(s.index, s);
    void byIndex;
    // Threshold-free variant evaluation: expectancy of ALL candidate rows
    // (the strategy gate itself is the object under sensitivity test).
    const idx = dsV.rows.map((_, i) => i);
    const econ = economicEvaluation(dsV.rows, idx);
    record({
      hypothesis: `Robustness: ${name} — does the signal's label-space expectancy survive the perturbation? (§30)`,
      suite: "robustness",
      dataset: scopeKey(base),
      versions: { labeling: "labeling-1.1.0", variant: name },
      labeling: cfg,
      oosRows: econ.trades,
      predictive: { note: "sensitivity sweep — no model" },
      economic: econ,
      result: "INCONCLUSIVE",
      decision: "Sensitivity measurement",
    });
  }
  // Threshold sensitivity (§30): the frozen walk-forward model, evaluated at
  // FIXED decision thresholds (not the per-fold tuned ones). Fragility would
  // show as expectancy that only exists at one narrow threshold.
  {
    const wf = runWalkForward(ds.rows, FEATURE_NAMES as unknown as string[], {
      nFolds: N_FOLDS, embargoBars: LABELING.maxHoldingBars + 1,
    });
    for (const t of [0.5, 0.55, 0.6, 0.65]) {
      const idx = wf.oof
        .filter((r) => r.p >= t)
        .map((r) => ds.rows.findIndex((row) => row.signalIndex === r.signalIndex))
        .filter((i) => i >= 0);
      const econ = economicEvaluation(ds.rows, idx);
      record({
        hypothesis: `Robustness: fixed threshold ${t} — model expectancy must not depend on one narrow threshold (§30)`,
        suite: "robustness",
        dataset: scopeKey(base),
        versions: { labeling: "labeling-1.1.0", variant: `threshold_${t}` },
        labeling: LABELING,
        oosRows: econ.trades,
        predictive: { note: `fixed threshold ${t} on frozen walk-forward OOF predictions` },
        economic: econ,
        result: "INCONCLUSIVE",
        decision: "Sensitivity measurement",
      });
    }
  }
  // Entry-delay sensitivity (§30): shift every entry one bar later. A real
  // edge must degrade gracefully, not vanish, when execution is delayed.
  {
    const horizon = LABELING.maxHoldingBars + 1;
    const shifted = candidates
      .filter((c) => c.index + 1 < candles.length - horizon)
      .map((c) => ({ ...c, index: c.index + 1 }));
    const dsD = buildDataset(candles, shifted, LABELING);
    const idx = dsD.rows.map((_, i) => i);
    const econ = economicEvaluation(dsD.rows, idx);
    record({
      hypothesis: "Robustness: entry_delay_1 — one-bar delayed entry, features and fill both at t+1 (§30)",
      suite: "robustness",
      dataset: scopeKey(base),
      versions: { labeling: "labeling-1.1.0", variant: "entry_delay_1" },
      labeling: LABELING,
      oosRows: econ.trades,
      predictive: { note: "entries shifted one bar later" },
      economic: econ,
      result: "INCONCLUSIVE",
      decision: "Sensitivity measurement",
    });
  }
  void decisionTimes;
}

// ---------------------------------------------------------------------------
// Ablation suite (§22): drop one feature CATEGORY at a time, re-run the full
// purged walk-forward, and measure pooled-AUC persistence across folds.
// A category "contributes" only if its removal consistently hurts OOS AUC.
// ---------------------------------------------------------------------------
const CATEGORY_FEATURES: Record<string, string[]> = {
  TREND: ["emaStackSpreadPct", "emaSlopePct", "adx14", "diSpread"],
  MOMENTUM: ["rsi14", "macdHistPct", "roc10Pct", "stochK14"],
  VOLATILITY: ["atrPct", "bbWidthPct", "bbPosZ", "realizedVolPct"],
  VOLUME: ["volumeRatio30", "mfi14", "obvFlow10"],
  LIQUIDITY: ["vwapDistPct"],
  STRUCTURE: ["structureBias", "rangePosPct", "breakoutFlag"],
};

function ablationFeatures(drop: string): string[] {
  if (drop === "ALL") return FEATURE_NAMES.slice();
  const dropped = CATEGORY_FEATURES[drop] ?? [];
  return (FEATURE_NAMES as unknown as string[]).filter((f) => !dropped.includes(f));
}

function rebuildRowsWithout(rows: ReadonlyArray<DatasetRow>, keep: string[]): DatasetRow[] {
  const keepIdx = keep.map((n) => (FEATURE_NAMES as unknown as string[]).indexOf(n));
  return rows.map((r) => ({ ...r, x: keepIdx.map((j) => r.x[j]!) }));
}

async function runAblation() {
  const base: Scope = { symbol: "BTC/USDT", timeframe: "1D", marketType: "SPOT" };
  const { ds, decisionTimes } = await prepareDataset(base);
  void decisionTimes;
  const variants = ["ALL", "TREND", "MOMENTUM", "VOLATILITY", "VOLUME", "LIQUIDITY", "STRUCTURE"];
  for (const drop of variants) {
    const keep = ablationFeatures(drop);
    const rows = rebuildRowsWithout(ds.rows, keep);
    try {
      const wf = runWalkForward(rows, keep, { nFolds: N_FOLDS, embargoBars: LABELING.maxHoldingBars + 1 });
      const foldAucs = wf.folds.map((f) => f.testAuc).filter((a): a is number => a != null);
      const aboveChance = foldAucs.filter((a) => a > 0.5).length;
      const econ = economicEvaluation(
        rows,
        wf.oof
          .map((r, i) => (r.p >= (wf.folds.find((f) => f.fold === r.fold)!.threshold) ? i : -1))
          .filter((i) => i >= 0),
      );
      record({
        hypothesis: `Ablation: drop ${drop} — incremental contribution measured by OOS AUC loss vs full feature set (§22)`,
        suite: "ablation",
        dataset: scopeKey(base),
        versions: { features: "features-3.0.0", labeling: "labeling-1.1.0", dropped: drop },
        labeling: LABELING,
        folds: N_FOLDS,
        oosRows: wf.oof.length,
        predictive: {
          pooledAuc: wf.pooledAuc,
          foldsAboveChance: `${aboveChance}/${foldAucs.length}`,
          foldAucs: foldAucs.map((a) => Math.round(a * 1000) / 1000),
        },
        economic: { trades: econ.trades, meanNetReturnPct: econ.meanNetReturnPct },
        result: "INCONCLUSIVE",
        decision: "Ablation measurement — contribution = FULL AUC minus this AUC, persistent across folds",
      });
    } catch (e) {
      record({
        hypothesis: `Ablation: drop ${drop}`,
        suite: "ablation",
        dataset: scopeKey(base),
        versions: { features: "features-3.0.0", dropped: drop },
        oosRows: 0,
        predictive: { error: String(e).slice(0, 120) },
        economic: {},
        result: "INCONCLUSIVE",
        decision: "Variant could not run — recorded honestly",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Regime suite (§23): pooled OOF performance broken down by the regime
// engine's assessment AT DECISION TIME (no future info), plus the honest
// coverage caveat.
// ---------------------------------------------------------------------------
async function runRegime() {
  // §23 on the 1D datasets (largest per-bucket samples, meaningful regimes);
  // 4H regime buckets are deferred (compute cost, tiny per-bucket n).
  const scopes: Scope[] = [
    { symbol: "BTC/USDT", timeframe: "1D", marketType: "SPOT" },
    { symbol: "ETH/USDT", timeframe: "1D", marketType: "SPOT" },
  ];
  for (const base of scopes) {
    const { candles, candidates, ds } = await prepareDataset(base);
  const wf = runWalkForward(ds.rows, FEATURE_NAMES as unknown as string[], {
    nFolds: N_FOLDS, embargoBars: LABELING.maxHoldingBars + 1,
  });
  const foldThreshold = new Map<number, number>();
  for (const f of wf.folds) foldThreshold.set(f.fold, f.threshold);
  // Regime per OOF row: assess features at the row's decision bar. Returns
  // come from ds.rows (OofRow carries predictions, not PnL).
  const retByIndex = new Map<number, number>();
  for (const r of ds.rows) retByIndex.set(r.signalIndex, r.netReturnPct);
  const regimeOf = new Map<number, string>();
  for (const r of wf.oof) {
    const prefix = candles.slice(0, r.signalIndex + 1);
    const f = computeFeatures(prefix);
    regimeOf.set(r.signalIndex, f ? assessRegime(f).regime : "UNKNOWN");
  }
  const buckets = new Map<string, number[]>();
  for (const r of wf.oof) {
    if (r.p < (foldThreshold.get(r.fold) ?? 1)) continue;
    const ret = retByIndex.get(r.signalIndex);
    if (ret == null) continue;
    const g = regimeOf.get(r.signalIndex) ?? "UNKNOWN";
    const arr = buckets.get(g) ?? [];
    arr.push(ret);
    buckets.set(g, arr);
  }
  for (const [reg, rets] of [...buckets.entries()].sort()) {
    const n = rets.length;
    const mean = n > 0 ? rets.reduce((a, b) => a + b, 0) / n : 0;
    const wins = rets.filter((x) => x > 0).length;
    record({
      hypothesis: `Regime breakdown: threshold-passing trades in regime ${reg} (§23)`,
      suite: "regime",
      dataset: scopeKey(base),
      versions: { features: "features-3.0.0", regime: "regime-1.0.0", labeling: "labeling-1.1.0" },
      labeling: LABELING,
      oosRows: n,
      predictive: { note: `regime ${reg} at decision time` },
      economic: {
        trades: n,
        winRate: n > 0 ? wins / n : 0,
        meanNetReturnPct: mean,
        expectancyPer10kNotional: mean * n * STAKE,
      },
      result: "INCONCLUSIVE",
      decision: "Regime measurement — regime filtering is only justified if a bucket shows persistent positive expectancy with adequate n",
    });
  }
    void candidates;
  }
}

async function main() {
  const suite = process.argv[2] ?? "main";
  if (suite === "main" || suite === "all") await runMain();
  if (suite === "ablation" || suite === "all") await runAblation();
  if (suite === "regime" || suite === "all") await runRegime();
  if (suite === "robustness" || suite === "all") await runRobustness();
  console.log(`[p20] suite "${suite}" complete → ${REGISTRY}`);
}

main().catch((e) => {
  console.error(`[p20] FAILED: ${e?.stack ?? e}`);
  process.exit(1);
});
