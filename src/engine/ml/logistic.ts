// Logistic regression baseline — Phase 6 (spec §14: "start with a simple
// baseline"). Deterministic (zero init, full-batch gradients), L2-regularized,
// with a train-fitted standardizer and an artifact that records every version
// required by spec §43. No randomness anywhere: same data + config ⇒ same model.
//
// Threshold selection (spec Rule 7): the decision threshold is chosen ONLY on
// training predictions (max-F1 over a fixed grid). The test set is never
// consulted. Walk-forward retraining arrives in Phase 7.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export const MODEL_VERSION = "logreg-l2-1.0.0";

export interface Standardizer {
  mean: number[];
  std: number[];
}

/** Zero-variance features standardize to 0 (they carry no information). */
export function fitStandardizer(X: number[][]): Standardizer {
  const d = X[0]?.length ?? 0;
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  if (X.length === 0) return { mean, std };
  for (const row of X) for (let j = 0; j < d; j++) mean[j]! += row[j]!;
  for (let j = 0; j < d; j++) mean[j]! /= X.length;
  for (const row of X) for (let j = 0; j < d; j++) std[j]! += (row[j]! - mean[j]!) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j]! / X.length);
  return { mean, std: std.map((s) => (s < 1e-12 ? 0 : s)) };
}

export function transformRow(std: Standardizer, x: number[]): number[] {
  return x.map((v, j) => (std.std[j]! === 0 ? 0 : (v - std.mean[j]!) / std.std[j]!));
}

export interface TrainConfig {
  /** L2 regularization strength (not applied to the bias). */
  l2: number;
  /** Fixed learning rate. */
  lr: number;
  /** Fixed epoch count — no early stopping against validation (keeps it simple and deterministic). */
  epochs: number;
}

export const DEFAULT_TRAIN_CONFIG: TrainConfig = { l2: 0.01, lr: 0.1, epochs: 2000 };

export interface LogisticModel {
  modelVersion: string;
  algorithm: "logreg-l2-fullbatch-gd";
  config: TrainConfig;
  standardizer: Standardizer;
  weights: number[];
  bias: number;
  /** Names of the features in weight order — positionally bound to weights. */
  featureNames: string[];
  featureVersion: string;
  trainedOn: { rows: number; positives: number; negatives: number };
}

export function sigmoid(z: number): number {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

/**
 * Train with full-batch gradient descent from zero init. The gradient of the
 * regularized log-loss is  grad_j = (1/n)Σ(p_i − y_i)x_ij + λ·w_j  for j ≥ 0
 * (weights) and  grad_b = (1/n)Σ(p_i − y_i)  (bias, unregularized).
 */
export function trainLogistic(
  X: number[][],
  y: number[],
  config: TrainConfig = DEFAULT_TRAIN_CONFIG,
): { weights: number[]; bias: number } {
  if (X.length === 0 || X.length !== y.length) throw new Error("X and y must be non-empty and equal length");
  const d = X[0]!.length;
  let w = new Array<number>(d).fill(0);
  let b = 0;
  const n = X.length;

  for (let epoch = 0; epoch < config.epochs; epoch++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      const xi = X[i]!;
      for (let j = 0; j < d; j++) z += w[j]! * xi[j]!;
      const p = sigmoid(z);
      const err = p - y[i]!;
      for (let j = 0; j < d; j++) gw[j]! += err * xi[j]!;
      gb += err;
    }
    const nextW = new Array<number>(d);
    for (let j = 0; j < d; j++) nextW[j] = w[j]! - config.lr * (gw[j]! / n + config.l2 * w[j]!);
    const nextB = b - config.lr * (gb / n);
    w = nextW;
    b = nextB;
  }
  return { weights: w, bias: b };
}

export function fitModel(
  X: number[][],
  y: number[],
  featureNames: string[],
  featureVersion: string,
  config: TrainConfig = DEFAULT_TRAIN_CONFIG,
): LogisticModel {
  if (X.length > 0 && X[0]!.length !== featureNames.length)
    throw new Error("featureNames length must match feature dimension");
  const standardizer = fitStandardizer(X);
  const Xs = X.map((row) => transformRow(standardizer, row));
  const { weights, bias } = trainLogistic(Xs, y, config);
  return {
    modelVersion: MODEL_VERSION,
    algorithm: "logreg-l2-fullbatch-gd",
    config,
    standardizer,
    weights,
    bias,
    featureNames: [...featureNames],
    featureVersion,
    trainedOn: {
      rows: X.length,
      positives: y.filter((v) => v === 1).length,
      negatives: y.filter((v) => v === 0).length,
    },
  };
}

export function predictProbability(model: LogisticModel, x: number[]): number {
  const xs = transformRow(model.standardizer, x);
  let z = model.bias;
  for (let j = 0; j < xs.length; j++) z += model.weights[j]! * xs[j]!;
  return sigmoid(z);
}

/** Raw logit for calibration plumbing (applyPlatt consumes this). */
export function predictLogit(model: LogisticModel, x: number[]): number {
  const xs = transformRow(model.standardizer, x);
  let z = model.bias;
  for (let j = 0; j < xs.length; j++) z += model.weights[j]! * xs[j]!;
  return z;
}

/**
 * Score a decision-time feature vector with a STORED artifact (spec §43):
 * the registry persists selectedFeatures + standardizer + weights + bias so
 * the live gate scores with exactly the trained geometry — no retraining, no
 * re-fitting of any statistic at inference time.
 */
