// Phase 7 unit tests — walk-forward validation, calibration, live ML gate.
// Expectations are hand-computed or structural invariants, never snapshots.
//
// Sanity checks mandated by spec §40:
//   • shuffled labels collapse toward noise (AUC drops)
//   • removing predictive features degrades performance appropriately
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  foldIsLeakFree,
  MIN_TRAIN_ROWS,
  runWalkForward,
  type OofRow,
} from "./walkforward";
import { applyPlatt, fitPlatt, MIN_OOF_ROWS } from "./calibration";
import {
  fitModel,
  predictProbability,
  scoreWithArtifact,
  sigmoid,
  type StoredModelArtifact,
} from "./logistic";
import { applyMlGateToResult, compareGated } from "./gate";
import type { BacktestConfig } from "../backtest";
import type { DatasetRow } from "./dataset";
import { runTrainingPipeline } from "./pipeline";
import type { Candle } from "../indicators";

// ---------- fixtures ----------

/** Deterministic LCG — no Math.random anywhere (reproducible tests). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface RowOpts {
  /** exitIndex = signalIndex + labelLag (default 5). */
  labelLag?: number;
  /** "informative": y from x[0]; "noise": y independent of x. */
  kind: "informative" | "noise";
}

function makeRows(n: number, opts: RowOpts): DatasetRow[] {
  const rand = lcg(20260911);
  const rows: DatasetRow[] = [];
  for (let i = 0; i < n; i++) {
    const sig = ((i * 7) % 97) / 97; // deterministic spread in [0,1)
    const noise = ((i * 13) % 89) / 89;
    const y: 0 | 1 = opts.kind === "informative" ? (sig > 0.5 ? 1 : 0) : rand() > 0.5 ? 1 : 0;
    rows.push({
      signalIndex: i,
      side: y === 1 ? "LONG" : "SHORT",
      x: [sig, noise],
      y,
      netReturnPct: y === 1 ? 1 : -1,
      outcome: y === 1 ? "TP" : "SL",
      decisionTime: 1_700_000_000_000 + i * 3_600_000,
      exitIndex: i + (opts.labelLag ?? 5),
    });
  }
  return rows;
}

function shuffleY(rows: DatasetRow[], seed: number): DatasetRow[] {
  const rand = lcg(seed);
  const y = rows.map((r) => r.y);
  for (let i = y.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = y[i]!;
    y[i] = y[j]!;
    y[j] = t!;
  }
  return rows.map((r, i) => ({ ...r, y: y[i]! }));
}

const FEATURES = ["sig", "noise"];

// ---------- walk-forward: fold layout ----------

