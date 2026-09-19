// Phase 22.1 — unit tests for the pure engine (src/engine/research/phase22_1.ts).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  validateLineage, trainFull, incEpochs, incPredict,
  forgettingCheck, FORGETTING_THRESHOLDS_V1,
  driftLevel, driftVerdict, DRIFT_LEVELS_V1,
  evaluateTrigger,
  promotionGateV2, rollbackDecision,
  registryAccounting,
  newLifecycle, advance, failStage, shouldSkip, LIFECYCLE_ORDER,
  type LineageV2, type ChallengerEvidence,
} from "./phase22_1";

const T = "2026-09-19T00:00:00.000Z";

function goodLineage(mode: "FULL" | "INCREMENTAL" = "FULL"): LineageV2 {
  return {
    model_version: "m1",
    training_mode: mode,
    parent_model_version: mode === "INCREMENTAL" ? "m0" : null,
    dataset_version: "dataset-v1.2.0",
    raw_manifest_ref: "data/manifests/checksums.jsonl#x",
    feature_version: "matrix-features-3.0.0",
    label_version: "dir-A-forward-N-1.0.0",
    code_version: "phase22.1-continuous-1.0.0",
    training_config: { lr: 0.5, l2: 1e-4, epochs: 300 },
    hashes: { feature_schema: "a", label_schema: "b", hyperparameters: "c" },
    trained_at: T,
    trained_on_rows: 100,
  };
}

// Deterministic tiny dataset: x0 strongly predicts y.
function makeData(n: number, shift = 0): { X: number[][]; y: number[] } {
  const X: number[][] = [];
  const y: number[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = (i % 2 === 0 ? 1 : -1) + shift;
    X.push([x0, (i * 37 % 100) / 100]);
    y.push(x0 + Math.sin(i) > 0 ? 1 : 0);
  }
  return { X, y };
}

describe("phase22_1 — §M lineage validation", () => {
  test("complete FULL lineage is valid; complete INCREMENTAL lineage is valid", () => {
    expect(validateLineage(goodLineage("FULL")).valid).toBe(true);
    expect(validateLineage(goodLineage("INCREMENTAL")).valid).toBe(true);
  });
  test("REJECTED: missing lineage is invalid with the full missing list", () => {
    const c = validateLineage(null);
    expect(c.valid).toBe(false);
    expect(c.missing.length).toBeGreaterThanOrEqual(8);
  });
  test("REJECTED: INCREMENTAL without a parent names the exact violation", () => {
    const l = goodLineage("INCREMENTAL");
    l.parent_model_version = null;
    const c = validateLineage(l);
    expect(c.valid).toBe(false);
    expect(c.missing.some((m) => m.startsWith("parent_model_version"))).toBe(true);
  });
  test("REJECTED: FULL with a parent is invalid (FULL means from-scratch)", () => {
    const l = goodLineage("FULL");
    (l as { parent_model_version: string | null }).parent_model_version = "m0";
    const c = validateLineage(l);
    expect(c.valid).toBe(false);
  });
  test("REJECTED: missing hashes listed per-field", () => {
    const l = goodLineage("FULL");
    l.hashes.label_schema = "";
    const c = validateLineage(l);
    expect(c.valid).toBe(false);
    expect(c.missing).toContain("hashes.label_schema");
  });
});

