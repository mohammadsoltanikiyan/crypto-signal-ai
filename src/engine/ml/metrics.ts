// ML metrics — Phase 6 (spec §19, §20).
//
// Every function is null-safe for degenerate inputs (no positives, no
// negatives, empty data) and returns null instead of a fabricated value.
// Hand-computed references live in metrics.test.ts.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export const ML_METRICS_VERSION = "ml-metrics-1.0.0";

/**
 * ROC-AUC via the Mann–Whitney U statistic with midranks for ties.
 * Returns null unless both classes are present.
 */
export function rocAuc(yTrue: number[], scores: number[]): number | null {
  const n = yTrue.length;
  if (n === 0 || n !== scores.length) return null;
  const pos = yTrue.filter((y) => y === 1).length;
  const neg = n - pos;
  if (pos === 0 || neg === 0) return null;

  // Midranks: average rank across tied scores (1-indexed).
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => a.s - b.s);
  const ranks = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && order[j + 1]!.s === order[i]!.s) j++;
    const mid = (i + j + 2) / 2; // average of 1-indexed ranks i+1..j+1
    for (let k = i; k <= j; k++) ranks[order[k]!.i] = mid;
    i = j + 1;
  }

  let rankSumPos = 0;
  for (let k = 0; k < n; k++) if (yTrue[k] === 1) rankSumPos += ranks[k]!;
  const u = rankSumPos - (pos * (pos + 1)) / 2;
  return u / (pos * neg);
}

/**
 * PR-AUC as average precision: iterate scores in descending order, tracking
 * precision at each positive and integrating precision over the recall steps
 * each positive unlocks. Returns null when there are no positives.
 */
export function prAuc(yTrue: number[], scores: number[]): number | null {
  const n = yTrue.length;
  if (n === 0 || n !== scores.length) return null;
  const totalPos = yTrue.filter((y) => y === 1).length;
  if (totalPos === 0) return null;

  const order = scores.map((s, i) => ({ s, y: yTrue[i]! })).sort((a, b) => b.s - a.s);
  let tp = 0;
  let fp = 0;
  let ap = 0;
  let prevRecall = 0;
  for (const { y } of order) {
    if (y === 1) {
      tp++;
      const recall = tp / totalPos;
      const precision = tp / (tp + fp);
      ap += (recall - prevRecall) * precision;
      prevRecall = recall;
    } else {
      fp++;
    }
  }
  return ap;
}

export interface ClassificationCounts {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}

export function confusionMatrix(yTrue: number[], yPred: number[]): ClassificationCounts {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (let i = 0; i < yTrue.length; i++) {
    if (yTrue[i] === 1 && yPred[i] === 1) tp++;
    else if (yTrue[i] === 0 && yPred[i] === 1) fp++;
    else if (yTrue[i] === 0 && yPred[i] === 0) tn++;
    else fn++;
  }
  return { tp, fp, tn, fn };
}

export interface PrecisionRecallF1 {
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

/** Precision/recall null when undefined (no predictions / no positives); F1 from those. */
export function precisionRecallF1(c: ClassificationCounts): PrecisionRecallF1 {
  const precision = c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : null;
  const recall = c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0
    ? (2 * precision * recall) / (precision + recall)
    : null;
  return { precision, recall, f1 };
}

/** Mean of (p − y)². Returns null on empty input. */
export function brierScore(yTrue: number[], probs: number[]): number | null {
  if (yTrue.length === 0 || yTrue.length !== probs.length) return null;
  let s = 0;
  for (let i = 0; i < yTrue.length; i++) s += (probs[i]! - yTrue[i]!) ** 2;
  return s / yTrue.length;
}

export interface CalibrationBin {
  binLow: number;
  binHigh: number;
  count: number;
  meanPredicted: number;
  empiricalRate: number;
}

/** Equal-width reliability bins over [0, 1]. Empty bins are omitted. */
export function calibrationCurve(
  yTrue: number[],
  probs: number[],
  binCount = 10,
): CalibrationBin[] {
  if (yTrue.length === 0 || yTrue.length !== probs.length || binCount <= 0) return [];
  const bins: Array<{ sumP: number; sumY: number; n: number }> = Array.from({ length: binCount }, () => ({
    sumP: 0, sumY: 0, n: 0,
  }));
  for (let i = 0; i < yTrue.length; i++) {
    const p = Math.min(1, Math.max(0, probs[i]!));
    const b = Math.min(binCount - 1, Math.floor(p * binCount));
    bins[b]!.n++;
    bins[b]!.sumP += p;
    bins[b]!.sumY += yTrue[i]!;
  }
  const out: CalibrationBin[] = [];
  for (let b = 0; b < binCount; b++) {
    const bin = bins[b]!;
    if (bin.n === 0) continue;
    out.push({
      binLow: b / binCount,
      binHigh: (b + 1) / binCount,
      count: bin.n,
      meanPredicted: bin.sumP / bin.n,
      empiricalRate: bin.sumY / bin.n,
    });
  }
  return out;
}

export interface ClassBalance {
  positives: number;
  negatives: number;
  positiveRate: number | null;
}

export function classBalance(yTrue: number[]): ClassBalance {
  const positives = yTrue.filter((y) => y === 1).length;
  return {
    positives,
    negatives: yTrue.length - positives,
    positiveRate: yTrue.length > 0 ? positives / yTrue.length : null,
  };
}
