// Phase 22 — Mission A: strategy-level direction evaluation (§A2–A17).
//
//   bun scripts/phase22/strategy.ts freeze                       # A1 registry freeze
//   bun scripts/phase22/strategy.ts scope <TF> <SPOT|FUTURES>    # one scope set (resumable)
//   bun scripts/phase22/strategy.ts all                          # all 36 scopes (resumable)
//   bun scripts/phase22/strategy.ts summary                      # aggregate from registry
//
// DESIGN (pre-registered before any OOS evaluation — mandate Rule 10):
//   • Leakage fix (v2): every fold's strategy runs with thresholds derived ONLY
//     from that fold's TRAIN-side score distribution (FoldResult21.trainQuantiles,
//     computed inside the harness — the OOS score distribution is never consulted).
//     The v1 pass that used OOS-derived thresholds was VOIDed (132 records).
//   • Per-fold simulation: each fold simulates its OOS segment separately (§A11
//     fold table), then trades are pooled for scope-level metrics.
//   • Models (A2): logreg + gbm on frozen direction labels A/B/E.
//   • Side-symmetric model (A6): P(up) trained on LONG rows; SHORT is a decision
//     (FUTURES: short when pUp ≤ train-q(1−qShort)). SPOT never shorts.
//   • Entries (A4): NEXT_OPEN primary; CONFIRM(1) pre-registered. Exits (A7):
//     FIXED_HORIZON(H), OPPOSITE_SIGNAL(24), TRAILING_VOL(2.5×ATR,24),
//     CONFIDENCE_FLIP(0.6,24). Sizing (A8): FIXED, VOL_TARGET(2%), RISK(1%/2×ATR),
//     CONF_SCALED(0.5→1). Costs (A9): 0.04%+0.05% one-way each side.
//   • PRIMARY = dir-A · logreg · NEXT_OPEN · FIXED_HORIZON · FIXED · qLong 0.60
//     (train-q) · SPOT LONG-only · FUTURES qShort 0.40 (train-q).
//   • Threshold sweep (A5) evaluates the TRAIN-quantile grid on OOS — reporting
//     only; promotion uses PRIMARY as registered.
//
// Registry suites: EXP-22-FR (freeze) · EXP-22-A (cells) · EXP-22-A-VOID (v1 taint).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import {
  ASSETS, getScopeData, register, registryRecords,
  type ScopeSpec,
} from "../phase21/lib";
import { makeGbmFactory, makeLogregFactory } from "../phase21/models";
import {
  FROZEN_DIRECTION_LABELS, buildDirectionRows, runWalkForward21, DIRECTION_WF_CONFIG,
  simulateStrategy, strategyMetrics, BASE_COSTS,
  type StrategyConfig, type DirectionLabelId, type StrategyMetrics,
} from "../../src/engine/research/phase22";

type Timeframe = "1D" | "4H";
type Market = "SPOT" | "FUTURES";
const RT_PCT = 0.18;

const fmt = (x: number | null, d = 3) => (x === null ? "—" : x.toFixed(d));

function scopesFor(tf: Timeframe, market: Market): ScopeSpec[] {
  return ASSETS.map((symbol) => ({ tf, symbol, marketType: market }));
}
function allScopes(): ScopeSpec[] {
  const out: ScopeSpec[] = [];
  for (const tf of ["1D", "4H"] as Timeframe[])
    for (const mk of ["SPOT", "FUTURES"] as Market[])
      for (const s of ASSETS) out.push({ tf, symbol: s, marketType: mk });
  return out;
}
const scopeOf = (s: ScopeSpec) => `${s.tf}_${s.symbol}_${s.marketType}`;
const horizonOf = (tf: Timeframe) => (tf === "4H" ? 12 : 5);

// ---------------------------------------------------------------------------
// Direction model over a scope: WF-trained per fold, OOS scores per bar
// ---------------------------------------------------------------------------

interface DirectionCell {
  candles: ReturnType<typeof getScopeData>["candles"];
  atrPct: number[];
  pooledAuc: number | null;
  oosPosRate: number;
  folds: {
    fold: number;
    testRows: number;
    testAuc: number | null;
    trainQuantiles: Record<string, number>;
    bars: number[];          // decision-bar indices in this fold's OOS
    pUpByBar: Map<number, number>;
    yByBar: Map<number, 0 | 1>;
  }[];
  oosRows: number;
}

