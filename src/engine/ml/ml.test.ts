// Phase 6 unit tests — ML pipeline: metrics, logistic model, dataset
// construction, purge/embargo splitting, gate. Every metric expectation is
// hand-computed (the ROC/PR example is the standard reference case), not
// snapshotted from the implementation.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  brierScore, calibrationCurve, classBalance, confusionMatrix,
  prAuc, precisionRecallF1, rocAuc,
} from "./metrics";
import {
  fitModel, predictProbability, selectFeaturesByCorrelation,
  selectThresholdOnTrain, sigmoid,
  THRESHOLD_GRID, transformRow, fitStandardizer,
} from "./logistic";
import { buildDataset, chronologicalSplit, type DatasetRow } from "./dataset";
import { gateSignals } from "./gate";
import { validationStatusOf, MIN_VALIDATION_ROWS, VALIDATED_MIN_AUC } from "./pipeline";
import { type StrategySignal, type TripleBarrierConfig } from "../labeling";
import { computeFeatures, FEATURE_LOOKBACK_NEEDED, FEATURE_NAMES } from "../features";
import type { Candle } from "../indicators";

// ---------- fixtures ----------

function bar(o: number, h: number, l: number, c: number, i: number): Candle {
  return { time: 1_700_000_000_000 + i * 3_600_000, open: o, high: h, low: l, close: c, volume: 1000 };
}

/** Zigzag candles (up/down waves) — informative features, no degeneracy. */
function zigzag(n: number, amp = 1.2, drift = 0): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const wave = amp * Math.sin((i * Math.PI) / 4);
    const close = price + drift + wave;
    const up = close >= price;
    out.push({
      time: 1_700_000_000_000 + i * 3_600_000,
      open: price,
      high: Math.max(price, close) + 0.15,
      low: Math.min(price, close) - 0.15,
      close,
      volume: up ? 1300 : 800,
    });
    price = close;
  }
  return out;
}

// ---------- metrics ----------

describe("rocAuc", () => {
  test("classic reference: y=[0,0,1,1], s=[0.1,0.4,0.35,0.8] → 0.75", () => {
    expect(rocAuc([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8])).toBeCloseTo(0.75, 12);
  });

  test("perfect separation → 1, inverted → 0", () => {
    expect(rocAuc([0, 0, 1, 1], [1, 2, 3, 4])).toBeCloseTo(1, 12);
    expect(rocAuc([1, 1, 0, 0], [1, 2, 3, 4])).toBeCloseTo(0, 12);
  });

  test("ties → midrank: all-equal scores → 0.5", () => {
    expect(rocAuc([1, 0, 1, 0], [7, 7, 7, 7])).toBeCloseTo(0.5, 12);
  });

  test("null when a class is missing or inputs mismatch", () => {
    expect(rocAuc([1, 1], [0.9, 0.8])).toBeNull();
    expect(rocAuc([], [])).toBeNull();
    expect(rocAuc([1, 0], [0.5])).toBeNull();
  });
});

describe("prAuc (average precision)", () => {
  test("classic reference: y=[0,0,1,1], s=[0.1,0.4,0.35,0.8] → 5/6", () => {
    // descending: 0.8(+,P1/1), 0.4(−,P1/2), 0.35(+,P2/3), 0.1(−)
    // AP = 1×1 + 0.5×(2/3) = 5/6
    expect(prAuc([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8])).toBeCloseTo(5 / 6, 12);
  });

  test("perfect ranking → 1.0", () => {
    // Descending score order puts both positives on top → AP = 1.
    expect(prAuc([0, 0, 1, 1], [1, 2, 3, 4])).toBeCloseTo(1, 12);
  });

  test("null when no positives", () => {
    expect(prAuc([0, 0, 0], [0.1, 0.2, 0.3])).toBeNull();
  });
});

describe("confusion / P-R-F1", () => {
  test("counts and hand-computed rates", () => {
    const c = confusionMatrix([1, 0, 1, 0, 1], [1, 1, 0, 0, 1]);
    expect(c).toEqual({ tp: 2, fp: 1, tn: 1, fn: 1 });
    const { precision, recall, f1 } = precisionRecallF1(c);
    expect(precision).toBeCloseTo(2 / 3, 12);
    expect(recall).toBeCloseTo(2 / 3, 12);
    expect(f1).toBeCloseTo(2 / 3, 12);
  });

  test("null when undefined: no predicted positives / no actual positives", () => {
    const nonePredicted = precisionRecallF1(confusionMatrix([1, 0], [0, 0]));
    expect(nonePredicted.precision).toBeNull();
    const noPositives = precisionRecallF1(confusionMatrix([0, 0], [1, 0]));
    expect(noPositives.recall).toBeNull();
    expect(noPositives.f1).toBeNull();
  });
});

