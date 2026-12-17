// Shared meta-label training pipeline — Phase 6.
//
// ONE orchestration used by BOTH entry points (spec §48 reproducibility):
//   • the isolated research CLI — emits a non-promotable candidate report
//   • the legacy HTTP training route remains disabled (HTTP 410)
//
// Stages (all documented, all pure):
//   1. candidates   — the REAL spot/futures engines run over history
//                     (prefix series, quote-volume rollups; no future bars)
//   2. dataset      — decision-time features + triple-barrier outcome labels
//   3. split        — chronological with purge + embargo (no shuffling)
//   4. train        — deterministic logistic regression, train rows only
//   5. threshold    — max-F1 over a fixed grid on TRAIN predictions only
//   6. evaluate     — OUT-OF-SAMPLE metrics on the validation block
//
// Failure is explicit: every insufficiency throws a reason-coded Error.
// Never fabricates metrics or imputes data.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "../indicators";
import { runSpotScan } from "../spotEngine";
import { runFuturesScan } from "../futuresEngine";
import { unavailable } from "../derivatives";
import { buildDataset, chronologicalSplit, type Dataset, type ChronologicalSplit } from "./dataset";
import {
  fitModel,
  predictProbability,
  selectFeaturesByCorrelation,
  selectThresholdOnTrain,
  DEFAULT_TRAIN_CONFIG,
  type LogisticModel,
  type ThresholdSelection,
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
import { FEATURE_VERSION } from "../features";
import type { StrategySignal, TripleBarrierConfig } from "../labeling";
import { runWalkForward, type WalkForwardResult } from "./walkforward";
import { fitPlatt, type PlattCalibration } from "./calibration";

export const PIPELINE_VERSION = "pipeline-1.1.0"; // Phase 7: walk-forward + Platt

export const DEFAULT_LABELING: TripleBarrierConfig = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0002,
  intrabarAssumption: "pessimistic",
};

export interface PipelineOptions {
  marketType: "SPOT" | "FUTURES";
  exchange: string;
  symbol: string;
  timeframe: string;
  barMs: number;
  /** Bars skipped before the first candidate (engine warmup). Default 60. */
  warmupBars?: number;
  labeling?: TripleBarrierConfig;
  validationFraction?: number;
  /** Default maxHoldingBars + 1 (a label window can never span the boundary). */
  embargoBars?: number;
  /** Phase 7: run purged anchored walk-forward on the same dataset when provided. */
  walkForward?: { nFolds: number; embargoBars?: number };
}

/** Walk-forward either ran (result included) or honestly reports why not. */
export type WalkForwardOutcome =
  | { status: "APPLIED"; result: WalkForwardResult }
  | { status: "NOT_JUSTIFIED"; reason: string };

/**
 * Pre-Phase-20 G/H — explicit validation-status gate (mandate §13).
 *
 * Distinguishes NOT_VALIDATED (single tiny split, or none) from ADVISORY
 * (some out-of-sample evidence, below the validated bar) from VALIDATED
 * (purged walk-forward applied with a usable pooled AUC and enough OOF rows
 * to mean anything). Never asserts model quality from a tiny sample.
 */
export type ValidationStatus = "NOT_VALIDATED" | "ADVISORY" | "VALIDATED";

/** Minimum OOF/pooled validation rows for a status above NOT_VALIDATED. */
export const MIN_VALIDATION_ROWS = 100;
/** Pooled walk-forward AUC at or above which a model may be called VALIDATED. */
export const VALIDATED_MIN_AUC = 0.55;

export function validationStatusOf(
  walkForward: WalkForwardOutcome,
  validationRows: number,
  rocAuc: number | null,
): ValidationStatus {
  if (walkForward.status === "APPLIED") {
    const n = walkForward.result.oof.length;
    const auc = walkForward.result.pooledAuc;
    if (n >= MIN_VALIDATION_ROWS && auc != null && auc >= VALIDATED_MIN_AUC) return "VALIDATED";
    if (n >= MIN_VALIDATION_ROWS) return "ADVISORY";
    return "NOT_VALIDATED";
  }
  // Single-split evidence: only advisory when the held-out block is large
  // enough to mean anything AND the AUC is above chance. Below either bar —
  // or with no usable AUC at all — the honest state is NOT_VALIDATED.
  if (validationRows >= MIN_VALIDATION_ROWS && rocAuc != null && rocAuc >= 0.5) {
    return "ADVISORY";
  }
  return "NOT_VALIDATED";
}

