// Purged anchored walk-forward validation — Phase 7 (spec §17, §42).
//
// SCHEME (documented):
//   • The chronologically ordered dataset is cut into `nFolds` DISJOINT,
//     consecutive test blocks occupying the LAST nFolds × blockSize rows
//     (no shuffling, ever). All rows before the test region form fold 0's
//     initial training window.
//   • Fold k trains on ALL rows before its test block (anchored expanding
//     window) after PURGE + EMBARGO: any training row whose label window
//     reaches the forbidden zone (testStartIndex − embargoBars … ∞) is
//     removed — overlapping labels can never leak future outcomes.
//   • Per fold: feature selection on train rows ONLY, model fit on train
//     ONLY, threshold selected on train predictions ONLY (spec Rule 7).
//   • Test predictions are collected OUT-OF-FOLD (OOF): every row is scored
//     by a model that never saw it. Pooled OOF metrics are the honest
//     performance estimate; the per-fold table exposes stability (§19).
//   • Raw OOF logits are exposed for Platt calibration (see calibration.ts).
//
// Trading-metric evaluation of a threshold happens OUTSIDE this module via
// the same backtester (see gate.ts compareGated) — never mixed into training.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { DatasetRow } from "./dataset";
import {
  selectFeaturesByCorrelation,
  fitModel,
  predictProbability,
  predictLogit,
  selectThresholdOnTrain,
  DEFAULT_TRAIN_CONFIG,
  type TrainConfig,
} from "./logistic";
import {
  brierScore,
  calibrationCurve,
  classBalance,
  confusionMatrix,
  precisionRecallF1,
  prAuc,
  rocAuc,
  type ClassBalance,
} from "./metrics";

export const WALKFORWARD_VERSION = "walkforward-1.0.0";

/** Minimum rows a fold must be able to train on after purge. */
export const MIN_TRAIN_ROWS = 10;

export interface WalkForwardConfig {
  nFolds: number;
  /** Extra bars excluded before each test block (on top of purge). */
  embargoBars: number;
  /** Max features per fold via train-only correlation filter. Default n/10 (min 2). */
  maxFeatures?: number;
  /** Optional nested train-only hyperparameter search; outer OOF rows remain untouched. */
  trainConfigCandidates?: TrainConfig[];
  /** Tail fraction of each outer training window reserved for inner model selection. */
  innerValidationFraction?: number;
}

export interface FoldReport {
  fold: number;
  trainRows: number;
  purgedRows: number;
  testRows: number;
  /** First signal index of the (purged+embargoed-protected) test block. */
  testStartIndex: number;
  testEndIndex: number;
  selectedFeatures: string[];
  threshold: number;
  trainF1: number | null;
  /** Fold-local test metrics (diagnostics only — pooled OOF is the estimate). */
  testAuc: number | null;
  testBrier: number | null;
  testPositiveRate: number | null;
  /** Present only when nested train-only hyperparameter selection was enabled. */
  tuning?: {
    innerTrainRows: number;
    innerValidationRows: number;
    purgedRows: number;
    selectedConfig: TrainConfig;
    candidateScores: Array<{ config: TrainConfig; validationBrier: number | null }>;
  };
}

export interface OofRow {
  signalIndex: number;
  y: 0 | 1;
  /** Model probability for this row (out-of-fold). */
  p: number;
  /** Raw model logit — input to Platt calibration. */
  logit: number;
  fold: number;
}

export interface WalkForwardResult {
  walkforwardVersion: string;
  config: WalkForwardConfig;
  /** Row index where the test region begins (first fold-0 train row count). */
  testRegionStartRow: number;
  folds: FoldReport[];
  /** Pooled out-of-fold predictions — one per scored test row. */
  oof: OofRow[];
  pooledAuc: number | null;
  pooledPrAuc: number | null;
  pooledBrier: number | null;
  pooledConfusion: { tp: number; fp: number; tn: number; fn: number };
  pooledPrecisionRecallF1: { precision: number | null; recall: number | null; f1: number | null };
  pooledClassBalance: ClassBalance;
  pooledCalibration: ReturnType<typeof calibrationCurve>;
}

