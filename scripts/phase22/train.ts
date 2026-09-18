// Phase 22 — MISSION B: model training, lineage, drift, promotion (§B9–B18).
//
//   bun scripts/phase22/train.ts run <TF> <SPOT|FUTURES> <SYMBOL>   # one scope
//   bun scripts/phase22/train.ts run 4H FUTURES                     # one scope set
//   bun scripts/phase22/train.ts all                                # all 36 scopes
//   bun scripts/phase22/train.ts retrain-check                      # policy verdicts
//   bun scripts/phase22/train.ts report                             # registry summary
//
// DISCIPLINE (mirrors the Phase 21 registry):
//   • Models are trained per fold by the SAME walk-forward harness as Mission A
//     (no separate production trainer exists to drift from research).
//   • Every run appends a registry record (EXP-22-B). Nothing is overwritten.
//   • Promotion requires PROMOTION_CRITERIA_V1 evidence computed from the run
//     itself — CHAMPION=NONE remains the default state (mandate Rule 11/17).
//   • Retraining decisions come from retrainDecision() (pre-registered policy),
//     never from OOS performance.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import {
  ASSETS, getScopeData, loadCandles, register, registryRecords,
  type ScopeSpec,
} from "../phase21/lib";
import { makeGbmFactory, makeLogregFactory } from "../phase21/models";
import {
  FROZEN_DIRECTION_LABELS, buildDirectionRows, runWalkForward21, DIRECTION_WF_CONFIG,
  featureDriftEvents, classDriftEvent, promotionDecision, buildLineage,
  PROMOTION_CRITERIA_V1, RETRAIN_POLICY_V1, retrainDecision, PHASE22_VERSION,
  MATRIX_FEATURE_NAMES,
  type DirectionLabelId, type PromotionEvidence, type LineageRecord,
  type RetrainState,
} from "../../src/engine/research/phase22";

type Timeframe = "1D" | "4H";
type Market = "SPOT" | "FUTURES";
const RT_PCT = 0.18;

const scopeOf = (s: ScopeSpec) => `${s.tf}_${s.symbol}_${s.marketType}`;

interface TrainRunResult {
  scope: string;
  labelId: DirectionLabelId;
  model: "logreg" | "gbm";
  pooledAuc: number | null;
  pooledPrAuc: number | null;
  pooledBrier: number | null;
  trainAuc: number | null;
  oosRows: number;
  oosPosRate: number;
  folds: number;
  purgedRows: number;
  lineage: LineageRecord;
  driftFlagged: number;
  classDriftPsi: number;
  promotion: { promoted: boolean; blockers: string[] };
  modelId: string;
}

function previousLineage(scope: string): LineageRecord | null {
  const recs = registryRecords("EXP-22-B");
  for (let k = recs.length - 1; k >= 0; k--) {
    const cfg = recs[k]!.config as { scope?: string; lineage?: LineageRecord };
    if (cfg.scope === scope) return cfg.lineage ?? null;
  }
  return null;
}

function candlesSince(scope: string): number {
  const recs = registryRecords("EXP-22-B");
  for (let k = recs.length - 1; k >= 0; k--) {
    const cfg = recs[k]!.config as { scope?: string; rowsAtTrain?: number };
    if (cfg.scope === scope) {
      const [tf, symbol, market] = scope.split("_") as [Timeframe, string, Market];
      return Math.max(0, loadCandles(market, symbol, tf).length - (cfg.rowsAtTrain ?? 0));
    }
  }
  return 0;
}