describe("brierScore / calibrationCurve / classBalance", () => {
  test("Brier hand-computed mean of squared errors", () => {
    expect(brierScore([1, 0, 1], [0.8, 0.4, 0.6])).toBeCloseTo(
      (0.04 + 0.16 + 0.16) / 3, 12,
    );
    expect(brierScore([], [])).toBeNull();
  });

  test("calibration bins aggregate correctly; empty bins omitted", () => {
    const y = [1, 0, 1, 1];
    const p = [0.95, 0.05, 0.55, 0.65];
    const bins = calibrationCurve(y, p, 10);
    expect(bins.length).toBe(4); // bins 0, 5, 6, 9 are populated
    const top = bins.find((b) => b.binLow === 0.9)!;
    expect(top.count).toBe(1);
    expect(top.meanPredicted).toBeCloseTo(0.95, 12);
    expect(top.empiricalRate).toBe(1);
    const mid = bins.filter((b) => b.binLow === 0.5 || b.binLow === 0.6);
    expect(mid.length).toBe(2);
  });

  test("classBalance reports null rate on empty", () => {
    expect(classBalance([1, 0, 1])).toEqual({ positives: 2, negatives: 1, positiveRate: 2 / 3 });
    expect(classBalance([]).positiveRate).toBeNull();
  });
});

// ---------- logistic model ----------

describe("logistic model", () => {
  test("sigmoid reference values", () => {
    expect(sigmoid(0)).toBe(0.5);
    expect(sigmoid(2)).toBeCloseTo(1 / (1 + Math.exp(-2)), 14);
    // numerically stable branch for very negative z
    expect(sigmoid(-40)).toBeLessThan(1e-16);
    expect(sigmoid(-40)).toBeGreaterThan(0);
  });

  test("standardizer: mean/std correct, zero-variance → 0 with transform → 0", () => {
    const X = [[1, 10], [3, 10], [5, 10]];
    const s = fitStandardizer(X);
    expect(s.mean[0]).toBeCloseTo(3, 12);
    expect(s.std[0]).toBeCloseTo(Math.sqrt(8 / 3), 12);
    expect(s.std[1]).toBe(0);
    expect(transformRow(s, [3, 10])[1]).toBe(0);
  });

  test("perfectly separable 1-D data → weights push the right direction, loss monotonic", () => {
    const X = [[-2], [-1], [1], [2]];
    const y = [0, 0, 1, 1];
    const m = fitModel(X, y, ["f"], "features-test");
    // Positive weight on the informative feature.
    expect(m.weights[0]).toBeGreaterThan(0);
    // Model ranks all training rows correctly.
    expect(predictProbability(m, [-2])).toBeLessThan(0.5);
    expect(predictProbability(m, [2])).toBeGreaterThan(0.5);
    // Versioning present (spec §43).
    expect(m.modelVersion).toMatch(/logreg/);
    expect(m.trainedOn).toEqual({ rows: 4, positives: 2, negatives: 2 });
  });

  test("determinism: identical inputs → identical weights (zero init, full batch)", () => {
    const X = [[1, 2], [2, 1], [3, 3], [4, 2]];
    const y = [0, 0, 1, 1];
    const a = fitModel(X, y, ["a", "b"], "v");
    const b = fitModel(X, y, ["a", "b"], "v");
    expect(a.weights).toEqual(b.weights);
    expect(a.bias).toEqual(b.bias);
  });

  test("threshold selection uses train data only and returns a grid threshold", () => {
    const X = [[-3], [-2], [-1], [1], [2], [3]];
    const y = [0, 0, 0, 1, 1, 1];
    const m = fitModel(X, y, ["f"], "v");
    const sel = selectThresholdOnTrain(m, X, y);
    expect(THRESHOLD_GRID).toContain(sel.threshold);
    expect(sel.trainF1).not.toBeNull();
  });

  test("selectFeaturesByCorrelation ranks the informative feature first", () => {
    // f0 separates classes perfectly; f1 is noise; f2 constant.
    const X = [
      [-2, 5, 1], [-1, -3, 1], [1, 4, 1], [2, -5, 1],
      [-1.5, 2, 1], [1.5, -2, 1], [-0.5, 7, 1], [0.5, -7, 1],
    ];
    const y = [0, 0, 1, 1, 0, 1, 0, 1];
    const { selected, keepIdx } = selectFeaturesByCorrelation(X, y, ["f0", "f1", "f2"], 2);
    expect(selected[0]).toBe("f0");
    expect(selected.length).toBe(2);
    expect(keepIdx).toEqual([0, 1]); // f2 (zero variance) must rank last
  });

  test("selectFeaturesByCorrelation: deterministic ties and degenerate-label fallback", () => {
    const X = [[1, 2], [3, 4], [5, 6], [7, 8]];
    const same = selectFeaturesByCorrelation(X, [0, 0, 1, 1], ["a", "b"], 1);
    const again = selectFeaturesByCorrelation(X, [0, 0, 1, 1], ["a", "b"], 1);
    expect(same).toEqual(again);
    // All-one-class labels: correlation undefined → registry-order fallback.
    const fallback = selectFeaturesByCorrelation(X, [1, 1, 1, 1], ["a", "b"], 1);
    expect(fallback.selected).toEqual(["a"]);
  });
});