function selectTrainConfig(
  trainRows: ReadonlyArray<DatasetRow>,
  featureNames: string[],
  cfg: WalkForwardConfig,
): NonNullable<FoldReport["tuning"]> {
  const candidates = cfg.trainConfigCandidates ?? [];
  if (candidates.length < 2) throw new Error("WALKFORWARD_TUNING_REQUIRES_TWO_CONFIGS");
  const fraction = cfg.innerValidationFraction ?? 0.2;
  if (!Number.isFinite(fraction) || fraction < 0.1 || fraction > 0.4) {
    throw new Error("WALKFORWARD_INVALID_INNER_VALIDATION_FRACTION");
  }
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.l2) || candidate.l2 < 0 ||
        !Number.isFinite(candidate.lr) || candidate.lr <= 0 ||
        !Number.isInteger(candidate.epochs) || candidate.epochs < 1) {
      throw new Error("WALKFORWARD_INVALID_TRAIN_CONFIG_CANDIDATE");
    }
  }

  const splitAt = Math.floor(trainRows.length * (1 - fraction));
  const innerValidation = trainRows.slice(splitAt);
  if (splitAt < MIN_TRAIN_ROWS || innerValidation.length < 5) {
    throw new Error("WALKFORWARD_INNER_VALIDATION_INSUFFICIENT_DATA");
  }
  const forbiddenFrom = innerValidation[0]!.signalIndex - Math.max(0, cfg.embargoBars);
  const innerTrain = trainRows.slice(0, splitAt).filter(row => row.exitIndex < forbiddenFrom);
  const purgedRows = splitAt - innerTrain.length;
  if (innerTrain.length < MIN_TRAIN_ROWS) {
    throw new Error("WALKFORWARD_INNER_TRAIN_INSUFFICIENT_AFTER_PURGE");
  }

  const maxFeatures = cfg.maxFeatures ?? Math.max(2, Math.floor(innerTrain.length / 10));
  const candidateScores = candidates.map(config => {
    const selection = selectFeaturesByCorrelation(
      innerTrain.map(row => row.x),
      innerTrain.map(row => row.y),
      featureNames,
      maxFeatures,
    );
    const model = fitModel(
      innerTrain.map(row => selection.keepIdx.map(index => row.x[index]!)),
      innerTrain.map(row => row.y),
      selection.selected,
      "features-walkforward-inner",
      config,
    );
    const probabilities = innerValidation.map(row => predictProbability(
      model,
      selection.keepIdx.map(index => row.x[index]!),
    ));
    return {
      config: { ...config },
      validationBrier: brierScore(innerValidation.map(row => row.y as number), probabilities),
    };
  });
  const best = candidateScores.reduce((winner, current) => {
    if (current.validationBrier == null) return winner;
    if (winner.validationBrier == null || current.validationBrier < winner.validationBrier) return current;
    return winner;
  }, candidateScores[0]!);
  if (best.validationBrier == null) throw new Error("WALKFORWARD_TUNING_NO_VALID_BRIER_SCORE");
  return {
    innerTrainRows: innerTrain.length,
    innerValidationRows: innerValidation.length,
    purgedRows,
    selectedConfig: { ...best.config },
    candidateScores,
  };
}

/**
 * Run purged anchored walk-forward. Throws (reason-coded) when the data
 * cannot support the requested folds — never degrades silently.
 */
