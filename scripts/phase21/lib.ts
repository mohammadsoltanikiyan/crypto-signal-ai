// Phase 21 — experiment runner library (CLI layer).
//
// Consumes ONLY:
//   • data/normalized/okx/{SPOT,FUTURES}/{SYM}/{TF}/dataset-1.0.0.jsonl
//     (immutable Phase 20.5 archive — read-only, checksum-verified upstream)
//   • data/scan-cache/{TF}_{SYM}_{MARKET}.jsonl (decision-time engine scores)
//   • the FROZEN Phase 20 label config (identical to phase205/diagnostics.ts)
//
// Produces (append-only, never overwriting):
//   • .phase21-data/datasets/{tf}_{sym}_{market}_{mode}.jsonl  — cached rows
//   • .phase21-data/phase21_registry.jsonl                     — experiments
//
// Determinism: closed-candle policy at load; scan cache entries beyond the
// official decision domain (i < len−1) are dropped exactly like the Phase
// 20.5 tail-domain fix. Nothing here claims edge; it only measures.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { readFileSync, existsSync, appendFileSync, writeFileSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Candle } from "../../src/engine/indicators";
import {
  buildFeatureMatrix,
  buildScopeRows,
  labelBar,
  MATRIX_FEATURE_NAMES,
  oofBaselineStats,
  oofTradeStats,
  PHASE21_VERSION,
  type FeatureMatrix,
  type MarketKind,
  type R21Row,
  type ScopeSpec,
  type Timeframe,
  type TradeStats21,
  type WFResult21,
} from "../../src/engine/research/phase21";
import type { TripleBarrierConfig } from "../../src/engine/labeling";
import {
  brierLocal,
  prAucLocal,
  rocAucLocal,
  runWalkForward21,
  type ModelFactory,
  type WFConfig21,
  type WFResult21,
} from "../../src/engine/research/phase21";

export const ROOT = join(import.meta.dir, "..", "..");
const NORM = join(ROOT, "data", "normalized", "okx");
const SCAN_CACHE = join(ROOT, "data", "scan-cache");
export const DATA_DIR = join(ROOT, ".phase21-data");
export const OOF_DIR = join(DATA_DIR, "oof");
const DATASETS_DIR = join(DATA_DIR, "datasets");
const REGISTRY = join(DATA_DIR, "phase21_registry.jsonl");
mkdirSync(DATASETS_DIR, { recursive: true });

// FROZEN Phase 20 label config — identical to phase205/diagnostics.ts (never retuned).
export const LABELING: TripleBarrierConfig = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0005,
  intrabarAssumption: "pessimistic",
};
export const BAR_MS: Record<Timeframe, number> = { "4H": 14_400_000, "1D": 86_400_000 };
/** Phase 20.5 round-trip cost (2 × (fees + slippage)) — the break-even context. */
export const ROUND_TRIP_COST_PCT = 2 * (LABELING.feesPct + LABELING.slippagePct) * 100; // 0.18%

export const ASSETS = ["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"] as const;

// ---------------------------------------------------------------------------
// Loading (immutable archive, closed-candle policy)
// ---------------------------------------------------------------------------

export function loadCandles(marketType: string, symbol: string, tf: string): Candle[] {
  const path = join(NORM, marketType, symbol, tf, "dataset-1.0.0.jsonl");
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  const ms = BAR_MS[tf as Timeframe]!;
  const now = Date.now();
  const out: Candle[] = [];
  for (let i = 1; i < lines.length; i++) {
    const r = JSON.parse(lines[i]!) as Record<string, number>;
    const t = Number(r.timestamp);
    if (!Number.isFinite(t) || t + ms > now) continue; // closed-candle policy
    out.push({
      time: t,
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
    });
  }
  return out;
}

export interface ScanEntry {
  side: "LONG" | "SHORT";
  score: number;
}

