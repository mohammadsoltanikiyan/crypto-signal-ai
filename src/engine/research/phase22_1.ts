// Phase 22.1 — CONTINUOUS LEARNING GAP CLOSURE: pure engine module.
//
// Covers (mandate §E,§G,§I,§J,§L,§M,§N,§O + lifecycle state machine §I/§K):
//   • L2 lineage: training_mode FULL|INCREMENTAL, parent_model_version, hashes,
//     code_version — validateLineage() HARD-REJECTS missing lineage (§M test).
//   • Incremental logistic regression: warm-start SGD over a persisted model's
//     weights with a FROZEN standardizer (no refit → no silent rescaling), a
//     genuinely incremental update — NOT retraining from scratch (§E).
//   • Catastrophic-forgetting evaluator with documented thresholds (§G).
//   • Drift ladder NONE / MILD / SEVERE + decision (§N).
//   • Trigger taxonomy with per-trigger evaluation records (§J).
//   • Promotion gate v2 = Phase 22 PROMOTION_CRITERIA_V1 + forgetting + lineage
//     gates; automatic retraining never implies promotion (§E/Rule 5).
//   • Registry accounting: separate machine-verifiable counts (§L).
//   • Lifecycle state machine: pure, idempotent, resumable, failure-recorded
//     (§I/§K/R). The orchestrator (scripts/phase22/lifecycle.ts) applies steps.
//
// PRODUCER DISCIPLINE: everything here is deterministic and pure — no clocks, no
// random, no IO. Scripts supply `now` explicitly so evidence is reproducible.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import {
  PROMOTION_CRITERIA_V1,
  promotionDecision,
  type PromotionEvidence,
  type PromotionCriteria,
} from "./phase22";

export const PHASE_22_1_VERSION = "phase22.1-continuous-1.0.0";

// ---------------------------------------------------------------------------
// §E — training modes + L2 lineage
// ---------------------------------------------------------------------------

export type TrainingMode = "FULL" | "INCREMENTAL";

export interface Hashes {
  feature_schema: string;
  label_schema: string;
  hyperparameters: string;
}

export interface LineageV2 {
  model_version: string;
  training_mode: TrainingMode;
  parent_model_version: string | null; // null ONLY for the initial FULL run
  dataset_version: string;
  raw_manifest_ref: string; // data manifest / checksum file reference
  feature_version: string;
  label_version: string;
  code_version: string;
  training_config: Record<string, string | number>;
  hashes: Hashes;
  trained_at: string; // ISO timestamp (injected, not read from clock)
  trained_on_rows: number;
}

/** Step name → completion record. A step that threw records `error`. */
export type LifecycleStepStatus = "ok" | "error" | "skipped";

export interface LineageCheck {
  valid: boolean;
  missing: string[];
}

const REQUIRED_LINEAGE_FIELDS = [
  "model_version",
  "training_mode",
  "dataset_version",
  "raw_manifest_ref",
  "feature_version",
  "label_version",
  "code_version",
  "trained_at",
] as const;
// parent_model_version is NOT in the generic list: FULL runs legitimately have
// null parents. Its presence/absence is enforced by the mode-specific rules below.

/**
 * §M — a model may not exist without a complete lineage chain. Missing fields
 * are listed; the caller must REJECT (never auto-fill) — tested explicitly.
 */
export function validateLineage(l: Partial<LineageV2> | null | undefined): LineageCheck {
  const missing: string[] = [];
  if (!l) return { valid: false, missing: [...REQUIRED_LINEAGE_FIELDS] };
  for (const f of REQUIRED_LINEAGE_FIELDS) {
    const v = (l as Record<string, unknown>)[f];
    if (v === undefined || v === null || v === "") missing.push(f);
  }
  if (l.training_mode === "INCREMENTAL" && !l.parent_model_version)
    missing.push("parent_model_version(INCREMENTAL requires a parent)");
  if (l.training_mode === "FULL" && l.parent_model_version)
    missing.push("parent_model_version(FULL runs must not declare a parent)");
  if (l.hashes) {
    for (const h of ["feature_schema", "label_schema", "hyperparameters"] as const)
      if (!l.hashes[h]) missing.push(`hashes.${h}`);
  } else missing.push("hashes");
  return { valid: missing.length === 0, missing };
}

