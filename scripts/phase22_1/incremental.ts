// Phase 22.1 — REAL incremental learning + full-vs-incremental comparison (§E/§F/§G).
//
//   bun scripts/phase22_1/incremental.ts train <TF> <MARKET> <SYMBOL>  # full + incremental on real data
//   bun scripts/phase22_1/incremental.ts compare <TF> <MARKET> <SYMBOL> [newFrac]
//
// Design (pre-registered before evaluation):
//   • Rows: frozen dir-A-forward-N direction labels over the scope's CLOSED candles
//     (same feature matrix as Phase 21/22 — no new feature definitions).
//   • Chronological split: INIT (train init model) → NEW (incremental update +
//     evaluation window) → OOS (untouched future block for FULL vs INCREMENTAL
//     comparison). Purge = label horizon between INIT/NEW/OOS boundaries.
//   • trainIncremental applies warm-start SGD epochs over NEW rows ONLY with the
//     FROZEN init standardizer — genuinely incremental (weights evolve from the
//     parent model; nothing is re-initialized).
//   • MODEL A (FULL) retrains zero-init on INIT+NEW. MODEL B (INCREMENTAL) is the
//     updated parent. Both are evaluated on the SAME OOS block.
//   • Forgetting windows: OLD_OOS = tail of INIT (never trained on by init's GD
//     objective? — GD sees all INIT rows; OLD_OOS is a HELD-OUT INIT TAIL split
//     before init training), NEW_OOS = tail of NEW block. Both evaluated before
//     and after the incremental update.
//   • Nothing here reads the future: INIT/NEW/OOS are chronological; standardizer
//     is frozen at init time; labels use only past+horizon data by construction.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { ASSETS, getScopeData, register, type ScopeSpec } from "../phase21/lib";
import {
  buildDirectionRows, MATRIX_FEATURE_NAMES,
  type DirectionLabelId,
} from "../../src/engine/research/phase22";
import {
  trainFull, incEpochs, incPredict, validateLineage, forgettingCheck,
  FORGETTING_THRESHOLDS_V1,
  type IncModel, type WindowEval, type ForgettingCheck,
} from "../../src/engine/research/phase22_1";
import { rocAucLocal, brierLocal } from "../../src/engine/research/phase21";
import { saveModel, loadModel, appendLifecycleRecord, latestModelVersion } from "./store";

type Timeframe = "1D" | "4H";
type Market = "SPOT" | "FUTURES";
const RT_PCT = 0.18;
const LABEL: DirectionLabelId = "dir-A-forward-N";
const FEATURE_VERSION = "matrix-features-3.0.0";
const LABEL_VERSION = "dir-A-forward-N-1.0.0";

const scopeOf = (s: ScopeSpec) => `${s.tf}_${s.symbol}_${s.marketType}`;

interface Split {
  init: { X: number[][]; y: number[]; rows: ReturnType<typeof buildDirectionRows>["rows"] };
  initHoldout: WindowEvalSource;
  new: { X: number[][]; y: number[]; rows: ReturnType<typeof buildDirectionRows>["rows"] };
  newHoldout: WindowEvalSource;
  oos: { X: number[][]; y: number[]; rows: ReturnType<typeof buildDirectionRows>["rows"] };
  purges: { initNew: number; newOos: number };
}
interface WindowEvalSource {
  X: number[][];
  y: number[];
  netPct: number[]; // label-implied per-row net of the frozen A label (retDir − costs)
}

/** Horizon for the frozen A label, matching Phase 22 (1D:5, 4H:12) + 1 safety bar. */
function horizonBars(tf: Timeframe): number {
  return (tf === "4H" ? 12 : 5) + 1;
}