/** Load the engine scan cache; drop out-of-domain tail entries (i < len−1). */
export function loadScanCache(tf: string, symbol: string, marketType: string, candleCount: number): Map<number, ScanEntry> {
  const path = join(SCAN_CACHE, `${tf}_${symbol}_${marketType}.jsonl`);
  const out = new Map<number, ScanEntry>();
  if (!existsSync(path)) return out;
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  for (const line of lines) {
    const r = JSON.parse(line) as { index: number; side: string; score: number };
    if (r.index < candleCount - 1) {
      out.set(r.index, { side: r.side as "LONG" | "SHORT", score: r.score });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cached per-scope datasets (deterministic artifacts, mandate §Y)
// ---------------------------------------------------------------------------

export type DatasetMode = "CANDIDATES" | "EVERY_BAR";

export interface DatasetMeta {
  datasetId: string;
  datasetVersion: string;
  phase21Version: string;
  scope: ScopeSpec;
  mode: DatasetMode;
  rowCount: number;
  firstTime: number;
  lastTime: number;
  builtAt: string;
}

export function datasetPath(spec: ScopeSpec, mode: DatasetMode): string {
  return join(DATASETS_DIR, `${spec.tf}_${spec.symbol}_${spec.marketType}_${mode}.jsonl`);
}

export interface ScopeData {
  candles: Candle[];
  matrix: FeatureMatrix;
  rows: R21Row[];
  meta: DatasetMeta;
}

/**
 * Load (or build-and-cache) the deterministic dataset for one scope.
 * The cache is keyed by scope+mode and validated by row count; a stale or
 * corrupt cache is rebuilt (features are pure, so rebuilds are identical).
 */
export function getScopeData(spec: ScopeSpec, mode: DatasetMode): ScopeData {
  const candles = loadCandles(spec.marketType, spec.symbol, spec.tf);
  if (candles.length < 200) {
    throw new Error(`INSUFFICIENT_DATA: ${spec.tf} ${spec.symbol} ${spec.marketType} has ${candles.length} closed candles (< 200)`);
  }
  const matrix = buildFeatureMatrix(candles);
  const path = datasetPath(spec, mode);

  let rows: R21Row[];
  const freshMeta = (() => {
    if (!existsSync(path)) return null;
    const first = JSON.parse(readFileSync(path, "utf8").split("\n")[0]!) as DatasetMeta & { kind: string };
    return first.kind === "meta" ? first : null;
  })();
  // Stale-cache guard (Phase 22 B7): derived datasets are rebuilt — never appended
  // to, never silently trusted — whenever the underlying candles moved forward.
  const lastCandleTime = candles[candles.length - 1]!.time;
  if (freshMeta && freshMeta.rowCount > 0 && freshMeta.lastTime >= lastCandleTime) {
    const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
    if (freshMeta.rowCount === lines.length - 1) {
      rows = lines.slice(1).map((l) => JSON.parse(l) as R21Row & { x: number[] });
      return { candles, matrix, rows, meta: freshMeta };
    }
  }
  // Build fresh (derived layer: rewrite, not append — raw archive stays immutable)
  if (mode === "CANDIDATES") {
    const scan = loadScanCache(spec.tf, spec.symbol, spec.marketType, candles.length);
    rows = buildScopeRows(candles, matrix, spec, LABELING, "CANDIDATES", { scores: scan as never });
  } else {
    rows = buildScopeRows(candles, matrix, spec, LABELING, "EVERY_BAR");
  }
  const meta: DatasetMeta & { kind: string } = {
    kind: "meta",
    datasetId: `${spec.tf}_${spec.symbol}_${spec.marketType}_${mode}`,
    datasetVersion: "dataset-1.0.0",
    phase21Version: PHASE21_VERSION,
    scope: spec,
    mode,
    rowCount: rows.length,
    firstTime: rows[0]?.t ?? 0,
    lastTime: rows[rows.length - 1]?.t ?? 0,
    builtAt: new Date().toISOString(),
  };
  const payload = JSON.stringify(meta) + "\n" + rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  if (existsSync(path)) writeFileSync(path, payload);
  else appendFileSync(path, payload);
  return { candles, matrix, rows, meta };
}

// ---------------------------------------------------------------------------
// Registry (append-only JSONL, mirrors the Phase 20 registry discipline)
// ---------------------------------------------------------------------------

export interface RegistryRecord {
  experiment_id: string;
  timestamp: string;
  phase21_version: string;
  step: string;
  suite: string;
  hypothesis: string;
  config: Record<string, unknown>;
  result: Record<string, unknown>;
  classification: string;
}

export function nextExperimentId(prefix: string): string {
  let max = 0;
  if (existsSync(REGISTRY)) {
    const lines = readFileSync(REGISTRY, "utf8").split("\n").filter((l) => l.trim());
    for (const line of lines) {
      const r = JSON.parse(line) as { experiment_id?: string };
      const m = r.experiment_id?.match(new RegExp(`^${prefix}-(\\d+)$`));
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return `${prefix}-${max + 1}`;
}

export function register(rec: Omit<RegistryRecord, "experiment_id" | "timestamp" | "phase21_version">): string {
  const experiment_id = nextExperimentId(rec.suite);
  const full: RegistryRecord = {
    experiment_id,
    timestamp: new Date().toISOString(),
    phase21_version: PHASE21_VERSION,
    ...rec,
  };
  appendFileSync(REGISTRY, JSON.stringify(full) + "\n");
  return experiment_id;
}

export function registryRecords(suite?: string): RegistryRecord[] {
  if (!existsSync(REGISTRY)) return [];
  const lines = readFileSync(REGISTRY, "utf8").split("\n").filter((l) => l.trim());
  const out = lines.map((l) => JSON.parse(l) as RegistryRecord);
  return suite ? out.filter((r) => r.suite === suite) : out;
}

// ---------------------------------------------------------------------------
// Shared evaluation helpers
// ---------------------------------------------------------------------------

export interface ScopeBenchmark {
  scope: string;
  symbol: string;
  tf: Timeframe;
  marketType: MarketKind;
  candidates: number;
  avgNetPct: number;
  winRate: number;
  longShare: number;
  avgMfePct: number;
  avgMaePct: number;
}

/** Engine-candidate benchmark per scope (the Phase 20.5 record, restated). */
export function benchmarkEngineScope(spec: ScopeSpec): ScopeBenchmark {
  const { rows } = getScopeData(spec, "CANDIDATES");
  const n = rows.length;
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    scope: `${spec.tf}_${spec.symbol}_${spec.marketType}`,
    symbol: spec.symbol,
    tf: spec.tf,
    marketType: spec.marketType,
    candidates: n,
    avgNetPct: n ? avg(rows.map((r) => r.ret)) * 100 : 0,
    winRate: n ? rows.filter((r) => r.ret > 0).length / n : 0,
    longShare: n ? rows.filter((r) => r.side === "LONG").length / n : 0,
    avgMfePct: n ? avg(rows.map((r) => r.mfePct)) * 100 : 0,
    avgMaePct: n ? avg(rows.map((r) => r.maePct)) * 100 : 0,
  };
}

export interface WfSummary {
  scopeSet: string;
  experimentKind: string;
  rows: number;
  pooledAuc: number | null;
  pooledPrAuc: number | null;
  pooledBrier: number | null;
  trainAuc: number | null;
  folds: number;
  foldsTestAuc: number[];
  /** Threshold policy evaluation on pooled OOF (mandate §O). */
  trade: TradeStats21;
  baseline: { n: number; avgNetPct: number; winRate: number };
}

/** Standard OOF evaluation of a walk-forward result at the harness's default quantile. */
export function summarizeWf(
  res: WFResult21,
  scopeSet: string,
  experimentKind: string,
  roundTripCostPct = ROUND_TRIP_COST_PCT,
): WfSummary {
  const ths = res.folds.map((f) => ({ hi: f.thresholdLong, lo: f.thresholdShort }));
  const trade = oofTradeStats(res.oof, ths, roundTripCostPct, experimentKind);
  return {
    scopeSet,
    experimentKind,
    rows: res.oof.length,
    pooledAuc: res.pooledAuc,
    pooledPrAuc: res.pooledPrAuc,
    pooledBrier: res.pooledBrier,
    trainAuc: res.trainAuc,
    folds: res.folds.length,
    foldsTestAuc: res.folds.map((f) => f.testAuc ?? 0),
    trade,
    baseline: oofBaselineStats(res.oof),
  };
}

/** JSON line for the registry from a WfSummary. */
export function wfRecord(
  step: string,
  hypothesis: string,
  config: Record<string, unknown>,
  s: WfSummary,
  classification: string,
): Omit<RegistryRecord, "experiment_id" | "timestamp" | "phase21_version"> {
  return {
    step,
    suite: "EXP-21",
    hypothesis,
    config,
    result: {
      rows: s.rows,
      pooledAuc: s.pooledAuc,
      pooledPrAuc: s.pooledPrAuc,
      pooledBrier: s.pooledBrier,
      trainAuc: s.trainAuc,
      foldsTestAuc: s.foldsTestAuc.map((v) => Math.round(v * 1000) / 1000),
      trades: s.trade.trades,
      longTrades: s.trade.longTrades,
      shortTrades: s.trade.shortTrades,
      avgNetPct: Math.round(s.trade.avgNetPct * 10000) / 10000,
      medianNetPct: Math.round(s.trade.medianNetPct * 10000) / 10000,
      winRate: Math.round(s.trade.winRate * 1000) / 1000,
      totalPct: Math.round(s.trade.totalPct * 1000) / 1000,
      profitFactor: s.trade.profitFactor,
      baselineAvgNetPct: Math.round(s.baseline.avgNetPct * 10000) / 10000,
      baselineN: s.baseline.n,
      roundTripCostPct: s.trade.roundTripCostPct,
    },
    classification,
  };
}

// ---------------------------------------------------------------------------
// Per-scope walk-forward execution (cache: pooled OOF scores per experiment)
// ---------------------------------------------------------------------------

export interface ScopeWf {
  scope: string;
  spec: ScopeSpec;
  res: WFResult21;
}

/**
 * Run the same WF config over a set of scopes and pool the OOF rows.
 * Each scope walks forward INDEPENDENTLY (chronology never crosses assets);
 * pooling happens only for aggregate metrics — always labeled as pooled.
 */
export function runPerScopeWf(
  scopes: ScopeSpec[],
  cfg: WFConfig21,
  factory: ModelFactory,
  mode: DatasetMode,
  featureNames: string[] = MATRIX_FEATURE_NAMES,
): { perScope: ScopeWf[]; pooled: WFResult21 } {
  const perScope: ScopeWf[] = [];
  const pooledOof: WFResult21["oof"] = [];
  const folds: WFResult21["folds"] = [];
  const purgeSummary: WFResult21["purgeSummary"] = [];
  let foldOffset = 0;
  for (const spec of scopes) {
    const { rows } = getScopeData(spec, mode);
    if (rows.length < 200) continue;
    const res = runWalkForward21(rows, cfg, factory, featureNames);
    perScope.push({ scope: `${spec.tf}_${spec.symbol}_${spec.marketType}`, spec, res });
    for (const o of res.oof) pooledOof.push(o);
    for (const f of res.folds) {
      folds.push({ ...f, fold: f.fold + foldOffset });
    }
    for (const p of res.purgeSummary) purgeSummary.push({ fold: p.fold + foldOffset, purged: p.purged });
    foldOffset += res.folds.length;
  }
  const ys = pooledOof.map((o) => o.y as number);
  const ss = pooledOof.map((o) => o.score);
  const pooled: WFResult21 = {
    walkforwardVersion: pooledOof.length > 0 ? "pooled-per-scope" : "empty",
    config: cfg,
    featureNames,
    folds,
    oof: pooledOof,
    pooledAuc: pooledOof.length > 0 ? rocAucLocal(ys, ss) : null,
    pooledPrAuc: pooledOof.length > 0 ? prAucLocal(ys, ss) : null,
    pooledBrier:
      pooledOof.length > 0 && pooledOof.every((o) => o.score >= 0 && o.score <= 1)
        ? brierLocal(ys, ss)
        : null,
    trainAuc: null,
    purgeSummary,
  };
  return { perScope, pooled };
}

/** Aggregate a numeric field across per-scope engine benchmarks. */
export function aggregateBenchmarks(bs: ScopeBenchmark[]): { scopes: number; totalCandidates: number; positiveScopes: number; avgNetPct: number } {
  const totalCandidates = bs.reduce((a, b) => a + b.candidates, 0);
  const positiveScopes = bs.filter((b) => b.avgNetPct > 0).length;
  const weighted = bs.filter((b) => b.candidates > 0);
  const avgNetPct = weighted.length ? weighted.reduce((a, b) => a + b.avgNetPct * b.candidates, 0) / totalCandidates : 0;
  return { scopes: bs.length, totalCandidates, positiveScopes, avgNetPct };
}

/** Dataset directory sizes (for reproducibility records). */
export function datasetStats(): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  if (existsSync(DATASETS_DIR)) {
    for (const f of readdirSync(DATASETS_DIR)) {
      files++;
      bytes += statSync(join(DATASETS_DIR, f)).size;
    }
  }
  return { files, bytes };
}

export { labelBar };