describe("runWalkForward — fold layout", () => {
  test("n=200, nFolds=3: chunk 50, initial train window 50, growing folds", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 }); // no embargo purge
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    expect(res.testRegionStartRow).toBe(50);
    expect(res.folds).toHaveLength(3);
    // exitIndex = i → embargo 0 → no purge; train windows 50/100/150.
    expect(res.folds[0]!.trainRows).toBe(50);
    expect(res.folds[1]!.trainRows).toBe(100);
    expect(res.folds[2]!.trainRows).toBe(150);
    expect(res.folds.every((f) => f.testRows === 50)).toBe(true);
    // Test blocks are contiguous and disjoint.
    expect(res.folds[0]!.testStartIndex).toBe(50);
    expect(res.folds[0]!.testEndIndex).toBe(99);
    expect(res.folds[1]!.testStartIndex).toBe(100);
    expect(res.folds[2]!.testStartIndex).toBe(150);
    expect(res.folds[2]!.testEndIndex).toBe(199);
  });

  test("every dataset row in the test region appears exactly once OOF; rows before it never do", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    const seen = new Map<number, number>();
    for (const o of res.oof) seen.set(o.signalIndex, (seen.get(o.signalIndex) ?? 0) + 1);
    expect(res.oof).toHaveLength(150);
    for (const o of res.oof) {
      expect(o.signalIndex).toBeGreaterThanOrEqual(50);
      expect(seen.get(o.signalIndex)).toBe(1);
    }
    for (let i = 0; i < 50; i++) expect(seen.has(i)).toBe(false);
  });

  test("OOF probabilities are valid probabilities and logits consistent (p = sigmoid(logit))", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    for (const o of res.oof as OofRow[]) {
      expect(o.p).toBeGreaterThan(0);
      expect(o.p).toBeLessThan(1);
      expect(o.p).toBeCloseTo(sigmoid(o.logit), 12);
      expect(o.y === 0 || o.y === 1).toBe(true);
    }
  });

  test("insufficient data throws with reason code (30 rows < 4 chunks × min)", () => {
    const rows = makeRows(30, { kind: "informative", labelLag: 0 });
    expect(() => runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 })).toThrow(
      /WALKFORWARD_INSUFFICIENT_DATA/,
    );
    expect(() => runWalkForward(rows, FEATURES, { nFolds: 1, embargoBars: 0 })).toThrow(
      /WALKFORWARD_INVALID/,
    );
  });

  test(`initial train window below MIN_TRAIN_ROWS (${MIN_TRAIN_ROWS}) throws`, () => {
    // 45 rows, 2 folds → chunk = floor(45/3) = 15 ≥ 10 → runs. Use 27 rows:
    // chunk = floor(27/3) = 9 ≥ 5, initial train 9 < 10 → throw.
    const rows = makeRows(27, { kind: "informative", labelLag: 0 });
    expect(() => runWalkForward(rows, FEATURES, { nFolds: 2, embargoBars: 0 })).toThrow(
      /WALKFORWARD_INSUFFICIENT_DATA/,
    );
  });
});

// ---------- walk-forward: purge + embargo + leakage audit ----------

describe("runWalkForward — purge/embargo", () => {
  test("embargo only: exitIndex=i purges exactly embargoBars rows per fold", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 8 });
    // forbiddenFrom = testStart − 8; rows i ∈ [testStart−8, testStart) purged.
    for (const f of res.folds) expect(f.purgedRows).toBe(8);
    expect(foldIsLeakFree(rows, res)).toBe(true);
  });

  test("long label windows: purge count matches hand-computed boundary", () => {
    // exitIndex = i + 5, embargo 8 → forbiddenFrom = testStart − 8;
    // purge while i + 5 ≥ testStart − 8  ⇒  i ≥ testStart − 13 → 13 rows/fold.
    const rows = makeRows(200, { kind: "informative", labelLag: 5 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 8 });
    for (const f of res.folds) {
      expect(f.purgedRows).toBe(13);
      expect(f.trainRows).toBe(f.testStartIndex - 13); // signalIndex == row position
    }
    expect(foldIsLeakFree(rows, res)).toBe(true);
  });

  test("leakage audit detects a tampered report", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 5 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 8 });
    const tampered = {
      ...res,
      folds: res.folds.map((f, i) =>
        i === 0 ? { ...f, purgedRows: f.purgedRows - 1 } : f,
      ),
    };
    expect(foldIsLeakFree(rows, tampered)).toBe(false);
  });
});

// ---------- nested train-only hyperparameter selection ----------