export interface OutOfSampleMetrics {
  rocAuc: number | null;
  prAuc: number | null;
  brier: number | null;
  precisionRecallF1: { precision: number | null; recall: number | null; f1: number | null };
  confusion: { tp: number; fp: number; tn: number; fn: number };
  calibrationBins: ReturnType<typeof calibrationCurve>;
}

export interface TrainingArtifacts {
  pipelineVersion: string;
  candidates: StrategySignal[];
  dataset: Dataset;
  split: ChronologicalSplit;
  /** Feature subset selected on train rows only (small-sample guard). */
  selectedFeatures: string[];
  model: LogisticModel;
  threshold: ThresholdSelection;
  metrics: OutOfSampleMetrics;
  classBalance: ClassBalance;
  /** Phase 7: purged walk-forward evaluation (or the documented reason it could not run). */
  walkForward: WalkForwardOutcome;
  /** Phase 7: Platt calibration fitted on walk-forward OOF logits (justification-gated). */
  calibration: PlattCalibration | null;
  /** Pre-Phase-20 G/H: explicit validation status of this artifact. */
  validationStatus: ValidationStatus;
}

/** Trailing 24h quote volume ending at bar i (Σ close × volume). */
export function quoteVolume24h(candles: ReadonlyArray<Candle>, i: number, barMs: number): number {
  const span = Math.min(candles.length, Math.max(1, Math.round(86_400_000 / barMs)));
  let sum = 0;
  for (let j = Math.max(0, i - span + 1); j <= i; j++) {
    sum += candles[j]!.close * candles[j]!.volume;
  }
  return sum;
}

/** Precompute trailing quote-volume in one pass instead of re-summing 24h per bar. */
export function buildQuoteVolume24hSeries(candles: ReadonlyArray<Candle>, barMs: number): Float64Array {
  if (!Number.isInteger(barMs) || barMs <= 0) throw new Error("INVALID_BAR_INTERVAL");
  const span = Math.max(1, Math.round(86_400_000 / barMs));
  const result = new Float64Array(candles.length);
  let rolling = 0;
  for (let i = 0; i < candles.length; i++) {
    rolling += candles[i]!.close * candles[i]!.volume;
    if (i >= span) rolling -= candles[i - span]!.close * candles[i - span]!.volume;
    result[i] = rolling;
  }
  return result;
}

/** Generate candidate signals by running the real engine over history. */
export function historicalCandidates(
  opts: PipelineOptions,
  candles: Candle[],
): StrategySignal[] {
  const out: StrategySignal[] = [];
  const quoteVolumeSeries = buildQuoteVolume24hSeries(candles, opts.barMs);
  const start = Math.max(opts.warmupBars ?? 60, 0);
  for (let i = start; i < candles.length - 1; i++) {
    const prefix = candles.slice(0, i + 1);
    const last = prefix[prefix.length - 1]!;
    const qv = quoteVolumeSeries[i]!;
    if (opts.marketType === "SPOT") {
      const res = runSpotScan({
        symbol: opts.symbol, exchange: opts.exchange, timeframe: opts.timeframe,
        candles: prefix,
        price: last.close,
        quoteVolume24h: qv,
        weights: {},
      });
      if (res.side === "LONG") out.push({ index: i, side: "LONG" });
    } else {
      // Historical futures run WITHOUT derivatives (no wired historical
      // funding/OI endpoints yet): UNAVAILABLE with a reason — never today's
      // values projected backward (leakage).
      const res = runFuturesScan({
        symbol: opts.symbol, exchange: opts.exchange, timeframe: opts.timeframe,
        candles: prefix,
        price: last.close,
        quoteVolume24h: qv,
        spotPrice: unavailable("historical spot series not wired for training"),
        derivatives: {
          fundingRatePct: unavailable("historical funding not wired for training"),
          fundingHistory: unavailable("historical funding not wired for training"),
          oiChangePct: unavailable("historical OI not wired for training"),
          takerImbalance: unavailable("historical taker flow not wired for training"),
        },
        weights: {},
      });
      if (res.side === "LONG" || res.side === "SHORT") out.push({ index: i, side: res.side });
    }
  }
  return out;
}