// ---------------------------------------------------------------------------
// §E — real incremental logistic regression (warm-start SGD)
// ---------------------------------------------------------------------------

export interface IncModel {
  model_version: string;
  weights: number[];
  bias: number;
  /** Frozen at init — incremental updates NEVER rescale features. */
  standardizer: { mean: number[]; std: number[] };
  featureNames: string[];
  config: { lr: number; l2: number; epochs: number };
  trainedOn: { rows: number; positives: number; negatives: number };
  /** Number of incremental updates applied after init. */
  updates: number;
}

function sigmoid(z: number): number {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

/** Frozen-standardizer transform (init-fitted mean/std; updates reuse it). */
export function incTransform(m: IncModel, x: number[]): number[] {
  return x.map((v, j) => {
    const sd = m.standardizer.std[j] ?? 1;
    return sd > 1e-12 ? (v - (m.standardizer.mean[j] ?? 0)) / sd : 0;
  });
}

/** trainFull — initial model: zero-init full-batch GD + fitted standardizer. */
export function trainFull(
  X: number[][],
  y: number[],
  featureNames: string[],
  cfg: { lr: number; l2: number; epochs: number } = { lr: 0.5, l2: 1e-4, epochs: 300 },
): IncModel {
  if (X.length === 0 || X.length !== y.length) throw new Error("INC_INVALID: X/y empty or length mismatch");
  const d = X[0]!.length;
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  for (let j = 0; j < d; j++) {
    let s = 0;
    for (let i = 0; i < X.length; i++) s += X[i]![j]!;
    mean[j] = s / X.length;
    let v = 0;
    for (let i = 0; i < X.length; i++) v += (X[i]![j]! - mean[j]) ** 2;
    std[j] = Math.sqrt(v / Math.max(1, X.length - 1));
  }
  const model: IncModel = {
    model_version: "pending",
    weights: new Array<number>(d).fill(0),
    bias: 0,
    standardizer: { mean, std },
    featureNames: [...featureNames],
    config: { ...cfg },
    // Zero-initialized: the final full-batch pass below accumulates the true
    // counts exactly once (trainFull must NOT double-count its own rows).
    trainedOn: { rows: 0, positives: 0, negatives: 0 },
    updates: 0,
  };
  const trained = incEpochs(model, X, y, cfg.epochs);
  // The init pass is part of FULL training, not an incremental update.
  return { ...trained, updates: 0 };
}

/** One SGD pass-set over a batch, warm-starting from the given weights. */
export function incEpochs(m: IncModel, X: number[][], y: number[], epochs: number): IncModel {
  const Xs = X.map((r) => incTransform(m, r));
  let w = [...m.weights];
  let b = m.bias;
  const d = w.length;
  const n = Xs.length;
  for (let e = 0; e < epochs; e++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      const xi = Xs[i]!;
      for (let j = 0; j < d; j++) z += w[j]! * xi[j]!;
      const err = sigmoid(z) - y[i]!;
      for (let j = 0; j < d; j++) gw[j]! += err * xi[j]!;
      gb += err;
    }
    const nextW = new Array<number>(d);
    for (let j = 0; j < d; j++) nextW[j] = w[j]! - m.config.lr * (gw[j]! / n + m.config.l2 * w[j]!);
    b = b - m.config.lr * (gb / n);
    w = nextW;
  }
  return {
    ...m,
    weights: w,
    bias: b,
    trainedOn: {
      rows: m.trainedOn.rows + n,
      positives: m.trainedOn.positives + y.filter((v) => v === 1).length,
      negatives: m.trainedOn.negatives + y.filter((v) => v === 0).length,
    },
    updates: m.updates + 1,
  };
}

