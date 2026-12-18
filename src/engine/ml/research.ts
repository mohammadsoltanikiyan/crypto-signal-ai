import type { Candle } from "../indicators";
import {
  foldIsLeakFree,
  type WalkForwardResult,
} from "./walkforward";
import {
  runTrainingPipeline,
  type PipelineOptions,
  type TrainingArtifacts,
} from "./pipeline";
import {
  buildOutOfSampleTradesFromWalkForward,
  evaluateOutOfSampleEconomics,
  type EconomicEvaluation,
} from "./economic-evaluation";

export interface ResearchScope {
  exchange: string;
  sourceExchange: string;
  symbol: string;
  timeframe: string;
  marketType: "SPOT" | "FUTURES";
  barMs: number;
}

export interface CandleAudit {
  count: number;
  firstTime: number;
  lastTime: number;
  duplicateTimestamps: number;
  outOfOrderTimestamps: number;
  gaps: number;
  malformedBars: number;
  closedBarsOnly: true;
}

export interface IsolatedMlCandidate {
  status: "RESEARCH_ONLY";
  promotionEligible: false;
  scope: ResearchScope;
  versions: {
    pipeline: string;
    model: string;
    feature: string;
    labeling: string;
    walkForward: string | null;
  };
  candleAudit: CandleAudit;
  training: {
    candidates: number;
    datasetRows: number;
    trainRows: number;
    validationRows: number;
    purgedRows: number;
    validationStatus: TrainingArtifacts["validationStatus"];
    metrics: TrainingArtifacts["metrics"];
    classBalance: TrainingArtifacts["classBalance"];
    selectedFeatures: string[];
    threshold: number;
    walkForward: null | {
      leakFree: boolean;
      folds: WalkForwardResult["folds"];
      pooledAuc: number | null;
      pooledPrAuc: number | null;
      pooledBrier: number | null;
      pooledRows: number;
    };
    economicEvaluation: EconomicEvaluation | null;
  };
  artifact: {
    algorithm: string;
    featureNames: string[];
    weights: number[];
    bias: number;
    standardizer: TrainingArtifacts["model"]["standardizer"];
    calibration: TrainingArtifacts["calibration"];
  };
  restrictions: {
    persisted: false;
    promoted: false;
    usedBySignalScoring: false;
    liveTradingAuthority: false;
  };
}

export function auditResearchCandles(
  candles: ReadonlyArray<Candle>,
  barMs: number,
  asOf = Date.now(),
): CandleAudit {
  if (!Number.isInteger(barMs) || barMs <= 0) {
    throw new Error("INVALID_BAR_INTERVAL");
  }
  if (candles.length < 200) {
    throw new Error(`INSUFFICIENT_DATA: got ${candles.length}, need >= 200 closed candles`);
  }

  let duplicateTimestamps = 0;
  let outOfOrderTimestamps = 0;
  let gaps = 0;
  let malformedBars = 0;
  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i]!;
    const values = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume];
    if (
      values.some((value) => !Number.isFinite(value)) ||
      candle.time <= 0 || candle.open <= 0 || candle.high <= 0 ||
      candle.low <= 0 || candle.close <= 0 || candle.volume < 0 ||
      candle.high < Math.max(candle.open, candle.close, candle.low) ||
      candle.low > Math.min(candle.open, candle.close, candle.high) ||
      candle.time % barMs !== 0 || candle.time + barMs > asOf
    ) {
      malformedBars++;
    }
    if (i === 0) continue;
    const delta = candle.time - candles[i - 1]!.time;
    if (delta === 0) duplicateTimestamps++;
    else if (delta < 0) outOfOrderTimestamps++;
    else if (delta > barMs) gaps += Math.max(1, Math.round(delta / barMs) - 1);
  }
  if (duplicateTimestamps || outOfOrderTimestamps || malformedBars) {
    throw new Error(
      `INVALID_CANDLE_SERIES: duplicates=${duplicateTimestamps}, outOfOrder=${outOfOrderTimestamps}, malformed=${malformedBars}`,
    );
  }
  return {
    count: candles.length,
    firstTime: candles[0]!.time,
    lastTime: candles[candles.length - 1]!.time,
    duplicateTimestamps,
    outOfOrderTimestamps,
    gaps,
    malformedBars,
    closedBarsOnly: true,
  };
}