describe("nested train-only hyperparameter selection", () => {
  const candidates = [
    { l2: 0.01, lr: 0.1, epochs: 100 },
    { l2: 1, lr: 0.1, epochs: 100 },
  ];

  test("selects only from inner history and keeps the outer OOF boundary leak-free", () => {
    const rows = makeRows(400, { kind: "informative", labelLag: 5 });
    const result = runWalkForward(rows, FEATURES, {
      nFolds: 3,
      embargoBars: 8,
      trainConfigCandidates: candidates,
      innerValidationFraction: 0.2,
    });
    expect(result.folds).toHaveLength(3);
    expect(result.folds.every(f => f.tuning != null)).toBe(true);
    for (const fold of result.folds) {
      expect(fold.tuning!.innerTrainRows).toBeGreaterThanOrEqual(MIN_TRAIN_ROWS);
      expect(fold.tuning!.innerValidationRows).toBeGreaterThan(0);
      expect(fold.tuning!.purgedRows).toBeGreaterThan(0);
      expect(fold.tuning!.candidateScores).toHaveLength(2);
      expect(candidates).toContainEqual(fold.tuning!.selectedConfig);
    }
    expect(foldIsLeakFree(rows, result)).toBe(true);
  });

  test("nested leakage audit rejects tampered inner purge counts", () => {
    const rows = makeRows(400, { kind: "informative", labelLag: 5 });
    const result = runWalkForward(rows, FEATURES, {
      nFolds: 3,
      embargoBars: 8,
      trainConfigCandidates: candidates,
      innerValidationFraction: 0.2,
    });
    const tampered = {
      ...result,
      folds: result.folds.map((fold, index) => index === 0
        ? { ...fold, tuning: { ...fold.tuning!, innerTrainRows: fold.tuning!.innerTrainRows + 1 } }
        : fold),
    };
    expect(foldIsLeakFree(rows, tampered)).toBe(false);
  });

  test("tuning requires at least two valid candidates", () => {
    const rows = makeRows(400, { kind: "informative", labelLag: 0 });
    expect(() => runWalkForward(rows, FEATURES, {
      nFolds: 3,
      embargoBars: 0,
      trainConfigCandidates: [candidates[0]!],
    })).toThrow("WALKFORWARD_TUNING_REQUIRES_TWO_CONFIGS");
  });
});

// ---------- §40 sanity checks ----------