export function incPredict(m: IncModel, x: number[]): number {
  let z = m.bias;
  const xs = incTransform(m, x);
  for (let j = 0; j < m.weights.length; j++) z += m.weights[j]! * xs[j]!;
  return sigmoid(z);
}

// ---------------------------------------------------------------------------
// §G — catastrophic forgetting (thresholds documented, env-tunable defaults)
// ---------------------------------------------------------------------------

export const FORGETTING_THRESHOLDS_V1 = {
  version: "forgetting-thresholds-1.0.0",
  /** Max allowed drop in OLD-window AUC after an incremental update. */
  MAX_ALLOWED_OLD_AUC_DROP: 0.02,
  /** Max allowed worsening of OLD-window avgNet per trade (percentage points). */
  MAX_ALLOWED_OLD_RETURN_DROP_PCT: 0.10,
  /** Max allowed increase in OLD-window Brier score (calibration degradation). */
  MAX_ALLOWED_CALIBRATION_DEGRADATION: 0.01,
  /** Incremental update must improve NEW-window AUC by at least this much. */
  MIN_NEW_AUC_IMPROVEMENT: 0.0,
} as const;

export interface WindowEval {
  auc: number | null;
  avgNetPct: number;
  brier: number | null;
  n: number;
}

export interface ForgettingCheck {
  status: "OK" | "DEGRADED" | "CATASTROPHIC_FORGETTING" | "INSUFFICIENT_DATA";
  oldAucDrop: number | null;
  oldReturnDropPct: number | null;
  oldCalibrationDegradation: number | null;
  newAucImprovement: number | null;
  blockers: string[];
}

/**
 * §G — compare OLD/NEW window performance before vs after an incremental update.
 * Drops are BEFORE minus AFTER (positive = degradation, e.g. AUC fell); Brier
 * degradation is AFTER minus BEFORE (positive = calibration worsened).
 * CATASTROPHIC_FORGETTING ⇒ the model must fail promotion.
 */
export function forgettingCheck(
  before: { old: WindowEval; new: WindowEval },
  after: { old: WindowEval; new: WindowEval },
  t: typeof FORGETTING_THRESHOLDS_V1 = FORGETTING_THRESHOLDS_V1,
): ForgettingCheck {
  const minOld = Math.min(before.old.n, after.old.n, before.new.n, after.new.n);
  if (minOld < 30) {
    return { status: "INSUFFICIENT_DATA", oldAucDrop: null, oldReturnDropPct: null, oldCalibrationDegradation: null, newAucImprovement: null, blockers: [`window rows < 30 (min ${minOld})`] };
  }
  const oldAucDrop = before.old.auc != null && after.old.auc != null ? before.old.auc - after.old.auc : null;
  const oldReturnDrop = after.old.avgNetPct != null && before.old.avgNetPct != null ? before.old.avgNetPct - after.old.avgNetPct : null;
  const oldCalDeg = before.old.brier != null && after.old.brier != null ? after.old.brier - before.old.brier : null;
  const newAucImp = before.new.auc != null && after.new.auc != null ? after.new.auc - before.new.auc : null;

  const blockers: string[] = [];
  if (oldAucDrop != null && oldAucDrop > t.MAX_ALLOWED_OLD_AUC_DROP)
    blockers.push(`OLD AUC dropped ${oldAucDrop.toFixed(4)} > ${t.MAX_ALLOWED_OLD_AUC_DROP}`);
  if (oldReturnDrop != null && oldReturnDrop > t.MAX_ALLOWED_OLD_RETURN_DROP_PCT)
    blockers.push(`OLD avgNet dropped ${oldReturnDrop.toFixed(3)}pp > ${t.MAX_ALLOWED_OLD_RETURN_DROP_PCT}pp`);
  if (oldCalDeg != null && oldCalDeg > t.MAX_ALLOWED_CALIBRATION_DEGRADATION)
    blockers.push(`OLD Brier worsened ${oldCalDeg.toFixed(4)} > ${t.MAX_ALLOWED_CALIBRATION_DEGRADATION}`);
  if (newAucImp != null && newAucImp < t.MIN_NEW_AUC_IMPROVEMENT)
    blockers.push(`NEW AUC did not improve (${newAucImp.toFixed(4)} < ${t.MIN_NEW_AUC_IMPROVEMENT})`);

  const severe = blockers.filter((b) => b.startsWith("OLD")).length >= 2;
  return {
    status: blockers.length === 0 ? "OK" : severe ? "CATASTROPHIC_FORGETTING" : "DEGRADED",
    oldAucDrop, oldReturnDropPct: oldReturnDrop, oldCalibrationDegradation: oldCalDeg, newAucImprovement: newAucImp,
    blockers,
  };
}