export type MlResearchTuningOptions = Pick<NonNullable<PipelineOptions["walkForward"]>, "trainConfigCandidates" | "innerValidationFraction">;

export function runIsolatedMlResearch(
  candles: Candle[],
  scope: ResearchScope,
  tuningOptions?: MlResearchTuningOptions,
): IsolatedMlCandidate {
  if (!/^[a-z0-9-]{2,32}$/.test(scope.exchange) || scope.exchange !== scope.sourceExchange) {
    throw new Error("SOURCE_EXCHANGE_MISMATCH");
  }
  if (!["15m", "1h", "4h", "1d"].includes(scope.timeframe) || (scope.marketType !== "SPOT" && scope.marketType !== "FUTURES")) {
    throw new Error("INVALID_RESEARCH_SCOPE");
  }
  if (scope.marketType === "FUTURES") {
    throw new Error("FUTURES_RESEARCH_BLOCKED: historical funding and derivatives are not available");
  }
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(scope.symbol)) {
    throw new Error("INVALID_SYMBOL");
  }
  const candleAudit = auditResearchCandles(candles, scope.barMs);
  if (candleAudit.gaps > 0) {
    throw new Error(`RESEARCH_GAPS_PRESENT:${candleAudit.gaps}`);
  }
  const options: PipelineOptions = {
    exchange: scope.exchange,
    symbol: scope.symbol,
    timeframe: scope.timeframe,
    marketType: scope.marketType,
    barMs: scope.barMs,
    validationFraction: 0.3,
    walkForward: {
      nFolds: 3,
      embargoBars: 25,
      ...(tuningOptions?.trainConfigCandidates ? { trainConfigCandidates: tuningOptions.trainConfigCandidates } : {}),
      ...(tuningOptions?.innerValidationFraction != null ? { innerValidationFraction: tuningOptions.innerValidationFraction } : {}),
    },
  };
  const result = runTrainingPipeline(candles, options);
  const economicTrades = result.walkForward.status === "APPLIED"
    ? buildOutOfSampleTradesFromWalkForward(candles, result.dataset.rows, result.walkForward.result)
    : [];
  const economicEvaluation = economicTrades.length
    ? evaluateOutOfSampleEconomics(economicTrades, {
        feeRatePerSide: 0.0004,
        slippageRatePerSide: 0.0002,
        initialEquity: 10_000,
        pricesIncludeSlippage: true,
      })
    : null;
  const walkForward = result.walkForward.status === "APPLIED"
    ? {
        leakFree: foldIsLeakFree(result.dataset.rows, result.walkForward.result),
        folds: result.walkForward.result.folds,
        pooledAuc: result.walkForward.result.pooledAuc,
        pooledPrAuc: result.walkForward.result.pooledPrAuc,
        pooledBrier: result.walkForward.result.pooledBrier,
        pooledRows: result.walkForward.result.oof.length,
      }
    : null;

  return {
    status: "RESEARCH_ONLY",
    promotionEligible: false,
    scope,
    versions: {
      pipeline: result.pipelineVersion,
      model: result.model.modelVersion,
      feature: result.model.featureVersion,
      labeling: "triple-barrier-1.0.0",
      walkForward: result.walkForward.status === "APPLIED" ? result.walkForward.result.walkforwardVersion : null,
    },
    candleAudit,
    training: {
      candidates: result.candidates.length,
      datasetRows: result.dataset.rows.length,
      trainRows: result.split.train.length,
      validationRows: result.split.validation.length,
      purgedRows: result.split.purgedTrainRows,
      validationStatus: result.validationStatus,
      metrics: result.metrics,
      classBalance: result.classBalance,
      selectedFeatures: result.selectedFeatures,
      threshold: result.threshold.threshold,
      walkForward,
      economicEvaluation,
    },
    artifact: {
      algorithm: result.model.algorithm,
      featureNames: result.model.featureNames,
      weights: result.model.weights,
      bias: result.model.bias,
      standardizer: result.model.standardizer,
      calibration: result.calibration,
    },
    restrictions: {
      persisted: false,
      promoted: false,
      usedBySignalScoring: false,
      liveTradingAuthority: false,
    },
  };
}