describe("§40 sanity checks", () => {
  test("informative features → strong pooled OOF AUC", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    expect(res.pooledAuc).not.toBeNull();
    expect(res.pooledAuc!).toBeGreaterThan(0.9);
  });

  test("shuffled labels collapse toward noise (AUC drops substantially)", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const real = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    const shuffledRows = shuffleY(rows, 42);
    const shuffled = runWalkForward(shuffledRows, FEATURES, { nFolds: 3, embargoBars: 0 });
    expect(real.pooledAuc!).toBeGreaterThan(0.9);
    expect(shuffled.pooledAuc).not.toBeNull();
    expect(shuffled.pooledAuc!).toBeLessThan(0.75);
    expect(shuffled.pooledAuc!).toBeLessThan(real.pooledAuc! - 0.2);
  });

  test("noise-only features → OOF AUC near chance (≤ 0.7)", () => {
    const rows = makeRows(200, { kind: "noise", labelLag: 0 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    expect(res.pooledAuc).not.toBeNull();
    expect(res.pooledAuc!).toBeLessThanOrEqual(0.7);
  });

  test("fold-level metrics are internally consistent with pooled OOF rows", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const res = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 0 });
    const brier =
      res.oof.reduce((s, o) => s + (o.p - o.y) ** 2, 0) / res.oof.length;
    expect(res.pooledBrier).toBeCloseTo(brier, 12);
    expect(res.pooledClassBalance.positives + res.pooledClassBalance.negatives).toBe(
      res.oof.length,
    );
  });

  test("determinism: identical input ⇒ identical result", () => {
    const rows = makeRows(200, { kind: "informative", labelLag: 0 });
    const a = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 8 });
    const b = runWalkForward(rows, FEATURES, { nFolds: 3, embargoBars: 8 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

// ---------- Platt calibration ----------

describe("fitPlatt — justification gate", () => {
  test("empty OOF → NO_OOF_DATA", () => {
    const cal = fitPlatt([], []);
    expect(cal.status).toBe("NOT_JUSTIFIED");
    expect(cal.reason).toBe("NO_OOF_DATA");
    expect(cal.a).toBeNull();
    expect(cal.b).toBeNull();
  });

  test("single-class OOF → SINGLE_CLASS_OOF (with honest pre-calibration diagnostics)", () => {
    const logits = Array.from({ length: 120 }, (_, i) => (i - 60) / 10);
    const cal = fitPlatt(logits, logits.map(() => 1));
    expect(cal.status).toBe("NOT_JUSTIFIED");
    expect(cal.reason).toBe("SINGLE_CLASS_OOF");
    expect(cal.oofBrierBefore).not.toBeNull();
    expect(cal.oofRows).toBe(120);
  });

  test(`fewer than MIN_OOF_ROWS (${MIN_OOF_ROWS}) → INSUFFICIENT_OOF_ROWS`, () => {
    const logits = Array.from({ length: 50 }, (_, i) => (i - 25) / 5);
    const y = logits.map((z) => (sigmoid(z) > 0.5 ? 1 : 0));
    const cal = fitPlatt(logits, y);
    expect(cal.status).toBe("NOT_JUSTIFIED");
    expect(cal.reason).toBe("INSUFFICIENT_OOF_ROWS: 50 < 100");
    expect(cal.a).toBeNull();
    expect(cal.b).toBeNull();
  });
});

describe("fitPlatt — APPLIED fits", () => {
  /** Deterministic labeled OOF: z overconfident (×2) vs the true p. */
  function overconfidentOof(n: number) {
    const logits: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = (i + 0.5) / (n + 1);
      const z = 2 * Math.log(p / (1 - p)); // overconfident logit
      const u = ((i * 37) % 101) / 101;
      logits.push(z);
      y.push(u < p ? 1 : 0);
    }
    return { logits, y };
  }

  test("overconfident logits → Platt recovers A≈0.5 and improves Brier", () => {
    const { logits, y } = overconfidentOof(200);
    const cal = fitPlatt(logits, y);
    expect(cal.status).toBe("APPLIED");
    expect(cal.reason).toBeNull();
    expect(cal.a!).toBeGreaterThan(0.3);
    expect(cal.a!).toBeLessThan(0.7);
    expect(cal.oofBrierAfter!).toBeLessThan(cal.oofBrierBefore!);
  });

  test("already-calibrated logits → A≈1, B≈0, Brier not worsened", () => {
    const logits: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < 200; i++) {
      const p = (i + 0.5) / 201;
      const z = Math.log(p / (1 - p)); // honest logit
      const u = ((i * 37) % 101) / 101;
      logits.push(z);
      y.push(u < p ? 1 : 0);
    }
    const cal = fitPlatt(logits, y);
    expect(cal.status).toBe("APPLIED");
    // The fit recovers the identity within finite-sample noise (200 rows).
    expect(Math.abs(cal.a! - 1)).toBeLessThan(0.15);
    expect(Math.abs(cal.b!)).toBeLessThan(0.15);
    // Platt optimizes calibration, not Brier; on ~200 rows the Brier may move
    // either way by a hair. Assert it stays within finite-sample noise.
    expect(cal.oofBrierAfter!).toBeLessThan(cal.oofBrierBefore! + 0.01);
  });

  test("applyPlatt: APPLIED applies sigmoid(A·z+B); NOT_JUSTIFIED falls back to sigmoid(z)", () => {
    const cal = {
      calibrationVersion: "platt-1.0.0",
      status: "APPLIED" as const,
      a: 2,
      b: -1,
      reason: null,
      oofBrierBefore: 0.2,
      oofBrierAfter: 0.1,
      oofBins: [],
      oofRows: 100,
    };
    // z=0 → sigmoid(−1) ≈ 0.26894
    expect(applyPlatt(cal, 0)).toBeCloseTo(sigmoid(-1), 12);
    const notJustified = { ...cal, status: "NOT_JUSTIFIED" as const, a: null, b: null };
    expect(applyPlatt(notJustified, 0)).toBeCloseTo(sigmoid(0), 12);
  });
});

// ---------- artifact scoring ----------

