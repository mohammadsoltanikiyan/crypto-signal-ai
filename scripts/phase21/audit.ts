// Phase 21 — STEP 1 (signal audit) + STEP 3 (baseline experiment).
//
//   bun scripts/phase21/audit.ts [TF] [ASSET]      # one scope
//   bun scripts/phase21/audit.ts all               # all 36 scopes
//
// Measures (honest, no edge claims):
//   A. Engine candidate benchmark per scope: n, avg net %/trade, win rate,
//      side mix, MFE/MAE — the Phase 20.5 record restated on cached datasets.
//   B. Score conditioning: |engine score| quartiles vs realized net expectancy
//      — does the engine's own score rank outcomes? (mandate §A)
//   C. Baselines through the OFFICIAL backtester (apples-to-apples, mandate
//      §B/S): EMA cross, RSI cross, seeded random, buy&hold — same frozen
//      barriers, fees, slippage, next-bar-open fills.
//   D. Frequency diagnosis: trades/month, HOLD-share (spot selectivity).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import {
  ASSETS,
  aggregateBenchmarks,
  benchmarkEngineScope,
  getScopeData,
  LABELING,
  BAR_MS,
  register,
  ROUND_TRIP_COST_PCT,
  type ScopeSpec,
} from "./lib";
import { runBacktest } from "../../src/engine/backtest";
import { emaCrossSignals, rsiSignals, randomSignals, buyAndHoldSignals } from "../../src/engine/baselines";
import { quantile } from "../../src/engine/research/phase21";

const TFS = ["1D", "4H"] as const;

function fmt(x: number | null, d = 3): string {
  return x === null ? "—" : x.toFixed(d);
}

function scopeKey(s: ScopeSpec): string {
  return `${s.tf}_${s.symbol}_${s.marketType}`;
}