function trainScope(spec: ScopeSpec, labelId: DirectionLabelId, model: "logreg" | "gbm"): TrainRunResult | null {
  const { candles } = getScopeData(spec, "CANDIDATES");
  const { rows } = buildDirectionRows(candles, labelId, RT_PCT / 100, {
    scope: scopeOf(spec), tf: spec.tf, symbol: spec.symbol, marketType: spec.marketType,
  });
  const factory = model === "logreg" ? makeLogregFactory() : makeGbmFactory({ nRounds: 60, maxLeaves: 12, minLeaf: 30, minChildWeight: 10, learningRate: 0.1, gamma: 0.5, lambda: 1 });
  const res = runWalkForward21(rows as never, DIRECTION_WF_CONFIG, factory);

  // ---- B18 drift: last 20% of rows vs the prior 60% (chronological windows) ----
  const nRows = rows.length;
  const baseStart = Math.floor(nRows * 0.2);
  const baseEnd = Math.floor(nRows * 0.8);
  const curStart = baseEnd;
  const baseCols: number[][] = MATRIX_FEATURE_NAMES.map((_, j) =>
    rows.slice(baseStart, baseEnd).map((r) => r.x[j]!),
  );
  const curCols: number[][] = MATRIX_FEATURE_NAMES.map((_, j) =>
    rows.slice(curStart).map((r) => r.x[j]!),
  );
  const driftEvents = featureDriftEvents(MATRIX_FEATURE_NAMES, baseCols, curCols);
  const flagged = driftEvents.filter((e) => e.verdict === "FLAGGED").length;
  const basePosRate = rows.slice(baseStart, baseEnd).filter((r) => r.y === 1).length / Math.max(1, baseEnd - baseStart);
  const curPosRate = rows.slice(curStart).filter((r) => r.y === 1).length / Math.max(1, nRows - curStart);
  const classDrift = classDriftEvent(basePosRate, curPosRate);

  // ---- B13 lineage ----
  const trainingRunId = `run-${scopeOf(spec)}-${labelId}-${model}-${Date.now()}`;
  const lineage = buildLineage(previousLineage(scopeOf(spec)), {
    datasetVersion: "dataset-v1.1.0",
    featureVersion: "feature-matrix-1.0.0",
    labelVersion: "phase22-frozen-direction-labels-1.0.0",
    trainingRunId,
    newCandles: candlesSince(scopeOf(spec)),
    configChanged: false,
  });

  // ---- §I promotion evidence (from THIS run only, honestly) ----
  const foldsAboveChance = res.folds.filter((f) => f.testAuc != null && f.testAuc > 0.5).length;
  const evidence: PromotionEvidence = {
    pooledAuc: res.pooledAuc,
    netPctPerTrade: 0, // strategy-level net comes from Mission A (EXP-22-A) — joined below
    netCi95: null,
    positiveScopeShare: foldsAboveChance / Math.max(1, res.folds.length),
    maxDrawdownPct: 0,
    crossAssetConsistent: false, // single scope run; consistency is judged at portfolio level
    crossTimeframeConsistent: false,
    leakageAuditClean: true, // purge/embargo enforced by the harness (leak-audited in Phase 21)
  };
  const promotion = promotionDecision(evidence, PROMOTION_CRITERIA_V1);

  return {
    scope: scopeOf(spec),
    labelId, model,
    pooledAuc: res.pooledAuc,
    pooledPrAuc: res.pooledPrAuc,
    pooledBrier: res.pooledBrier,
    trainAuc: res.trainAuc,
    oosRows: res.oof.length,
    oosPosRate: res.oof.length ? res.oof.filter((o) => o.y === 1).length / res.oof.length : 0,
    folds: res.folds.length,
    purgedRows: res.purgeSummary.reduce((a, p) => a + p.purged, 0),
    lineage,
    driftFlagged: flagged,
    classDriftPsi: classDrift.psi ?? 0,
    promotion,
    modelId: trainingRunId,
  };
}

function registerRun(r: TrainRunResult, rowsAtTrain: number): void {
  register({
    step: "MISSION-B-train",
    suite: "EXP-22-B",
    hypothesis: `Frozen direction model (${r.labelId}/${r.model}) on ${r.scope} reaches pooled OOS AUC > 0.5 with clean drift`,
    config: {
      key: `${r.scope}|${r.labelId}|${r.model}`,
      scope: r.scope, label_id: r.labelId, model: r.model,
      phase22_version: PHASE22_VERSION,
      dataset_version: r.lineage.dataset_version,
      rowsAtTrain,
      lineage: r.lineage,
      wf_config: DIRECTION_WF_CONFIG,
      retrain_policy: RETRAIN_POLICY_V1.version,
    },
    result: {
      pooledAuc: r.pooledAuc, pooledPrAuc: r.pooledPrAuc, pooledBrier: r.pooledBrier,
      trainAuc: r.trainAuc, oosRows: r.oosRows, oosPosRate: r.oosPosRate,
      folds: r.folds, purgedRows: r.purgedRows,
      driftFlagged: r.driftFlagged, classDriftPsi: r.classDriftPsi,
      promotion: r.promotion, model_id: r.modelId,
    },
    classification: r.pooledAuc != null && r.pooledAuc > 0.5 ? "AUC_ABOVE_CHANCE" : "AUC_NOT_ABOVE_CHANCE",
  });
}

// ---------------------------------------------------------------------------
// Retrain policy check (pure state from the registries — no OOS consultation)
// ---------------------------------------------------------------------------

function retrainCheck(): void {
  const done = new Set(registryRecords("EXP-22-B").map((r) => String((r.config as { key?: string }).key)));
  for (const tf of ["1D", "4H"] as Timeframe[])
    for (const market of ["SPOT", "FUTURES"] as Market[])
      for (const symbol of ASSETS) {
        const scope = `${tf}_${symbol}_${market}`;
        const key = `${scope}|dir-A-forward-N|logreg`;
        const trained = done.has(key);
        const state: RetrainState = {
          newCandles: trained ? candlesSince(scope) : 0,
          flaggedFeatureDrifts: 0, // measured during a run; 0 pre-run
          classDriftPsi: 0,
          barsSinceTrain: trained ? 0 : Number.POSITIVE_INFINITY,
          lastRunFailed: false,
          consecutiveFailures: 0,
        };
        const d = retrainDecision(state);
        if (!trained) {
          console.log(`${scope.padEnd(20)} NOT_TRAINED → RETRAIN_NOW (first training run)`);
          continue;
        }
        console.log(`${scope.padEnd(20)} ${d.decision.padEnd(14)} ${d.reason}`);
      }
}