describe("scoreWithArtifact", () => {
  const model = fitModel([[-2], [-1], [1], [2]], [0, 0, 1, 1], ["f"], "features-test");

  function artifactOf(m: ReturnType<typeof fitModel>): StoredModelArtifact {
    return {
      modelVersion: m.modelVersion,
      featureVersion: m.featureVersion,
      algorithm: m.algorithm,
      selectedFeatures: m.featureNames,
      standardizer: m.standardizer,
      weights: m.weights,
      bias: m.bias,
      calibration: null,
    };
  }

  test("identity case: sigmoid(x) hand-computed", () => {
    const a: StoredModelArtifact = {
      modelVersion: "m",
      featureVersion: "f",
      algorithm: "logreg",
      selectedFeatures: ["x1"],
      standardizer: { mean: [0], std: [1] },
      weights: [1],
      bias: 0,
    };
    expect(scoreWithArtifact(a, { x1: 0 })).toBeCloseTo(0.5, 12);
    expect(scoreWithArtifact(a, { x1: 2 })).toBeCloseTo(sigmoid(2), 12);
  });

  test("matches training-time scoring exactly (artifact ≡ live geometry)", () => {
    const a = artifactOf(model);
    for (const v of [-2, -1, 0.5, 2]) {
      expect(scoreWithArtifact(a, { f: v })).toBeCloseTo(predictProbability(model, [v]), 12);
    }
  });

  test("calibration APPLIED routes through sigmoid(A·z+B)", () => {
    const a = { ...artifactOf(model), calibration: { status: "APPLIED", a: 2, b: -1 } };
    const z = predictProbability(model, [1]);
    const rawLogit = Math.log(z / (1 - z));
    expect(scoreWithArtifact(a, { f: 1 })).toBeCloseTo(sigmoid(2 * rawLogit - 1), 12);
  });

  test("missing feature → SCORING_ERROR (never a silent zero)", () => {
    const a = artifactOf(model);
    expect(() => scoreWithArtifact(a, {})).toThrow(/SCORING_ERROR/);
    expect(() => scoreWithArtifact(a, { f: NaN })).toThrow(/SCORING_ERROR/);
  });
});

// ---------- live ML gate override ----------

