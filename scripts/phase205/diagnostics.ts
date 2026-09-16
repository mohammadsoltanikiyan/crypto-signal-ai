// Phase 20.5 — EDGE-DEATH DIAGNOSTICS (mandate §4: diagnose WHY the edge dies).
//
//   bun scripts/phase205/diagnostics.ts <TF> [ASSET]                 # full run (small series, e.g. 1D)
//   bun scripts/phase205/diagnostics.ts scan <TF> <ASSET> <SPOT|FUTURES> [maxBars]
//   bun scripts/phase205/diagnostics.ts stats <TF> <ASSET> <SPOT|FUTURES>
//   bun scripts/phase205/diagnostics.ts loop <TF> <maxBars> <budgetSec>   # scan until budget expires
//
// `scan` computes engine candidates WITH decision-time scores over a bounded
// chunk of bar indices and appends them to a resumable checkpoint cache
// (data/scan-cache/). Chunking only restricts WHICH bar indices are scanned —
// each candidate still runs the engine on candles.slice(0, i+1), exactly like
// the official historicalCandidates generator — so results are byte-identical
// to a single unchunked pass. `stats` consumes the cache + archive candles,
// labels, and runs the four diagnostics, appending EXP-205- registry records.
//
// Per scope, diagnostics:
//   A. SCORE BUCKETS   — do candidates with higher |score| realize better
//                        after-cost expectancy? (quartiles + monotonicity)
//   B. COST BREAK-EVEN — expectancy before deterministic costs vs the 0.18%
//                        round trip: GROSS_NEGATIVE (signal problem) vs
//                        GROSS_POSITIVE_BUT_SUBCOST (cost problem).
//   C. CHURN/TURNOVER  — trade frequency, holding time, same-side overlap,
//                        cooldown counterfactuals (k-bar gap: 3/5/10).
//   D. ENTRY TIMING    — MFE/MAE structure: SL-outs whose best excursion
//                        reached ≥ half the TP distance (right-direction-
//                        wrong-exit), and winners' MFE-capture ratio.
//
// Method guards: features are decision-time only (shared engine path); labels
// from the frozen Phase 20 label config; scores captured at decision time from
// the SAME engine run that produced the candidate (no resampling, no future
// info). Deterministic. Registry records are append-only, never edited. No
// edge is claimed from any number printed here.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { readFileSync, existsSync, appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Candle } from "../../src/engine/indicators";
import { runSpotScan } from "../../src/engine/spotEngine";
import { runFuturesScan } from "../../src/engine/futuresEngine";
import { unavailable } from "../../src/engine/derivatives";
import { historicalCandidates, quoteVolume24h, type PipelineOptions } from "../../src/engine/ml/pipeline";
import { buildDataset, type DatasetRow } from "../../src/engine/ml/dataset";
import { labelSignals, type StrategySignal, type TripleBarrierConfig } from "../../src/engine/labeling";

const ROOT = join(import.meta.dir, "..", "..");
const REGISTRY = join(ROOT, ".phase20-data", "registry.jsonl");
const NORM = join(ROOT, "data", "normalized", "okx");
const SCAN_CACHE = join(ROOT, "data", "scan-cache");
mkdirSync(SCAN_CACHE, { recursive: true });

// FROZEN Phase 20 label config (identical to experiments.ts — never retuned).
const LABELING: TripleBarrierConfig = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0005,
  intrabarAssumption: "pessimistic",
};
const BAR_MS: Record<string, number> = { "4H": 14_400_000, "1D": 86_400_000 };
const ROUND_TRIP_COST = 2 * (LABELING.feesPct + LABELING.slippagePct); // 0.0018

const ASSETS = ["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"];

interface ScoredSignal extends StrategySignal {
  score: number;
}