describe("phase22_1 — §E real incremental learning", () => {
  test("trainFull then incEpochs CHANGES weights (warm start), never re-initializes", () => {
    const { X, y } = makeData(400);
    const m0 = trainFull(X, y, ["x0", "x1"]);
    const w0 = [...m0.weights];
    const { X: X2, y: y2 } = makeData(200, 0.5);
    const m1 = incEpochs(m0, X2, y2, 50);
    expect(m1.weights.some((w, j) => w !== w0[j])).toBe(true);
    expect(m1.updates).toBe(m0.updates + 1);
    expect(m1.trainedOn.rows).toBe(m0.trainedOn.rows + 200);
  });
  test("frozen standardizer: updates do not rescale features", () => {
    const { X, y } = makeData(300);
    const m0 = trainFull(X, y, ["x0", "x1"]);
    const { X: X2, y: y2 } = makeData(150, 2);
    const m1 = incEpochs(m0, X2, y2, 30);
    expect(m1.standardizer).toBe(m0.standardizer);
  });
  test("incremental model actually predicts (bounded probabilities)", () => {
    const { X, y } = makeData(300);
    const m = incEpochs(trainFull(X, y, ["x0", "x1"]), X.slice(0, 50), y.slice(0, 50), 40);
    const p = incPredict(m, X[0]!);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1);
  });
  test("trainedOn counters accumulate across updates", () => {
    const { X, y } = makeData(200);
    let m = trainFull(X, y, ["x0", "x1"]);
    const rows0 = m.trainedOn.rows;
    m = incEpochs(m, X, y, 10);
    m = incEpochs(m, X, y, 10);
    expect(m.trainedOn.rows).toBe(rows0 + 400);
    expect(m.updates).toBe(2);
  });
});

const we = (auc: number | null, avgNet: number, brier: number | null, n: number) => ({ auc, avgNetPct: avgNet, brier, n });

describe("phase22_1 — §G catastrophic forgetting", () => {
  const B = { old: we(0.60, 0.20, 0.60, 100), new: we(0.55, 0.10, 0.65, 100) };
  test("no degradation → OK", () => {
    const A = { old: we(0.60, 0.20, 0.60, 100), new: we(0.60, 0.10, 0.65, 100) };
    expect(forgettingCheck(B, A).status).toBe("OK");
  });
  test("mild OLD AUC drop within threshold → OK (not flagged)", () => {
    const A = { old: we(0.585, 0.20, 0.60, 100), new: we(0.60, 0.10, 0.65, 100) };
    expect(forgettingCheck(B, A).status).toBe("OK");
  });
  test("OLD AUC drop beyond MAX_ALLOWED_OLD_AUC_DROP → blocker recorded", () => {
    const A = { old: we(0.55, 0.20, 0.60, 100), new: we(0.62, 0.10, 0.65, 100) };
    const c = forgettingCheck(B, A);
    expect(c.status).toBe("DEGRADED");
    expect(c.blockers[0]).toContain("OLD AUC dropped");
  });
  test("two OLD degradations ⇒ CATASTROPHIC_FORGETTING (must fail promotion)", () => {
    const A = { old: we(0.50, 0.02, 0.65, 100), new: we(0.65, 0.30, 0.60, 100) };
    const c = forgettingCheck(B, A);
    expect(c.status).toBe("CATASTROPHIC_FORGETTING");
    expect(c.blockers.length).toBeGreaterThanOrEqual(2);
  });
  test("NEW not improving is a blocker but alone is DEGRADED, not catastrophic", () => {
    const A = { old: we(0.60, 0.20, 0.60, 100), new: we(0.50, 0.10, 0.65, 100) };
    const c = forgettingCheck(B, A);
    expect(c.status).toBe("DEGRADED");
    expect(c.blockers[0]).toContain("NEW AUC");
  });
  test("tiny windows → INSUFFICIENT_DATA (no fabricated verdict)", () => {
    const S = { old: we(0.6, 0.2, 0.6, 10), new: we(0.6, 0.1, 0.6, 10) };
    expect(forgettingCheck(S, S).status).toBe("INSUFFICIENT_DATA");
  });
  test("thresholds are documented constants, not magic numbers", () => {
    expect(FORGETTING_THRESHOLDS_V1.version).toBe("forgetting-thresholds-1.0.0");
    expect(FORGETTING_THRESHOLDS_V1.MAX_ALLOWED_OLD_AUC_DROP).toBe(0.02);
  });
});