describe("applyMlGateToResult", () => {
  const artifact: StoredModelArtifact = {
    modelVersion: "test-model",
    featureVersion: "features-test",
    algorithm: "logreg",
    selectedFeatures: ["x1"],
    standardizer: { mean: [0], std: [1] },
    weights: [0], // zero weight → always sigmoid(0) = 0.5 → 50%
    bias: 0,
  };

  function result(side: string, probability: number, gate: "PASS" | "WARN" | "BLOCK", reasons: string[]) {
    return { side, probability, gate, reasons };
  }

  test("overrides heuristic probability and gate line; keeps other reasons (status ADVISORY)", () => {
    const r = result("LONG", 70, "PASS", [
      "Gate PASS: win probability 70%",
      "Trend BULL: EMA stack aligned",
    ]);
    // Pre-Phase-20 G/H: probability adoption requires a status above
    // NOT_VALIDATED — the old unconditional pin, now made explicit.
    const out = applyMlGateToResult(r, artifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50.1, validationStatus: "ADVISORY" });
    expect(out.probability).toBeCloseTo(50, 6);
    expect(out.gate).toBe("WARN"); // 50 < 50.1 → warn zone
    expect(out.reasons.some((x) => x.includes("Trend BULL"))).toBe(true);
    expect(out.reasons.some((x) => x.startsWith("Gate PASS: win probability"))).toBe(false);
    expect(out.reasons.some((x) => x.includes("status ADVISORY"))).toBe(true);
  });

  test("NOT_VALIDATED model: gate from the score but heuristic probability stands (mandate §28)", () => {
    const r = result("LONG", 70, "PASS", ["Gate PASS: win probability 70%"]);
    const out = applyMlGateToResult(r, artifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50.1 });
    expect(out.gate).toBe("WARN"); // gate still applied from the raw score
    expect(out.probability).toBe(70); // score NOT adopted — heuristic value stands
    expect(out.reasons.some((x) => x.includes("NOT VALIDATED"))).toBe(true);
  });

  test("PASS at exactly the warn boundary: p < warn is strict", () => {
    const r = result("LONG", 70, "PASS", ["Gate PASS: win probability 70%"]);
    const out = applyMlGateToResult(r, artifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50 });
    expect(out.gate).toBe("PASS"); // 50 < 50 is false
  });

  test("below hard block → BLOCK with ML explanation", () => {
    const a = { ...artifact, weights: [-3] }; // sigmoid(−3·std(x))… use x1=0 → 0.5; need low p
    const lowArtifact = { ...artifact, bias: -4 }; // sigmoid(−4) ≈ 0.018 → 1.8%
    const r = result("LONG", 80, "PASS", ["Gate PASS: win probability 80%"]);
    const out = applyMlGateToResult(r, lowArtifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50, validationStatus: "ADVISORY" });
    expect(out.gate).toBe("BLOCK");
    expect(out.probability).toBe(1.8); // sigmoid(−4)·100 = 1.798… → rounded to 1 decimal
    expect(out.reasons.some((x) => x.includes("ML model probability 1.8%"))).toBe(true);
    expect(out.reasons.some((x) => x.startsWith("Gate PASS: win probability"))).toBe(false);
    void a;
  });

  test("non-actionable sides untouched (spot HOLD / futures NEUTRAL)", () => {
    const hold = result("HOLD", 42, "BLOCK", ["Gate BLOCK: HOLD verdict — no tradeable edge"]);
    expect(applyMlGateToResult(hold, artifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50 })).toBe(hold);
    const neutral = result("NEUTRAL", 42, "BLOCK", []);
    expect(applyMlGateToResult(neutral, artifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50 })).toBe(neutral);
  });

  test("risk-engine veto upheld even at 90% ML probability (spec §23)", () => {
    const hiArtifact = { ...artifact, bias: 2.2 }; // sigmoid(2.2) ≈ 0.90
    const r = result("LONG", 70, "BLOCK", [
      "Gate BLOCK: win probability 70% below 35%",
      "Gate BLOCK: risk engine veto on entry",
    ]);
    const out = applyMlGateToResult(r, hiArtifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50, validationStatus: "ADVISORY" });
    expect(out.gate).toBe("BLOCK");
    expect(out.reasons.some((x) => x.includes("risk veto upheld"))).toBe(true);
  });

  test("scoring failure degrades gracefully to the heuristic result", () => {
    const broken = { ...artifact, selectedFeatures: ["missing_feature"] };
    const r = result("LONG", 70, "PASS", ["Gate PASS: win probability 70%"]);
    expect(applyMlGateToResult(r, broken, { x1: 0 }, { hardBlockPct: 35, warnPct: 50 })).toBe(r);
  });

  test("attaches mlModelVersion for persistence (spec §44)", () => {
    const r = result("LONG", 70, "PASS", ["Gate PASS: win probability 70%"]);
    const out = applyMlGateToResult(r, artifact, { x1: 0 }, { hardBlockPct: 35, warnPct: 50 }) as typeof r & {
      mlModelVersion?: string;
    };
    expect(out.mlModelVersion).toBe("test-model");
  });
});

// ---------- gated vs ungated (same backtester) ----------