export function runTrainingPipeline(
  candles: Candle[],
  opts: PipelineOptions,
): TrainingArtifacts {
  if (candles.length < 200) {
    throw new Error(`INSUFFICIENT_DATA: got ${candles.length} candles, need >= 200`);
  }
  const labeling = opts.labeling ?? DEFAULT_LABELING;
  const validationFraction = opts.validationFraction ?? 0.3;
  const embargoBars = opts.embargoBars ?? labeling.maxHoldingBars + 1;

  const candidates = historicalCandidates(opts, candles);
  if (candidates.length < 20) {
    throw new Error(
      `INSUFFICIENT_SIGNALS: engine emitted ${candidates.length} candidates, need >= 20`,
    );
  }

  const dataset = buildDataset(candles, candidates, labeling);
  if (dataset.report.built < 20) {
    throw new Error(`INSUFFICIENT_DATASET: built ${dataset.report.built} rows`);
  }

  const split = chronologicalSplit(dataset.rows, { validationFraction, embargoBars });
  if (!split) throw new Error("SPLIT_FAILED: dataset too small after filtering");

  // 4) Feature selection on TRAIN ROWS ONLY (small-sample guard, no leakage),
  // then train on the reduced vector.
  const trainRows = split.train;
  const selection = selectFeaturesByCorrelation(
    trainRows.map((r) => r.x),
    trainRows.map((r) => r.y),
    dataset.featureNames,
    Math.max(2, Math.floor(trainRows.length / 10)),
  );
  const keepIdx = selection.keepIdx;
  const model = fitModel(
    trainRows.map((r) => keepIdx.map((j) => r.x[j]!)),
    trainRows.map((r) => r.y),
    selection.selected,
    FEATURE_VERSION,
    DEFAULT_TRAIN_CONFIG,
  );

  // 5) Threshold from TRAIN predictions ONLY (spec Rule 7).
  const threshold = selectThresholdOnTrain(
    model,
    trainRows.map((r) => keepIdx.map((j) => r.x[j]!)),
    trainRows.map((r) => r.y),
  );

  // 6) OUT-OF-SAMPLE evaluation on the untouched validation block (same
  // train-selected features).
  const valY = split.validation.map((r) => r.y);
  const probs = split.validation.map((r) => predictProbability(model, keepIdx.map((j) => r.x[j]!)));
  const preds = probs.map((p) => (p >= threshold.threshold ? 1 : 0));
  const cm = confusionMatrix(valY, preds);
  const metrics: OutOfSampleMetrics = {
    rocAuc: rocAuc(valY, probs),
    prAuc: prAuc(valY, probs),
    brier: brierScore(valY, probs),
    precisionRecallF1: precisionRecallF1(cm),
    confusion: cm,
    calibrationBins: calibrationCurve(valY, probs, 10),
  };

  // 7) Phase 7: purged anchored walk-forward over the SAME dataset rows.
  // Data that cannot support the requested folds yields an honest
  // NOT_JUSTIFIED outcome — never a degraded or fabricated evaluation.
  let walkForward: WalkForwardOutcome = {
    status: "NOT_JUSTIFIED",
    reason: "NOT_REQUESTED",
  };
  let calibration: PlattCalibration | null = null;
  if (opts.walkForward) {
    try {
      const wf = runWalkForward(dataset.rows, dataset.featureNames, {
        nFolds: opts.walkForward.nFolds,
        embargoBars: opts.walkForward.embargoBars ?? embargoBars,
      });
      walkForward = { status: "APPLIED", result: wf };
      // Platt on out-of-fold logits: every OOF row was scored by a model that
      // never trained on it. fitPlatt enforces its own justification gate
      // (min rows + both classes) and returns NOT_JUSTIFIED otherwise.
      calibration = fitPlatt(
        wf.oof.map((o) => o.logit),
        wf.oof.map((o) => o.y as number),
      );
    } catch (e) {
      walkForward = {
        status: "NOT_JUSTIFIED",
        reason: e instanceof Error ? e.message : String(e),
      };
    }
  }

  return {
    pipelineVersion: PIPELINE_VERSION,
    candidates,
    dataset,
    split,
    selectedFeatures: selection.selected,
    model,
    threshold,
    metrics,
    classBalance: classBalance(valY),
    walkForward,
    calibration,
    validationStatus: validationStatusOf(walkForward, split.validation.length, metrics.rocAuc),
  };
}
