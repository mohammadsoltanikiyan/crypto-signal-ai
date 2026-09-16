// Phase 21 — STEP 4 (feature ablation, mandate §D) + STEP 5 (label research, §E).
//
//   bun scripts/phase21/ablation.ts ablate <TF> <SPOT|FUTURES>   # one scope set, all groups
//   bun scripts/phase21/ablation.ts loop <budgetSeconds>         # resumable ablation queue
//   bun scripts/phase21/ablation.ts labels <TF> <SPOT|FUTURES>   # label research for a scope set
//   bun scripts/phase21/ablation.ts labels-loop <budgetSeconds>  # resumable label queue
//
// ABLATION (suite EXP-21-D): for every scope, retrain logreg + gbm on feature
// GROUP subsets (train-selected thresholds, purged anchored WF identical to
// EXP-21-B) and compare pooled OOF AUC + net expectancy against ALL FEATURES.
// Answers: which information contributes, which is redundant, which hurts.
//
// LABEL RESEARCH (suite EXP-21-E): on the EVERY_BAR dataset (both sides for
// FUTURES), evaluate 6 pre-registered label definitions with one frozen
// threshold each — NEVER tuned per scope, NEVER tuned on OOS (mandate §E/§7):
//   A forward-N:   signed return over N bars (1D N=5, 4H N=12), y=1 if > 1.5×costs
//   B sigma-N:     same horizon, y=1 if > 0.25σ_N + 1.5×costs (σ_N = median |r|, N)
//   C barrier-tight: TP 1.5% / SL 1% / 16 bars (pessimistic, same fills as frozen)
//   D barrier-sigma: TP 2.5σ / SL 1.5σ / 16 bars
//   E sign:        y=1 if signed forward return > 0 (no threshold)
//   F frozen:      the production triple-barrier label (reference rows)
// All labels use ONLY bars at i+1 or later (no lookahead); embargo is set per
// label horizon. Frozen-label results come from the SAME every-bar rows so the
// comparison is apples-to-apples.
//
// RESUMABLE: every (scope, group, model) / (scope, label) combination is
// registered append-only (EXP-21-D / EXP-21-E) and skipped on rerun.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import {
  ASSETS,
  getScopeData,
  LABELING,
  register,
  registryRecords,
  type ScopeSpec,
} from "./lib";
import { makeGbmFactory, makeLogregFactory } from "./models";
import {
  FEATURE_CATEGORY,
  MATRIX_FEATURE_NAMES,
  labelBar,
  oofBaselineStats,
  oofTradeStats,
  runWalkForward21,
  type Candle,
  type WFConfig21,
} from "../../src/engine/research/phase21";
import type { LabelSide } from "../../src/engine/labeling";

type Timeframe = "1D" | "4H";
type MarketKind = "SPOT" | "FUTURES";

const CFG: WFConfig21 = {
  nFolds: 3,
  embargoBars: 25,
  testFraction: 0.4,
  thresholdQuantile: 0.15,
  seed: 42,
};

// ---------------------------------------------------------------------------
// Feature groups (mandate §D)
// ---------------------------------------------------------------------------

function cat(name: string): string[] {
  return MATRIX_FEATURE_NAMES.filter((f) => FEATURE_CATEGORY[f] === name);
}
const TREND = cat("TREND");
const MOMENTUM = cat("MOMENTUM");
const VOLATILITY = cat("VOLATILITY");
const VOLUME = cat("VOLUME");
const STRUCTURE = [...cat("STRUCTURE"), ...cat("PRICE_ACTION"), ...cat("LIQUIDITY")];
const ALL = [...MATRIX_FEATURE_NAMES];

export const GROUPS: Record<string, string[]> = {
  ALL: ALL,
  TREND_ONLY: TREND,
  MOMENTUM_ONLY: MOMENTUM,
  VOLATILITY_ONLY: VOLATILITY,
  VOLUME_ONLY: VOLUME,
  STRUCTURE_ONLY: STRUCTURE,
  TREND_MOMENTUM: [...TREND, ...MOMENTUM],
  TREND_STRUCTURE: [...TREND, ...STRUCTURE],
  REGIME_PROXY: [...VOLATILITY, ...TREND],
  NO_STRUCTURE: ALL.filter((f) => !STRUCTURE.includes(f)),
};