describe("compareGated", () => {
  function bar(o: number, h: number, l: number, c: number, i: number): Candle {
    return { time: 1_700_000_000_000 + i * 3_600_000, open: o, high: h, low: l, close: c, volume: 1000 };
  }
  // bars 0-6: 100 | bar 7: crash to 80 | bar 8: 110 | bars 9-12: 115
  const candles: Candle[] = [
    bar(100, 100.5, 99.5, 100, 0),
    bar(100, 100.5, 99.5, 100, 1),
    bar(100, 100.5, 99.5, 100, 2),
    bar(100, 100.5, 99.5, 100, 3),
    bar(100, 100.5, 99.5, 100, 4),
    bar(100, 100.5, 99.5, 100, 5),
    bar(100, 100.5, 99.5, 100, 6),
    bar(100, 100.5, 79, 80, 7),
    bar(110, 110.5, 109.5, 110, 8),
    bar(115, 115.5, 114.5, 115, 9),
    bar(115, 115.5, 114.5, 115, 10),
    bar(115, 115.5, 114.5, 115, 11),
    bar(115, 115.5, 114.5, 115, 12),
  ];
  // Signal A enters bar 5 open=100 → TP 103, SL 98 → bar 7 low 79 hits SL (−2%).
  // Signal B enters bar 9 open=110 → TP 113.3 → bar 10 high 115.5 hits TP (+3%).
  const all = [
    { index: 4, side: "LONG" as const },
    { index: 8, side: "LONG" as const },
  ];
  const kept = [{ index: 8, side: "LONG" as const }];
  const cfg: BacktestConfig = {
    tpPct: 0.03,
    slPct: 0.02,
    maxHoldingBars: 5,
    feesPct: 0,
    slippagePct: 0,
    intrabarAssumption: "pessimistic",
    initialCapital: 1000,
    positionFraction: 1,
    leverage: 1,
    barMs: 3_600_000,
  };

  test("gate keeps the winner, drops the loser — measured, not asserted", () => {
    const cmp = compareGated(all, kept, candles, cfg, "test-model", 0.5);
    expect(cmp.totalCandidates).toBe(2);
    expect(cmp.keptCandidates).toBe(1);
    expect(cmp.gated.tradeCount).toBe(1);
    expect(cmp.ungated.tradeCount).toBe(2);
    expect(cmp.gated.totalReturnPct).toBeGreaterThan(cmp.ungated.totalReturnPct);
    expect(cmp.modelVersion).toBe("test-model");
    expect(cmp.gateVersion).toBe("gate-1.0.0");
  });

  test("empty kept list → gated side honestly reports zero trades", () => {
    const cmp = compareGated(all, [], candles, cfg, "test-model", 0.99);
    expect(cmp.gated.tradeCount).toBe(0);
    expect(cmp.gated.totalReturnPct).toBe(0);
  });
});

// ---------- pipeline integration (Phase 7 option) ----------

describe("runTrainingPipeline — walk-forward option", () => {
  function zigzag(n: number): Candle[] {
    const out: Candle[] = [];
    let price = 100;
    for (let i = 0; i < n; i++) {
      const wave = 1.2 * Math.sin((i * Math.PI) / 4);
      const close = price + wave;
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

  test("without walkForward → NOT_JUSTIFIED/NOT_REQUESTED, calibration null", () => {
    const artifacts = runTrainingPipeline(zigzag(230), {
      marketType: "SPOT",
      exchange: "test",
      symbol: "T/USDT",
      timeframe: "1h",
      barMs: 3_600_000,
    });
    expect(artifacts.walkForward.status).toBe("NOT_JUSTIFIED");
    if (artifacts.walkForward.status === "NOT_JUSTIFIED") {
      expect(artifacts.walkForward.reason).toBe("NOT_REQUESTED");
    }
    expect(artifacts.calibration).toBeNull();
  });

  test("with walkForward on a modest dataset → APPLIED folds, honest NOT_JUSTIFIED calibration, leak-free", () => {
    const artifacts = runTrainingPipeline(zigzag(230), {
      marketType: "SPOT",
      exchange: "test",
      symbol: "T/USDT",
      timeframe: "1h",
      barMs: 3_600_000,
      walkForward: { nFolds: 2 },
    });
    expect(artifacts.walkForward.status).toBe("APPLIED");
    if (artifacts.walkForward.status === "APPLIED") {
      const wf = artifacts.walkForward.result;
      expect(wf.folds).toHaveLength(2);
      expect(foldIsLeakFree(artifacts.dataset.rows, wf)).toBe(true);
      expect(wf.oof.length).toBe(artifacts.dataset.rows.length - wf.testRegionStartRow);
    }
    // OOF rows here are few AND (in this zigzag window) single-class —
    // Platt honestly declines with a reason code either way.
    expect(artifacts.calibration).not.toBeNull();
    expect(artifacts.calibration!.status).toBe("NOT_JUSTIFIED");
    expect(artifacts.calibration!.reason).toMatch(/INSUFFICIENT_OOF_ROWS|SINGLE_CLASS_OOF/);
    expect(artifacts.calibration!.a).toBeNull();
    expect(artifacts.calibration!.b).toBeNull();
  });
});
