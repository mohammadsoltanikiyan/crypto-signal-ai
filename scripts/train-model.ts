// Phase 6 reproducibility script — trains the meta-label model on REAL
// exchange history through the SAME fetcher and the SAME shared pipeline as
// the Convex action (spec §48): identical inputs + versions ⇒ identical model.
//
//   bun scripts/train-model.ts [SYMBOL] [TIMEFRAME] [SPOT|FUTURES]
//
// Output is the full training artifact JSON plus honest-scope annotations.
// Single-split results are NOT walk-forward validated — run
// scripts/walkforward.ts for the purged anchored walk-forward evaluation.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { fetchKlinesHistory, timeUnitFor } from "../src/convex/exchanges";
import { runTrainingPipeline } from "../src/engine/ml/pipeline";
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
  const exchange = process.argv[5] ?? "binance";
  const barMs = BAR_MS[timeframe] ?? 3_600_000;

  console.error(`[train] fetching ${exchange} ${marketType} ${symbol} ${timeframe} …`);
  const requested = exchange === "okx" ? 300 : 1000;
  const raw = await fetchKlinesHistory(
    exchange, symbol, timeframe, marketType, requested,
  );
  if (!raw || raw.length < 200) {
    console.error(`[train] INSUFFICIENT_DATA: got ${raw?.length ?? 0} candles`);
    process.exit(1);
  }
  const candles: Candle[] =
    timeUnitFor(exchange) === "s" ? raw.map((k) => ({ ...k, time: k.time * 1000 })) : raw;
  console.error(`[train] ${candles.length} candles (${new Date(candles[0]!.time).toISOString()} → ${new Date(candles[candles.length - 1]!.time).toISOString()})`);

  const artifacts = runTrainingPipeline(candles, {
    marketType,
    exchange,
    symbol,
    timeframe,
    barMs,
    validationFraction: 0.3,
  });

  const report = {
    scope: {
      exchange, symbol, timeframe, marketType,
      candleCount: candles.length,
      windowStart: candles[0]!.time,
      windowEnd: candles[candles.length - 1]!.time,
      validationScheme: "single chronological split (30%) with purge + embargo",
      walkForwardValidated: false,
      note: "NOT VALIDATED out-of-sample beyond the single chronological split — use scripts/walkforward.ts for purged walk-forward evaluation",
    },
    versions: {
      pipeline: artifacts.pipelineVersion,
      model: artifacts.model.modelVersion,
      algorithm: artifacts.model.algorithm,
      feature: artifacts.model.featureVersion,
      labeling: "labeling-1.0.0",
    },
    candidates: artifacts.candidates.length,
    dataset: artifacts.dataset.report,
    split: {
      train: artifacts.split.train.length,
      validation: artifacts.split.validation.length,
      purged: artifacts.split.purgedTrainRows,
      validationStartIndex: artifacts.split.validationStartIndex,
    },
    threshold: artifacts.threshold,
    selectedFeatures: artifacts.selectedFeatures,
    trainClassBalance: artifacts.model.trainedOn,
    outOfSampleMetrics: artifacts.metrics,
    validationClassBalance: artifacts.classBalance,
    weights: Object.fromEntries(
      artifacts.model.featureNames.map((n, i) => [n, artifacts.model.weights[i]]),
    ),
  };
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(`[train] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