// ---------------------------------------------------------------------------
// §N — drift ladder (NONE / MILD / SEVERE) + decision
// ---------------------------------------------------------------------------

export const DRIFT_LEVELS_V1 = {
  version: "drift-levels-1.0.0",
  /** MILD lower bound: monitored, no action forced. */
  MILD_PSI: 0.10,
  /** SEVERE lower bound: forces EVALUATE_FIRST in the lifecycle. */
  SEVERE_PSI: 0.25,
} as const;

export type DriftLevel = "NONE" | "MILD" | "SEVERE";

export function driftLevel(maxPsi: number): DriftLevel {
  if (!Number.isFinite(maxPsi) || maxPsi < 0) return "NONE";
  if (maxPsi >= DRIFT_LEVELS_V1.SEVERE_PSI) return "SEVERE";
  if (maxPsi >= DRIFT_LEVELS_V1.MILD_PSI) return "MILD";
  return "NONE";
}

export interface DriftVerdict {
  level: DriftLevel;
  maxPsi: number;
  flaggedFeatures: string[];
  classPsi: number | null;
  /** Lifecycle action implied by the level (promotion is never granted by drift). */
  decision: "PROCEED" | "MONITOR" | "EVALUATE_FIRST";
}

export function driftVerdict(
  events: { feature: string | null; psi: number; verdict: string }[],
  classPsi: number | null,
): DriftVerdict {
  const flagged = events.filter((e) => e.verdict === "FLAGGED");
  const candidates = flagged.map((e) => e.psi);
  if (classPsi != null && Number.isFinite(classPsi)) candidates.push(classPsi);
  const maxPsi = candidates.length ? Math.max(...candidates) : 0;
  const level = driftLevel(maxPsi);
  return {
    level,
    maxPsi,
    flaggedFeatures: flagged.map((e) => e.feature ?? "?"),
    classPsi,
    decision: level === "SEVERE" ? "EVALUATE_FIRST" : level === "MILD" ? "MONITOR" : "PROCEED",
  };
}

// ---------------------------------------------------------------------------
// §J — trigger taxonomy
// ---------------------------------------------------------------------------

export type TriggerType =
  | "MANUAL"
  | "DAILY"
  | "WEEKLY"
  | "MONTHLY"
  | "NEW_DATA_THRESHOLD"
  | "DRIFT"
  | "PERFORMANCE_DEGRADATION"
  | "HYBRID";

export interface TriggerState {
  newCandles: number;
  newCandleThreshold: number;
  driftLevel: DriftLevel;
  /** Bars (candles) since the current model was trained. */
  barsSinceTrain: number;
  scheduledIntervalBars: number;
  /** OOS AUC of the current model on the newest window (null = not evaluated). */
  currentOosAuc: number | null;
  performanceAucFloor: number;
  lastTrainAt: string | null;
  now: string;
}

export interface TriggerDecision {
  fired: boolean;
  trigger_type: TriggerType;
  trigger_reason: string;
  timestamp: string;
}

