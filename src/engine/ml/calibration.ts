// Probability calibration — Phase 7 (spec §20).
//
// Platt scaling: fit p̂ = sigmoid(A · z + B) where z is the model's raw logit.
// A/B are fitted by full-batch gradient descent on OUT-OF-FOLD predictions —
// each OOF row was scored by a model that never trained on it, so the
// calibration fit is legitimate (this is the standard supervised setup, and
// it never touches a final holdout).
//
// JUSTIFICATION GATE (spec §20 — do not call an uncalibrated score a
// probability, and do not pretend to calibrate on 20 rows): calibration is
// produced only when the OOF set has enough rows AND both classes. Otherwise
// the result is explicitly NOT_JUSTIFIED with the reason — the caller must
// surface that, not silently apply A/B.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { sigmoid } from "./logistic";
import { brierScore, calibrationCurve, classBalance } from "./metrics";

export const CALIBRATION_VERSION = "platt-1.0.0";

/** Minimum OOF rows before a Platt fit is defensible. */
export const MIN_OOF_ROWS = 100;

export interface PlattCalibration {
  calibrationVersion: string;
  status: "APPLIED" | "NOT_JUSTIFIED";
  a: number | null;
  b: number | null;
  reason: string | null;
  /** Diagnostics computed BEFORE calibration is applied. */
  oofBrierBefore: number | null;
  oofBrierAfter: number | null;
  oofBins: ReturnType<typeof calibrationCurve>;
  oofRows: number;
}

/**
 * Fit Platt scaling on OOF (logit, label) pairs. Returns NOT_JUSTIFIED with a
 * reason when the gate fails; the `a`/`b` fields stay null in that case.
 */
export function fitPlatt(
  logits: number[],
  yTrue: number[],
  minRows = MIN_OOF_ROWS,
): PlattCalibration {
  const n = logits.length;
  const base = {
    calibrationVersion: CALIBRATION_VERSION,
    oofRows: n,
    oofBins: [] as ReturnType<typeof calibrationCurve>,
    oofBrierBefore: null as number | null,
    oofBrierAfter: null as number | null,
  };
  if (n === 0 || logits.length !== yTrue.length) {
    return { ...base, status: "NOT_JUSTIFIED", a: null, b: null, reason: "NO_OOF_DATA" };
  }
  const balance = classBalance(yTrue);
  if (balance.positives === 0 || balance.negatives === 0) {
    return {
      ...base,
      status: "NOT_JUSTIFIED",
      a: null,
      b: null,
      reason: "SINGLE_CLASS_OOF",
      oofBrierBefore: brierScore(yTrue, logits.map(sigmoid)),
      oofBins: calibrationCurve(yTrue, logits.map(sigmoid), 10),
    };
  }
  if (n < minRows) {
    return {
      ...base,
      status: "NOT_JUSTIFIED",
      a: null,
      b: null,
      reason: `INSUFFICIENT_OOF_ROWS: ${n} < ${minRows}`,
      oofBrierBefore: brierScore(yTrue, logits.map(sigmoid)),
      oofBins: calibrationCurve(yTrue, logits.map(sigmoid), 10),
    };
  }

  // Deterministic full-batch GD on log-loss over (A, B).
  let a = 0;
  let b = 0;
  const lr = 0.1;
  const epochs = 3000;
  for (let e = 0; e < epochs; e++) {
    let ga = 0;
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const p = sigmoid(a * logits[i]! + b);
      const err = p - yTrue[i]!;
      ga += err * logits[i]!;
      gb += err;
    }
    a -= (lr * ga) / n;
    b -= (lr * gb) / n;
  }

  const before = logits.map(sigmoid);
  const after = logits.map((z) => sigmoid(a * z + b));
  return {
    calibrationVersion: CALIBRATION_VERSION,
    status: "APPLIED",
    a,
    b,
    reason: null,
    oofBrierBefore: brierScore(yTrue, before),
    oofBrierAfter: brierScore(yTrue, after),
    oofBins: calibrationCurve(yTrue, after, 10),
    oofRows: n,
  };
}

/** Apply a fitted (status APPLIED) Platt map to a raw logit. */
export function applyPlatt(cal: PlattCalibration, logit: number): number {
  if (cal.status !== "APPLIED" || cal.a === null || cal.b === null) {
    return sigmoid(logit);
  }
  return sigmoid(cal.a * logit + cal.b);
}