function buildSplit(spec: ScopeSpec, newFrac = 0.18, oosFrac = 0.18): Split {
  const { candles } = getScopeData(spec, "CANDIDATES");
  const { rows } = buildDirectionRows(candles, LABEL, RT_PCT / 100, {
    scope: scopeOf(spec), tf: spec.tf, symbol: spec.symbol, marketType: spec.marketType,
  });
  if (rows.length < 600) throw new Error(`INC_INSUFFICIENT_DATA: ${scopeOf(spec)} has ${rows.length} rows (< 600)`);
  const h = horizonBars(spec.tf);
  const oosN = Math.floor(rows.length * oosFrac);
  const newN = Math.floor(rows.length * newFrac);
  const oosFrom = rows.length - oosN;
  const newFrom = oosFrom - h - newN;
  const initEnd = newFrom - h;
  if (initEnd < 300) throw new Error(`INC_INSUFFICIENT_DATA: init block ${initEnd} < 300`);
  // Held-out tails INSIDE init/new for the forgetting windows (never trained on).
  const initHoldN = Math.max(30, Math.floor(initEnd * 0.15));
  const newHoldN = Math.max(30, Math.floor(newN * 0.3));
  const mk = (from: number, to: number) => rows.slice(from, to);
  const Xof = (rs: ReturnType<typeof buildDirectionRows>["rows"]) => rs.map((r) => r.x);
  const Yof = (rs: ReturnType<typeof buildDirectionRows>["rows"]) => rs.map((r) => r.y as number);
  const ev = (rs: ReturnType<typeof buildDirectionRows>["rows"]): WindowEvalSource => ({
    X: Xof(rs), y: Yof(rs),
    netPct: rs.map((r) => (r.y === 1 ? r.retDir : -r.retDir) * 100 - RT_PCT),
  });
  return {
    init: { X: Xof(mk(0, initEnd - initHoldN)), y: Yof(mk(0, initEnd - initHoldN)), rows: mk(0, initEnd - initHoldN) },
    initHoldout: ev(mk(initEnd - initHoldN, initEnd)),
    new: { X: Xof(mk(newFrom, oosFrom - h - newHoldN)), y: Yof(mk(newFrom, oosFrom - h - newHoldN)), rows: mk(newFrom, oosFrom - h - newHoldN) },
    newHoldout: ev(mk(oosFrom - h - newHoldN, oosFrom - h)),
    oos: { X: Xof(mk(oosFrom, rows.length)), y: Yof(mk(oosFrom, rows.length)), rows: mk(oosFrom, rows.length) },
    purges: { initNew: h, newOos: h },
  };
}

function evalWindow(m: IncModel, w: WindowEvalSource): WindowEval {
  const probs = w.X.map((x) => incPredict(m, x));
  const auc = rocAucLocal(w.y, probs);
  const brier = brierLocal(w.y, probs);
  const avgNet = w.netPct.length ? w.netPct.reduce((a, b) => a + b, 0) / w.netPct.length : 0;
  return { auc, brier, avgNetPct: avgNet, n: w.y.length };
}

function datasetVersionOf(spec: ScopeSpec): string {
  // bumpVersion writes data/versions/okx_<market>_<sym>_<tf>.json — read current.
  const path = `data/versions/okx_${spec.marketType}_${spec.symbol}_${spec.tf}.json`;
  if (!existsSync(path)) return "dataset-v0.0.0";
  return (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;
}

function hashesOf(cfg: { lr: number; l2: number; epochs: number }): { feature_schema: string; label_schema: string; hyperparameters: string } {
  const h = (o: unknown) => createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 12);
  return { feature_schema: h(MATRIX_FEATURE_NAMES), label_schema: h(LABEL), hyperparameters: h(cfg) };
}

// ---------------------------------------------------------------------------
// train — FULL init + INCREMENTAL update on real scope data (§E)
// ---------------------------------------------------------------------------

export interface TrainOutcome {
  scope: string;
  initModelVersion: string;
  updatedModelVersion: string;
  initRows: number;
  newRows: number;
  initHoldout: WindowEval;
  newHoldoutBefore: WindowEval;
  oldHoldoutAfter: WindowEval;
  newHoldoutAfter: WindowEval;
  forgetting: ForgettingCheck;
  datasetVersion: string;
}