// ---------------------------------------------------------------------------
// Archive loading (normalized read-only; closed-candle policy enforced)
// ---------------------------------------------------------------------------
function loadCandles(marketType: string, symbol: string, tf: string): Candle[] {
  const path = join(NORM, marketType, symbol, tf, "dataset-1.0.0.jsonl");
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  const ms = BAR_MS[tf]!;
  const now = Date.now();
  const out: Candle[] = [];
  for (let i = 1; i < lines.length; i++) {
    const r = JSON.parse(lines[i]!) as Record<string, number>;
    const t = Number(r.timestamp);
    // Closed-candle policy: a bar is usable only once its interval has ended.
    if (!Number.isFinite(t) || t + ms > now) continue;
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

// ---------------------------------------------------------------------------
// Candidate-with-score engine call — exact mirror of historicalCandidates
// (same engine calls, same inputs), extended only to record score.
// ---------------------------------------------------------------------------
function candidateAt(opts: PipelineOptions, candles: Candle[], i: number): ScoredSignal | null {
  const prefix = candles.slice(0, i + 1);
  const last = prefix[prefix.length - 1]!;
  const qv = quoteVolume24h(candles, i, opts.barMs);
  if (opts.marketType === "SPOT") {
    const res = runSpotScan({
      symbol: opts.symbol, exchange: opts.exchange, timeframe: opts.timeframe,
      candles: prefix, price: last.close, quoteVolume24h: qv, weights: {},
    });
    return res.side === "LONG" ? { index: i, side: "LONG", score: res.score } : null;
  }
  const res = runFuturesScan({
    symbol: opts.symbol, exchange: opts.exchange, timeframe: opts.timeframe,
    candles: prefix, price: last.close, quoteVolume24h: qv,
    spotPrice: unavailable("historical spot series not wired for training"),
    derivatives: {
      fundingRatePct: unavailable("historical funding not wired for training"),
      fundingHistory: unavailable("historical funding not wired for training"),
      oiChangePct: unavailable("historical OI not wired for training"),
      takerImbalance: unavailable("historical taker flow not wired for training"),
    },
    weights: {},
  });
  return res.side === "LONG" || res.side === "SHORT"
    ? { index: i, side: res.side, score: res.score }
    : null;
}

function scanCachePath(tf: string, asset: string, marketType: string): string {
  return join(SCAN_CACHE, `${tf}_${asset}_${marketType}.jsonl`);
}

/** Scan bar range [from, from+maxBars) and append findings. Resumable. */
function scanChunk(tf: string, asset: string, marketType: "SPOT" | "FUTURES", maxBars: number): void {
  const candles = loadCandles(marketType, asset, tf);
  if (candles.length < 100) {
    console.log(`[scan] ${tf}_${asset}_${marketType}: INSUFFICIENT_DATA (${candles.length} candles)`);
    return;
  }
  const opts: PipelineOptions = {
    marketType, exchange: "okx", symbol: `${asset}/USDT`, timeframe: tf, barMs: BAR_MS[tf]!,
  };
  const cacheFile = scanCachePath(tf, asset, marketType);
  // Resume: the highest bar known to be scanned = max(candidate index seen,
  // progress-marker ceiling). Progress rows exist precisely so candidate-free
  // chunks still advance the frontier (a chunk with no candidates must not be
  // re-scanned forever).
  let lastScanned = -1;
  let have = 0;
  if (existsSync(cacheFile)) {
    for (const l of readFileSync(cacheFile, "utf8").split("\n")) {
      if (!l.trim()) continue;
      const r = JSON.parse(l) as { progress?: boolean; index?: number; scannedTo?: number };
      have++;
      if (typeof r.index === "number" && r.index > lastScanned) lastScanned = r.index;
      if (r.progress && typeof r.scannedTo === "number" && r.scannedTo > lastScanned) {
        lastScanned = r.scannedTo;
      }
    }
  }
  const WARMUP = 60;
  const from = Math.max(lastScanned + 1, WARMUP);
  // Official generator domain is i < candles.length - 1 (the last bar is never
  // a decision bar for it). Match exactly so the scored cache can never hold a
  // candidate the official generator could not emit (mirror parity, §stats).
  const to = Math.min(candles.length - 2, from + maxBars); // inclusive upper bound on i
  if (from > to) {
    console.log(`[scan] ${tf}_${asset}_${marketType}: nothing to do (scanned to ${lastScanned} of ${candles.length - 1})`);
    return;
  }
  const found: ScoredSignal[] = [];
  for (let i = from; i <= to; i++) {
    const c = candidateAt(opts, candles, i);
    if (c) found.push(c);
  }
  if (found.length > 0) {
    appendFileSync(cacheFile, found.map((f) => JSON.stringify(f)).join("\n") + "\n");
  }
  // Progress marker: record the scanned ceiling even when no candidate fired
  // (empty progress rows keep resume exact; dedupe happens at stats time).
  appendFileSync(cacheFile, JSON.stringify({ progress: true, scannedTo: to }) + "\n");
  console.log(`[scan] ${tf}_${asset}_${marketType}: bars ${from}..${to} done (+${found.length} candidates, cache=${have + 1})`);
}

function loadScored(tf: string, asset: string, marketType: string, candles: Candle[]): ScoredSignal[] {
  const cacheFile = scanCachePath(tf, asset, marketType);
  if (!existsSync(cacheFile)) return [];
  // Official generator domain: i < candles.length - 1. Earlier sessions used an
  // inclusive tail bound, so a cache may hold one out-of-domain tail candidate;
  // raw cache files stay append-only — the purge happens here (derived view).
  const maxIndex = candles.length - 2;
  const byIndex = new Map<number, ScoredSignal>();
  for (const l of readFileSync(cacheFile, "utf8").split("\n")) {
    if (!l.trim()) continue;
    const r = JSON.parse(l) as { progress?: boolean; index?: number };
    if (r.progress || typeof r.index !== "number") continue;
    if (r.index > maxIndex) continue;
    // keep-first dedupe: identical engine output for a given bar index
    if (!byIndex.has(r.index)) byIndex.set(r.index, r as unknown as ScoredSignal);
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** Cache is complete when a progress row reaches the last scannable bar. */
function scanComplete(tf: string, asset: string, marketType: string, candles: Candle[]): boolean {
  const cacheFile = scanCachePath(tf, asset, marketType);
  if (!existsSync(cacheFile)) return false;
  let scannedTo = -1;
  for (const l of readFileSync(cacheFile, "utf8").split("\n")) {
    if (!l.trim()) continue;
    const r = JSON.parse(l) as { progress?: boolean; scannedTo?: number };
    if (r.progress && typeof r.scannedTo === "number" && r.scannedTo > scannedTo) scannedTo = r.scannedTo;
  }
  return scannedTo >= candles.length - 2;
}

// ---------------------------------------------------------------------------
// Statistics helpers
// ---------------------------------------------------------------------------
function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

function pfOf(rets: number[]): number | null {
  let gp = 0, gl = 0;
  for (const r of rets) {
    if (r > 0) gp += r;
    else if (r < 0) gl += -r;
  }
  return gl > 0 ? gp / gl : gp > 0 ? Infinity : null;
}

function r6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------
function scoreBuckets(rows: DatasetRow[], scores: Map<number, number>) {
  const scored = rows
    .map((r) => ({ r, a: Math.abs(scores.get(r.signalIndex) ?? NaN) }))
    .filter((e) => Number.isFinite(e.a))
    .sort((x, y) => x.a - y.a);
  if (scored.length < 8) return { error: "INSUFFICIENT_SCORED_ROWS" };
  const q = Math.floor(scored.length / 4);
  const buckets = [0, 1, 2, 3].map((k) => {
    const slice = scored.slice(k * q, k === 3 ? scored.length : (k + 1) * q);
    const rets = slice.map((e) => e.r.netReturnPct);
    const abs = slice.map((e) => e.a);
    return {
      quartile: `Q${k + 1}`,
      absScoreRange: [Math.min(...abs), Math.max(...abs)].map(r6),
      n: rets.length,
      winRate: rets.filter((x) => x > 0).length / rets.length,
      meanNetPct: r6(mean(rets)),
      profitFactor: pfOf(rets),
    };
  });
  const monotone = buckets[3]!.meanNetPct > buckets[0]!.meanNetPct;
  const strictlyMonotone =
    buckets.every((b, i) => i === 0 || b.meanNetPct >= buckets[i - 1]!.meanNetPct) ||
    buckets.every((b, i) => i === 0 || b.meanNetPct <= buckets[i - 1]!.meanNetPct);
  return { buckets, q4BeatsQ1: monotone, strictlyMonotone };
}

function costBreakEven(rows: DatasetRow[]) {
  if (rows.length === 0) return { error: "NO_ROWS" };
  const net = rows.map((r) => r.netReturnPct);
  const meanNet = mean(net);
  const beforeCosts = meanNet + ROUND_TRIP_COST; // fees+slippage removed (labels are fee-only; slippage sits in gross)
  const verdict = beforeCosts <= 0
    ? "GROSS_NEGATIVE (signal has no pre-cost edge here)"
    : beforeCosts <= ROUND_TRIP_COST
      ? "GROSS_POSITIVE_BUT_SUBCOST (edge exists but smaller than the round trip)"
      : "GROSS_ABOVE_COST (pre-cost expectancy exceeds the round trip — turnover/selection is the binding issue)";
  return {
    n: rows.length,
    meanNetPct: r6(meanNet),
    roundTripCostPct: r6(ROUND_TRIP_COST),
    meanNetBeforeDeterministicCostsPct: r6(beforeCosts),
    verdict,
  };
}

function churn(rows: DatasetRow[], candles: Candle[]) {
  if (rows.length === 0) return { error: "NO_ROWS" };
  const spanYears = (candles[candles.length - 1]!.time - candles[0]!.time) / (365.25 * 86_400_000);
  const held = rows.map((r) => r.exitIndex - r.signalIndex);
  const bySide = new Map<string, number[]>();
  let overlaps = 0;
  for (const r of rows) {
    const prev = bySide.get(r.side) ?? [];
    if (prev.length > 0 && r.signalIndex <= prev[prev.length - 1]!) overlaps++;
    prev.push(r.exitIndex);
    bySide.set(r.side, prev);
  }
  const cooldown: Record<string, { n: number; meanNetPct: number; profitFactor: number | null }> = {};
  for (const k of [3, 5, 10]) {
    let lastIdx = -Infinity;
    const kept: number[] = [];
    for (const r of rows) {
      if (r.signalIndex - lastIdx >= k) {
        kept.push(r.netReturnPct);
        lastIdx = r.signalIndex;
      }
    }
    cooldown[`gap_${k}`] = {
      n: kept.length,
      meanNetPct: r6(mean(kept)),
      profitFactor: pfOf(kept),
    };
  }
  return {
    n: rows.length,
    tradesPerYear: r6(rows.length / Math.max(spanYears, 1e-9)),
    meanBarsHeld: r6(mean(held)),
    sameSideOverlapPct: r6((overlaps / rows.length) * 100),
    cooldownCounterfactuals: cooldown,
    note: "cooldown counterfactuals are label-space selection filters, not portfolio sims",
  };
}

function entryTiming(rows: DatasetRow[], labels: Map<number, { mfePct: number; maePct: number; outcome: string }>) {
  const joined = rows
    .map((r) => ({ r, l: labels.get(r.signalIndex) }))
    .filter((e) => e.l != null) as { r: DatasetRow; l: { mfePct: number; maePct: number; outcome: string } }[];
  if (joined.length === 0) return { error: "NO_LABELED_ROWS" };
  const mfes = joined.map((e) => e.l.mfePct);
  const maes = joined.map((e) => e.l.maePct);
  const winners = joined.filter((e) => e.r.outcome === "TP");
  const stopOuts = joined.filter((e) => e.r.outcome === "SL");
  const halfTp = LABELING.tpPct / 2;
  const rightDirWrongExit = stopOuts.filter((e) => e.l.mfePct >= halfTp).length;
  const capture = winners.map((e) => e.r.netReturnPct / e.l.mfePct).filter((x) => Number.isFinite(x) && x >= 0);
  return {
    n: joined.length,
    meanMfePct: r6(mean(mfes)),
    meanMaePct: r6(mean(maes)),
    tpCount: winners.length,
    slCount: stopOuts.length,
    stopOutsWithMfeAtLeastHalfTp: rightDirWrongExit,
    stopOutsWithMfeAtLeastHalfTpPct: stopOuts.length ? r6((rightDirWrongExit / stopOuts.length) * 100) : null,
    mfeCaptureRatioWinners: capture.length ? r6(mean(capture)) : null,
    interpretation:
      "high stopOutsWithMfe≥½TP ⇒ entries timed OK but stops/levels wrong; low MFE capture ⇒ winners give back most of their best excursion (exit placement)",
  };
}

// ---------------------------------------------------------------------------
// Registry (append-only, same file as Phase 20 — EXP-205- ids)
// ---------------------------------------------------------------------------
function record(exp: Record<string, unknown>): void {
  appendFileSync(
    REGISTRY,
    JSON.stringify({ experiment_id: `EXP-205-${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, ...exp }) + "\n",
  );
}

// ---------------------------------------------------------------------------
// stats driver: cache + archive → labels → diagnostics → registry
// ---------------------------------------------------------------------------
function runStats(tf: string, asset: string, marketType: "SPOT" | "FUTURES", verifyMirror: boolean): void {
  const key = `${asset}USDT_${tf}_${marketType}`;
  const candles = loadCandles(marketType, asset, tf);
  if (candles.length < 500) {
    console.log(`[stats] ${key}: SKIPPED (${candles.length} candles)`);
    return;
  }
  if (!scanComplete(tf, asset, marketType, candles)) {
    console.log(`[stats] ${key}: SKIPPED — scan cache incomplete (run scan chunks first)`);
    return;
  }
  const signals = loadScored(tf, asset, marketType, candles);
  if (signals.length < 50) {
    record({
      suite: "phase205-diagnostics", dataset: key, timestamp: new Date().toISOString(),
      hypothesis: "Diagnose why the Phase 20 edge dies",
      versions: { labeling: "labeling-1.1.0", phase: "20.5" }, labeling: LABELING, oosRows: signals.length,
      diagnostic: { error: `INSUFFICIENT_CANDIDATES: ${signals.length}` },
      result: "INCONCLUSIVE", decision: "Not enough engine candidates in this scope",
    });
    console.log(`[stats] ${key}: SKIPPED (${signals.length} candidates)`);
    return;
  }
  const scores = new Map<number, number>();
  for (const s of signals) scores.set(s.index, s.score);

  // Parity pin vs the official generator: candidate INDICES must match exactly
  // (the scored mirror extends, never replaces, the engine decisions).
  if (verifyMirror) {
    const opts: PipelineOptions = {
      marketType, exchange: "okx", symbol: `${asset}/USDT`, timeframe: tf, barMs: BAR_MS[tf]!,
    };
    const official = historicalCandidates(opts, candles).map((s) => s.index);
    const mirror = signals.map((s) => s.index);
    if (official.length !== mirror.length || official.some((v, i) => v !== mirror[i])) {
      throw new Error(`MIRROR_MISMATCH ${key}: official=${official.length} scored=${mirror.length}`);
    }
    console.log(`[stats] ${key}: mirror verified (${mirror.length} candidates)`);
  }

  const ds = buildDataset(candles, signals, LABELING);
  const labeled = labelSignals(candles, signals, LABELING);
  const labelMap = new Map<number, { mfePct: number; maePct: number; outcome: string }>();
  for (const l of labeled) {
    labelMap.set(l.signalIndex, { mfePct: l.mfePct, maePct: l.maePct, outcome: l.outcome });
  }

  const buckets = scoreBuckets(ds.rows, scores);
  const costs = costBreakEven(ds.rows);
  const churnStats = churn(ds.rows, candles);
  const timing = entryTiming(ds.rows, labelMap);

  const diagnostic = {
    candidates: signals.length,
    builtRows: ds.rows.length,
    scoreBuckets: buckets,
    costBreakEven: costs,
    churn: churnStats,
    entryTiming: timing,
  };
  record({
    suite: "phase205-diagnostics", dataset: key, scope: { symbol: `${asset}/USDT`, timeframe: tf, marketType },
    timestamp: new Date().toISOString(),
    hypothesis: "Diagnose why the Phase 20 edge dies: does |score| rank outcomes, is expectancy negative pre-cost, does churn/entry-timing explain the shortfall",
    versions: { dataset: "dataset-1.0.0", features: "features-3.0.0", labeling: "labeling-1.1.0", phase: "20.5" },
    labeling: LABELING, oosRows: ds.rows.length,
    diagnostic,
    economic: {
      trades: ds.rows.length,
      meanNetReturnPct: (costs as { meanNetPct?: number }).meanNetPct ?? null,
      costModel: "fees 4bps×2 + slippage 5bps×2 (inside label net accounting, labeling-1.1.0)",
    },
    result: "INCONCLUSIVE",
    decision: "Diagnostic measurement — no promotion, no edge claim (Phase 20.5 §4)",
  });
  const c = costs as { meanNetPct?: number; meanNetBeforeDeterministicCostsPct?: number; verdict?: string };
  console.log(
    `[stats] ${key}: rows=${ds.rows.length} cand=${signals.length} ` +
    `meanNet=${((c.meanNetPct ?? 0) * 100).toFixed(3)}% beforeCosts=${((c.meanNetBeforeDeterministicCostsPct ?? 0) * 100).toFixed(3)}% ` +
    `Q4>Q1=${(buckets as { q4BeatsQ1?: boolean }).q4BeatsQ1 ?? "?"} | ${c.verdict ?? ""}`,
  );
}

// ---------------------------------------------------------------------------
// Full inline run (1D-class series that fit the command cap): scan (cached,
// usually a no-op) then stats, per scope.
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  const first = (argv[0] ?? "1D").toUpperCase();

  if (first === "SCAN") {
    const [, tf, asset, mt, maxBars] = argv as [string, string, string, string, string];
    if (!tf || !asset || !mt) throw new Error("usage: scan <1D|4H> <ASSET> <SPOT|FUTURES> [maxBars]");
    scanChunk(tf.toUpperCase(), asset.toUpperCase(), mt.toUpperCase() as "SPOT" | "FUTURES", Number(maxBars ?? 800));
    return;
  }
  if (first === "STATS") {
    const [, tf, asset, mt] = argv as [string, string, string, string];
    if (!tf || !asset || !mt) throw new Error("usage: stats <1D|4H> <ASSET> <SPOT|FUTURES>");
    runStats(tf.toUpperCase(), asset.toUpperCase(), mt.toUpperCase() as "SPOT" | "FUTURES", true);
    return;
  }

  if (first === "LOOP") {
    const [, tf, maxBarsArg, budgetArg] = argv as [string, string, string, string];
    if (!tf || !maxBarsArg || !budgetArg) throw new Error("usage: loop <1D|4H> <maxBars> <budgetSec>");
    const deadline = Date.now() + Number(budgetArg) * 1000;
    let chunks = 0;
    outer: while (Date.now() < deadline) {
      for (const asset of ASSETS) {
        for (const mt of ["SPOT", "FUTURES"] as const) {
          if (Date.now() >= deadline) break outer;
          const candles = loadCandles(mt, asset, tf);
          if (candles.length < 500 || scanComplete(tf, asset, mt, candles)) continue;
          scanChunk(tf, asset, mt, Number(maxBarsArg));
          chunks++;
        }
      }
      // If a full pass finds nothing incomplete, stop.
      const anyIncomplete = ASSETS.some(
        (a) => ["SPOT", "FUTURES"].some((mt) => {
          const cs = loadCandles(mt, a, tf);
          return cs.length >= 500 && !scanComplete(tf, a, mt, cs);
        }),
      );
      if (!anyIncomplete) break;
    }
    console.log(`[loop] ${tf}: ${chunks} chunks scanned this session`);
    return;
  }

  const tf = first;
  if (!BAR_MS[tf]) throw new Error(`unsupported timeframe ${tf}`);
  const assetFilter = (argv[1] ?? "").toUpperCase();
  const assets = assetFilter ? ASSETS.filter((a) => a === assetFilter) : ASSETS;
  let firstScope = true;
  for (const asset of assets) {
    for (const mt of ["SPOT", "FUTURES"] as const) {
      scanChunk(tf, asset, mt, Number.MAX_SAFE_INTEGER);
      runStats(tf, asset, mt, firstScope);
      firstScope = false;
    }
  }
  console.log("[diag] complete — records appended to .phase20-data/registry.jsonl");
}

main().catch((e) => {
  console.error(`[diag] FAILED: ${e?.stack ?? e}`);
  process.exit(1);
});