export function runWalkForward(
  rows: ReadonlyArray<DatasetRow>,
  featureNames: string[],
  cfg: WalkForwardConfig,
): WalkForwardResult {
  if (cfg.nFolds < 2) throw new Error("WALKFORWARD_INVALID: nFolds must be >= 2");
  const n = rows.length;
  // Anchored layout: the data is divided into nFolds + 1 equal chunks.
  // Chunk 0 is fold 0's initial training window; fold k tests on chunk k + 1
  // and trains on EVERYTHING before its test block (expanding window after
  // purge + embargo). The last fold absorbs the rounding remainder.
  const chunkSize = Math.floor(n / (cfg.nFolds + 1));
  if (chunkSize < 5) {
    throw new Error(
      `WALKFORWARD_INSUFFICIENT_DATA: ${n} rows cannot support ${cfg.nFolds} folds (chunk size ${chunkSize} < 5)`,
    );
  }
  const testRegionStartRow = chunkSize;
  if (testRegionStartRow < MIN_TRAIN_ROWS) {
    throw new Error(
      `WALKFORWARD_INSUFFICIENT_DATA: initial train window ${testRegionStartRow} < ${MIN_TRAIN_ROWS}`,
    );
  }

  const folds: FoldReport[] = [];
  const oof: OofRow[] = [];
  const allProbs: number[] = [];
  const allTrue: number[] = [];
  const allPred: number[] = [];

  for (let k = 0; k < cfg.nFolds; k++) {
    const testStartRow = testRegionStartRow + k * chunkSize;
    const testEndRow = k === cfg.nFolds - 1 ? n : testStartRow + chunkSize;
    const test = rows.slice(testStartRow, testEndRow);
    const testStartIndex = test[0]!.signalIndex;
    const testEndIndex = test[test.length - 1]!.signalIndex;
    const forbiddenFrom = testStartIndex - Math.max(0, cfg.embargoBars);

    // Anchored expanding train window with purge + embargo.
    const train: DatasetRow[] = [];
    let purged = 0;
    for (let i = 0; i < testStartRow; i++) {
      const row = rows[i]!;
      if (row.exitIndex >= forbiddenFrom) {
        purged++;
        continue;
      }
      train.push(row);
    }
    if (train.length < MIN_TRAIN_ROWS) {
      throw new Error(
        `WALKFORWARD_INSUFFICIENT_DATA: fold ${k} has ${train.length} train rows after purge`,
      );
    }

    // Nested train-only model selection: the inner tail is separated from
    // its training history with a second purge + embargo. The outer test
    // block is never consulted when choosing hyperparameters.
    const tuning = cfg.trainConfigCandidates?.length
      ? selectTrainConfig(train, featureNames, cfg)
      : undefined;
    const trainConfig = tuning?.selectedConfig ?? DEFAULT_TRAIN_CONFIG;

    // Train-only feature selection + fit + threshold (Rules 4/7).
    const maxFeatures = Math.max(2, Math.floor(train.length / 10));
    const selection = selectFeaturesByCorrelation(
      train.map((r) => r.x),
      train.map((r) => r.y),
      featureNames,
      cfg.maxFeatures ?? maxFeatures,
    );
    const keepIdx = selection.keepIdx;
    const model = fitModel(
      train.map((r) => keepIdx.map((j) => r.x[j]!)),
      train.map((r) => r.y),
      selection.selected,
      "features-walkforward",
      trainConfig,
    );
    const threshold = selectThresholdOnTrain(
      model,
      train.map((r) => keepIdx.map((j) => r.x[j]!)),
      train.map((r) => r.y),
    );

    // Out-of-fold scoring (probability AND raw logit for calibration).
    test.forEach((r) => {
      const x = keepIdx.map((j) => r.x[j]!);
      const logit = predictLogit(model, x);
      const p = predictProbability(model, x);
      oof.push({ signalIndex: r.signalIndex, y: r.y, p, logit, fold: k });
      allProbs.push(p);
      allTrue.push(r.y as number);
      allPred.push(p >= threshold.threshold ? 1 : 0);
    });

    const foldTrue = test.map((r) => r.y as number);
    const foldProbs = oof.slice(oof.length - test.length).map((o) => o.p);

    folds.push({
      fold: k,
      trainRows: train.length,
      purgedRows: purged,
      testRows: test.length,
      testStartIndex,
      testEndIndex,
      selectedFeatures: selection.selected,
      threshold: threshold.threshold,
      trainF1: threshold.trainF1,
      testAuc: rocAuc(foldTrue, foldProbs),
      testBrier: brierScore(foldTrue, foldProbs),
      testPositiveRate: classBalance(foldTrue).positiveRate,
      ...(tuning ? { tuning } : {}),
    });
  }

  const cm = confusionMatrix(allTrue, allPred);
  return {
    walkforwardVersion: WALKFORWARD_VERSION,
    config: cfg,
    testRegionStartRow,
    folds,
    oof,
    pooledAuc: rocAuc(allTrue, allProbs),
    pooledPrAuc: prAuc(allTrue, allProbs),
    pooledBrier: brierScore(allTrue, allProbs),
    pooledConfusion: cm,
    pooledPrecisionRecallF1: precisionRecallF1(cm),
    pooledClassBalance: classBalance(allTrue),
    pooledCalibration: calibrationCurve(allTrue, allProbs, 10),
  };
}