/** Pure trigger evaluation — each type independently testable (§J). */
export function evaluateTrigger(type: TriggerType, s: TriggerState): TriggerDecision {
  const at = s.now;
  const perfDeg = s.currentOosAuc != null && s.currentOosAuc < s.performanceAucFloor;
  const driftFire = s.driftLevel === "SEVERE";
  const dataFire = s.newCandles >= s.newCandleThreshold;
  const schedFire = s.barsSinceTrain >= s.scheduledIntervalBars && s.newCandles > 0;
  const days = s.lastTrainAt ? (Date.parse(at) - Date.parse(s.lastTrainAt)) / 86_400_000 : Infinity;
  const cadence = type === "DAILY" ? 1 : type === "WEEKLY" ? 7 : type === "MONTHLY" ? 30 : Infinity;

  const yes = (reason: string): TriggerDecision => ({ fired: true, trigger_type: type, trigger_reason: reason, timestamp: at });
  const no = (reason: string): TriggerDecision => ({ fired: false, trigger_type: type, trigger_reason: reason, timestamp: at });

  switch (type) {
    case "MANUAL":
      return yes("manual request");
    case "DAILY":
    case "WEEKLY":
    case "MONTHLY":
      return days >= cadence && s.newCandles > 0
        ? yes(`${days.toFixed(2)}d since last train ≥ ${cadence}d cadence with ${s.newCandles} new candles`)
        : no(`cadence not reached (${Number.isFinite(days) ? days.toFixed(2) : "∞"}d < ${cadence}d) or no new data`);
    case "NEW_DATA_THRESHOLD":
      return dataFire ? yes(`${s.newCandles} ≥ threshold ${s.newCandleThreshold}`) : no(`${s.newCandles} < threshold ${s.newCandleThreshold}`);
    case "DRIFT":
      return driftFire ? yes(`drift level ${s.driftLevel}`) : no(`drift level ${s.driftLevel} below SEVERE`);
    case "PERFORMANCE_DEGRADATION":
      return perfDeg
        ? yes(`OOS AUC ${s.currentOosAuc?.toFixed(4)} < floor ${s.performanceAucFloor}`)
        : no(s.currentOosAuc == null ? "no OOS evaluation for current model" : `OOS AUC ${s.currentOosAuc?.toFixed(4)} ≥ floor ${s.performanceAucFloor}`);
    case "HYBRID":
      if (driftFire) return yes("HYBRID: severe drift");
      if (perfDeg) return yes("HYBRID: performance degradation");
      if (schedFire) return yes(`HYBRID: scheduled interval (${s.barsSinceTrain} ≥ ${s.scheduledIntervalBars} bars, +${s.newCandles} new)`);
      if (dataFire) return yes(`HYBRID: data threshold (${s.newCandles} ≥ ${s.newCandleThreshold})`);
      return no("HYBRID: no sub-trigger fired");
  }
}

// ---------------------------------------------------------------------------
// §O — promotion gate v2 (Champion/Challenger/rollback) — Rule 5: a trained
// model is a CHALLENGER candidate only; the gate decides, never the trainer.
// ---------------------------------------------------------------------------

export interface ChallengerEvidence {
  phase22: PromotionEvidence;
  forgetting: ForgettingCheck | null;
  lineage: LineageCheck;
  datasetAfter: string;
  datasetBefore: string;
}

export interface GateDecision {
  promoted: boolean;
  role: "CHALLENGER" | "PROMOTED" | "REJECTED";
  blockers: string[];
  gate_version: string;
}

