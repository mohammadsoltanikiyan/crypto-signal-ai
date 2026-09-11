// Phase 7 reproducibility script — purged anchored walk-forward on REAL
// exchange history through the SAME fetcher and the SAME shared pipeline as
// the Convex action (spec §48). Prints the full honest artifact JSON.
//
//   bun scripts/walkforward.ts [SYMBOL] [TIMEFRAME] [SPOT|FUTURES] [EXCHANGE] [FOLDS]
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { fetchKlinesHistory, timeUnitFor } from "../src/convex/exchanges";
import { runTrainingPipeline, PIPELINE_VERSION } from "../src/engine/ml/pipeline";
import { foldIsLeakFree } from "../src/engine/ml/walkforward";
import type { Candle } from "../src/engine/indicators";

const BAR_MS = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
} as const;

async function main() {
  const symbol = process.argv[2] ?? "BTC/USDT";
  const timeframe = (process.argv[3] ?? "1h") as keyof typeof BAR_MS;
  const marketType = (process.argv[4] ?? "SPOT") === "FUTURES" ? "FUTURES" : "SPOT";
  const exchange = process.argv[5] ?? "okx";
  const nFolds = Math.max(2, Number(process.argv[6] ?? "3"));
  const barMs = BAR_MS[timeframe] ?? 3_600_000;

  console.error(`[wf] fetching ${exchange} ${marketType} ${symbol} ${timeframe} …`);
  const requested = exchange === "okx" ? 300 : 1000;
  const raw = await fetchKlinesHistory(exchange as never, symbol, timeframe as never, marketType, requested);
  if (!raw || raw.length < 200) {
    console.error(`[wf] INSUFFICIENT_DATA: got ${raw?.length ?? 0} candles`);
    process.exit(1);
  }
  const candles: Candle[] =
    timeUnitFor(exchange as never) === "s" ? raw.map((k) => ({ ...k, time: k.time * 1000 })) : raw;
  console.error(
    `[wf] ${candles.length} candles (${new Date(candles[0]!.time).toISOString()} → ${new Date(
      candles[candles.length - 1]!.time,
    ).toISOString()})`,
  );

  const artifacts = runTrainingPipeline(candles, {
    marketType,
    exchange,
    symbol,
    timeframe,
    barMs,
    validationFraction: 0.3,
    walkForward: { nFolds },
  });

  const wf = artifacts.walkForward;
  const wfSummary =
    wf.status === "APPLIED"
      ? {
          status: "APPLIED",
          folds: wf.result.folds.map((f) => ({
            fold: f.fold,
            trainRows: f.trainRows,
            purgedRows: f.purgedRows,
            testRows: f.testRows,
            testStartIndex: f.testStartIndex,
            threshold: f.threshold,
            testAuc: f.testAuc,
            testBrier: f.testBrier,
            testPositiveRate: f.testPositiveRate,
          })),
          pooledAuc: wf.result.pooledAuc,
          pooledPrAuc: wf.result.pooledPrAuc,
          pooledBrier: wf.result.pooledBrier,
          pooledConfusion: wf.result.pooledConfusion,
          pooledPrecisionRecallF1: wf.result.pooledPrecisionRecallF1,
          pooledClassBalance: wf.result.pooledClassBalance,
          pooledCalibration: wf.result.pooledCalibration,
          leakFree: foldIsLeakFree(artifacts.dataset.rows, wf.result),
        }
      : wf;

  const report = {
    scope: {
      exchange,
      symbol,
      timeframe,
      marketType,
      candleCount: candles.length,
      windowStart: candles[0]!.time,
      windowEnd: candles[candles.length - 1]!.time,
    },
    versions: {
      pipeline: PIPELINE_VERSION,
      model: artifacts.model.modelVersion,
      algorithm: artifacts.model.algorithm,
      feature: artifacts.model.featureVersion,
      labeling: "labeling-1.0.0",
      walkForward: wf.status === "APPLIED" ? wf.result.walkforwardVersion : null,
    },
    candidates: artifacts.candidates.length,
    dataset: artifacts.dataset.report,
    singleSplit: {
      // Phase 6 baseline evaluation (train-selected threshold, held-out block)
      train: artifacts.split.train.length,
      validation: artifacts.split.validation.length,
      purged: artifacts.split.purgedTrainRows,
      metrics: artifacts.metrics,
      classBalance: artifacts.classBalance,
    },
    walkForward: wfSummary,
    calibration: artifacts.calibration,
    selectedFeatures: artifacts.selectedFeatures,
    threshold: artifacts.threshold,
    honestConclusion: (() => {
      if (wf.status !== "APPLIED") return `WALK-FORWARD NOT RUN: ${wf.reason}`;
      const auc = wf.result.pooledAuc;
      if (auc === null)
        return "EDGE NOT DEMONSTRATED: pooled OOF AUC undefined (degenerate OOF class balance in this window)";
      if (auc <= 0.5)
        return `EDGE NOT DEMONSTRATED: pooled OOF AUC ${auc.toFixed(3)} ≤ 0.5 on this window`;
      return `OOF AUC ${auc.toFixed(3)} — inspect per-fold stability + calibration before trusting; single-window results are not proof of edge`;
    })(),
  };
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(`[wf] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