describe("phase22_1 — §N drift ladder", () => {
  test("level boundaries exact", () => {
    expect(driftLevel(0)).toBe("NONE");
    expect(driftLevel(0.099)).toBe("NONE");
    expect(driftLevel(DRIFT_LEVELS_V1.MILD_PSI)).toBe("MILD");
    expect(driftLevel(0.24)).toBe("MILD");
    expect(driftLevel(DRIFT_LEVELS_V1.SEVERE_PSI)).toBe("SEVERE");
    expect(driftLevel(NaN)).toBe("NONE");
  });
  test("verdict maps levels to PROCEED/MONITOR/EVALUATE_FIRST and lists flagged features", () => {
    const v0 = driftVerdict([{ feature: "f1", psi: 0.01, verdict: "OK" }], 0.02);
    expect(v0.decision).toBe("PROCEED");
    const v1 = driftVerdict([{ feature: "f1", psi: 0.15, verdict: "FLAGGED" }], null);
    expect(v1.decision).toBe("MONITOR");
    expect(v1.flaggedFeatures).toEqual(["f1"]);
    const v2 = driftVerdict([{ feature: "f1", psi: 0.9, verdict: "FLAGGED" }], 0.3);
    expect(v2.decision).toBe("EVALUATE_FIRST");
    expect(v2.maxPsi).toBe(0.9);
  });
  test("drift never grants promotion — decision ladder only gates lifecycle flow", () => {
    const v = driftVerdict([], null);
    expect(v.decision).toBe("PROCEED");
    expect("promoted" in v).toBe(false);
  });
});

describe("phase22_1 — §J triggers (each independently testable)", () => {
  const base = {
    newCandles: 0, newCandleThreshold: 60, driftLevel: "NONE" as const,
    barsSinceTrain: 0, scheduledIntervalBars: 180,
    currentOosAuc: null, performanceAucFloor: 0.5,
    lastTrainAt: null, now: T,
  };
  test("MANUAL always fires", () => {
    expect(evaluateTrigger("MANUAL", base).fired).toBe(true);
  });
  test("DAILY fires only after ≥1 day with new data", () => {
    expect(evaluateTrigger("DAILY", { ...base, lastTrainAt: T }).fired).toBe(false);
    expect(evaluateTrigger("DAILY", { ...base, lastTrainAt: "2026-09-17T00:00:00.000Z", newCandles: 5 }).fired).toBe(true);
  });
  test("WEEKLY/MONTHLY cadences differ", () => {
    const fiveDays = { ...base, lastTrainAt: "2026-09-14T00:00:00.000Z", newCandles: 1 };
    expect(evaluateTrigger("WEEKLY", fiveDays).fired).toBe(false);
    expect(evaluateTrigger("MONTHLY", fiveDays).fired).toBe(false);
    const fortyDays = { ...base, lastTrainAt: "2026-08-10T00:00:00.000Z", newCandles: 1 };
    expect(evaluateTrigger("MONTHLY", fortyDays).fired).toBe(true);
  });
  test("NEW_DATA_THRESHOLD uses the configured threshold", () => {
    expect(evaluateTrigger("NEW_DATA_THRESHOLD", { ...base, newCandles: 59 }).fired).toBe(false);
    expect(evaluateTrigger("NEW_DATA_THRESHOLD", { ...base, newCandles: 60 }).fired).toBe(true);
  });
  test("DRIFT fires only on SEVERE", () => {
    expect(evaluateTrigger("DRIFT", { ...base, driftLevel: "MILD" }).fired).toBe(false);
    expect(evaluateTrigger("DRIFT", { ...base, driftLevel: "SEVERE" }).fired).toBe(true);
  });
  test("PERFORMANCE_DEGRADATION compares OOS AUC to the floor", () => {
    expect(evaluateTrigger("PERFORMANCE_DEGRADATION", { ...base, currentOosAuc: 0.51 }).fired).toBe(false);
    expect(evaluateTrigger("PERFORMANCE_DEGRADATION", { ...base, currentOosAuc: 0.49 }).fired).toBe(true);
  });
  test("HYBRID priority: drift > performance > scheduled > data", () => {
    const all = { ...base, driftLevel: "SEVERE" as const, currentOosAuc: 0.4, barsSinceTrain: 999, newCandles: 999 };
    const d = evaluateTrigger("HYBRID", all);
    expect(d.trigger_reason).toContain("drift");
  });
  test("every decision carries trigger_type + timestamp for the registry", () => {
    const d = evaluateTrigger("NEW_DATA_THRESHOLD", { ...base, newCandles: 100 });
    expect(d.trigger_type).toBe("NEW_DATA_THRESHOLD");
    expect(d.timestamp).toBe(T);
    expect(d.trigger_reason.length).toBeGreaterThan(0);
  });
});