/**
 * A gap is a hard research boundary. Segments are returned as independent
 * slices; callers must never concatenate them or let indicators/labels cross
 * a boundary. Short segments are reported and omitted, never padded.
 */
export interface ContiguousResearchSegment {
  startIndex: number;
  endIndexExclusive: number;
  firstTime: number;
  lastTime: number;
  candleCount: number;
}

export interface SegmentPartition {
  segments: ContiguousResearchSegment[];
  skippedShortSegments: number;
  gapIntervals: number;
}

/**
 * Partition one symbol's already-audited, strictly ordered candles at every
 * missing interval. The default 200-bar floor matches the research audit's
 * minimum input size; callers may raise it for model-specific warmup needs.
 */
export function partitionContiguousResearchSegments(
  candles: ReadonlyArray<Candle>,
  barMs: number,
  minSegmentBars = 200,
): SegmentPartition {
  if (!Number.isInteger(barMs) || barMs <= 0) throw new Error("INVALID_BAR_INTERVAL");
  if (!Number.isInteger(minSegmentBars) || minSegmentBars < 1) {
    throw new Error("INVALID_MIN_SEGMENT_BARS");
  }
  const segments: ContiguousResearchSegment[] = [];
  let start = 0;
  let skippedShortSegments = 0;
  let gapIntervals = 0;

  const emit = (end: number): void => {
    const candleCount = end - start;
    if (candleCount >= minSegmentBars) {
      segments.push({
        startIndex: start,
        endIndexExclusive: end,
        firstTime: candles[start]!.time,
        lastTime: candles[end - 1]!.time,
        candleCount,
      });
    } else {
      skippedShortSegments++;
    }
  };

  for (let i = 1; i < candles.length; i++) {
    const delta = candles[i]!.time - candles[i - 1]!.time;
    if (delta <= 0 || delta % barMs !== 0) {
      throw new Error("INVALID_CANDLE_SERIES");
    }
    if (delta > barMs) {
      emit(i);
      start = i;
      gapIntervals += Math.round(delta / barMs) - 1;
    }
  }
  if (candles.length > 0) emit(candles.length);

  return { segments, skippedShortSegments, gapIntervals };
}


export interface SegmentedResearchResult {
  status: "RESEARCH_ONLY";
  scope: ResearchScope;
  partition: SegmentPartition;
  /** Each model is trained and evaluated only inside its own contiguous segment. */
  segmentResults: Array<{
    segment: ContiguousResearchSegment;
    candidate: IsolatedMlCandidate | null;
    error: string | null;
  }>;
  restrictions: {
    segmentsCombined: false;
    promoted: false;
    usedBySignalScoring: false;
    liveTradingAuthority: false;
  };
}

/**
 * Run isolated research independently on each sufficiently large contiguous
 * segment for ONE symbol/venue/timeframe. Models and rows are deliberately
 * not pooled across gaps; failed/undersized segments remain explicit.
 */
export function runSegmentedIsolatedMlResearch(
  candles: Candle[],
  scope: ResearchScope,
  minSegmentBars = 1_000,
  tuningOptions?: MlResearchTuningOptions,
): SegmentedResearchResult {
  // Validate the complete source once, allowing gaps but rejecting malformed
  // timestamps/bars. Then segment boundaries become hard model boundaries.
  const audit = auditResearchCandles(candles, scope.barMs);
  const partition = partitionContiguousResearchSegments(candles, scope.barMs, minSegmentBars);
  if (audit.gaps !== partition.gapIntervals) {
    throw new Error("SEGMENT_GAP_AUDIT_MISMATCH");
  }
  const segmentResults = partition.segments.map((segment) => {
    const slice = candles.slice(segment.startIndex, segment.endIndexExclusive);
    try {
      return {
        segment,
        candidate: runIsolatedMlResearch(slice, scope, tuningOptions),
        error: null,
      };
    } catch (error) {
      return {
        segment,
        candidate: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  return {
    status: "RESEARCH_ONLY",
    scope,
    partition,
    segmentResults,
    restrictions: {
      segmentsCombined: false,
      promoted: false,
      usedBySignalScoring: false,
      liveTradingAuthority: false,
    },
  };
}
