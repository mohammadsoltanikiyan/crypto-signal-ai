// Phase 22b — Mission B pure-function tests: retraining policy (§B9–B12),
// lineage builder (§B13), pooled verdict (§A16). Hand-computed expectations.
import { describe, expect, test } from "bun:test";
import {
  retrainDecision,
  buildLineage,
  pooledVerdict,
  RETRAIN_POLICY_V1,
  type RetrainState,
} from "./phase22";

describe("B9–B12 retraining policy", () => {
  test("no new candles → SKIP with the threshold recorded", () => {
    const s: RetrainState = { newCandles: 0, flaggedFeatureDrifts: 0, classDriftPsi: 0, barsSinceTrain: 0, lastRunFailed: false, consecutiveFailures: 0 };
    const d = retrainDecision(s);
    expect(d.decision).toBe("SKIP");
    expect(d.thresholdCandles).toBe(RETRAIN_POLICY_V1.minNewCandles);
  });

  test("enough new candles + clean drift → RETRAIN_NOW", () => {
    const s: RetrainState = { newCandles: 60, flaggedFeatureDrifts: 0, classDriftPsi: 0, barsSinceTrain: 0, lastRunFailed: false, consecutiveFailures: 0 };
    expect(retrainDecision(s).decision).toBe("RETRAIN_NOW");
    expect(retrainDecision({ ...s, newCandles: 59 }).decision).toBe("SKIP");
  });

  test("class drift above the force-PSI forces EVALUATE_FIRST — even with plenty of data", () => {
    const s: RetrainState = { newCandles: 10_000, flaggedFeatureDrifts: 0, classDriftPsi: 0.3, barsSinceTrain: 0, lastRunFailed: false, consecutiveFailures: 0 };
    const d = retrainDecision(s);
    expect(d.decision).toBe("EVALUATE_FIRST");
    expect(d.reason).toContain("class drift");
  });

  test("too many flagged feature drifts → EVALUATE_FIRST", () => {
    const s: RetrainState = { newCandles: 500, flaggedFeatureDrifts: 4, classDriftPsi: 0, barsSinceTrain: 0, lastRunFailed: false, consecutiveFailures: 0 };
    expect(retrainDecision(s).decision).toBe("EVALUATE_FIRST");
    expect(retrainDecision({ ...s, flaggedFeatureDrifts: 3 }).decision).toBe("RETRAIN_NOW");
  });

  test("BACKOFF doubles the candle threshold per consecutive failure", () => {
    const base: RetrainState = { newCandles: 100, flaggedFeatureDrifts: 0, classDriftPsi: 0, barsSinceTrain: 0, lastRunFailed: true, consecutiveFailures: 1 };
    const d1 = retrainDecision(base);
    expect(d1.decision).toBe("BACKOFF");
    expect(d1.thresholdCandles).toBe(120); // 60 × 2^1
    const d2 = retrainDecision({ ...base, newCandles: 239, consecutiveFailures: 2 });
    expect(d2.thresholdCandles).toBe(240); // 60 × 2^2
    expect(d2.decision).toBe("BACKOFF");
    const d3 = retrainDecision({ ...base, newCandles: 240, consecutiveFailures: 2 });
    expect(d3.decision).toBe("RETRAIN_NOW");
  });

  test("backoff is capped at maxConsecutiveFailures", () => {
    const s: RetrainState = { newCandles: 60 * Math.pow(2, 5), flaggedFeatureDrifts: 0, classDriftPsi: 0, barsSinceTrain: 0, lastRunFailed: true, consecutiveFailures: 9 };
    expect(retrainDecision(s).thresholdCandles).toBe(60 * 32);
  });

  test("a failed run with clean history is not possible (lastRunFailed false ignores failures)", () => {
    const s: RetrainState = { newCandles: 60, flaggedFeatureDrifts: 0, classDriftPsi: 0, barsSinceTrain: 0, lastRunFailed: false, consecutiveFailures: 4 };
    const d = retrainDecision(s);
    expect(d.thresholdCandles).toBe(60);
    expect(d.decision).toBe("RETRAIN_NOW");
  });

  test("scheduled interval retrains when new data exists but is below the growth threshold", () => {
    const s: RetrainState = { newCandles: 5, flaggedFeatureDrifts: 0, classDriftPsi: 0, barsSinceTrain: 180, lastRunFailed: false, consecutiveFailures: 0 };
    const d = retrainDecision(s);
    expect(d.decision).toBe("RETRAIN_NOW");
    expect(d.reason).toContain("scheduled interval");
    // no new data at all → SKIP even at the interval
    expect(retrainDecision({ ...s, newCandles: 0 }).decision).toBe("SKIP");
  });
});