export function promotionGateV2(
  e: ChallengerEvidence,
  base: PromotionCriteria = PROMOTION_CRITERIA_V1,
): GateDecision {
  const v1 = promotionDecision(e.phase22, base);
  const blockers = [...v1.blockers];
  if (e.forgetting) {
    if (e.forgetting.status === "CATASTROPHIC_FORGETTING") blockers.push("CATASTROPHIC_FORGETTING");
    else if (e.forgetting.status === "INSUFFICIENT_DATA") blockers.push(`forgetting check insufficient: ${e.forgetting.blockers[0] ?? "windows too small"}`);
    else if (e.forgetting.status === "DEGRADED") blockers.push(...e.forgetting.blockers.map((b) => `forgetting: ${b}`));
  } else blockers.push("forgetting check missing (cannot promote without §G evidence)");
  if (!e.lineage.valid) blockers.push(`lineage invalid: missing ${e.lineage.missing.join(", ")}`);
  if (e.datasetAfter === e.datasetBefore) blockers.push("dataset version unchanged since Champion (nothing new learned)");
  // Role semantics: outright criteria FAILURE (v1 fail or catastrophic
  // forgetting) ⇒ REJECTED. Incomplete evidence (missing §G, bad lineage,
  // stale dataset) while v1 criteria pass ⇒ stays CHALLENGER pending evidence.
  const v1Failed = !v1.promoted;
  const catastrophic = e.forgetting?.status === "CATASTROPHIC_FORGETTING";
  return {
    promoted: blockers.length === 0,
    role: blockers.length === 0 ? "PROMOTED" : catastrophic || v1Failed ? "REJECTED" : "CHALLENGER",
    blockers,
    gate_version: "promotion-gate-2.0.0",
  };
}

/** Rollback: Champion B reverts to prior Champion A (lineage walk, §O). */
export function rollbackDecision(
  champion: { model_version: string; dataset_version: string } | null,
  priorChampion: { model_version: string; dataset_version: string } | null,
  regression: { detected: boolean; reason: string },
): { rolledBack: boolean; championNow: string | null; reason: string } {
  if (!regression.detected) return { rolledBack: false, championNow: champion?.model_version ?? null, reason: "no regression flagged" };
  if (!priorChampion) return { rolledBack: false, championNow: champion?.model_version ?? null, reason: `regression flagged (${regression.reason}) but no prior Champion exists — Champion set to NONE is an operator decision` };
  return { rolledBack: true, championNow: priorChampion.model_version, reason: `rollback ${champion?.model_version} → ${priorChampion.model_version}: ${regression.reason}` };
}

// ---------------------------------------------------------------------------
// §L — registry accounting (separate counts, never one number)
// ---------------------------------------------------------------------------

export interface RegistryAccounting {
  REGISTRY_RECORDS: number;
  TRAINING_RUNS: number;
  UNIQUE_MODEL_VERSIONS: number;
  VOID_RECORDS: number;
  LIFECYCLE_RUNS: number;
  PROMOTION_EVENTS: number;
  REJECTED_MODELS: number;
  CHALLENGER_MODELS: number;
  CHAMPION_MODELS: number;
}

export interface AccountingRecord {
  suite?: string;
  classification?: string;
  result?: Record<string, unknown>;
  config?: Record<string, unknown>;
}

export function registryAccounting(records: AccountingRecord[]): RegistryAccounting {
  const modelVersions = new Set<string>();
  let trainingRuns = 0;
  let voids = 0;
  let lifecycle = 0;
  let promotions = 0;
  let rejected = 0;
  let challengers = 0;
  let champions = 0;
  for (const r of records) {
    if (r.suite === "EXP-22-A-VOID" || r.classification === "VOID") voids++;
    if (r.suite === "LIFECYCLE-22-1") {
      lifecycle++;
      const res = (r.result ?? {}) as { role?: string; event?: string; action?: string };
      if (res.event === "PROMOTION" || res.action === "PROMOTED" || res.role === "PROMOTED") promotions++;
      if (res.role === "REJECTED" || res.action === "REJECTED") rejected++;
      if (res.role === "CHALLENGER") challengers++;
      if (res.event === "CHAMPION_SET" || res.action === "CHAMPION_SET") champions++;
      continue;
    }
    if (r.suite === "EXP-22-B" || r.suite === "INC-22-1") {
      trainingRuns++;
      const mv = (r.result as { model_version?: string } | undefined)?.model_version
        ?? (r.config as { model_version?: string } | undefined)?.model_version;
      if (typeof mv === "string" && mv) modelVersions.add(mv);
    }
  }
  return {
    REGISTRY_RECORDS: records.length,
    TRAINING_RUNS: trainingRuns,
    UNIQUE_MODEL_VERSIONS: modelVersions.size,
    VOID_RECORDS: voids,
    LIFECYCLE_RUNS: lifecycle,
    PROMOTION_EVENTS: promotions,
    REJECTED_MODELS: rejected,
    CHALLENGER_MODELS: challengers,
    CHAMPION_MODELS: champions,
  };
}

