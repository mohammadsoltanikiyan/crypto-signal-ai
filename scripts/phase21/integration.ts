// Phase 21 — STEP 13/14: ML integration modes + threshold sweep (mandate §N, §P).
//
//   bun scripts/phase21/integration.ts <TF> <SPOT|FUTURES> <SYMBOL>
//   bun scripts/phase21/integration.ts loop <TF> <SPOT|FUTURES> [maxScopes]
//
// Modes evaluated per scope (identical WF protocol as EXP-21-B — logreg, 3
// folds, embargo 25, train-quantile thresholds — so results are comparable):
//   MODE 2  ML-only           — ML score alone decides direction & timing
//   MODE 3  Engine+ML confirm — engine candidate set, ML confidence as added column
//   MODE 4  Engine+ML filter  — engine side kept only when ML agrees (derived
//                               from MODE 3 OOF — no separate model)
//   MODE 6  +Regime columns   — MODE 3 + 2 a-priori regime interactions
// MODE 5 (confidence ranking) is identical to MODE 2 by construction (ML
// ranks and trades its own side) — noted, not duplicated.
//
// Threshold sweep (§P robustness): MODE 3 at q ∈ {0.10, 0.20, 0.25} on top of
// the default 0.15 — thresholds stay TRAIN-quantile (never OOS-tuned).
//
// OOF rows for MODE 2/3 are persisted to .phase21-data/oof/ for the later
// calibration/regime analyses (spec J/L).
//
// RESUMABLE: one registry record per (scope, mode); done pairs are skipped.

import {
  ASSETS,
  MATRIX_FEATURE_NAMES,
  runWalkForward21,
  oofBaselineStats,
  oofTradeStats,
  type OofRecord,
  type Timeframe,
  type WFConfig21,
} from "../../src/engine/research/phase21";
import {
  getScopeData,
  register,
  registryRecords,
  OOF_DIR,
  ROUND_TRIP_COST_PCT,
  type ScopeSpec,
} from "./lib";
import { makeLogregFactory } from "./models";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const CFG: WFConfig21 = {
  nFolds: 3,
  embargoBars: 25,
  testFraction: 0.4,
  thresholdQuantile: 0.15,
  seed: 42,
};

const ENGINE_COL = "engineScore";
const REGIME_COLS = ["adxSlopeSigned", "hiVolFlag"] as const;
const SUPERSET = [...MATRIX_FEATURE_NAMES, ENGINE_COL, ...REGIME_COLS];

const IDX_ADX = MATRIX_FEATURE_NAMES.indexOf("adx14");
const IDX_SLOPE = MATRIX_FEATURE_NAMES.indexOf("emaSlopePct");
const IDX_ATRZ = MATRIX_FEATURE_NAMES.indexOf("atrZ60");

const MODE_SUBSET: Record<string, string[]> = {
  M2: [...MATRIX_FEATURE_NAMES],
  M3: [...MATRIX_FEATURE_NAMES, ENGINE_COL],
  M6: [...MATRIX_FEATURE_NAMES, ENGINE_COL, ...REGIME_COLS],
};

interface ModeResult {
  mode: string;
  q: number;
  auc: number | null;
  oofN: number;
  trades: number;
  avgNetPct: number;
  winRate: number;
  baselineAvgNetPct: number;
  mode4?: { kept: number; avgNetPct: number; engineAvgNetPct: number };
}

function augRow(x: number[], engineScore: number | null): number[] {
  const engine = engineScore ?? 0;
  const adxSlope = x[IDX_ADX]! * Math.sign(x[IDX_SLOPE]!);
  const hiVol = (x[IDX_ATRZ]! >= 1 ? 1 : 0) as number;
  return [...x, engine, adxSlope, hiVol];
}