function allScopes(): ScopeSpec[] {
  const out: ScopeSpec[] = [];
  for (const tf of ["1D", "4H"] as Timeframe[])
    for (const mk of ["SPOT", "FUTURES"] as MarketKind[])
      for (const s of ASSETS) out.push({ tf, symbol: s, marketType: mk });
  return out;
}

// Experiment ids explicitly voided by EXP-21-D-VOID records (append-only discipline:
// voided cells must be redone, not skipped, and excluded from aggregates).
function voidedIds(suite: string): Set<string> {
  return new Set(
    registryRecords(`${suite}-VOID`).map((r) => String((r.config as { voids?: string }).voids ?? "")),
  );
}

function registeredKeys(suite: string): Set<string> {
  const dead = voidedIds(suite);
  return new Set(
    registryRecords(suite)
      .filter((r) => !dead.has(r.experiment_id))
      .map((r) => String(r.config.key)),
  );
}

function modelSpecs(): { key: string; factory: ModelFactory }[] {
  return [
    { key: "logreg", factory: makeLogregFactory() },
    // Identical hyperparameters to the EXP-21-B GBM so ablation deltas are
    // attributable to the feature group, not to a config change.
    { key: "gbm", factory: makeGbmFactory({ nRounds: 60, maxLeaves: 12, minLeaf: 30, minChildWeight: 10, learningRate: 0.1, gamma: 0.5, lambda: 1 }) },
  ];
}

// ---------------------------------------------------------------------------
// EXP-21-D — feature ablation
// ---------------------------------------------------------------------------

function runAblationCell(spec: ScopeSpec, group: string, modelKey: string): void {
  const { rows } = getScopeData(spec, "CANDIDATES");
  if (rows.length < 200) {
    register({
      step: "STEP4-feature-ablation",
      suite: "EXP-21-D",
      hypothesis: `Group ${group} on ${modelKey} — scope too small`,
      config: { key: `${scopeOf(spec)}|${group}|${modelKey}`, scope: scopeOf(spec), group, model: modelKey, rows: rows.length },
      result: { skipped: "INSUFFICIENT_DATA" },
      classification: "SKIPPED_INSUFFICIENT_DATA",
    });
    return;
  }
  const features = GROUPS[group]!;
  if (features.length < 2 || features.length > MATRIX_FEATURE_NAMES.length) {
    throw new Error(`EXP21_D_INVALID_GROUP: ${group} → ${features.length} features`);
  }
  const cfg: WFConfig21 = { ...CFG, featureSubset: features };
  const res = runWalkForward21(rows, cfg, modelSpecs().find((m) => m.key === modelKey)!.factory, MATRIX_FEATURE_NAMES);
  if (res.featureNames.length !== features.length) {
    throw new Error(`EXP21_D_SUBSET_NOT_APPLIED: requested ${features.length}, harness used ${res.featureNames.length}`);
  }
  const ths = res.folds.map((f) => ({ hi: f.thresholdLong, lo: f.thresholdShort }));
  const trade = oofTradeStats(res.oof, ths, 0.18, `ablate-${group}-${modelKey}`);
  const baseline = oofBaselineStats(res.oof);
  const expId = register({
    step: "STEP4-feature-ablation",
    suite: "EXP-21-D",
    hypothesis: `Feature-group ${group} retains predictive information vs ALL (${rows.length} candidate rows)`,
    config: {
      key: `${scopeOf(spec)}|${group}|${modelKey}`,
      scope: scopeOf(spec),
      group,
      model: modelKey,
      nFeatures: features.length,
      features,
      wf: cfg,
    },
    result: {
      rows: rows.length,
      oofN: res.oof.length,
      pooledAuc: res.pooledAuc,
      pooledPrAuc: res.pooledPrAuc,
      foldsTestAuc: res.folds.map((f) => f.testAuc),
      trade,
      baseline,
      deltaAucVsAll: null, // filled in aggregate; per-cell kept raw
    },
    classification: "RESEARCH",
  });
  console.log(`  [EXP-21-D ${expId}] ${scopeOf(spec)} ${group}/${modelKey} auc=${res.pooledAuc?.toFixed(4) ?? "—"} net=${trade.avgNetPct.toFixed(3)}%`);
}

function scopeOf(spec: ScopeSpec): string {
  return `${spec.tf}_${spec.symbol}_${spec.marketType}`;
}