export interface StoredModelArtifact {
  modelVersion: string;
  featureVersion: string;
  algorithm: string;
  selectedFeatures: string[];
  standardizer: Standardizer;
  weights: number[];
  bias: number;
  /**
   * Platt calibration map from Phase 7 walk-forward OOF fitting. When status
   * is APPLIED, live scores pass through sigmoid(A·z + B) so the deployed
   * probability matches the calibrated validation distribution exactly.
   */
  calibration?: { status: string; a: number | null; b: number | null } | null;
}

export function scoreWithArtifact(
  artifact: StoredModelArtifact,
  valuesByName: Record<string, number>,
): number {
  // Algorithm string is documentary (single supported family today); feature
  // binding is positional via selectedFeatures and is strictly validated.
  const x = artifact.selectedFeatures.map((n) => {
    const v = valuesByName[n];
    if (!Number.isFinite(v)) throw new Error(`SCORING_ERROR: feature ${n} missing/non-finite`);
    return v;
  });
  const xs = transformRow(artifact.standardizer, x);
  let z = artifact.bias;
  for (let j = 0; j < xs.length; j++) z += artifact.weights[j]! * xs[j]!;
  const cal = artifact.calibration;
  if (cal && cal.status === "APPLIED" && cal.a !== null && cal.b !== null) {
    return sigmoid(cal.a * z + cal.b);
  }
  return sigmoid(z);
}

export const THRESHOLD_GRID = Array.from({ length: 21 }, (_, i) => 0.3 + i * 0.02);

/**
 * Train-only univariate feature filter (spec Rule 8/§14 — small-sample guard).
 * Ranks features by |point-biserial correlation| with the label computed on
 * TRAIN ROWS ONLY and keeps the top `maxFeatures`. With 30 training rows and
 * 19 features an unregularized-in-practice logistic fit is overparameterized;
 * this filter is the minimal, deterministic, documented remedy. Fitting on
 * train only means no leakage (spec Rule 4/§39).
 */
export function selectFeaturesByCorrelation(
  X: number[][],
  y: number[],
  featureNames: string[],
  maxFeatures: number,
): { selected: string[]; keepIdx: number[] } {
  const d = X[0]?.length ?? 0;
  if (X.length === 0 || d === 0) return { selected: [], keepIdx: [] };
  const n = X.length;
  const pos = y.filter((v) => v === 1).length;
  const neg = n - pos;
  if (pos === 0 || neg === 0) {
    // Degenerate labels: keep the first maxFeatures in registry order —
    // ranking by correlation is undefined without both classes.
    const keepIdx = featureNames.map((_, i) => i).slice(0, Math.max(1, maxFeatures));
    return { selected: keepIdx.map((i) => featureNames[i]!), keepIdx };
  }
  const scores: Array<{ i: number; r: number }> = [];
  for (let j = 0; j < d; j++) {
    let meanAll = 0;
    for (let i = 0; i < n; i++) meanAll += X[i]![j]!;
    meanAll /= n;
    let meanPos = 0;
    let meanNeg = 0;
    for (let i = 0; i < n; i++) {
      if (y[i] === 1) meanPos += X[i]![j]!;
      else meanNeg += X[i]![j]!;
    }
    meanPos /= pos;
    meanNeg /= neg;
    let varAll = 0;
    for (let i = 0; i < n; i++) varAll += (X[i]![j]! - meanAll) ** 2;
    const sd = Math.sqrt(varAll / n);
    const r = sd < 1e-12 ? 0 : ((meanPos - meanNeg) / sd) * Math.sqrt(pos * neg / n);
    scores.push({ i: j, r: Math.abs(r) });
  }
  scores.sort((a, b) => b.r - a.r || a.i - b.i); // deterministic ties by index
  const keepIdx = scores.slice(0, Math.max(1, maxFeatures)).map((s) => s.i).sort((a, b) => a - b);
  return { selected: keepIdx.map((i) => featureNames[i]!), keepIdx };
}

export interface ThresholdSelection {
  threshold: number;
  trainF1: number | null;
}

/**
 * Select the decision threshold by max-F1 on TRAIN predictions only.
 * Falls back to 0.5 when no grid point produces a defined F1 (degenerate
 * training signal) — that fallback is recorded in the result.
 */
export function selectThresholdOnTrain(
  model: LogisticModel,
  X: number[][],
  y: number[],
): ThresholdSelection {
  const probs = X.map((row) => predictProbability(model, row));
  let best: ThresholdSelection = { threshold: 0.5, trainF1: null };
  let bestF1 = -1;
  for (const t of THRESHOLD_GRID) {
    const yPred = probs.map((p) => (p >= t ? 1 : 0));
    const { f1 } = precisionRecallF1(confusionMatrix(y, yPred));
    if (f1 !== null && f1 > bestF1) {
      bestF1 = f1;
      best = { threshold: t, trainF1: f1 };
    }
  }
  return best;
}

// Local import-free copies of the two metric helpers used above (keeps this
// module dependency-free for Convex bundling; identical semantics to
// metrics.ts, which is the tested source of truth).
function confusionMatrix(yTrue: number[], yPred: number[]) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (let i = 0; i < yTrue.length; i++) {
    if (yTrue[i] === 1 && yPred[i] === 1) tp++;
    else if (yTrue[i] === 0 && yPred[i] === 1) fp++;
    else if (yTrue[i] === 0 && yPred[i] === 0) tn++;
    else fn++;
  }
  return { tp, fp, tn, fn };
}

function precisionRecallF1(c: { tp: number; fp: number; tn: number; fn: number }) {
  const precision = c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : null;
  const recall = c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0
    ? (2 * precision * recall) / (precision + recall)
    : null;
  return { precision, recall, f1 };
}