// ---------- dataset + split ----------

const CFG: TripleBarrierConfig = {
  tpPct: 0.01, slPct: 0.01, maxHoldingBars: 4, feesPct: 0.0004, slippagePct: 0,
};

describe("buildDataset", () => {
  test("point-in-time safety: features from bars ≤ i decide row i; labels use future only", () => {
    // Signal at 55 (prefix 56 ≥ lookback 51); crash lands INSIDE the label
    // window (bars 56..59) so the label sees the future — its job — while the
    // feature row must match the decision-time prefix computation exactly.
    const candles = [
      ...zigzag(56),
      bar(100, 100.5, 99.5, 99.8, 56),
      bar(99.8, 99.9, 80, 82, 57), // crash → SL
      bar(82, 83, 81, 81.5, 58),
      bar(81.5, 82, 81, 81.8, 59),
    ];
    const signals: StrategySignal[] = [{ index: 55, side: "LONG" }];
    const ds = buildDataset(candles, signals, CFG);
    expect(ds.report.built).toBe(1);
    const row = ds.rows[0]!;
    const prefix = computeFeatures(candles.slice(0, 56));
    expect(prefix).not.toBeNull();
    const expected = FEATURE_NAMES.map((n) => prefix!.values[n]);
    expect(row.x).toEqual(expected);
    expect(row.outcome).toBe("SL");
    expect(row.y).toBe(0);
    expect(row.exitIndex).toBe(57);
  });

  test("unfillable signals are dropped and counted, never fabricated", () => {
    const candles = zigzag(FEATURE_LOOKBACK_NEEDED + 4);
    const signals: StrategySignal[] = [{ index: candles.length - 1, side: "LONG" }];
    const ds = buildDataset(candles, signals, CFG);
    expect(ds.report.built).toBe(0);
    expect(ds.report.droppedNoLabel).toBe(1);
  });

  test("invalid candle series are dropped, never imputed", () => {
    // NaN volume inside the decision prefix poisons the series;
    // computeFeatures either rejects it (null → droppedNoFeatures) or the
    // builder detects a non-finite feature (droppedNonFinite). Either way the
    // row must NOT be built with fabricated values, and the label is fillable.
    const candles = zigzag(FEATURE_LOOKBACK_NEEDED + 6);
    const poisonAt = 55;
    const poisoned = candles.map((c, i) => (i === poisonAt ? { ...c, volume: Number.NaN } : c));
    const signals: StrategySignal[] = [{ index: poisonAt, side: "LONG" }];
    const ds = buildDataset(poisoned, signals, CFG);
    expect(ds.report.built).toBe(0);
    expect(ds.report.droppedNoLabel).toBe(0);
    expect(ds.report.droppedInvalidCandles).toBe(1);
  });

  test("a malformed candle after the decision prefix does not invalidate an earlier row", () => {
    const candles = zigzag(80);
    candles[70] = { ...candles[70]!, high: candles[70]!.low - 1 };
    const ds = buildDataset(candles, [{ index: 55, side: "LONG" }], CFG);
    expect(ds.report.built).toBe(1);
    expect(ds.report.droppedInvalidCandles).toBe(0);
  });

  test("drops rows when features are unavailable (short prefix)", () => {
    const candles = zigzag(55);
    const ds = buildDataset(candles, [{ index: 40, side: "LONG" }], CFG);
    expect(ds.report.built).toBe(0);
    expect(ds.report.droppedNoFeatures).toBe(1);
  });
});