// ---------------------------------------------------------------------------
// EXP-21-E — label research (every-bar rows, frozen thresholds)
// ---------------------------------------------------------------------------

export interface LabelDef {
  id: string;
  description: string;
  embargoBars: number;
  /** Compute (y, retDir) for decision bar i. Side-mirrored; costs netted in retDir. */
  label: (candles: Candle[], i: number, side: LabelSide, sigma: number) => { y: 0 | 1; retDir: number } | null;
}

const COSTS = LABELING.feesPct + LABELING.slippagePct; // one-way; round trip ×2
const RT = 2 * COSTS;

function sigmaOf(candles: Candle[], i: number, n: number): number {
  const rets: number[] = [];
  for (let k = Math.max(1, i - n + 1); k <= i; k++) {
    rets.push(Math.abs(Math.log(candles[k]!.close / candles[k - 1]!.close)));
  }
  rets.sort((a, b) => a - b);
  return rets.length ? rets[Math.floor(rets.length / 2)]! : 0;
}

/** Signed forward return from bar i+1 open to bar i+N close, direction-mirrored, net of round-trip costs. */
function fwdRet(candles: Candle[], i: number, n: number, side: LabelSide): number | null {
  const e = i + 1;
  if (e + n >= candles.length) return null;
  const dir = side === "LONG" ? 1 : -1;
  const gross = dir * (candles[e + n]!.close / candles[e]!.open - 1);
  return gross - RT;
}

export const LABEL_DEFS: LabelDef[] = [
  {
    id: "A-forward-N",
    description: "signed return over N bars (1D N=5, 4H N=12); y=1 if net > 1.5×round-trip costs (frozen, not per-scope tuned)",
    embargoBars: 13,
    label: (c, i, side, sigma) => {
      const n = c.length > 9000 ? 12 : 5; // 4H series vs 1D series
      void sigma;
      const r = fwdRet(c, i, n, side);
      if (r === null) return null;
      return { y: r > 1.5 * RT ? 1 : 0, retDir: r };
    },
  },
  {
    id: "B-sigma-N",
    description: "same horizons; y=1 if net return > 0.25σ_N + 1.5×costs (σ_N = median |log ret| over the horizon window)",
    embargoBars: 13,
    label: (c, i, side, s) => {
      void s;
      const n = c.length > 9000 ? 12 : 5;
      const r = fwdRet(c, i, n, side);
      if (r === null) return null;
      const sigma = sigmaOf(c, i, n);
      return { y: r > 0.25 * sigma + 1.5 * RT ? 1 : 0, retDir: r };
    },
  },
  {
    id: "C-barrier-tight",
    description: "triple barrier TP 1.5% / SL 1% / 16 bars, pessimistic intrabar, same fills as frozen label",
    embargoBars: 17,
    label: (c, i, side, s) => {
      void s;
      const l = labelBar(c, i, side, { ...LABELING, tpPct: 0.015, slPct: 0.01, maxHoldingBars: 16 });
      if (!l) return null;
      return { y: l.y, retDir: l.ret };
    },
  },
  {
    id: "D-barrier-sigma",
    description: "triple barrier TP 2.5σ / SL 1.5σ / 16 bars (volatility-scaled barriers, same 60-bar σ proxy)",
    embargoBars: 17,
    label: (c, i, side, s) => {
      void s;
      const sigma = Math.max(sigmaOf(c, i, 60), 0.002);
      const l = labelBar(c, i, side, { ...LABELING, tpPct: 2.5 * sigma, slPct: 1.5 * sigma, maxHoldingBars: 16 });
      if (!l) return null;
      return { y: l.y, retDir: l.ret };
    },
  },
  {
    id: "E-sign",
    description: "y=1 if signed net forward return > 0 (pure direction, no threshold)",
    embargoBars: 13,
    label: (c, i, side, s) => {
      void s;
      const n = c.length > 9000 ? 12 : 5;
      const r = fwdRet(c, i, n, side);
      if (r === null) return null;
      return { y: r > 0 ? 1 : 0, retDir: r };
    },
  },
  {
    id: "F-frozen",
    description: "production frozen label (TP 3% / SL 2% / 24 bars) evaluated on every-bar rows — the reference",
    embargoBars: 25,
    label: (c, i, side, s) => {
      void s;
      const l = labelBar(c, i, side, LABELING);
      if (!l) return null;
      return { y: l.y, retDir: l.ret };
    },
  },
];