describe("B13 lineage builder", () => {
  test("initial run: previous null, changes names the first run", () => {
    const l = buildLineage(null, { datasetVersion: "dataset-v1.1.0", featureVersion: "feature-matrix-1.0.0", labelVersion: "phase21-label-1.0.0", trainingRunId: "run-1", newCandles: 3262, configChanged: false });
    expect(l.previous_model_id).toBeNull();
    expect(l.changes).toEqual(["initial training run"]);
    expect(l.new_candles_since_previous).toBe(3262);
  });

  test("refresh with no definition change records the candle growth", () => {
    const prev = buildLineage(null, { datasetVersion: "dataset-v1.1.0", featureVersion: "f1", labelVersion: "l1", trainingRunId: "run-1", newCandles: 100, configChanged: false });
    const next = buildLineage(prev, { datasetVersion: "dataset-v1.1.0", featureVersion: "f1", labelVersion: "l1", trainingRunId: "run-2", newCandles: 63, configChanged: false });
    expect(next.previous_model_id).toBe("run-1");
    expect(next.changes).toEqual(["refresh on +63 new candles (no definition change)"]);
  });

  test("definition changes are each named", () => {
    const prev = buildLineage(null, { datasetVersion: "v0", featureVersion: "f0", labelVersion: "l0", trainingRunId: "run-1", newCandles: 0, configChanged: false });
    const next = buildLineage(prev, { datasetVersion: "v1", featureVersion: "f1", labelVersion: "l0", trainingRunId: "run-2", newCandles: 10, configChanged: true });
    expect(next.changes).toContain("dataset v0 → v1");
    expect(next.changes).toContain("features f0 → f1");
    expect(next.changes).toContain("hyperparameters changed");
  });
});

describe("A16 pooled verdict", () => {
  test("aggregates scopes honestly (share, mean AUC, mean net)", () => {
    const v = pooledVerdict([
      { scope: "a", avgNetPct: 0.05, trades: 10, auc: 0.52 },
      { scope: "b", avgNetPct: -0.05, trades: 10, auc: 0.48 },
      { scope: "c", avgNetPct: 0.02, trades: 10, auc: 0.54 },
    ]);
    expect(v.scopesTested).toBe(3);
    expect(v.scopesPositive).toBe(2);
    expect(v.positiveScopeShare).toBeCloseTo(2 / 3, 10);
    expect(v.aucMean).toBeCloseTo((0.52 + 0.48 + 0.54) / 3, 10);
    expect(v.aucAboveChance).toBeCloseTo(2 / 3, 10);
    expect(v.netPerTradePct).toBeCloseTo(0.02 / 3, 10); // (0.05 − 0.05 + 0.02)/3
    expect(v.totalTrades).toBe(30);
  });

  test("empty input is zero-valued, never fabricated", () => {
    const v = pooledVerdict([]);
    expect(v.scopesTested).toBe(0);
    expect(v.positiveScopeShare).toBe(0);
    expect(v.aucMean).toBeNull();
    expect(v.netPerTradePct).toBe(0);
  });

  test("null AUCs are excluded from the mean, not zeroed", () => {
    const v = pooledVerdict([
      { scope: "a", avgNetPct: 0.01, trades: 5, auc: null },
      { scope: "b", avgNetPct: 0.01, trades: 5, auc: 0.55 },
    ]);
    expect(v.aucMean).toBe(0.55);
    expect(v.aucAboveChance).toBe(1);
  });
});
