// Convex ML module — Phase 6 (spec §14, §17, §19, §43).
//
// trainMetaModel is the real pipeline on real data:
//   fetch public klines → historical engines emit candidate signals →
//   meta-label dataset (decision-time features, triple-barrier outcome) →
//   chronological split with purge + embargo → train logistic model →
//   OUT-OF-SAMPLE metrics on the validation block → append to mlModels.
//
// Historical FUTURES candidates run with derivatives marked UNAVAILABLE
// (funding/OI have no wired historical endpoints yet) — the model trains on
// what was knowable at each decision time, never on today's derivatives data
// projected backward. Historical derivatives enrichment is Phase 7 work.
//
// Actions cannot touch ctx.db; the registry append goes through an internal
// mutation. Live gate integration is Phase 7+ (spec §13 ordering).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { v } from "convex/values";
import { action, internalMutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { fetchSpotData, fetchFuturesData, timeUnitFor } from "./exchanges";
import { runSpotScan } from "../engine/spotEngine";
import { runFuturesScan } from "../engine/futuresEngine";
import { unavailable } from "../engine/derivatives";
import { buildDataset, chronologicalSplit } from "../engine/ml/dataset";
import {
  fitModel,
  predictProbability,
  selectThresholdOnTrain,
  DEFAULT_TRAIN_CONFIG,
} from "../engine/ml/logistic";
import {
  brierScore,
  calibrationCurve,
  classBalance,
  confusionMatrix,
  precisionRecallF1,
  prAuc,
  rocAuc,
} from "../engine/ml/metrics";
import { FEATURE_VERSION } from "../engine/features";
import type { Candle } from "../engine/indicators";
import type { Kline } from "./exchanges";
import type { StrategySignal } from "../engine/labeling";

const BAR_MS = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
} as const;

/** Trailing 24h quote volume ending at bar i (Σ close × volume). */
function quoteVolume24h(candles: ReadonlyArray<Candle>, i: number, barMs: number): number {
  const span = Math.min(candles.length, Math.max(1, Math.round(86_400_000 / barMs)));
  let sum = 0;
  for (let j = Math.max(0, i - span + 1); j <= i; j++) {
    sum += candles[j]!.close * candles[j]!.volume;
  }
  return sum;
}