// ---------------------------------------------------------------------------
// §I/§K/§R — lifecycle state machine (pure; orchestrator applies effects)
// ---------------------------------------------------------------------------

export type LifecycleStage =
  | "WAKE"
  | "INGEST"
  | "DEDUP"
  | "VERSION"
  | "POLICY"
  | "TRAIN"
  | "VALIDATE"
  | "DRIFT"
  | "FORGETTING"
  | "COMPARE"
  | "GATE"
  | "RECORD"
  | "DONE";

export const LIFECYCLE_ORDER: LifecycleStage[] = [
  "WAKE", "INGEST", "DEDUP", "VERSION", "POLICY", "TRAIN", "VALIDATE",
  "DRIFT", "FORGETTING", "COMPARE", "GATE", "RECORD", "DONE",
];

export interface LifecycleState {
  lifecycle_id: string;
  scope: string;
  stage: LifecycleStage;
  /** Idempotency: the dataset version this lifecycle already consumed. */
  consumed_dataset_version: string | null;
  /** Model version produced by this lifecycle (null until TRAIN completes). */
  model_version: string | null;
  policy_decision: "RETRAIN_NOW" | "SKIP" | "EVALUATE_FIRST" | "BACKOFF" | null;
  trigger: TriggerDecision | null;
  error: { stage: LifecycleStage; message: string } | null;
  attempts: number;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
}

export function newLifecycle(id: string, scope: string, now: string): LifecycleState {
  return {
    lifecycle_id: id,
    scope,
    stage: "WAKE",
    consumed_dataset_version: null,
    model_version: null,
    policy_decision: null,
    trigger: null,
    error: null,
    attempts: 0,
    started_at: now,
    updated_at: now,
    finished_at: null,
  };
}

/** Advance one stage. `fail` injects a recorded failure (§K) without throwing. */
export function advance(
  s: LifecycleState,
  now: string,
  patch: Partial<LifecycleState> = {},
): LifecycleState {
  const i = LIFECYCLE_ORDER.indexOf(s.stage);
  const next = LIFECYCLE_ORDER[Math.min(i + 1, LIFECYCLE_ORDER.length - 1)]!;
  return { ...s, ...patch, stage: next, updated_at: now };
}

export function failStage(s: LifecycleState, message: string, now: string): LifecycleState {
  return {
    ...s,
    stage: "DONE",
    error: { stage: s.stage, message },
    attempts: s.attempts + 1,
    updated_at: now,
    finished_at: now,
  };
}

/** §I idempotency: a lifecycle that already consumed this dataset version must
 *  SKIP training entirely — re-running without new data never retrains. */
export function shouldSkip(
  s: LifecycleState,
  currentDatasetVersion: string,
): { skip: boolean; reason: string } {
  if (s.finished_at && !s.error) return { skip: true, reason: `lifecycle ${s.lifecycle_id} already completed at ${s.finished_at}` };
  if (s.consumed_dataset_version === currentDatasetVersion && s.model_version)
    return { skip: true, reason: `dataset ${currentDatasetVersion} already consumed by lifecycle ${s.lifecycle_id} (model ${s.model_version})` };
  return { skip: false, reason: "no completed lifecycle for this dataset version" };
}