function runDirectionCell(spec: ScopeSpec, labelId: DirectionLabelId, model: "logreg" | "gbm"): DirectionCell {
  const { candles } = getScopeData(spec, "CANDIDATES");
  const { rows, atrPct } = buildDirectionRows(candles, labelId, RT_PCT / 100, {
    scope: scopeOf(spec), tf: spec.tf, symbol: spec.symbol, marketType: spec.marketType,
  });
  const factory = model === "logreg" ? makeLogregFactory() : makeGbmFactory({ nRounds: 60, maxLeaves: 12, minLeaf: 30, minChildWeight: 10, learningRate: 0.1, gamma: 0.5, lambda: 1 });
  const res = runWalkForward21(rows as never, DIRECTION_WF_CONFIG, factory);
  const folds = res.folds.map((f) => {
    const bars = res.oof.filter((o) => o.fold === f.fold).map((o) => o.i);
    const pUpByBar = new Map<number, number>();
    const yByBar = new Map<number, 0 | 1>();
    for (const o of res.oof) {
      if (o.fold !== f.fold) continue;
      pUpByBar.set(o.i, o.score);
      yByBar.set(o.i, o.y as 0 | 1);
    }
    return {
      fold: f.fold, testRows: f.testRows, testAuc: f.testAuc,
      trainQuantiles: f.trainQuantiles ?? {}, bars, pUpByBar, yByBar,
    };
  });
  const ys = res.oof.map((o) => o.y as number);
  const pooledAuc = res.pooledAuc;
  return {
    candles, atrPct, pooledAuc, oosRows: res.oof.length,
    oosPosRate: ys.length ? ys.filter((v) => v === 1).length / ys.length : 0, folds,
  };
}

// ---------------------------------------------------------------------------
// Variant definitions (all pre-registered)
// ---------------------------------------------------------------------------

interface VariantSpec {
  key: string;
  kind: "primary" | "entry" | "exit" | "sizing" | "label" | "side";
  build: (tf: Timeframe) => Omit<StrategyConfig, "minPUp" | "maxPUp" | "costs">;
  qLong: number;
  qShort: number;
}

export const VARIANTS: VariantSpec[] = [
  { key: "PRIMARY", kind: "primary", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "E1-confirm", kind: "entry", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "CONFIRM", confirmBars: 1 }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "E2-opposite-exit", kind: "exit", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "OPPOSITE_SIGNAL", maxBars: 24 }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "E3-trailing", kind: "exit", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "TRAILING_VOL", mult: 2.5, maxBars: 24 }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "E4-conf-flip", kind: "exit", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "CONFIDENCE_FLIP", thresh: 0.6, maxBars: 24 }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "X1-vol-sizing", kind: "sizing", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "VOLATILITY_TARGET", targetVolPct: 0.02, maxFraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "X2-risk-sizing", kind: "sizing", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "RISK_PER_TRADE", riskPct: 0.01, stopAtrMult: 2, maxFraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "X3-conf-sizing", kind: "sizing", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-A-forward-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "CONFIDENCE_SCALED", baseFraction: 0.5, maxFraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "Y1-label-B", kind: "label", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-B-sigma-N", entry: { kind: "NEXT_OPEN" }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
  { key: "Y2-label-E", kind: "label", qLong: 0.6, qShort: 0.4,
    build: (tf) => ({ labelId: "dir-E-sign", entry: { kind: "NEXT_OPEN" }, exit: { kind: "FIXED_HORIZON", bars: horizonOf(tf) }, sizing: { kind: "FIXED", fraction: 1 }, allowShort: false, cooldownBars: 0 }) },
];

export const THRESHOLD_GRID = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75] as const;

const tq = (qs: Record<string, number>, p: number): number => qs[String(p)] ?? 0.5;

/** Per-fold simulation with TRAIN-side thresholds; pooled trades per variant. */
function evaluateVariant(
  cell: DirectionCell,
  v: VariantSpec,
  tf: Timeframe,
  market: Market,
): { pooled: StrategyMetrics; folds: { fold: number; trades: number; avgNet: number }[]; shorts: number } {
  const base = v.build(tf);
  const labelId = base.labelId;
  const trades: ReturnType<typeof simulateStrategy>["trades"] = [];
  const foldRows: { fold: number; trades: number; avgNet: number }[] = [];
  let shorts = 0;
  for (const f of cell.folds) {
    const scores: (number | null)[] = Array<number | null>(cell.candles.length).fill(null);
    for (const [i, p] of f.pUpByBar) scores[i] = p;
    const cfg: StrategyConfig = {
      ...base,
      labelId,
      minPUp: tq(f.trainQuantiles, v.qLong),
      maxPUp: tq(f.trainQuantiles, v.qShort),
      allowShort: market === "FUTURES",
      costs: BASE_COSTS,
    };
    const res = simulateStrategy(cell.candles, scores, cell.atrPct, cfg);
    shorts += res.trades.filter((t) => t.side === "SHORT").length;
    trades.push(...res.trades);
    const avg = res.trades.length ? res.trades.reduce((a, t) => a + t.netPct, 0) / res.trades.length : 0;
    foldRows.push({ fold: f.fold, trades: res.trades.length, avgNet: avg });
  }
  const pooledRes: ReturnType<typeof simulateStrategy> = { trades, exposureBars: trades.reduce((a, t) => a + (t.exitIndex - t.entryIndex + 1), 0), barsConsidered: cell.candles.length };
  return { pooled: strategyMetrics(pooledRes, cell.candles.length), folds: foldRows, shorts };
}