/**
 * Leakage audit (spec §39): independently recomputes the purge decision for
 * every fold from the raw rows and verifies (a) the recorded purged /
 * train-row counts match, and (b) NO row inside the training region has a
 * label window reaching the protected zone [testStartIndex − embargo, ∞).
 * Row positions — not signalIndex values — drive the check, mirroring the
 * chronological chunk layout of runWalkForward.
 */
export function foldIsLeakFree(
  rows: ReadonlyArray<DatasetRow>,
  result: WalkForwardResult,
): boolean {
  const n = rows.length;
  const chunkSize = Math.floor(n / (result.config.nFolds + 1));
  if (chunkSize < 1) return false;
  for (const f of result.folds) {
    const testStartRow = chunkSize + f.fold * chunkSize;
    const forbiddenFrom = f.testStartIndex - Math.max(0, result.config.embargoBars);
    let purged = 0;
    let kept = 0;
    for (let i = 0; i < testStartRow; i++) {
      if (rows[i]!.exitIndex >= forbiddenFrom) purged++;
      else kept++;
    }
    if (purged !== f.purgedRows || kept !== f.trainRows) return false;

    if (result.config.trainConfigCandidates?.length) {
      if (!f.tuning) return false;
      const outerTrain: DatasetRow[] = [];
      for (let i = 0; i < testStartRow; i++) {
        const row = rows[i]!;
        if (row.exitIndex < forbiddenFrom) outerTrain.push(row);
      }
      const fraction = result.config.innerValidationFraction ?? 0.2;
      const splitAt = Math.floor(outerTrain.length * (1 - fraction));
      const innerValidation = outerTrain.slice(splitAt);
      if (!innerValidation.length || splitAt < MIN_TRAIN_ROWS) return false;
      const innerForbiddenFrom = innerValidation[0]!.signalIndex - Math.max(0, result.config.embargoBars);
      const innerTrain = outerTrain.slice(0, splitAt).filter(row => row.exitIndex < innerForbiddenFrom);
      if (f.tuning.innerTrainRows !== innerTrain.length ||
          f.tuning.innerValidationRows !== innerValidation.length ||
          f.tuning.purgedRows !== splitAt - innerTrain.length ||
          innerTrain.some(row => row.exitIndex >= innerForbiddenFrom) ||
          !result.config.trainConfigCandidates.some(candidate =>
            candidate.l2 === f.tuning!.selectedConfig.l2 &&
            candidate.lr === f.tuning!.selectedConfig.lr &&
            candidate.epochs === f.tuning!.selectedConfig.epochs)) return false;
    } else if (f.tuning) {
      return false;
    }
  }
  return true;
}