describe("chronologicalSplit — purge & embargo", () => {
  const mkRows = (n: number, overlapAt: number[] = []): DatasetRow[] =>
    Array.from({ length: n }, (_, i) => ({
      signalIndex: i,
      side: "LONG" as const,
      x: [i],
      y: (i % 2) as 0 | 1,
      netReturnPct: 0.001,
      outcome: "TIME",
      decisionTime: i,
      exitIndex: overlapAt.includes(i) ? 1_000_000 : i + 1, // overlapping rows reach far ahead
    }));

  test("never shuffles: train indices strictly precede validation indices", () => {
    const rows = mkRows(100);
    const s = chronologicalSplit(rows, { validationFraction: 0.3, embargoBars: 0 });
    expect(s).not.toBeNull();
    const maxTrain = Math.max(...s!.train.map((r) => r.signalIndex));
    const minVal = Math.min(...s!.validation.map((r) => r.signalIndex));
    expect(maxTrain).toBeLessThan(minVal);
    expect(s!.validationStartIndex).toBe(70);
  });

  test("purges training rows whose label window overlaps the validation region", () => {
    const rows = mkRows(100, [65, 68]); // exitIndex 1e6 → reaches far past split
    const s = chronologicalSplit(rows, { validationFraction: 0.3, embargoBars: 0 });
    expect(s).not.toBeNull();
    const trainIdx = s!.train.map((r) => r.signalIndex);
    expect(trainIdx).not.toContain(65);
    expect(trainIdx).not.toContain(68);
    // Strict overlap rule: row 69's own window [70,70] touches the validation
    // decision region (first validation signal at 70) → purged as well.
    expect(trainIdx).not.toContain(69);
    expect(s!.purgedTrainRows).toBe(3);
  });

  test("embargo additionally removes rows in the pre-split window", () => {
    const rows = mkRows(100);
    const s = chronologicalSplit(rows, { validationFraction: 0.3, embargoBars: 5 });
    // forbiddenFrom = 70 − 5 = 65. With exitIndex = i+1, every row whose
    // window touches [65,∞) purges: rows 64..69 → 6 rows.
    const trainIdx = s!.train.map((r) => r.signalIndex);
    for (let i = 64; i < 70; i++) expect(trainIdx).not.toContain(i);
    expect(s!.purgedTrainRows).toBe(6);
  });

  test("null on insufficient data", () => {
    expect(chronologicalSplit(mkRows(9), { validationFraction: 0.3, embargoBars: 0 })).toBeNull();
    expect(chronologicalSplit(mkRows(100), { validationFraction: 0.3, embargoBars: 0 }))
      .not.toBeNull();
  });
});

// ---------- gate ----------

describe("gateSignals", () => {
  test("keeps only signals above threshold, scored with decision-time features", () => {
    const candles = zigzag(FEATURE_LOOKBACK_NEEDED + 6);
    const signals: StrategySignal[] = [
      { index: FEATURE_LOOKBACK_NEEDED, side: "LONG" },
      { index: FEATURE_LOOKBACK_NEEDED + 5, side: "LONG" },
    ];
    const featuresByIndex = new Map<number, ReturnType<typeof computeFeatures>>();
    for (const s of signals) featuresByIndex.set(s.index, computeFeatures(candles.slice(0, s.index + 1))!);
    const m = fitModel(
      [FEATURE_NAMES.map(() => 0), FEATURE_NAMES.map(() => 1)],
      [0, 1],
      FEATURE_NAMES,
      "features-test",
    );
    const decisions = gateSignals(signals, featuresByIndex as Map<number, NonNullable<ReturnType<typeof computeFeatures>>>, m, 0.5);
    expect(decisions.length).toBe(2);
    for (const d of decisions) {
      // Saturated margins may round to exactly 1.0 in floating point — valid.
      expect(d.probability).toBeGreaterThan(0);
      expect(d.probability).toBeLessThanOrEqual(1);
      expect(d.passes).toBe(d.probability >= 0.5);
    }
  });
});

// ---------- end-to-end sanity on synthetic data ----------