// ---------------------------------------------------------------------------
// Scope evaluation
// ---------------------------------------------------------------------------

interface SuiteResult {
  scope: string;
  labelId: DirectionLabelId;
  model: string;
  pooledAuc: number | null;
  oosRows: number;
  oosPosRate: number;
  primary: StrategyMetrics;
  variants: { key: string; kind: string; m: StrategyMetrics; shorts: number }[];
  sweep: { q: number; trades: number; avgNet: number; totalNet: number }[];
  foldTable: { fold: number; trades: number; avgNet: number }[];
  foldTestAucs: (number | null)[];
}

function evaluateScope(spec: ScopeSpec, labelId: DirectionLabelId, model: "logreg" | "gbm"): SuiteResult | null {
  const cell = runDirectionCell(spec, labelId, model);
  if (cell.oosRows < 60) return null;
  const primarySpec = VARIANTS[0]!;
  const primary = evaluateVariant(cell, primarySpec, spec.tf, spec.marketType);
  const variants: SuiteResult["variants"] = [];
  for (const v of VARIANTS) {
    const eff = v.key === primarySpec.key ? { pooled: primary.pooled, shorts: primary.shorts } : evaluateVariant(cell, v, spec.tf, spec.marketType);
    variants.push({ key: v.key, kind: v.kind, m: eff.pooled, shorts: eff.shorts });
  }
  // Threshold sweep (reporting only): train-quantile thresholds at each grid point
  const sweep: SuiteResult["sweep"] = [];
  const primaryVariant = VARIANTS[0]!;
  for (const q of THRESHOLD_GRID) {
    const eff = evaluateVariant(cell, { ...primaryVariant, qLong: q, qShort: 1 - q }, spec.tf, spec.marketType);
    sweep.push({ q, trades: eff.pooled.trades, avgNet: eff.pooled.avgNetPct, totalNet: eff.pooled.netPctTotal });
  }
  return {
    scope: scopeOf(spec), labelId, model,
    pooledAuc: cell.pooledAuc, oosRows: cell.oosRows, oosPosRate: cell.oosPosRate,
    primary: primary.pooled, variants, sweep,
    foldTable: primary.folds, foldTestAucs: cell.folds.map((f) => f.testAuc),
  };
}

function registerSuite(res: SuiteResult): void {
  register({
    step: "MISSION-A-strategy",
    suite: "EXP-22-A",
    hypothesis: `Direction strategy (PRIMARY ${res.labelId}/${res.model}) is net-positive per trade on OOS with TRAIN-only thresholds`,
    config: {
      key: `${res.scope}|${res.labelId}|${res.model}`,
      scope: res.scope, label_id: res.labelId, model: res.model,
      dataset_version: "dataset-v1.1.0",
      thresholds: "TRAIN-fold quantiles qLong=0.60 qShort=0.40 (never OOS-derived)",
      costs: "fees 0.04% + slippage 0.05% one-way each side; FUTURES funding 0 (no per-bar rate available)",
      design_version: "strategy-design-v2 (train-quantile thresholds)",
    },
    result: {
      oosRows: res.oosRows, oosPosRate: res.oosPosRate, pooledAuc: res.pooledAuc,
      primary: res.primary,
      variants: res.variants.map((v) => ({ key: v.key, kind: v.kind, trades: v.m.trades, avgNetPct: v.m.avgNetPct, netTotalPct: v.m.netPctTotal, maxDdPct: v.m.maxDrawdownPct, pf: v.m.profitFactor, shorts: v.shorts })),
      sweep: res.sweep,
      foldTable: res.foldTable, foldTestAucs: res.foldTestAucs,
    },
    classification: res.primary.avgNetPct > 0 ? "PRIMARY_NET_POSITIVE" : "PRIMARY_NET_NEGATIVE",
  });
}

function registeredKeys(suite: string): Set<string> {
  return new Set(registryRecords(suite).map((r) => String(r.config.key)));
}

