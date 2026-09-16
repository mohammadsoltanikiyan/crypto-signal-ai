// Phase 21 — STEPS 7–9: real ML training + walk-forward validation.
//
//   bun scripts/phase21/train.ts <TF> <SPOT|FUTURES> [models]
//     models: comma list from logreg,cart,rf,gbm (default all)
//
// For each scope: load the cached CANDIDATES dataset (engine decision set),
// run purged anchored walk-forward (test = last 40% of rows, 3 folds,
// embargo 25 bars), train per fold with the requested model families, and
// evaluate pooled OOF predictive metrics + net per-trade stats at
// train-selected score-quantile thresholds.
//
// RESUMABLE: every scope×model experiment is registered on completion
// (suite EXP-21-B); already-registered combos are skipped on rerun.
//
// LEAKAGE DOCTRINE (mandate §U):
//   • chronology per scope (never crosses assets), purge + embargo
//   • model sees TRAIN rows only, per fold
//   • thresholds = TRAIN score quantiles (no OOS consultation)
//   • OOF scores come from models that never saw the row
//   • feature importances are fit on the train region ONLY (never test rows)
//
// Producer: Mohammad Mahdi Soltani Kiyan

import {
  ASSETS,
  getScopeData,
  register,
  registryRecords,
  ROUND_TRIP_COST_PCT,
  type ScopeSpec,
} from "./lib";
import {
  makeCartFactory,
  makeForestFactory,
  makeGbmFactory,
  makeLogregFactory,
  treesOf,
  importanceFromTrees,
} from "./models";
import {
  runWalkForward21,
  oofBaselineStats,
  oofTradeStats,
  type ModelFactory,
  type WFConfig21,
} from "../../src/engine/research/phase21";
import type { Timeframe } from "../../src/engine/research/phase21";

const CFG: WFConfig21 = {
  nFolds: 3,
  embargoBars: 25, // maxHoldingBars + 1 — a label window can never span the boundary
  testFraction: 0.4,
  thresholdQuantile: 0.15,
  seed: 42,
};

const fmt = (x: number | null, d = 3): string => (x === null ? "—" : x.toFixed(d));

interface ModelSpec {
  key: string;
  factory: ModelFactory;
  params: Record<string, unknown>;
}

function modelSpecs(): ModelSpec[] {
  return [
    { key: "logreg", factory: makeLogregFactory(), params: { l2: 0.01, lr: 0.1, epochs: 2000 } },
    { key: "cart", factory: makeCartFactory({ maxLeaves: 12, minLeaf: 30 }), params: { maxLeaves: 12, minLeaf: 30 } },
    { key: "rf", factory: makeForestFactory({ nTrees: 20, maxLeaves: 12, minLeaf: 30, featuresPerTree: 8 }), params: { nTrees: 20, maxLeaves: 12, minLeaf: 30, featuresPerTree: 8 } },
    { key: "gbm", factory: makeGbmFactory({ nRounds: 60, maxLeaves: 12, minLeaf: 30, minChildWeight: 10, learningRate: 0.1, gamma: 0.5, lambda: 1 }), params: { nRounds: 60, maxLeaves: 12, minLeaf: 30, minChildWeight: 10, learningRate: 0.1, gamma: 0.5, lambda: 1 } },
  ];
}

interface ScopeRun {
  scope: string;
  auc: number | null;
  prAuc: number | null;
  brier: number | null;
  oofN: number;
  trades: number;
  avgNetPct: number;
  winRate: number;
  baselineAvgNetPct: number;
  foldsAuc: number[];
}