interface EveryRow {
  i: number;
  t: number;
  side: LabelSide;
  x: number[];
}

/** Every-bar decision rows for a scope (cached via getScopeData EVERY_BAR when available). */
function everyBarRows(spec: ScopeSpec): { candles: Candle[]; rows: EveryRow[] } {
  const { candles, matrix, rows: cached } = getScopeData(spec, "EVERY_BAR");
  if (cached.length > 0) {
    return {
      candles,
      rows: cached.map((r) => ({ i: r.i, t: r.t, side: r.side, x: r.x })),
    };
  }
  // Fallback build (same domain as buildScopeRows EVERY_BAR).
  const out: EveryRow[] = [];
  const sides: LabelSide[] = spec.marketType === "FUTURES" ? ["LONG", "SHORT"] : ["LONG"];
  for (let i = matrix.firstComplete; i < candles.length - 1; i++) {
    for (const side of sides) out.push({ i, t: matrix.t[i]!, side, x: matrix.rows[i]! });
  }
  return { candles, rows: out };
}

function runLabelCell(spec: ScopeSpec, def: LabelDef): void {
  const { candles, rows } = everyBarRows(spec);
  const y: number[] = [];
  const X: number[][] = [];
  const meta: { i: number; t: number; side: LabelSide; retDir: number }[] = [];
  for (const r of rows) {
    const l = def.label(candles, r.i, r.side, 0);
    if (!l) continue;
    y.push(l.y);
    X.push(r.x);
    meta.push({ i: r.i, t: r.t, side: r.side, retDir: l.retDir });
  }
  const scope = scopeOf(spec);
  if (y.length < 200) {
    register({
      step: "STEP5-label-research",
      suite: "EXP-21-E",
      hypothesis: `Label ${def.id} — scope too small`,
      config: { key: `${scope}|${def.id}`, scope, label: def.id, rows: y.length },
      result: { skipped: "INSUFFICIENT_DATA" },
      classification: "SKIPPED_INSUFFICIENT_DATA",
    });
    return;
  }
  // R21Row-compatible view over the label-variant rows (engineScore null — not candidates).
  const wfRows = meta.map((m, k) => ({
    scope,
    symbol: spec.symbol,
    tf: spec.tf,
    marketType: spec.marketType,
    i: m.i,
    t: m.t,
    side: m.side,
    y: y[k] as 0 | 1,
    ret: m.retDir,
    outcome: "LABEL_VARIANT",
    mfePct: 0,
    maePct: 0,
    exitIndex: Math.min(m.i + def.embargoBars, candles.length - 1),
    engineScore: null,
    x: X[k]!,
  }));
  const cfg: WFConfig21 = { ...CFG, embargoBars: def.embargoBars };
  const res = runWalkForward21(wfRows, cfg, makeLogregFactory(), MATRIX_FEATURE_NAMES);
  const ths = res.folds.map((f) => ({ hi: f.thresholdLong, lo: f.thresholdShort }));
  const trade = oofTradeStats(res.oof, ths, RT * 100, `label-${def.id}`);
  const positives = y.filter((v) => v === 1).length / y.length;
  const expId = register({
    step: "STEP5-label-research",
    suite: "EXP-21-E",
    hypothesis: `Label ${def.id}: ${def.description}`,
    config: { key: `${scope}|${def.id}`, scope, label: def.id, embargoBars: def.embargoBars, wf: cfg },
    result: {
      rows: y.length,
      positiveRate: positives,
      oofN: res.oof.length,
      pooledAuc: res.pooledAuc,
      pooledPrAuc: res.pooledPrAuc,
      pooledBrier: res.pooledBrier,
      foldsTestAuc: res.folds.map((f) => f.testAuc),
      trade,
      baseline: oofBaselineStats(res.oof),
    },
    classification: "RESEARCH",
  });
  console.log(
    `  [EXP-21-E ${expId}] ${scope} ${def.id} pos=${(positives * 100).toFixed(1)}% auc=${res.pooledAuc?.toFixed(4) ?? "—"} net=${trade.avgNetPct.toFixed(3)}%`,
  );
}

// ---------------------------------------------------------------------------
// CLI (resumable loops with time budget)
// ---------------------------------------------------------------------------

function fmtPct(x: number): string {
  return `${x >= 0 ? "+" : ""}${x.toFixed(3)}%`;
}