export function trainIncrementalPipeline(spec: ScopeSpec, now: string, epochs = 120): TrainOutcome {
  const scope = scopeOf(spec);
  const split = buildSplit(spec);
  const cfg = { lr: 0.5, l2: 1e-4, epochs: 300 };
  const datasetVersion = datasetVersionOf(spec);
  const hashes = hashesOf(cfg);

  // 1) FULL init training (zero-init; holdout excluded from training)
  const init = trainFull(split.init.X, split.init.y, MATRIX_FEATURE_NAMES, cfg);
  const parentVersion = `inc-${scope}-init-${split.init.X.length}`;
  const parentLineage = {
    model_version: parentVersion,
    training_mode: "FULL" as const,
    parent_model_version: null,
    dataset_version: datasetVersion,
    raw_manifest_ref: `data/manifests/checksums.jsonl#okx_${spec.marketType}_${spec.symbol}_${spec.tf}`,
    feature_version: FEATURE_VERSION,
    label_version: LABEL_VERSION,
    code_version: "phase22.1-continuous-1.0.0",
    training_config: { ...cfg, mode: "FULL" },
    hashes,
    trained_at: now,
    trained_on_rows: split.init.X.length,
  };
  const lin = validateLineage(parentLineage);
  if (!lin.valid) throw new Error(`LINEAGE_REJECTED: missing ${lin.missing.join(",")}`);
  saveModel({ artifact: { ...init, model_version: parentVersion }, lineage: parentLineage, scope });

  // 2) BEFORE evaluation on the two forgetting windows
  const before = {
    old: evalWindow(init, split.initHoldout),
    new: evalWindow(init, split.newHoldout),
  };

  // 3) REAL incremental update — warm-start SGD over NEW rows only
  const updated = incEpochs({ ...init, model_version: parentVersion }, split.new.X, split.new.y, epochs);
  const childVersion = `inc-${scope}-upd-${split.new.X.length}-${updated.updates}`;
  const childLineage = {
    model_version: childVersion,
    training_mode: "INCREMENTAL" as const,
    parent_model_version: parentVersion,
    dataset_version: datasetVersion,
    raw_manifest_ref: `data/manifests/checksums.jsonl#okx_${spec.marketType}_${spec.symbol}_${spec.tf}`,
    feature_version: FEATURE_VERSION,
    label_version: LABEL_VERSION,
    code_version: "phase22.1-continuous-1.0.0",
    training_config: { ...cfg, mode: "INCREMENTAL", inc_epochs: epochs },
    hashes,
    trained_at: now,
    trained_on_rows: updated.trainedOn.rows,
  };
  const lin2 = validateLineage(childLineage);
  if (!lin2.valid) throw new Error(`LINEAGE_REJECTED: missing ${lin2.missing.join(",")}`);
  saveModel({ artifact: updated, lineage: childLineage, scope });

  // 4) AFTER evaluation on the same windows
  const after = {
    old: evalWindow(updated, split.initHoldout),
    new: evalWindow(updated, split.newHoldout),
  };
  const forgetting = forgettingCheck(before, after, FORGETTING_THRESHOLDS_V1);

  register({
    step: "INC-22.1-train",
    suite: "INC-22-1",
    hypothesis: "Warm-start incremental update on new closed candles retains OLD performance while improving NEW",
    config: {
      key: `${scope}|${LABEL}|logreg|INCREMENTAL`,
      scope, label_id: LABEL, model: "logreg",
      model_version: childVersion,
      parent_model_version: parentVersion,
      training_mode: "INCREMENTAL",
      dataset_version: datasetVersion,
      lineage: childLineage,
      thresholds: FORGETTING_THRESHOLDS_V1,
    },
    result: {
      model_version: childVersion,
      initRows: split.init.X.length, newRows: split.new.X.length,
      before, after, forgetting,
      purgeBars: split.purges,
    },
    classification: forgetting.status === "CATASTROPHIC_FORGETTING" ? "CATASTROPHIC_FORGETTING" : forgetting.status === "OK" ? "FORGETTING_OK" : forgetting.status,
  });
  appendLifecycleRecord(scope, { at: now, event: "INC_TRAIN", model_version: childVersion, parent: parentVersion, forgetting: forgetting.status });

  return {
    scope,
    initModelVersion: parentVersion,
    updatedModelVersion: childVersion,
    initRows: split.init.X.length,
    newRows: split.new.X.length,
    initHoldout: before.old,
    newHoldoutBefore: before.new,
    oldHoldoutAfter: after.old,
    newHoldoutAfter: after.new,
    forgetting,
    datasetVersion,
  };
}

// ---------------------------------------------------------------------------
// compare — MODEL A (FULL on INIT+NEW) vs MODEL B (INCREMENTAL) on same OOS (§F)
// ---------------------------------------------------------------------------

export interface ComparisonOutcome {
  scope: string;
  oosRows: number;
  full: { auc: number | null; brier: number | null; acc: number; avgLabelNetPct: number };
  incremental: { auc: number | null; brier: number | null; acc: number; avgLabelNetPct: number };
  delta: { auc: number | null; brier: number | null; acc: number; avgLabelNetPct: number };
  gate: GateDecision | null;
}

