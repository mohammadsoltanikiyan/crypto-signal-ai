// Phase 21 — STEP 15: robustness testing (mandate §P).
//
//   bun scripts/phase21/robustness.ts
//
// Perturbs the FROZEN Phase 20 barrier config on the four BTC scopes (the
// strongest candidates) and reruns the M3 (engine+ML) walk-forward on the
// RELABELED rows. If the integration mode only worked at one barrier setting,
// it is fragile. Relabeling reuses labelBar() on the same decision bars and
// engine sides (features are unchanged — label-only perturbation).
//
// NOTE: perturbation choices are fixed a-priori (±30–50% on TP/SL, horizon
// 1.5×) — they are NOT selected using OOS results (spec Rule 7).

import {
  runWalkForward21,
  oofBaselineStats,
  oofTradeStats,
  labelBar,
  type LabelSide,
  type TripleBarrierConfig,
  type WFConfig21,
} from "../../src/engine/research/phase21";
import { getScopeData, register, registryRecords, ROUND_TRIP_COST_PCT, LABELING } from "./lib";
import { makeLogregFactory } from "./models";

const CFG: WFConfig21 = {
  nFolds: 3,
  embargoBars: 25,
  testFraction: 0.4,
  thresholdQuantile: 0.15,
  seed: 42,
};

const ENGINE_COL = "engineScore";

const PERTURBATIONS: { name: string; mutate: (c: TripleBarrierConfig) => TripleBarrierConfig }[] = [
  { name: "base", mutate: (c) => ({ ...c }) },
  { name: "tp_x1.5", mutate: (c) => ({ ...c, tpPct: c.tpPct * 1.5 }) },
  { name: "tp_x0.7", mutate: (c) => ({ ...c, tpPct: c.tpPct * 0.7 }) },
  { name: "sl_x1.5", mutate: (c) => ({ ...c, slPct: c.slPct * 1.5 }) },
  { name: "sl_x0.7", mutate: (c) => ({ ...c, slPct: c.slPct * 0.7 }) },
  { name: "horizon_x1.5", mutate: (c) => ({ ...c, maxHoldingBars: Math.round(c.maxHoldingBars * 1.5) }) },
];

function main(): void {
  const done = new Set(
    registryRecords("EXP-21-P").map((r) => `${r.config.scope as string}|${r.config.perturbation as string}`),
  );
  const scopes: { tf: "1D" | "4H"; symbol: string; marketType: "SPOT" | "FUTURES" }[] = [
    { tf: "4H", symbol: "BTC", marketType: "SPOT" },
    { tf: "4H", symbol: "BTC", marketType: "FUTURES" },
    { tf: "1D", symbol: "BTC", marketType: "SPOT" },
    { tf: "1D", symbol: "BTC", marketType: "FUTURES" },
  ];

  for (const spec of scopes) {
    const scopeKey = `${spec.tf}_${spec.symbol}_${spec.marketType}`;
    let data;
    try {
      data = getScopeData(spec, "CANDIDATES");
    } catch (e) {
      console.log(`SKIP ${scopeKey}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const engineFeatureCount = data.rows[0]!.x.length;
    for (const p of PERTURBATIONS) {
      const key = `${scopeKey}|${p.name}`;
      if (done.has(key)) continue;
      const cfg2 = p.mutate(LABELING);
      // Relabel every decision bar (same bars, same engine sides).
      const rows = data.rows.map((r) => {
        const lab = labelBar(data.candles, r.i, r.side as LabelSide, cfg2);
        if (!lab) return { ...r, y: r.y, ret: r.ret, exitIndex: r.exitIndex };
        return { ...r, y: lab.y, ret: lab.ret, exitIndex: lab.exitIndex };
      });
      const aug = rows.map((r) => ({ ...r, x: [...r.x, r.engineScore ?? 0] }));
      const names = Array.from({ length: engineFeatureCount }, (_, j) => `f${j}`).concat([ENGINE_COL]);
      let res;
      try {
        res = runWalkForward21(aug, CFG, makeLogregFactory(), names);
      } catch (e) {
        console.log(`FAIL ${scopeKey}/${p.name}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      const ths = res.folds.map((f) => ({ hi: f.thresholdLong, lo: f.thresholdShort }));
      const trade = oofTradeStats(res.oof, ths, ROUND_TRIP_COST_PCT, `${scopeKey}:${p.name}`);
      const baseline = oofBaselineStats(res.oof);
      register({
        step: "STEP15",
        suite: "EXP-21-P",
        hypothesis: "M3 (engine+ML) performance is stable under a-priori barrier perturbations; single-cell results are fragile.",
        config: {
          scope: scopeKey,
          perturbation: p.name,
          label: { tpPct: cfg2.tpPct, slPct: cfg2.slPct, maxHoldingBars: cfg2.maxHoldingBars },
          wf: CFG,
          model: "logreg",
          mode: "M3",
        },
        result: {
          pooledAuc: res.pooledAuc,
          oofRows: res.oof.length,
          trades: trade.trades,
          avgNetPct: Math.round(trade.avgNetPct * 10000) / 10000,
          winRate: Math.round(trade.winRate * 1000) / 1000,
          baselineAvgNetPct: Math.round(baseline.avgNetPct * 10000) / 10000,
          roundTripCostPct: ROUND_TRIP_COST_PCT,
        },
        classification:
          trade.avgNetPct > 0 ? "NET_POSITIVE_OOS" : trade.avgNetPct > baseline.avgNetPct ? "IMPROVES_BASELINE_SUBCOST" : "NO_IMPROVEMENT",
      });
      console.log(
        `${scopeKey} ${p.name.padEnd(12)} auc=${res.pooledAuc?.toFixed(3) ?? "—"} trades=${trade.trades} ` +
          `net=${trade.avgNetPct.toFixed(3)}%/tr (base ${baseline.avgNetPct.toFixed(3)}%)`,
      );
    }
  }
}

main();