function auditScope(spec: ScopeSpec): void {
  const { candles, rows } = getScopeData(spec, "CANDIDATES");

  const bench = benchmarkEngineScope(spec);
  const months = (candles[candles.length - 1]!.time - candles[0]!.time) / (30 * 24 * 3_600_000);
  const tradesPerMonth = rows.length / months;

  // B. score conditioning — quartiles of |score| vs mean net
  const scored = rows.filter((r) => r.engineScore !== null);
  const buckets: string[] = [];
  if (scored.length > 20) {
    const absScores = scored.map((r) => Math.abs(r.engineScore!) * (r.side === "SHORT" ? -1 : 1));
    const qs = [0, 0.25, 0.5, 0.75, 1].map((q) => quantile(absScores, q));
    for (let b = 0; b < 4; b++) {
      const inBucket = scored.filter((r, k) => {
        const s = absScores[k]!;
        return s >= qs[b]! && (b === 3 ? s <= qs[b + 1]! : s < qs[b + 1]!);
      });
      const mean = inBucket.length ? (inBucket.reduce((a, r) => a + r.ret, 0) / inBucket.length) * 100 : 0;
      buckets.push(`Q${b + 1}:${inBucket.length}tr@${fmt(mean, 3)}%`);
    }
  }

  // C. baselines through the official backtester
  const btCfg = {
    ...LABELING,
    initialCapital: 10_000,
    positionFraction: 1.0,
    leverage: 1,
    barMs: BAR_MS[spec.tf],
    maxConcurrent: 1,
  };
  const runBt = (name: string, signals: ReturnType<typeof emaCrossSignals>): string => {
    const r = runBacktest(candles, signals, btCfg);
    return `${name}:${r.metrics.tradeCount}tr@${fmt(r.metrics.expectancyPct, 3)}%wr${fmt(r.metrics.winRate, 2)}`;
  };
  const emaSigs = emaCrossSignals(candles, 12, 26);
  const rsiSigs = rsiSignals(candles, 14, 30, 70);
  const randSigs = randomSignals(candles, 210000 + spec.symbol.length + (spec.tf === "1D" ? 1 : 2) + (spec.marketType === "SPOT" ? 0 : 3), 0.05);
  const bhSigs = buyAndHoldSignals(candles);

  const line = [
    scopeKey(spec),
    `bars=${candles.length}`,
    `cand=${bench.candidates}`,
    `eng=${fmt(bench.avgNetPct, 3)}%/tr`,
    `wr=${fmt(bench.winRate, 2)}`,
    `tpm=${fmt(tradesPerMonth, 1)}`,
    `long%=${fmt(bench.longShare * 100, 0)}`,
    `mfe=${fmt(bench.avgMfePct, 2)}`,
    `mae=${fmt(bench.avgMaePct, 2)}`,
  ].join("  ");
  console.log(line);
  if (buckets.length) console.log(`   score-buckets: ${buckets.join(" | ")}`);
  console.log(`   baselines: ${runBt("ema", emaSigs)}  ${runBt("rsi", rsiSigs)}  ${runBt("rnd", randSigs)}  ${runBt("b&h", bhSigs)}`);

  // registry (one record per scope, suite EXP-21-A)
  register({
    step: "STEP1+3",
    suite: "EXP-21-A",
    hypothesis:
      "Signal audit: engine candidate expectancy, score conditioning (does |score| rank outcomes?), frequency/selectivity diagnosis, and baseline comparison through the official backtester.",
    config: {
      scope: scopeKey(spec),
      bars: candles.length,
      labeling: "FROZEN-PHASE20",
      roundTripCostPct: ROUND_TRIP_COST_PCT,
      baselines: { ema: [12, 26], rsi: [14, 30, 70], random: { seed: "derived", entryProb: 0.05 } },
    },
    result: {
      candidates: bench.candidates,
      engineAvgNetPct: Math.round(bench.avgNetPct * 10000) / 10000,
      engineWinRate: Math.round(bench.winRate * 1000) / 1000,
      tradesPerMonth: Math.round(tradesPerMonth * 10) / 10,
      longSharePct: Math.round(bench.longShare * 100),
      avgMfePct: Math.round(bench.avgMfePct * 100) / 100,
      avgMaePct: Math.round(bench.avgMaePct * 100) / 100,
      scoreBuckets: buckets,
      baselines: {
        emaCross: (() => { const r = runBacktest(candles, emaSigs, btCfg); return { trades: r.metrics.tradeCount, expectancyPct: Math.round((r.metrics.expectancyPct ?? 0) * 10000) / 10000, winRate: Math.round(r.metrics.winRate * 1000) / 1000 }; })(),
        rsiCross: (() => { const r = runBacktest(candles, rsiSigs, btCfg); return { trades: r.metrics.tradeCount, expectancyPct: Math.round((r.metrics.expectancyPct ?? 0) * 10000) / 10000, winRate: Math.round(r.metrics.winRate * 1000) / 1000 }; })(),
        random: (() => { const r = runBacktest(candles, randSigs, btCfg); return { trades: r.metrics.tradeCount, expectancyPct: Math.round((r.metrics.expectancyPct ?? 0) * 10000) / 10000, winRate: Math.round(r.metrics.winRate * 1000) / 1000 }; })(),
        buyHold: (() => { const r = runBacktest(candles, bhSigs, btCfg); return { trades: r.metrics.tradeCount, expectancyPct: Math.round((r.metrics.expectancyPct ?? 0) * 10000) / 10000, winRate: Math.round(r.metrics.winRate * 1000) / 1000 }; })(),
      },
    },
    classification: "AUDIT_RECORD",
  });
}

function main(): void {
  const arg = process.argv[2] ?? "all";
  if (arg === "all") {
    const all: ScopeSpec[] = [];
    for (const tf of TFS) for (const m of ["SPOT", "FUTURES"] as const) for (const s of ASSETS) all.push({ symbol: s, tf, marketType: m });
    const benches: ReturnType<typeof benchmarkEngineScope>[] = [];
    for (const spec of all) {
      try {
        auditScope(spec);
        benches.push(benchmarkEngineScope(spec));
      } catch (e) {
        console.log(`SKIP ${scopeKey(spec)}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const agg = aggregateBenchmarks(benches);
    console.log(`\n=== ENGINE AGGREGATE === scopes=${agg.scopes} candidates=${agg.totalCandidates} positiveScopes=${agg.positiveScopes} wAvg=${fmt(agg.avgNetPct, 4)}%/tr`);
  } else {
    const [tf, sym, m] = arg.split("_");
    const spec: ScopeSpec = { symbol: sym ?? "BTC", tf: (tf as "1D" | "4H") ?? "1D", marketType: (m as "SPOT" | "FUTURES") ?? "SPOT" };
    auditScope(spec);
  }
}

main();