function evalOos(m: IncModel, oos: { X: number[][]; y: number[]; rows: ReturnType<typeof buildDirectionRows>["rows"] }): ComparisonOutcome["full"] {
  const probs = oos.X.map((x) => incPredict(m, x));
  const auc = rocAucLocal(oos.y, probs);
  const brier = brierLocal(oos.y, probs);
  let correct = 0;
  for (let i = 0; i < probs.length; i++) if ((probs[i]! >= 0.5 ? 1 : 0) === oos.y[i]) correct++;
  // Label-implied strategy proxy: LONG when p≥0.5; net = (y?retDir:−retDir) − costs
  let net = 0;
  for (let i = 0; i < probs.length; i++) {
    const r = oos.rows[i]!;
    net += (probs[i]! >= 0.5 ? (r.y === 1 ? r.retDir : -r.retDir) : 0) * 100 - (probs[i]! >= 0.5 ? RT_PCT : 0);
  }
  return { auc, brier, acc: correct / Math.max(1, probs.length), avgLabelNetPct: net / Math.max(1, probs.length) };
}

export function compareFullVsIncremental(spec: ScopeSpec, now: string): ComparisonOutcome {
  const scope = scopeOf(spec);
  const split = buildSplit(spec);
  const cfg = { lr: 0.5, l2: 1e-4, epochs: 300 };
  // MODEL A: FULL retrain on INIT(train)+NEW(train) — zero-init, refit standardizer.
  const combinedX = [...split.init.X, ...split.new.X];
  const combinedY = [...split.init.y, ...split.new.y];
  const full = trainFull(combinedX, combinedY, MATRIX_FEATURE_NAMES, cfg);
  // MODEL B: incremental update of the SAVED init parent (loads from store → real lineage).
  const latest = latestModelVersion(scope);
  const parent = latest ? loadModel(scope, latest) : null;
  const incremental = parent
    ? incEpochs(parent.artifact, split.new.X, split.new.y, 120)
    : trainIncrementalPipeline(spec, now).updatedModelVersion === ""
      ? ((): IncModel => { throw new Error("unreachable"); })()
      : incEpochs(trainFull(split.init.X, split.init.y, MATRIX_FEATURE_NAMES, cfg), split.new.X, split.new.y, 120);

  const a = evalOos(full, split.oos);
  const b = evalOos(incremental, split.oos);
  const outcome: ComparisonOutcome = {
    scope,
    oosRows: split.oos.y.length,
    full: a,
    incremental: b,
    delta: {
      auc: a.auc != null && b.auc != null ? b.auc - a.auc : null,
      brier: a.brier != null && b.brier != null ? b.brier - a.brier : null,
      acc: b.acc - a.acc,
      avgLabelNetPct: b.avgLabelNetPct - a.avgLabelNetPct,
    },
    gate: null,
  };
  // §F/Rule 5 — report; gate only when a forgetting record exists for B.
  register({
    step: "COMPARE-22.1",
    suite: "INC-22-1",
    hypothesis: "FULL and INCREMENTAL learners are evaluated identically on the same untouched OOS block",
    config: {
      key: `${scope}|${LABEL}|FULL-vs-INC`,
      scope, training_modes: ["FULL", "INCREMENTAL"],
      dataset_version: datasetVersionOf(spec),
      split: { initRows: split.init.X.length, newRows: split.new.X.length, oosRows: split.oos.y.length, purges: split.purges },
      costs_pct_round_trip: RT_PCT,
    },
    result: { full: a, incremental: b, delta: outcome.delta },
    classification: "COMPARISON_RECORDED",
  });
  return outcome;
}

// ---------------------------------------------------------------------------

function main(): void {
  const [cmd, tf, market, symbol] = process.argv.slice(2);
  const now = new Date().toISOString();
  if (!tf || !market || !symbol || !ASSETS.includes(symbol)) {
    console.log(`usage: incremental.ts train|compare <1D|4H> <SPOT|FUTURES> <${ASSETS.join("|")}> [newFrac]`);
    process.exit(1);
  }
  const spec: ScopeSpec = { tf: tf as Timeframe, marketType: market as Market, symbol };
  if (cmd === "train") {
    const o = trainIncrementalPipeline(spec, now);
    console.log(JSON.stringify({
      scope: o.scope, init: o.initModelVersion, updated: o.updatedModelVersion,
      initRows: o.initRows, newRows: o.newRows, dataset: o.datasetVersion,
      forgetting: o.forgetting,
      windows: { oldHoldoutBefore: o.initHoldout, newHoldoutBefore: o.newHoldoutBefore, oldHoldoutAfter: o.oldHoldoutAfter, newHoldoutAfter: o.newHoldoutAfter },
    }, null, 1));
  } else if (cmd === "compare") {
    const o = compareFullVsIncremental(spec, now);
    console.log(JSON.stringify(o, null, 1));
  } else {
    console.log("usage: incremental.ts train|compare <TF> <MKT> <SYM>");
    process.exit(1);
  }
}
main();