function main(): void {
  const tf = (process.argv[2] ?? "1D") as Timeframe;
  const market = (process.argv[3] ?? "SPOT") as "SPOT" | "FUTURES";
  const modelFilter = (process.argv[4] ?? "logreg,cart,rf,gbm").split(",");
  const allSpecs = modelSpecs().filter((m) => modelFilter.includes(m.key));

  const scopes: ScopeSpec[] = ASSETS.map((s) => ({ symbol: s, tf, marketType: market }));
  const done = new Set(
    registryRecords("EXP-21-B").map((r) => `${r.config.scope as string}|${r.config.model as string}`),
  );

  const perModel = new Map<string, ScopeRun[]>();
  const importanceAcc = new Map<string, Map<string, number>>(); // model → feature → Σ normalized importance

  for (const spec of scopes) {
    const scopeKey = `${tf}_${spec.symbol}_${market}`;
    let rows;
    try {
      rows = getScopeData(spec, "CANDIDATES").rows;
    } catch (e) {
      console.log(`SKIP ${scopeKey}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (rows.length < 200) {
      console.log(`SKIP ${scopeKey}: only ${rows.length} candidate rows`);
      continue;
    }

    for (const ms of allSpecs) {
      if (done.has(`${scopeKey}|${ms.key}`)) continue;
      let res;
      try {
        res = runWalkForward21(rows, CFG, ms.factory);
      } catch (e) {
        console.log(`FAIL ${scopeKey}/${ms.key}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      const ths = res.folds.map((f) => ({ hi: f.thresholdLong, lo: f.thresholdShort }));
      const trade = oofTradeStats(res.oof, ths, ROUND_TRIP_COST_PCT, ms.key);
      const baseline = oofBaselineStats(res.oof);
      const run: ScopeRun = {
        scope: scopeKey,
        auc: res.pooledAuc,
        prAuc: res.pooledPrAuc,
        brier: res.pooledBrier,
        oofN: res.oof.length,
        trades: trade.trades,
        avgNetPct: trade.avgNetPct,
        winRate: trade.winRate,
        baselineAvgNetPct: baseline.avgNetPct,
        foldsAuc: res.folds.map((f) => f.testAuc ?? 0),
      };
      const arr = perModel.get(ms.key) ?? [];
      arr.push(run);
      perModel.set(ms.key, arr);

      // Feature importance: GBM refit on the TRAIN REGION ONLY (never test rows).
      if (ms.key === "gbm") {
        const testRowsTotal = Math.floor(rows.length * (CFG.testFraction ?? 0.4));
        const trainRegion = rows.slice(0, rows.length - testRowsTotal);
        if (trainRegion.length > 100) {
          const m = ms.factory(
            trainRegion.map((r) => r.x),
            trainRegion.map((r) => r.y as number),
            res.featureNames.length === 27 ? ALL_NAMES : res.featureNames,
            CFG.seed ?? 42,
          );
          const trees = treesOf(m);
          if (trees) {
            const imp = importanceFromTrees(trees, res.featureNames);
            const acc = importanceAcc.get("gbm") ?? new Map<string, number>();
            for (const { feature, importance } of imp) {
              acc.set(feature, (acc.get(feature) ?? 0) + importance);
            }
            importanceAcc.set("gbm", acc);
          }
        }
      }

      register({
        step: "STEP7-9",
        suite: "EXP-21-B",
        hypothesis: `Trained ML (${ms.key}) can rank engine-candidate outcomes out-of-sample better than chance and better than the engine score itself.`,
        config: { scope: scopeKey, model: ms.key, params: ms.params, wf: CFG, labeling: "FROZEN-PHASE20", rows: rows.length },
        result: {
          pooledAuc: res.pooledAuc,
          pooledPrAuc: res.pooledPrAuc,
          pooledBrier: res.pooledBrier,
          foldsTestAuc: res.folds.map((f) => Math.round((f.testAuc ?? 0) * 1000) / 1000),
          purgedRows: res.purgeSummary.map((p) => p.purged),
          oofRows: res.oof.length,
          trades: trade.trades,
          longTrades: trade.longTrades,
          shortTrades: trade.shortTrades,
          avgNetPct: Math.round(trade.avgNetPct * 10000) / 10000,
          medianNetPct: Math.round(trade.medianNetPct * 10000) / 10000,
          winRate: Math.round(trade.winRate * 1000) / 1000,
          profitFactor: trade.profitFactor,
          baselineAvgNetPct: Math.round(baseline.avgNetPct * 10000) / 10000,
          roundTripCostPct: ROUND_TRIP_COST_PCT,
        },
        classification:
          res.pooledAuc !== null && res.pooledAuc >= 0.55
            ? "AUC_ABOVE_055"
            : res.pooledAuc !== null && res.pooledAuc > 0.5
              ? "WEAK_SIGNAL"
              : "NO_OOS_SIGNAL",
      });

      console.log(
        `${scopeKey} ${ms.key.padEnd(6)} auc=${fmt(res.pooledAuc)} folds=[${res.folds.map((f) => fmt(f.testAuc, 2)).join(",")}] ` +
          `trades=${trade.trades} net=${fmt(trade.avgNetPct, 3)}%/tr wr=${fmt(trade.winRate, 2)} (base ${fmt(baseline.avgNetPct, 3)}%)`,
      );
    }
  }

  // Pooled-per-TF/market aggregates per model
  console.log(`\n=== POOLED ${tf} ${market} ===`);
  for (const [key, runs] of perModel) {
    const y: number[] = [];
    const sc: number[] = [];
    const rets: number[] = [];
    for (const r of runs) void r;
    // recompute pooled from registry is complex; here we aggregate means honestly
    const aucMean = runs.filter((r) => r.auc !== null);
    const meanAuc = aucMean.length ? aucMean.reduce((a, r) => a + r.auc!, 0) / aucMean.length : null;
    const totalOof = runs.reduce((a, r) => a + r.oofN, 0);
    const wNet = runs.reduce((a, r) => a + r.avgNetPct * r.oofN, 0) / Math.max(1, totalOof);
    const wBase = runs.reduce((a, r) => a + r.baselineAvgNetPct * r.oofN, 0) / Math.max(1, totalOof);
    const trades = runs.reduce((a, r) => a + r.trades, 0);
    console.log(
      `${key.padEnd(6)} scopes=${runs.length} meanAuc=${fmt(meanAuc)} oofRows=${totalOof} ` +
        `net=${fmt(wNet, 4)}%/tr (engine-candidate baseline ${fmt(wBase, 4)}%) trades=${trades}`,
    );
    void y; void sc; void rets;
  }

  // GBM feature importance (averaged across scopes, normalized per scope)
  const gimp = importanceAcc.get("gbm");
  if (gimp && perModel.get("gbm")?.length) {
    const nScopes = perModel.get("gbm")!.length;
    const rows = [...gimp.entries()].map(([f, s]) => ({ feature: f, mean: s / nScopes }));
    rows.sort((a, b) => b.mean - a.mean);
    console.log("\nGBM train-region importance (mean normalized share across scopes):");
    for (const r of rows.slice(0, 10)) console.log(`  ${r.feature.padEnd(18)} ${(r.mean * 100).toFixed(1)}%`);
    register({
      step: "STEP7-9",
      suite: "EXP-21-B",
      hypothesis: "Tree importance reveals which features the GBM actually used (interpretability, mandate §T).",
      config: { model: "gbm", fit: "train-region-only per scope, averaged" },
      result: { importance: Object.fromEntries(rows.map((r) => [r.feature, Math.round(r.mean * 1000) / 1000])) },
      classification: "INTERPRETABILITY_RECORD",
    });
  }
}

const ALL_NAMES = [
  "emaStackSpreadPct", "emaSlopePct", "adx14", "diSpread", "rsi14", "macdHistPct",
  "roc10Pct", "stochK14", "atrPct", "bbWidthPct", "bbPosZ", "realizedVolPct",
  "volumeRatio30", "mfi14", "obvFlow10", "vwapDistPct", "structureBias",
  "rangePosPct", "breakoutFlag", "ret1Log", "ret3Log", "ret5Log", "atrZ60",
  "volZ60", "hlRangePct", "closeLocationValue", "gapPct",
];

main();