function aggregate(suite: string, groupBy: (r: { config: Record<string, unknown>; result: Record<string, unknown> }) => string): void {
  const dead = voidedIds(suite);
  const recs = registryRecords(suite).filter((r) => !dead.has(r.experiment_id));
  const buckets = new Map<string, { auc: number[]; net: number[]; base: number[]; n: number }>();
  for (const r of recs) {
    const key = groupBy(r);
    const res = r.result as { pooledAuc: number | null; trade?: { avgNetPct: number }; baseline?: { avgNetPct: number }; rows?: number };
    if (res.skipped) continue;
    const b = buckets.get(key) ?? { auc: [], net: [], base: [], n: 0 };
    if (res.pooledAuc !== null && res.pooledAuc !== undefined) b.auc.push(res.pooledAuc);
    if (res.trade) b.net.push(res.trade.avgNetPct);
    if (res.baseline) b.base.push(res.baseline.avgNetPct);
    b.n += res.rows ?? 0;
    buckets.set(key, b);
  }
  console.log(`\n=== ${suite} aggregate (mean across scopes) ===`);
  for (const [key, b] of [...buckets.entries()].sort()) {
    const auc = b.auc.length ? b.auc.reduce((a, x) => a + x, 0) / b.auc.length : NaN;
    const net = b.net.length ? b.net.reduce((a, x) => a + x, 0) / b.net.length : NaN;
    const base = b.base.length ? b.base.reduce((a, x) => a + x, 0) / b.base.length : NaN;
    console.log(
      `  ${key.padEnd(28)} scopes=${String(b.auc.length).padStart(2)} rows=${String(b.n).padStart(6)} auc=${auc.toFixed(4)} net=${fmtPct(net)} allThrow=${fmtPct(base)}`,
    );
  }
}

function ablationQueue(deadline: number, filter?: { tf?: Timeframe; market?: MarketKind }): void {
  const done = registeredKeys("EXP-21-D");
  const models = modelSpecs().map((m) => m.key);
  let ran = 0;
  outer: for (const spec of allScopes()) {
    if (filter?.tf && spec.tf !== filter.tf) continue;
    if (filter?.market && spec.marketType !== filter.market) continue;
    for (const group of Object.keys(GROUPS)) {
      for (const model of models) {
        const key = `${scopeOf(spec)}|${group}|${model}`;
        if (done.has(key)) continue;
        if (Date.now() > deadline) break outer;
        runAblationCell(spec, group, model);
        ran++;
      }
    }
  }
  console.log(`ablation queue: ${ran} new cells this run`);
  aggregate("EXP-21-D", (r) => String(r.config.group));
}

function labelQueue(deadline: number, filter?: { tf?: Timeframe; market?: MarketKind }): void {
  const done = registeredKeys("EXP-21-E");
  let ran = 0;
  outer: for (const spec of allScopes()) {
    if (filter?.tf && spec.tf !== filter.tf) continue;
    if (filter?.market && spec.marketType !== filter.market) continue;
    for (const def of LABEL_DEFS) {
      const key = `${scopeOf(spec)}|${def.id}`;
      if (done.has(key)) continue;
      if (Date.now() > deadline) break outer;
      runLabelCell(spec, def);
      ran++;
    }
  }
  console.log(`label queue: ${ran} new cells this run`);
  aggregate("EXP-21-E", (r) => String(r.config.label));
}

function main(): void {
  const [cmd, a, b] = process.argv.slice(2);
  const t0 = Date.now();
  if (cmd === "ablate" && (a === "1D" || a === "4H") && (b === "SPOT" || b === "FUTURES")) {
    ablationQueue(t0 + 150_000, { tf: a, market: b });
  } else if (cmd === "loop" && a !== undefined) {
    ablationQueue(t0 + Math.min(150, Number(a)) * 1000);
  } else if (cmd === "labels" && (a === "1D" || a === "4H") && (b === "SPOT" || b === "FUTURES")) {
    labelQueue(t0 + 150_000, { tf: a, market: b });
  } else if (cmd === "labels-loop" && a !== undefined) {
    labelQueue(t0 + Math.min(150, Number(a)) * 1000);
  } else {
    console.log("usage: ablation.ts ablate <TF> <SPOT|FUTURES> | loop <sec> | labels <TF> <SPOT|FUTURES> | labels-loop <sec>");
    process.exit(1);
  }
  console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main();