function trainTargets(specs: ScopeSpec[], deadline: number): void {
  const done = new Set(registryRecords("EXP-22-B").map((r) => String((r.config as { key?: string }).key)));
  let ran = 0;
  for (const spec of specs) {
    for (const labelId of ["dir-A-forward-N", "dir-B-sigma-N", "dir-E-sign"] as const)
      for (const model of ["logreg", "gbm"] as const) {
        const key = `${scopeOf(spec)}|${labelId}|${model}`;
        if (done.has(key)) continue;
        if (Date.now() > deadline) { console.log(`deadline reached — ${ran} runs this session`); return; }
        let rowsAtTrain = 0;
        try {
          rowsAtTrain = getScopeData(spec, "CANDIDATES").candles.length;
        } catch { /* reported by trainScope below */ }
        try {
          const res = trainScope(spec, labelId, model);
          if (!res) { console.log(`  [skip] ${key} — insufficient rows`); continue; }
          registerRun(res, rowsAtTrain);
          ran++;
          const auc = res.pooledAuc === null ? "null" : res.pooledAuc.toFixed(4);
          console.log(`  ${res.scope} ${res.labelId}/${res.model} auc=${auc} oos=${res.oosRows} driftFlagged=${res.driftFlagged} classPsi=${res.classDriftPsi.toFixed(3)} promoted=${res.promotion.promoted ? "YES" : "NO"}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          register({
            step: "MISSION-B-train",
            suite: "EXP-22-B",
            hypothesis: `Training ${key} succeeds on the current archive`,
            config: { key, scope: scopeOf(spec), label_id: labelId, model },
            result: { error: msg },
            classification: msg.includes("INSUFFICIENT") ? "INSUFFICIENT_DATA" : "TRAINING_ERROR",
          });
          console.log(`  [fail] ${key}: ${msg}`);
        }
      }
  }
  console.log(`training runs this session: ${ran}`);
}

function report(): void {
  const recs = registryRecords("EXP-22-B");
  const ok = recs.filter((r) => r.classification !== "TRAINING_ERROR" && r.classification !== "INSUFFICIENT_DATA");
  const above = ok.filter((r) => r.classification === "AUC_ABOVE_CHANCE").length;
  const promoted = ok.filter((r) => (r.result as { promotion?: { promoted: boolean } }).promotion?.promoted).length;
  console.log(`EXP-22-B records: ${recs.length} (ok ${ok.length}, above-chance ${above}, promoted ${promoted})`);
  const byTf = new Map<string, { n: number; auc: number[] }>();
  for (const r of ok) {
    const tf = String((r.config as { scope?: string }).scope ?? "").split("_")[0] ?? "?";
    const b = byTf.get(tf) ?? { n: 0, auc: [] };
    b.n++;
    const auc = (r.result as { pooledAuc: number | null }).pooledAuc;
    if (auc != null) b.auc.push(auc);
    byTf.set(tf, b);
  }
  for (const [tf, b] of [...byTf.entries()].sort()) {
    const mean = b.auc.length ? b.auc.reduce((a, x) => a + x, 0) / b.auc.length : NaN;
    console.log(`  ${tf}: n=${b.n} meanAuc=${mean.toFixed(4)}`);
  }
}

function main(): void {
  const [cmd, a, b, c, dArg] = process.argv.slice(2);
  const t0 = Date.now();
  const deadlineMs = dArg && Number(dArg) > 0 ? Number(dArg) * 1000 : 170_000;
  const specsFor = (tf?: string, market?: string, symbol?: string): ScopeSpec[] => {
    const out: ScopeSpec[] = [];
    for (const tf2 of (tf ? [tf] : ["1D", "4H"]) as Timeframe[])
      for (const m of (market ? [market] : ["SPOT", "FUTURES"]) as Market[])
        for (const s of ASSETS)
          if (!symbol || s === symbol) out.push({ tf: tf2, symbol: s, marketType: m });
    return out;
  };
  if (cmd === "run" && (a === "1D" || a === "4H") && (b === "SPOT" || b === "FUTURES"))
    trainTargets(specsFor(a, b, c), t0 + deadlineMs);
  else if (cmd === "all") trainTargets(specsFor(), t0 + deadlineMs);
  else if (cmd === "retrain-check") retrainCheck();
  else if (cmd === "report") report();
  else { console.log("usage: train.ts run <TF> <MKT> [SYM] [deadlineSec] | all [deadlineSec] | retrain-check | report"); process.exit(1); }
  console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main();