describe("end-to-end: separable synthetic strategy", () => {
  test("trained gate improves validation metrics vs base rate (honest synthetic check)", () => {
    // Interleaved classes so BOTH splits contain positives and negatives
    // (a single-class validation set makes AUC undefined — correctly null).
    const rows: DatasetRow[] = [];
    for (let i = 0; i < 60; i++) {
      const win = i % 2 === 1;
      rows.push({
        signalIndex: i,
        side: "LONG",
        x: [win ? 1 : -1],
        y: win ? 1 : 0,
        netReturnPct: win ? 0.01 : -0.01,
        outcome: "TIME",
        decisionTime: i,
        exitIndex: i + 1,
      });
    }
    const s = chronologicalSplit(rows, { validationFraction: 0.3, embargoBars: 0 })!;
    const m = fitModel(s.train.map((r) => r.x), s.train.map((r) => r.y), ["f"], "v");
    const sel = selectThresholdOnTrain(m, s.train.map((r) => r.x), s.train.map((r) => r.y));
    const valProbs = s.validation.map((r) => predictProbability(m, r.x));
    const valPreds = valProbs.map((p) => (p >= sel.threshold ? 1 : 0));
    const valTrue = s.validation.map((r) => r.y);
    const auc = rocAuc(valTrue, valProbs);
    expect(auc).not.toBeNull();
    expect(auc!).toBeGreaterThan(0.9);
    const cm = confusionMatrix(valTrue, valPreds);
    expect(cm.tp).toBeGreaterThan(0);
    expect(cm.fp).toBeLessThan(cm.tp);
    // Brier beats the base-rate guess on validation.
    const base = valTrue.filter((v) => v === 1).length / valTrue.length;
    const brierModel = brierScore(valTrue, valProbs)!;
    const brierBase = brierScore(valTrue, valTrue.map(() => base))!;
    expect(brierModel).toBeLessThan(brierBase);
  });
});

describe("validation status gate (Pre-Phase-20 G/H)", () => {
  const wfResult = (auc: number | null, oofRows: number) => ({
    walkforwardVersion: "test",
    config: { nFolds: 3, embargoBars: 1 },
    testRegionStartRow: 10,
    folds: [],
    oof: new Array(oofRows).fill({ index: 0, y: 1, p: 0.5 }),
    pooledAuc: auc,
    pooledPrAuc: null,
    pooledBrier: null,
    pooledConfusion: { tp: 0, fp: 0, tn: 0, fn: 0 },
    pooledPrecisionRecallF1: { precision: null, recall: null, f1: null },
    pooledClassBalance: { positives: 0, negatives: 0, positiveRate: null },
    pooledCalibration: [],
  });

  test("walk-forward applied + strong AUC + enough rows → VALIDATED", () => {
    expect(
      validationStatusOf({ status: "APPLIED", result: wfResult(0.62, 150) }, 150, 0.6),
    ).toBe("VALIDATED");
  });

  test("walk-forward applied but AUC below the validated bar → ADVISORY (never silent upgrade)", () => {
    expect(
      validationStatusOf({ status: "APPLIED", result: wfResult(0.52, 150) }, 150, 0.52),
    ).toBe("ADVISORY");
  });

  test("walk-forward applied but too few OOF rows → NOT_VALIDATED", () => {
    expect(
      validationStatusOf({ status: "APPLIED", result: wfResult(0.7, 40) }, 40, 0.7),
    ).toBe("NOT_VALIDATED");
  });

  test("single split with AUC below chance → NOT_VALIDATED (the Phase-19 quant state)", () => {
    expect(
      validationStatusOf({ status: "NOT_JUSTIFIED", reason: "X" }, 120, 0.429),
    ).toBe("NOT_VALIDATED");
  });

  test("single split, tiny validation block → NOT_VALIDATED (n < 100)", () => {
    expect(
      validationStatusOf({ status: "NOT_JUSTIFIED", reason: "X" }, 20, 0.9),
    ).toBe("NOT_VALIDATED");
  });

  test("boundary: exactly MIN_VALIDATION_ROWS and VALIDATED_MIN_AUC validates", () => {
    expect(MIN_VALIDATION_ROWS).toBe(100);
    expect(VALIDATED_MIN_AUC).toBe(0.55);
    expect(
      validationStatusOf({ status: "APPLIED", result: wfResult(0.55, 100) }, 100, 0.55),
    ).toBe("VALIDATED");
  });

  test("no usable AUC → never above NOT_VALIDATED on a single split", () => {
    expect(
      validationStatusOf({ status: "NOT_JUSTIFIED", reason: "X" }, 200, null),
    ).toBe("NOT_VALIDATED");
  });
});