function freeze(): void {
  const done = registeredKeys("EXP-22-FR");
  for (const l of FROZEN_DIRECTION_LABELS) {
    if (done.has(l.label_id)) continue;
    register({
      step: "A1-freeze",
      suite: "EXP-22-FR",
      hypothesis: "Freeze Phase 21 direction-label definitions (unchanged, referenced by id)",
      config: { key: l.label_id, label_id: l.label_id, parent: l.parent_experiment, definition: l.definition, threshold: l.thresholdRule, horizons: { "1D": l.horizonBars("1D"), "4H": l.horizonBars("4H") }, embargo: { "1D": l.embargoBars("1D"), "4H": l.embargoBars("4H") } },
      result: { frozen: true, note: "New variants must be NEW ids; originals immutable (§A1)" },
      classification: "FROZEN",
    });
    console.log(`[frozen] ${l.label_id}`);
  }
}

function runScopes(specs: ScopeSpec[], deadline: number): void {
  const done = registeredKeys("EXP-22-A");
  const cells: { spec: ScopeSpec; labelId: DirectionLabelId; model: "logreg" | "gbm" }[] = [];
  for (const spec of specs)
    for (const labelId of ["dir-A-forward-N", "dir-B-sigma-N", "dir-E-sign"] as const)
      for (const model of ["logreg", "gbm"] as const)
        cells.push({ spec, labelId, model });
  let ran = 0;
  for (const c of cells) {
    const key = `${scopeOf(c.spec)}|${c.labelId}|${c.model}`;
    if (done.has(key)) continue;
    if (Date.now() > deadline) break;
    const res = evaluateScope(c.spec, c.labelId, c.model);
    if (!res) { console.log(`  [skip] ${key} — insufficient OOS rows`); continue; }
    registerSuite(res);
    ran++;
    const p = res.primary;
    console.log(`  ${res.scope} ${res.labelId}/${res.model} auc=${fmt(res.pooledAuc, 4)} primary: n=${p.trades} avg=${fmt(p.avgNetPct)}% tot=${fmt(p.netPctTotal, 2)}% dd=${fmt(p.maxDrawdownPct, 2)}% pf=${fmt(p.profitFactor, 2)}`);
  }
  console.log(`strategy cells this run: ${ran}`);
}

function summary(): void {
  const recs = registryRecords("EXP-22-A");
  if (recs.length === 0) { console.log("no EXP-22-A records"); return; }
  const agg = (keyFn: (r: { config: Record<string, unknown>; result: Record<string, unknown> }) => string, title: string) => {
    const by = new Map<string, { n: number; pos: number; auc: number[]; avg: number[]; tot: number[] }>();
    for (const r of recs) {
      const res = r.result as { pooledAuc: number | null; primary: { avgNetPct: number; netPctTotal: number } };
      const k = keyFn({ config: r.config as Record<string, unknown>, result: res as unknown as Record<string, unknown> });
      const b = by.get(k) ?? { n: 0, pos: 0, auc: [], avg: [], tot: [] };
      b.n++;
      if (res.primary.avgNetPct > 0) b.pos++;
      if (res.pooledAuc != null) b.auc.push(res.pooledAuc);
      b.avg.push(res.primary.avgNetPct);
      b.tot.push(res.primary.netPctTotal);
      by.set(k, b);
    }
    console.log(`=== ${title} ===`);
    for (const [k, b] of [...by.entries()].sort()) {
      const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : NaN);
      console.log(`${k.padEnd(20)} n=${String(b.n).padStart(2)} pos=${String(b.pos).padStart(2)} auc=${fmt(mean(b.auc), 4)} avgNet=${fmt(mean(b.avg))}% totNet=${fmt(mean(b.tot), 1)}%`);
    }
  };
  agg((r) => String(r.config.model), "PRIMARY per model family");
  agg((r) => String(r.config.label_id), "PRIMARY per label");
  agg((r) => String(r.config.scope).split("_")[0]!, "PRIMARY per timeframe");
  agg((r) => String(r.config.scope).split("_")[2]!, "PRIMARY per market");
}

function main(): void {
  const [cmd, a, b, dlArg] = process.argv.slice(2);
  const t0 = Date.now();
  const deadlineMs = dlArg && Number(dlArg) > 0 ? Number(dlArg) * 1000 : 150_000;
  if (cmd === "freeze") freeze();
  else if (cmd === "scope" && (a === "1D" || a === "4H") && (b === "SPOT" || b === "FUTURES")) runScopes(scopesFor(a, b), t0 + deadlineMs);
  else if (cmd === "all") runScopes(allScopes(), t0 + deadlineMs);
  else if (cmd === "summary") summary();
  else { console.log("usage: strategy.ts freeze | scope <TF> <MKT> [deadlineSec] | all [deadlineSec] | summary"); process.exit(1); }
  console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main();