describe("phase22_1 — §O promotion gate v2 + rollback", () => {
  const goodPhase22 = { pooledAuc: 0.6, netPctPerTrade: 0.2, netCi95: [0.05, 0.4] as [number, number], positiveScopeShare: 0.8, maxDrawdownPct: -10, crossAssetConsistent: true, crossTimeframeConsistent: true, leakageAuditClean: true };
  const okForget = { status: "OK" as const, oldAucDrop: 0, oldReturnDropPct: 0, oldCalibrationDegradation: 0, newAucImprovement: 0.01, blockers: [] };
  const ev = (over: Partial<ChallengerEvidence> = {}): ChallengerEvidence => ({
    phase22: goodPhase22,
    forgetting: okForget,
    lineage: { valid: true, missing: [] },
    datasetAfter: "v2", datasetBefore: "v1",
    ...over,
  });
  test("strong challenger on new data promotes", () => {
    expect(promotionGateV2(ev()).promoted).toBe(true);
    expect(promotionGateV2(ev()).role).toBe("PROMOTED");
  });
  test("Rule 5: training without §G evidence can NEVER promote", () => {
    const d = promotionGateV2(ev({ forgetting: null }));
    expect(d.promoted).toBe(false);
    expect(d.role).toBe("CHALLENGER");
    expect(d.blockers.some((b) => b.includes("forgetting check missing"))).toBe(true);
  });
  test("CATASTROPHIC_FORGETTING fails the gate (and is REJECTED, not parked)", () => {
    const cat = { status: "CATASTROPHIC_FORGETTING" as const, oldAucDrop: 0.1, oldReturnDropPct: 0.2, oldCalibrationDegradation: 0.02, newAucImprovement: 0.1, blockers: ["x", "y"] };
    const d = promotionGateV2(ev({ forgetting: cat }));
    expect(d.promoted).toBe(false);
    expect(d.role).toBe("REJECTED");
    expect(d.blockers).toContain("CATASTROPHIC_FORGETTING");
  });
  test("missing lineage blocks promotion", () => {
    const d = promotionGateV2(ev({ lineage: { valid: false, missing: ["trained_at"] } }));
    expect(d.promoted).toBe(false);
    expect(d.blockers[0]).toContain("lineage invalid");
  });
  test("unchanged dataset version blocks (nothing new learned)", () => {
    const d = promotionGateV2(ev({ datasetAfter: "v1", datasetBefore: "v1" }));
    expect(d.promoted).toBe(false);
  });
  test("Phase 22 v1 criteria still enforced through the v2 gate", () => {
    const d = promotionGateV2(ev({ phase22: { ...goodPhase22, pooledAuc: 0.50 } }));
    expect(d.promoted).toBe(false);
    expect(d.blockers.some((b) => b.includes("pooledAuc"))).toBe(true);
  });
  test("rollback: regression reverts Champion to prior; no prior keeps current", () => {
    const r1 = rollbackDecision({ model_version: "B", dataset_version: "v2" }, { model_version: "A", dataset_version: "v1" }, { detected: true, reason: "OLD AUC collapse" });
    expect(r1.rolledBack).toBe(true);
    expect(r1.championNow).toBe("A");
    const r2 = rollbackDecision({ model_version: "B", dataset_version: "v2" }, null, { detected: true, reason: "x" });
    expect(r2.rolledBack).toBe(false);
    const r3 = rollbackDecision({ model_version: "B", dataset_version: "v2" }, { model_version: "A", dataset_version: "v1" }, { detected: false, reason: "" });
    expect(r3.rolledBack).toBe(false);
    expect(r3.championNow).toBe("B");
  });
});

