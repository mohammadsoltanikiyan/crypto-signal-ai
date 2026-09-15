// Convex ML module — Phase 6 (spec §14, §17, §19, §43).
//
// trainMetaModel: real pipeline on real data. Orchestration lives in
// src/engine/ml/pipeline.ts (shared with scripts/train-model.ts so the same
// input + versions reproduce the same model — spec §48); this action only
// fetches history, delegates, and persists to the mlModels registry.
//
// Live gate integration is Phase 7+ (spec §13 ordering). No fake metrics:
// every insufficiency fails the action with a reason-coded Error.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { v } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  query,
  type ActionCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { fetchKlinesHistory, timeUnitFor } from "./exchanges";
import { enforceRateLimit } from "./limits";
import { withEventRecording, scopeKey } from "./observability";
import { runTrainingPipeline } from "../engine/ml/pipeline";
import type { Candle } from "../engine/indicators";

const BAR_MS = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
} as const;

const TRAINING_LABELING = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0002,
  intrabarAssumption: "pessimistic" as const,
};

async function trainMetaModelImpl(
  ctx: ActionCtx,
  args: {
    exchange: string;
    symbol: string;
    timeframe: string;
    marketType: "SPOT" | "FUTURES";
  },
) {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthenticated");
    // S2: training pulls long history through exchange APIs — rate-limited.
    await enforceRateLimit(ctx, userId, "train_model");

    const barMs = BAR_MS[args.timeframe as keyof typeof BAR_MS] ?? 3_600_000;

    // 1) Real market history (public endpoints, no keys). Extended window:
    // 1000 bars (300 for OKX, which caps its public candles endpoint).
    const requested = args.exchange === "okx" ? 300 : 1000;
    const raw = await fetchKlinesHistory(
      args.exchange as never,
      args.symbol,
      args.timeframe as never,
      args.marketType,
      requested,
    );
    if (!raw || raw.length < 200) {
      throw new Error(`INSUFFICIENT_DATA: got ${raw?.length ?? 0} candles, need >= 200`);
    }
    // Normalize second-based exchanges (KuCoin) to ms for consistency.
    const candles: Candle[] =
      timeUnitFor(args.exchange as never) === "s"
        ? raw.map((k) => ({ ...k, time: k.time * 1000 }))
        : raw;

    // 2–6) Shared pipeline: candidates → dataset → purge/embargo split →
    // train → train-only threshold → out-of-sample metrics.
    const artifacts = runTrainingPipeline(candles, {
      marketType: args.marketType,
      exchange: args.exchange,
      symbol: args.symbol,
      timeframe: args.timeframe,
      barMs,
      labeling: TRAINING_LABELING,
      validationFraction: 0.3,
      // Purged anchored walk-forward (spec §17): user-triggered training gets
      // honest out-of-fold metrics, not just the single held-out block.
      walkForward: { nFolds: 3 },
    });

    // 7) Append to the model registry (never overwrite; spec §43).
    const modelId = (await ctx.runMutation(internal.ml.recordModel, {
      userId,
      symbol: args.symbol,
      exchange: args.exchange,
      timeframe: args.timeframe,
      marketType: args.marketType,
      modelVersion: artifacts.model.modelVersion,
      algorithm: artifacts.model.algorithm,
      featureVersion: artifacts.model.featureVersion,
      labelingVersion: "labeling-1.0.0",
      datasetReport: artifacts.dataset.report,
      trainConfig: artifacts.model.config,
      trainRows: artifacts.split.train.length,
      validationRows: artifacts.split.validation.length,
      purgedRows: artifacts.split.purgedTrainRows,
      embargoBars: TRAINING_LABELING.maxHoldingBars + 1,
      validationFraction: 0.3,
      threshold: artifacts.threshold.threshold,
      metrics: artifacts.metrics,
      classBalance: artifacts.classBalance,
      // Phase 7: full scoring artifact (spec §43/§48 — scoreWithArtifact
      // consumes exactly these fields at live-scan time).
      selectedFeatures: artifacts.selectedFeatures,
      standardizer: artifacts.model.standardizer,
      modelWeights: artifacts.model.weights,
      modelBias: artifacts.model.bias,
      calibration: artifacts.calibration,
      walkForward: artifacts.walkForward,
      validationStatus: artifacts.validationStatus,
    })) as string;

    return {
      modelId,
      pipelineVersion: artifacts.pipelineVersion,
      dataset: artifacts.dataset.report,
      split: {
        train: artifacts.split.train.length,
        validation: artifacts.split.validation.length,
        purged: artifacts.split.purgedTrainRows,
        validationStartIndex: artifacts.split.validationStartIndex,
      },
      threshold: artifacts.threshold,
      metrics: artifacts.metrics,
      classBalance: artifacts.classBalance,
      walkForward: artifacts.walkForward,
      weights: artifacts.model.weights,
      featureNames: artifacts.model.featureNames,
  };
}

/**
 * Public action: auth + Phase 11 event ledger around the training pipeline.
 * Training is the most expensive operation in the system (long history fetch
 * + full pipeline), so its outcome, duration, and first error are recorded
 * per run. Rate limiting stays inside the implementation, unchanged.
 */
export const trainMetaModel = action({
  args: {
    exchange: v.string(),
    symbol: v.string(),
    timeframe: v.string(),
    marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Unauthenticated");
    return await withEventRecording(
      ctx,
      userId,
      "train_model",
      scopeKey(args.exchange, args.symbol, args.timeframe, args.marketType),
      () => trainMetaModelImpl(ctx, args),
    );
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
    selectedFeatures: v.optional(v.array(v.string())),
    standardizer: v.optional(v.any()),
    modelWeights: v.optional(v.array(v.number())),
    modelBias: v.optional(v.number()),
    calibration: v.optional(v.any()),
    walkForward: v.optional(v.any()),
    // Pre-Phase-20 G/H: explicit validation status, computed by the pipeline.
    validationStatus: v.optional(
      v.union(v.literal("NOT_VALIDATED"), v.literal("ADVISORY"), v.literal("VALIDATED")),
    ),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("mlModels", { ...args, trainedAt: Date.now() });
  },
});

/**
 * Newest model for an exact scope (spec §43 — the registry is append-only;
 * "active" simply means most recent for that scope). User is resolved from
 * the calling auth context (same pattern as loadWeightsInternal). Null when
 * unauthenticated or no model exists.
 */
export const getActiveModelInternal = internalQuery({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const rows = await ctx.db
      .query("mlModels")
      .withIndex("by_scope", (q) =>
        q
          .eq("userId", userId)
          .eq("symbol", args.symbol)
          .eq("exchange", args.exchange)
          .eq("timeframe", args.timeframe)
          .eq("marketType", args.marketType),
      )
      .order("desc")
      .take(1);
    return rows[0] ?? null;
  },
});

// Phase 12 audit (P12-1): this query previously accepted an arbitrary userId
// argument with no auth check — any caller could read another user's model
// registry (weights, dataset reports, metrics). It is now strictly
// self-scoped: the user is resolved from the calling auth context only.
export const listModels = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    return await ctx.db
      .query("mlModels")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(50);
  },
});