/** Generate candidate signals by running the real engine over history. */
function historicalCandidates(
  marketType: "SPOT" | "FUTURES",
  exchange: string,
  symbol: string,
  timeframe: string,
  candles: Candle[],
  barMs: number,
): StrategySignal[] {
  const out: StrategySignal[] = [];
  const start = 60; // engines need a settled warmup window
  for (let i = start; i < candles.length - 1; i++) {
    const prefix = candles.slice(0, i + 1);
    const last = prefix[prefix.length - 1]!;
    const qv = quoteVolume24h(candles, i, barMs);
    if (marketType === "SPOT") {
      const res = runSpotScan({
        symbol, exchange, timeframe,
        candles: prefix,
        price: last.close,
        quoteVolume24h: qv,
        weights: {},
      });
      if (res.side === "LONG") out.push({ index: i, side: "LONG" });
    } else {
      const res = runFuturesScan({
        symbol, exchange, timeframe,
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

export const trainMetaModel = action({
  args: {
    exchange: v.string(),
    symbol: v.string(),
    timeframe: v.string(),
    marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthenticated");

    const barMs = BAR_MS[args.timeframe as keyof typeof BAR_MS] ?? 3_600_000;

    // 1) Real market history (public endpoints, no keys).
    let raw: Kline[] | null = null;
    if (args.marketType === "SPOT") {
      const data = await fetchSpotData(
        args.exchange as never, args.symbol, args.timeframe as never,
      );
      raw = data?.klines ?? null;
    } else {
      const data = await fetchFuturesData(
        args.exchange as never, args.symbol, args.timeframe as never,
      );
      raw = data?.klines ?? null;
    }
    if (!raw || raw.length < 200) {
      throw new Error(`INSUFFICIENT_DATA: got ${raw?.length ?? 0} candles, need >= 200`);
    }
    // Normalize KuCoin second timestamps to ms for consistency.
    const candles: Candle[] =
      timeUnitFor(args.exchange as never) === "s"
        ? raw.map((k) => ({ ...k, time: k.time * 1000 }))
        : raw;

    // 2) Candidate signals from the real engines over history.
    const candidates = historicalCandidates(
      args.marketType, args.exchange, args.symbol, args.timeframe, candles, barMs,
    );
    if (candidates.length < 20) {
      throw new Error(`INSUFFICIENT_SIGNALS: engine emitted ${candidates.length} candidates, need >= 20`);
    }

    // 3) Meta-label dataset + chronological purge/embargo split.
    const labelingCfg = {
      tpPct: 0.03,
      slPct: 0.02,
      maxHoldingBars: 24,
      feesPct: 0.0004,
      slippagePct: 0.0002,
      intrabarAssumption: "pessimistic" as const,
    };
    const ds = buildDataset(candles, candidates, labelingCfg);
    if (ds.report.built < 20) {
      throw new Error(`INSUFFICIENT_DATASET: built ${ds.report.built} rows`);
    }
    const split = chronologicalSplit(ds.rows, {
      validationFraction: 0.3,
      embargoBars: labelingCfg.maxHoldingBars + 1,
    });
    if (!split) throw new Error("SPLIT_FAILED: dataset too small after filtering");

    // 4) Train on train rows only; threshold from train predictions only.
    const model = fitModel(
      split.train.map((r) => r.x),
      split.train.map((r) => r.y),
      ds.featureNames,
      FEATURE_VERSION,
      DEFAULT_TRAIN_CONFIG,
    );
    const sel = selectThresholdOnTrain(
      model,
      split.train.map((r) => r.x),
      split.train.map((r) => r.y),
    );

    // 5) OUT-OF-SAMPLE metrics on validation.
    const valX = split.validation.map((r) => r.x);
    const valY = split.validation.map((r) => r.y);
    const probs = valX.map((x) => predictProbability(model, x));
    const preds = probs.map((p) => (p >= sel.threshold ? 1 : 0));
    const cm = confusionMatrix(valY, preds);
    const metrics = {
      rocAuc: rocAuc(valY, probs),
      prAuc: prAuc(valY, probs),
      brier: brierScore(valY, probs),
      precisionRecallF1: precisionRecallF1(cm),
      confusion: cm,
      calibrationBins: calibrationCurve(valY, probs, 10),
    };
    const balance = classBalance(valY);

    // 6) Append to the model registry (never overwrite; spec §43).
    const modelId = (await ctx.runMutation(internal.ml.recordModel, {
      userId,
      symbol: args.symbol,
      exchange: args.exchange,
      timeframe: args.timeframe,
      marketType: args.marketType,
      modelVersion: model.modelVersion,
      algorithm: model.algorithm,
      featureVersion: model.featureVersion,
      labelingVersion: "labeling-1.0.0",
      datasetReport: ds.report,
      trainConfig: model.config,
      trainRows: split.train.length,
      validationRows: split.validation.length,
      purgedRows: split.purgedTrainRows,
      embargoBars: labelingCfg.maxHoldingBars + 1,
      validationFraction: 0.3,
      threshold: sel.threshold,
      metrics,
      classBalance: balance,
    })) as string;

    return {
      modelId,
      dataset: ds.report,
      split: {
        train: split.train.length,
        validation: split.validation.length,
        purged: split.purgedTrainRows,
        validationStartIndex: split.validationStartIndex,
      },
      threshold: sel.threshold,
      trainF1: sel.trainF1,
      metrics,
      classBalance: balance,
      weights: model.weights,
      featureNames: model.featureNames,
    };
  },
});

export const recordModel = internalMutation({
  args: {
    userId: v.id("users"),
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
    modelVersion: v.string(),
    algorithm: v.string(),
    featureVersion: v.string(),
    labelingVersion: v.string(),
    datasetReport: v.any(),
    trainConfig: v.any(),
    trainRows: v.number(),
    validationRows: v.number(),
    purgedRows: v.number(),
    embargoBars: v.number(),
    validationFraction: v.number(),
    threshold: v.number(),
    metrics: v.any(),
    classBalance: v.any(),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("mlModels", { ...args, trainedAt: Date.now() });
  },
});

export const listModels = query({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("mlModels")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .order("desc")
      .take(50);
  },
});