describe("phase22_1 — §L registry accounting (separate counts)", () => {
  const recs = [
    { suite: "EXP-22-B", result: { model_version: "mv-1" } },
    { suite: "EXP-22-B", result: { model_version: "mv-1" } }, // re-run, same version
    { suite: "EXP-22-B", result: { model_version: "mv-2" } },
    { suite: "INC-22-1", config: { model_version: "mv-3" } },
    { suite: "EXP-22-A-VOID", classification: "VOID" },
    { suite: "EXP-22-A" },
    { suite: "LIFECYCLE-22-1", result: { event: "PROMOTION", role: "PROMOTED" } },
    { suite: "LIFECYCLE-22-1", result: { role: "REJECTED" } },
    { suite: "LIFECYCLE-22-1", result: { role: "CHALLENGER" } },
    { suite: "LIFECYCLE-22-1", result: { event: "CHAMPION_SET" } },
  ];
  test("each category is counted independently", () => {
    const a = registryAccounting(recs);
    expect(a.REGISTRY_RECORDS).toBe(10);
    expect(a.TRAINING_RUNS).toBe(4);
    expect(a.UNIQUE_MODEL_VERSIONS).toBe(3);
    expect(a.VOID_RECORDS).toBe(1);
    expect(a.LIFECYCLE_RUNS).toBe(4);
    expect(a.PROMOTION_EVENTS).toBe(1);
    expect(a.REJECTED_MODELS).toBe(1);
    expect(a.CHALLENGER_MODELS).toBe(1);
    expect(a.CHAMPION_MODELS).toBe(1);
  });
  test("empty registry zeroes every counter (never fabricated)", () => {
    const a = registryAccounting([]);
    for (const v of Object.values(a)) expect(v).toBe(0);
  });
});

describe("phase22_1 — §I/§K lifecycle state machine", () => {
  test("stage order is the mandate order", () => {
    expect(LIFECYCLE_ORDER).toEqual(["WAKE", "INGEST", "DEDUP", "VERSION", "POLICY", "TRAIN", "VALIDATE", "DRIFT", "FORGETTING", "COMPARE", "GATE", "RECORD", "DONE"]);
  });
  test("advance walks stages and patches state", () => {
    let s = newLifecycle("lc-1", "1D_BTC_SPOT", T);
    expect(s.stage).toBe("WAKE");
    s = advance(s, T, { consumed_dataset_version: "v2" });
    expect(s.stage).toBe("INGEST");
    expect(s.consumed_dataset_version).toBe("v2");
    expect(s.updated_at).toBe(T);
  });
  test("failure records the failing stage and finishes (§K)", () => {
    let s = newLifecycle("lc-1", "1D_BTC_SPOT", T);
    s = advance(s, T);
    s = failStage(s, "exchange timeout", T);
    expect(s.stage).toBe("DONE");
    expect(s.error).toEqual({ stage: "INGEST", message: "exchange timeout" });
    expect(s.attempts).toBe(1);
    expect(s.finished_at).toBe(T);
  });
  test("§I idempotency: completed lifecycle on the same dataset version must SKIP", () => {
    let s = newLifecycle("lc-1", "1D_BTC_SPOT", T);
    s = advance(s, T, { consumed_dataset_version: "v2", model_version: "m1" });
    s = advance(s, T, { finished_at: T });
    expect(shouldSkip(s, "v2").skip).toBe(true);
    expect(shouldSkip(s, "v3").skip).toBe(true); // completed lifecycle never re-runs
  });
  test("fresh state does not skip", () => {
    expect(shouldSkip(newLifecycle("lc-2", "1D_BTC_SPOT", T), "v2").skip).toBe(false);
  });
  test("consumed-version guard catches a crashed lifecycle mid-run", () => {
    let s = newLifecycle("lc-3", "1D_BTC_SPOT", T);
    s = advance(s, T, { consumed_dataset_version: "v2", model_version: "m1" }); // crashed after TRAIN
    const sk = shouldSkip(s, "v2");
    expect(sk.skip).toBe(true);
    expect(sk.reason).toContain("already consumed");
  });
});