function persistOof(scope: string, mode: string, oof: OofRecord[]): void {
  if (!existsSync(OOF_DIR)) mkdirSync(OOF_DIR, { recursive: true });
  const path = join(OOF_DIR, `${scope}_${mode}.jsonl`);
  if (existsSync(path)) return; // artifacts are deterministic; never rewrite
  const meta = { kind: "oof-meta", scope, mode, rows: oof.length, wfVersion: "research-walkforward-1.0.0" };
  appendFileSync(path, JSON.stringify(meta) + "\n" + oof.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

function runMode(scopeKey: string, rows: ReturnType<typeof getScopeData>["rows"], mode: string, q: number): ModeResult {
  const subset = MODE_SUBSET[mode]!;
  const aug = rows.map((r) => {
    const x = mode === "M2" ? r.x : augRow(r.x, r.engineScore);
    return { ...r, x };
  });
  const cfg: WFConfig21 = { ...CFG, thresholdQuantile: q, featureSubset: subset };
  const res = runWalkForward21(aug, cfg, makeLogregFactory(), SUPERSET);
  const ths = res.folds.map((f) => ({ hi: f.thresholdLong, lo: f.thresholdShort }));
  const trade = oofTradeStats(res.oof, ths, ROUND_TRIP_COST_PCT, `${scopeKey}:${mode}:q${q}`);
  const baseline = oofBaselineStats(res.oof);

  // MODE 4 is derived from MODE 3's OOF: keep engine side only when the ML
  // score agrees with the engine's own side direction.
  let mode4: ModeResult["mode4"] | undefined;
  if (mode === "M3") {
    const agree: OofRecord[] = [];
    for (const r of res.oof) {
      const ok = r.side === "LONG" ? r.score >= 0.5 : r.score < 0.5;
      if (ok) agree.push(r);
    }
    const avg = (rs: OofRecord[]) => (rs.length ? (rs.reduce((a, r) => a + r.ret, 0) / rs.length) * 100 : NaN);
    mode4 = {
      kept: agree.length,
      avgNetPct: Math.round(avg(agree) * 10000) / 10000,
      engineAvgNetPct: Math.round(avg(res.oof) * 10000) / 10000,
    };
  }

  if (mode === "M2" || mode === "M3") persistOof(scopeKey, mode, res.oof);

  const record = {
    step: "STEP13-14",
    suite: "EXP-21-N",
    hypothesis: `Integration mode ${mode} (threshold q=${q}) changes net per-trade expectancy vs the engine-candidate baseline on OOS rows.`,
    config: {
      scope: scopeKey,
      mode,
      thresholdQuantile: q,
      features: subset.length,
      wf: CFG,
      labeling: "FROZEN-PHASE20",
      rows: rows.length,
      model: "logreg",
    },
    result: {
      pooledAuc: res.pooledAuc,
      pooledPrAuc: res.pooledPrAuc,
      pooledBrier: res.pooledBrier,
      oofRows: res.oof.length,
      trades: trade.trades,
      longTrades: trade.longTrades,
      shortTrades: trade.shortTrades,
      avgNetPct: Math.round(trade.avgNetPct * 10000) / 10000,
      medianNetPct: Math.round(trade.medianNetPct * 10000) / 10000,
      winRate: Math.round(trade.winRate * 1000) / 1000,
      profitFactor: trade.profitFactor,
      baselineAvgNetPct: Math.round(baseline.avgNetPct * 10000) / 10000,
      mode4,
      roundTripCostPct: ROUND_TRIP_COST_PCT,
    },
    classification:
      trade.avgNetPct > 0
        ? "NET_POSITIVE_OOS"
        : trade.avgNetPct > baseline.avgNetPct
          ? "IMPROVES_BASELINE_SUBCOST"
          : "NO_IMPROVEMENT",
  };
  register(record);
  return {
    mode,
    q,
    auc: res.pooledAuc,
    oofN: res.oof.length,
    trades: trade.trades,
    avgNetPct: trade.avgNetPct,
    winRate: trade.winRate,
    baselineAvgNetPct: baseline.avgNetPct,
    mode4,
  };
}

function doneKeys(): Set<string> {
  const out = new Set<string>();
  for (const r of registryRecords("EXP-21-N")) {
    out.add(`${r.config.scope as string}|${r.config.mode as string}|${r.config.thresholdQuantile as number}`);
  }
  return out;
}

function processScope(spec: ScopeSpec, done: Set<string>): void {
  const scopeKey = `${spec.tf}_${spec.symbol}_${spec.marketType}`;
  let data;
  try {
    data = getScopeData(spec, "CANDIDATES");
  } catch (e) {
    console.log(`SKIP ${scopeKey}: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  const jobs: { mode: string; q: number }[] = [
    { mode: "M2", q: CFG.thresholdQuantile! },
    { mode: "M3", q: CFG.thresholdQuantile! },
    { mode: "M6", q: CFG.thresholdQuantile! },
    { mode: "M3", q: 0.1 },
    { mode: "M3", q: 0.2 },
    { mode: "M3", q: 0.25 },
  ].filter((j) => !done.has(`${scopeKey}|${j.mode}|${j.q}`));
  if (jobs.length === 0) return;

  const results: ModeResult[] = [];
  for (const j of jobs) {
    try {
      results.push(runMode(scopeKey, data.rows, j.mode, j.q));
    } catch (e) {
      console.log(`FAIL ${scopeKey}/${j.mode}/q${j.q}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const r of results) {
    console.log(
      `${scopeKey} ${r.mode} q=${r.q.toFixed(2)} auc=${r.auc?.toFixed(3) ?? "—"} ` +
        `trades=${r.trades} net=${r.avgNetPct.toFixed(3)}%/tr (base ${r.baselineAvgNetPct.toFixed(3)}%)` +
        (r.mode4 ? ` M4filter: kept=${r.mode4.kept} net=${r.mode4.avgNetPct}%` : ""),
    );
  }
}

function main(): void {
  const cmd = process.argv[2] ?? "loop";
  if (cmd !== "loop") {
    // direct: <TF> <MARKET> <SYMBOL>
    const tf = process.argv[2] as Timeframe;
    const market = process.argv[3] as "SPOT" | "FUTURES";
    const symbol = process.argv[4]!;
    processScope({ symbol, tf, marketType: market }, doneKeys());
    return;
  }
  const tf = process.argv[3] as Timeframe;
  const market = process.argv[4] as "SPOT" | "FUTURES";
  const maxScopes = Number(process.argv[5] ?? "2");
  const done = doneKeys();
  let processed = 0;
  for (const symbol of ASSETS) {
    if (processed >= maxScopes) break;
    processScope({ symbol, tf, marketType: market }, done);
    done.add(`${tf}_${symbol}_${market}|__scope_done`);
    processed++;
  }
  const left = ASSETS.filter((s) => !done.has(`${tf}_${s}_${market}|__scope_done`)).length;
  console.log(`[integration] processed ${processed} scope(s) for ${tf} ${market}; remaining≈${left}`);
}

main();
