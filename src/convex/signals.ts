import { v } from "convex/values";
import type {
  FunctionReference,
  FunctionReturnType,
  OptionalRestArgs,
} from "convex/server";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
} from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  ML_HARD_BLOCK_PROB,
  ML_WARN_PROB,
  fetchSpotData,
  fetchFuturesData,
  fetchKlinesHistory,
  fetchTicker,
  isUsableTicker,
  LIVE_TICKER_CACHE_TTL_MS,
  supportsFutures,
  timeUnitFor,
  type ExchangeName,
  type Timeframe,
} from "./exchanges";
import { enforceRateLimit } from "./limits";
import { withEventRecording, scopeKey } from "./observability";
import { runSpotScan, type SpotEngineResult } from "../engine/spotEngine";
import { runFuturesScan, type FuturesEngineResult } from "../engine/futuresEngine";
import { planAdaptation, type AdaptiveWeights } from "../engine/adaptive";
import { rsi, macd, ema } from "../engine/indicators";
import { computeFeatures, FEATURE_NAMES, type FeatureSet } from "../engine/features";
import type { Category } from "../engine/weightConfig";
import { checkCandleQuality, type DataQualityReport } from "../engine/dataQuality";
import { validationStatusOf } from "../engine/ml/pipeline";
import { signalPruneCount } from "../engine/observability";

/** Master Phase 18 (F2): watchlist size cap — see addWatchlist. */
const MAX_WATCHLIST_ITEMS = 40;
import { applyMlGateToResult } from "../engine/ml/gate";
import type { StoredModelArtifact } from "../engine/ml/logistic";

const exchangeArg = v.union(...EXCHANGES.map((e) => v.literal(e)));
const timeframeArg = v.union(...TIMEFRAMES.map((t) => v.literal(t)));
const marketTypeArg = v.union(v.literal("SPOT"), v.literal("FUTURES"));
const sideArg = v.union(
  v.literal("LONG"),
  v.literal("SHORT"),
  v.literal("NEUTRAL"),
  v.literal("HOLD"),
  v.literal("EXIT"),
);

// =========================
// WATCHLIST
// =========================
export const listWatchlist = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    return await ctx.db
      .query("watchlist")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
  },
});

export const addWatchlist = mutation({
  args: {
    symbol: v.string(),
    exchange: exchangeArg,
    timeframe: timeframeArg,
    marketType: marketTypeArg,
  },
  handler: async (ctx, { symbol, exchange, timeframe, marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const clean = symbol.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(clean)) {
      throw new Error("Invalid symbol format. Use BASE/QUOTE like BTC/USDT.");
    }
    if (marketType === "FUTURES" && !supportsFutures(exchange)) {
      throw new Error(
        `Futures data is not available on ${exchange} in this build. Supported: binance, bybit, okx.`,
      );
    }
    const existing = await ctx.db
      .query("watchlist")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", clean))
      .collect();
    if (
      existing.some(
        (w) =>
          w.exchange === exchange &&
          w.timeframe === timeframe &&
          (w.marketType ?? "SPOT") === marketType,
      )
    ) {
      return existing[0]._id;
    }
    // Master Phase 18 (F2): bounded watchlist. scanAll walks every pair
    // sequentially against rate-limited exchange endpoints — an unbounded
    // list turns one click into an unbounded API burst and an unbounded
    // action runtime. 40 pairs is the documented engineering prior.
    const all = await ctx.db
      .query("watchlist")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    if (all.length >= MAX_WATCHLIST_ITEMS) {
      throw new Error(
        `Watchlist is full (${MAX_WATCHLIST_ITEMS} pairs max). Remove a pair before adding another.`,
      );
    }
    return await ctx.db.insert("watchlist", {
      userId,
      symbol: clean,
      exchange,
      timeframe,
      marketType,
      createdAt: Date.now(),
    });
  },
});

export const removeWatchlist = mutation({
  args: { id: v.id("watchlist") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const item = await ctx.db.get(id);
    if (!item || item.userId !== userId) throw new Error("Not found");
    const itemMarket = item.marketType ?? "SPOT";
    await ctx.db.delete(id);
    // Remove related signals + adaptive weights for a clean slate
    const sigs = await ctx.db
      .query("signals")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", item.symbol))
      .collect();
    for (const s of sigs) {
      if (
        s.exchange === item.exchange &&
        s.timeframe === item.timeframe &&
        (s.marketType ?? "SPOT") === itemMarket
      ) {
        await ctx.db.delete(s._id);
      }
    }
    const weights = await ctx.db
      .query("adaptiveWeights")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", item.symbol))
      .collect();
    for (const w of weights) {
      if (w.exchange === item.exchange && (w.marketType ?? "SPOT") === itemMarket) {
        await ctx.db.delete(w._id);
      }
    }
  },
});

// =========================
// INTERNAL HELPERS (actions have no ctx.db, so they go through these)
// =========================
export const getWatchlistItemInternal = internalQuery({
  args: { id: v.id("watchlist") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const item = await ctx.db.get(id);
    if (!item || item.userId !== userId) return null;
    return item;
  },
});

export const listWatchlistInternal = internalQuery({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    return await ctx.db
      .query("watchlist")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
  },
});

export const loadWeightsInternal = internalQuery({
  args: { exchange: v.string(), marketType: marketTypeArg },
  handler: async (ctx, { exchange, marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return {} as AdaptiveWeights;
    const rows = await ctx.db
      .query("adaptiveWeights")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId))
      .collect();
    const map: AdaptiveWeights = {};
    for (const row of rows) {
      if (row.exchange === exchange && (row.marketType ?? "SPOT") === marketType) {
        map[`${row.symbol}|${row.category}`] = {
          win: row.wins,
          loss: row.losses,
          // Phase 8: decay anchor; undefined on legacy rows → treated as fresh
          // (no decay) rather than fabricated with an old date (see adaptive.ts).
          lastUpdatedAtMs: row.lastUpdatedAt,
        };
      }
    }
    return map;
  },
});

export const insertSignalInternal = internalMutation({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: marketTypeArg,
    side: sideArg,
    score: v.number(),
    price: v.number(),
    priceChangePct24h: v.number(),
    rsi: v.number(),
    macdHist: v.number(),
    atrPct: v.number(),
    emaStack: v.union(v.literal("BULL"), v.literal("BEAR"), v.literal("MIXED")),
    probability: v.number(),
    gate: v.union(v.literal("PASS"), v.literal("WARN"), v.literal("BLOCK")),
    reasons: v.array(v.string()),
    categoryScores: v.array(v.object({ category: v.string(), score: v.number() })),
    strategyVersion: v.string(),
    weightVersion: v.string(),
    featureVersion: v.string(),
    dataQuality: v.string(), // JSON-serialized DataQualityReport (spec §36/§44)
    regime: v.string(),
    riskVerdict: v.union(v.literal("APPROVED"), v.literal("REJECTED")),
    riskRejects: v.array(v.string()),
    stopLoss: v.optional(v.number()),
    takeProfit: v.optional(v.number()),
    liquidationDistancePct: v.optional(v.number()),
    unavailable: v.optional(v.array(v.string())),
    basisPct: v.optional(v.number()),
    mlModelVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    await ctx.db.insert("signals", { ...args, userId, createdAt: Date.now() });
    // Master Phase 18 (F1): bounded per-scope history. Every scan used to
    // insert forever; the terminal charts read the newest 40, so older rows
    // are pure garbage. Writer-enforced retention (same pattern as the
    // systemEvents ledger): one indexed read per write, bounded prune.
    // Index is (userId, symbol, createdAt) — exchange/timeframe/marketType
    // are filtered in JS (rows per user+symbol stay small after backfill).
    const rows = await ctx.db
      .query("signals")
      .withIndex("by_user_symbol_time", (q) =>
        q.eq("userId", userId).eq("symbol", args.symbol),
      )
      .collect();
    const scope = rows.filter(
      (r) =>
        r.exchange === args.exchange &&
        r.timeframe === args.timeframe &&
        (r.marketType ?? "SPOT") === (args.marketType ?? "SPOT"),
    );
    const excess = signalPruneCount(scope.length);
    if (excess > 0) {
      const oldest = [...scope].sort((a, b) => a.createdAt - b.createdAt).slice(0, excess);
      for (const row of oldest) await ctx.db.delete(row._id);
    }
  },
});

/**
 * Master Phase 18 (F1 backfill): one-shot bounded prune of pre-existing
 * signal-history bloat. Walks users (take 100), reads at most 2000 signal
 * rows per user, groups by full scope and prunes each to the cap. Repeat
 * invocation walks further if any user hit the read bound.
 */
export const pruneSignalHistoryInternal = internalMutation({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").take(100);
    let scannedUsers = 0;
    let deleted = 0;
    for (const u of users) {
      scannedUsers++;
      const rows = await ctx.db
        .query("signals")
        .withIndex("by_user_created", (q) => q.eq("userId", u._id))
        .take(2000);
      const byScope = new Map<string, typeof rows>();
      for (const r of rows) {
        const key = `${r.symbol}|${r.exchange}|${r.timeframe}|${r.marketType ?? "SPOT"}`;
        const list = byScope.get(key);
        if (list) list.push(r);
        else byScope.set(key, [r]);
      }
      for (const scope of byScope.values()) {
        const excess = signalPruneCount(scope.length);
        if (excess > 0) {
          const oldest = [...scope].sort((a, b) => a.createdAt - b.createdAt).slice(0, excess);
          for (const row of oldest) {
            await ctx.db.delete(row._id);
            deleted++;
          }
        }
      }
    }
    return { scannedUsers, deleted };
  },
});

export const latestSignalInternal = internalQuery({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: marketTypeArg,
  },
  handler: async (ctx, { symbol, exchange, timeframe, marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    // P14-2 (baseline §9): index-ordered newest-first walk with a bounded
    // take (50) instead of collecting the symbol's entire signal history and
    // sorting in JS. The first matching row is the newest by construction.
    // Bounded tradeoff, documented: a scope whose newest 50 same-symbol rows
    // contain no match would return null; at personal scale (one watchlist
    // item per scope, signals appended per scan) this is unreachable in
    // practice.
    const rows = await ctx.db
      .query("signals")
      .withIndex("by_user_symbol_time", (q) => q.eq("userId", userId).eq("symbol", symbol))
      .order("desc")
      .take(50);
    return (
      rows.find(
        (r) =>
          r.exchange === exchange &&
          r.timeframe === timeframe &&
          (r.marketType ?? "SPOT") === marketType,
      ) ?? null
    );
  },
});

// =========================
// SCAN ACTIONS
// =========================
type RunCtx = {
  runQuery: <Query extends FunctionReference<"query", "public" | "internal">>(
    query: Query,
    ...args: OptionalRestArgs<Query>
  ) => Promise<FunctionReturnType<Query>>;
  runMutation: <Mutation extends FunctionReference<"mutation", "public" | "internal">>(
    mutation: Mutation,
    ...args: OptionalRestArgs<Mutation>
  ) => Promise<FunctionReturnType<Mutation>>;
};

type EngineResult = SpotEngineResult | FuturesEngineResult;

// Phase 11 (T9): every cost-bearing action below wraps its post-auth body in
// withEventRecording, which appends one systemEvents row (ok/failed, duration,
// scope) and enforces retention. The wrapper is fail-safe: a ledger write
// failure can never alter the action result or mask its errors.

function emaStackOf(closes: number[]): "BULL" | "BEAR" | "MIXED" {
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = closes.length >= 50 ? ema(closes, 50) : [];
  const e9l = e9[e9.length - 1];
  const e21l = e21[e21.length - 1];
  const e50l = e50[e50.length - 1];
  if (e9l === undefined || e21l === undefined) return "MIXED";
  return e9l > e21l && (e50l === undefined || e21l > e50l)
    ? "BULL"
    : e9l < e21l && (e50l === undefined || e21l < e50l)
      ? "BEAR"
      : "MIXED";
}

function signalInsertFields(
  item: { symbol: string; exchange: string; timeframe: string; marketType: "SPOT" | "FUTURES" },
  result: EngineResult,
  price: number,
  priceChangePct24h: number,
  closes: number[],
  dq: DataQualityReport,
) {
  const sl = result.risk.stopLoss;
  const tp = result.risk.takeProfit;
  const liq = result.risk.liquidationDistancePct;
  const plan = result.risk.plan;
  const rqs = result.risk.riskScore;
  return {
    symbol: item.symbol,
    exchange: item.exchange,
    timeframe: item.timeframe,
    marketType: item.marketType,
    side: result.side,
    score: result.score,
    price,
    priceChangePct24h,
    rsi: Math.round(rsi(closes, 14) * 10) / 10,
    macdHist: Math.round(macd(closes).histogram * 1000) / 1000,
    atrPct: result.atrPct,
    emaStack: emaStackOf(closes),
    probability: result.probability,
    gate: result.gate,
    reasons: result.reasons,
    categoryScores: result.categories.map((c) => ({ category: c.category, score: c.score })),
    strategyVersion: result.strategyVersion,
    weightVersion: result.weightVersion,
    featureVersion: result.featureVersion,
    dataQuality: JSON.stringify(dq),
    regime: result.regime.regime,
    riskVerdict: result.risk.verdict,
    riskRejects: result.risk.rejects,
    riskVersion: result.risk.version,
    ...(rqs?.score != null ? { riskScore: rqs.score } : {}),
    ...(rqs?.band != null ? { riskBand: rqs.band } : {}),
    ...(plan ? { riskRewardNet: plan.riskRewardNet, stopBasis: plan.stopBasis } : {}),
    ...(sl !== null ? { stopLoss: sl } : {}),
    ...(tp !== null ? { takeProfit: tp } : {}),
    ...(liq !== null && result.marketType === "FUTURES" ? { liquidationDistancePct: liq } : {}),
    ...(result.marketType === "FUTURES"
      ? { unavailable: result.unavailable, basisPct: result.basisPct ?? undefined }
      : {}),
  };
}

/**
 * Phase 7 live ML gate: when the user has trained a model for this exact
 * scope, its calibrated probability replaces the heuristic blend in the gate
 * decision (spec §13). Scoring failures degrade gracefully to the heuristic
 * result — the scan never dies because the model layer did (spec §35).
 */
async function applyLiveMlGate(
  ctx: RunCtx,
  item: { symbol: string; exchange: string; timeframe: string; marketType: "SPOT" | "FUTURES" },
  result: EngineResult,
  features: FeatureSet | undefined,
): Promise<EngineResult> {
  if (!features) return result;
  const model = (await ctx.runQuery(internal.ml.getActiveModelInternal, {
    symbol: item.symbol,
    exchange: item.exchange,
    timeframe: item.timeframe,
    marketType: item.marketType,
  })) as {
    modelVersion: string;
    algorithm: string;
    featureVersion: string;
    selectedFeatures?: string[];
    standardizer?: { mean: number[]; std: number[] };
    modelWeights?: number[];
    modelBias?: number;
    calibration?: { status: string; a: number | null; b: number | null } | null;
    validationStatus?: "NOT_VALIDATED" | "ADVISORY" | "VALIDATED";
    metrics?: { rocAuc?: number | null } | null;
    validationRows?: number;
    walkForward?: { status: string } | null;
  } | null;
  if (!model?.selectedFeatures?.length || !model.standardizer || !model.modelWeights) return result;
  // Pre-Phase-20 G/H: artifacts trained before the validation-status gate carry
  // no status field — they are NOT_VALIDATED by definition, not silently
  // upgraded. Status derives from the persisted artifact, never from hope.
  const validationStatus = effectiveValidationStatus(model);

  const artifact: StoredModelArtifact = {
    modelVersion: model.modelVersion,
    featureVersion: model.featureVersion,
    algorithm: model.algorithm,
    selectedFeatures: model.selectedFeatures,
    standardizer: model.standardizer,
    weights: model.modelWeights,
    bias: model.modelBias ?? 0,
    calibration: model.calibration ?? null,
  };
  const values: Record<string, number> = {};
  for (const name of FEATURE_NAMES) values[name] = features.values[name];
  return applyMlGateToResult(result, artifact, values, {
    hardBlockPct: ML_HARD_BLOCK_PROB,
    warnPct: ML_WARN_PROB,
    validationStatus,
  } as Parameters<typeof applyMlGateToResult>[3]);
}

async function scanOne(
  ctx: RunCtx,
  item: {
    _id: string;
    symbol: string;
    exchange: string;
    timeframe: string;
    marketType?: "SPOT" | "FUTURES";
  },
  // Phase 13 (baseline §9): scanAll pre-loads adaptive weights once per
  // (exchange, marketType) group and passes them here; a single scan
  // (runScanAction) omits this and loads internally as before.
  weightsOverride?: AdaptiveWeights,
): Promise<EngineResult> {
  const marketType = item.marketType ?? "SPOT"; // pre-Phase-2 rows default to SPOT
  const exchange = item.exchange as ExchangeName;
  const timeframe = item.timeframe as Timeframe;

  const candidates = (marketType === "FUTURES" ? FUTURES_EXCHANGES : EXCHANGES) as readonly ExchangeName[];
  const orderedExchanges = [exchange, ...candidates.filter((candidate) => candidate !== exchange)]
    .filter((candidate) => candidates.includes(candidate));
  const attempts: string[] = [];

  if (marketType === "FUTURES") {
    let selected: {
      exchange: ExchangeName;
      data: Awaited<ReturnType<typeof fetchFuturesData>>;
      dq: DataQualityReport;
      features: FeatureSet | undefined;
    } | null = null;
    for (const candidate of orderedExchanges) {
      try {
        const data = await fetchFuturesData(candidate, item.symbol, timeframe);
        if (!data || !isUsableTicker(data.ticker)) {
          attempts.push(`${candidate}: no usable futures snapshot`);
          continue;
        }
        const { dq, features } = vetData(data.klines, item, candidate);
        selected = { exchange: candidate, data, dq, features };
        break;
      } catch (error) {
        attempts.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!selected?.data) {
      throw new Error(`No valid futures data for ${item.symbol} ${timeframe}. Attempts: ${attempts.join("; ")}`);
    }
    const { data, dq, features } = selected;
    const weights =
      weightsOverride ??
      (await ctx.runQuery(internal.signals.loadWeightsInternal, {
        exchange: item.exchange,
        marketType,
      }));
    const result = runFuturesScan({
      symbol: item.symbol,
      exchange: selected.exchange,
      timeframe: item.timeframe,
      candles: data.klines,
      price: data.ticker.price,
      quoteVolume24h: data.ticker.quoteVolume24h,
      spotPrice: data.derivatives.spotPrice,
      derivatives: {
        fundingRatePct: data.derivatives.fundingRatePct,
        fundingHistory: data.derivatives.fundingHistory,
        oiChangePct: data.derivatives.oiChangePct,
        takerImbalance: data.derivatives.takerImbalance,
      },
      weights,
      features,
    });
    const sourcedResult =
      selected.exchange === exchange
        ? result
        : { ...result, reasons: [...result.reasons, `Market data failover: source=${selected.exchange}, preferred=${exchange}`] };
    const gated = await applyLiveMlGate(ctx, { ...item, marketType }, sourcedResult, features);
    await ctx.runMutation(internal.signals.insertSignalInternal, {
      ...signalInsertFields(
        { ...item, marketType },
        gated,
        data.ticker.price,
        data.ticker.changePct24h,
        data.klines.map((k) => k.close),
        dq,
      ),
      ...(gated !== result ? { mlModelVersion: (gated as { mlModelVersion?: string }).mlModelVersion } : {}),
    });
    return gated;
  }

  let selected: {
    exchange: ExchangeName;
    data: Awaited<ReturnType<typeof fetchSpotData>>;
    dq: DataQualityReport;
    features: FeatureSet | undefined;
  } | null = null;
  for (const candidate of orderedExchanges) {
    try {
      const data = await fetchSpotData(candidate, item.symbol, timeframe);
      if (!data || !isUsableTicker(data.ticker)) {
        attempts.push(`${candidate}: no usable spot snapshot`);
        continue;
      }
      const { dq, features } = vetData(data.klines, item, candidate);
      selected = { exchange: candidate, data, dq, features };
      break;
    } catch (error) {
      attempts.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!selected?.data) {
    throw new Error(`No valid spot data for ${item.symbol} ${timeframe}. Attempts: ${attempts.join("; ")}`);
  }
  const { data, dq, features } = selected;
  const weights =
    weightsOverride ??
    (await ctx.runQuery(internal.signals.loadWeightsInternal, {
      exchange: item.exchange,
      marketType,
    }));
  const result = runSpotScan({
    symbol: item.symbol,
    exchange: selected.exchange,
    timeframe: item.timeframe,
    candles: data.klines,
    price: data.ticker.price,
    quoteVolume24h: data.ticker.quoteVolume24h,
    weights,
    features,
  });
  const sourcedResult =
    selected.exchange === exchange
      ? result
      : { ...result, reasons: [...result.reasons, `Market data failover: source=${selected.exchange}, preferred=${exchange}`] };
  const gated = await applyLiveMlGate(ctx, { ...item, marketType }, sourcedResult, features);
  await ctx.runMutation(internal.signals.insertSignalInternal, {
    ...signalInsertFields(
      { ...item, marketType },
      gated,
      data.ticker.price,
      data.ticker.changePct24h,
      data.klines.map((k) => k.close),
      dq,
    ),
    ...(gated !== result ? { mlModelVersion: (gated as { mlModelVersion?: string }).mlModelVersion } : {}),
  });
  return gated;
}

/**
 * Pre-Phase-20 G/H: resolve a model artifact's honest validation status.
 * Artifacts trained before the status gate have no persisted field — their
 * evidence is at best a single held-out split (the walk-forward result was
 * never re-derivable at gate time), so they are evaluated through the stricter
 * single-split branch: NOT_VALIDATED by definition.
 */
function effectiveValidationStatus(model: {
  validationStatus?: "NOT_VALIDATED" | "ADVISORY" | "VALIDATED";
  validationRows?: number;
  metrics?: { rocAuc?: number | null } | null;
}): "NOT_VALIDATED" | "ADVISORY" | "VALIDATED" {
  if (model.validationStatus) return model.validationStatus;
  return validationStatusOf(
    { status: "NOT_JUSTIFIED", reason: "LEGACY_ARTIFACT_NO_STATUS_FIELD" },
    model.validationRows ?? 0,
    model.metrics?.rocAuc ?? null,
  );
}

/**
 * Phase 3 gate (spec §36): no signal may be generated from invalid market
 * data. Throws on DQ failures; otherwise returns the report (persisted on the
 * signal for auditability) and the shared feature vector.
 */
function vetData(
  klines: { time: number }[],
  item: { symbol: string; timeframe: string },
  exchange: ExchangeName,
): { dq: DataQualityReport; features: FeatureSet | undefined } {
  const dq = checkCandleQuality(
    klines as Parameters<typeof checkCandleQuality>[0],
    item.timeframe,
    timeUnitFor(exchange),
    Date.now(),
  );
  if (!dq.ok) {
    const errors = dq.issues
      .filter((i) => i.severity === "error")
      .map((i) => i.message)
      .join("; ");
    throw new Error(
      `Data quality check failed for ${item.symbol} (${exchange} ${item.timeframe}): ${errors}`,
    );
  }
  const features = computeFeatures(klines as Parameters<typeof computeFeatures>[0]);
  return { dq, features: features ?? undefined };
}

export const runScanAction = action({
  args: { watchlistId: v.id("watchlist") },
  handler: async (ctx, { watchlistId }): Promise<EngineResult> => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    await enforceRateLimit(ctx, userId, "scan_one");
    const item = await ctx.runQuery(internal.signals.getWatchlistItemInternal, { id: watchlistId });
    if (!item) throw new Error("Watchlist item not found");
    // Outcome ledgered per pair (kind scan_one) without changing the contract.
    return await withEventRecording(
      ctx,
      userId,
      "scan_one",
      scopeKey(item.exchange, item.symbol, item.timeframe, item.marketType),
      () => scanOne(ctx, item),
    );
  },
});

export const scanAllAction = action({
  args: {},
  handler: async (
    ctx,
  ): Promise<
    {
      symbol: string;
      exchange: string;
      timeframe: string;
      marketType: "SPOT" | "FUTURES";
      ok: boolean;
      error?: string;
    }[]
  > => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    await enforceRateLimit(ctx, userId, "scan_all");
    const items = await ctx.runQuery(internal.signals.listWatchlistInternal, {});
    // Phase 13 (baseline §9): one indexed weights query per (exchange,
    // marketType) group per run instead of one per pair — removes the
    // quadratic re-load. Semantics are unchanged and arguably more
    // consistent: every pair in a run is scored against the same weight
    // snapshot taken at run start (weights only change via feedback
    // mutations between runs).
    const weightsByGroup = new Map<string, AdaptiveWeights>();
    const weightsFor = async (item: { exchange: string; marketType?: "SPOT" | "FUTURES" }) => {
      const marketType = item.marketType ?? "SPOT";
      const key = `${item.exchange}|${marketType}`;
      let w = weightsByGroup.get(key);
      if (!w) {
        w = await ctx.runQuery(internal.signals.loadWeightsInternal, {
          exchange: item.exchange,
          marketType,
        });
        weightsByGroup.set(key, w);
      }
      return w;
    };
    // Sequential to respect per-exchange rate limits. The whole run is the
    // measured unit: the ledger row covers every pair, partial failures are
    // recorded through the outcome callback (scanAll reports per-item errors
    // in its return value instead of throwing), and a wrapper-level throw
    // (rate limit, no watchlist) lands on the error path as ok:false.
    return await withEventRecording(
      ctx,
      userId,
      "scan_all",
      `${items.length} pairs`,
      async () => {
        const results: {
          symbol: string;
          exchange: string;
          timeframe: string;
          marketType: "SPOT" | "FUTURES";
          ok: boolean;
          error?: string;
        }[] = [];
        for (const item of items) {
          try {
            await scanOne(ctx, item, await weightsFor(item));
            results.push({
              symbol: item.symbol,
              exchange: item.exchange,
              timeframe: item.timeframe,
              marketType: item.marketType ?? "SPOT",
              ok: true,
            });
          } catch (e) {
            results.push({
              symbol: item.symbol,
              exchange: item.exchange,
              timeframe: item.timeframe,
              marketType: item.marketType ?? "SPOT",
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            });
          }
        }
        return results;
      },
      (results) => {
        const failed = results.filter((r) => !r.ok);
        return failed.length > 0
          ? {
              ok: false,
              detail: `${failed.length}/${results.length} pairs failed; first: ${failed[0]?.error ?? "unknown"}`,
            }
          : undefined;
      },
    );
  },
});

// =========================
// SIGNALS READ
// =========================
export const listSignals = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    // Phase 12 audit (P12-2): clamp the caller-supplied page size to a bounded
    // range (same convention as listSignalHistory) so no caller can request an
    // unbounded document read.
    const cap = Math.max(1, Math.min(500, limit ?? 50));
    const rows = await ctx.db
      .query("signals")
      .withIndex("by_user_created", (q) => q.eq("userId", userId))
      .order("desc")
      .take(cap);
    return rows;
  },
});

// Phase 10: slim per-scope signal history for the terminal sparklines — a
// projection of only the chartable fields (not the full documents), capped at
// the most recent 40 rows per scope so one hot pair cannot bloat the payload.
export const listSignalHistory = query({
  args: { limit: v.optional(v.number()) },
  returns: v.array(
    v.object({
      symbol: v.string(),
      exchange: v.string(),
      timeframe: v.string(),
      marketType: v.optional(v.union(v.literal("SPOT"), v.literal("FUTURES"))),
      createdAt: v.number(),
      score: v.number(),
      probability: v.number(),
    }),
  ),
  handler: async (ctx, { limit }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const cap = Math.max(1, Math.min(500, limit ?? 400));
    const rows = await ctx.db
      .query("signals")
      .withIndex("by_user_created", (q) => q.eq("userId", userId))
      .order("desc")
      .take(cap);
    return rows.map((r) => ({
      symbol: r.symbol,
      exchange: r.exchange,
      timeframe: r.timeframe,
      marketType: r.marketType,
      createdAt: r.createdAt,
      score: r.score,
      probability: r.probability,
    }));
  },
});

// =========================
// FEEDBACK — record win/loss, update adaptive weights
// =========================


/**
 * Near-live public market snapshots for the terminal.
 * Polling is deliberately separate from signal scans: it updates displayed
 * prices only and never creates signals or places orders. Stale cache fallback
 * is disabled so an outage is shown as missing live data, not mislabeled fresh.
 */
export const getLiveQuotesAction = action({
  args: {
    items: v.array(v.object({
      symbol: v.string(),
      exchange: exchangeArg,
      marketType: marketTypeArg,
    })),
  },
  handler: async (ctx, { items }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    if (items.length > 40) throw new Error("At most 40 live quote subscriptions are allowed");
    await enforceRateLimit(ctx, userId, "live_quotes");

    const unique = new Map<string, { symbol: string; exchange: ExchangeName; marketType: "SPOT" | "FUTURES" }>();
    for (const item of items) {
      const symbol = item.symbol.trim().toUpperCase();
      if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) continue;
      if (item.marketType === "FUTURES" && !supportsFutures(item.exchange)) continue;
      const key = `${symbol}|${item.exchange}|${item.marketType}`;
      unique.set(key, { ...item, symbol });
    }

    return await Promise.all([...unique.entries()].map(async ([key, item]) => {
      const venues = (item.marketType === "FUTURES" ? FUTURES_EXCHANGES : EXCHANGES) as readonly ExchangeName[];
      const ordered = [item.exchange, ...venues.filter((venue) => venue !== item.exchange)]
        .filter((venue) => venues.includes(venue));
      for (const venue of ordered) {
        const ticker = await fetchTicker(
          venue,
          item.symbol,
          item.marketType,
          LIVE_TICKER_CACHE_TTL_MS,
          false,
        );
        if (!isUsableTicker(ticker)) continue;
        return {
          key,
          symbol: item.symbol,
          // Keep the requested watchlist key stable; sourceExchange records
          // the venue that actually supplied the quote.
          exchange: item.exchange,
          sourceExchange: venue,
          marketType: item.marketType,
          available: true as const,
          price: ticker.price,
          changePct24h: ticker.changePct24h,
          quoteVolume24h: ticker.quoteVolume24h,
          observedAt: Date.now(),
        };
      }
      return { key, symbol: item.symbol, exchange: item.exchange, marketType: item.marketType, available: false as const };
    }));
  },
});

/**
 * Master Phase 17: recent candles for the terminal chart. Auth-scoped,
 * rate-limited (shares the scan_one ledger — it hits the same exchange
 * endpoints), symbol-validated, and served through the SAME cached fetcher
 * the scanner uses, so a chart pull right after a scan is free.
 */
export const getCandlesAction = action({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    await enforceRateLimit(ctx, userId, "scan_one");
    if (!EXCHANGES.includes(args.exchange as ExchangeName)) {
      throw new Error("Unknown exchange");
    }
    if (!TIMEFRAMES.includes(args.timeframe as Timeframe)) {
      throw new Error("Unknown timeframe");
    }
    if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(args.symbol)) {
      throw new Error("Invalid symbol format");
    }
    // 180 bars: enough context for EMA50 + structure without bloating the
    // payload (the scanner fetches the same window through the same cache).
    const raw = await fetchKlinesHistory(
      args.exchange as ExchangeName,
      args.symbol,
      args.timeframe as Timeframe,
      args.marketType,
      180,
    );
    if (!raw || raw.length === 0) throw new Error("No market data for this pair");
    // Normalize OKX second-stamps to ms (same convention as the scanner).
    const candles =
      timeUnitFor(args.exchange as ExchangeName) === "s"
        ? raw.map((k) => ({ ...k, time: k.time * 1000 }))
        : raw;
    return candles.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }));
  },
});

export const giveFeedback = mutation({
  args: { signalId: v.id("signals"), outcome: v.union(v.literal("win"), v.literal("loss")) },
  handler: async (ctx, { signalId, outcome }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const signal = await ctx.db.get(signalId);
    if (!signal || signal.userId !== userId) throw new Error("Not found");
    if (signal.side === "NEUTRAL" || signal.side === "HOLD") {
      throw new Error("Non-directional signals cannot get feedback");
    }
    if (signal.feedback) return;

    await ctx.db.patch(signalId, { feedback: outcome });
    const marketType = signal.marketType ?? "SPOT";

    // Positive category scores on a WIN (or negative on a LOSS) reinforce that
    // category — within the signal's own market type only (spec §22: no
    // cross-market feedback contamination).
    //
    // MASTER PHASE 14: each candidate update goes through planAdaptation
    // (single source of truth in the pure engine) — the returned post-state is
    // what gets written, and the full what/why record (14.5) is emitted to the
    // observability ledger. Cooldown rows hold their outcome (advisory), and
    // the audit trail records that honestly.
    const now = Date.now();
    for (const cs of signal.categoryScores) {
      if (cs.score === 0) continue;
      const positive = outcome === "win" ? cs.score > 0 : cs.score < 0;
      const existing = await ctx.db
        .query("adaptiveWeights")
        .withIndex("by_user_symbol", (q) =>
          q
            .eq("userId", userId)
            .eq("symbol", signal.symbol)
            .eq("exchange", signal.exchange)
            .eq("category", cs.category),
        )
        .collect();
      let row = existing.find((r) => (r.marketType ?? "SPOT") === marketType);
      if (!row) {
        const id = await ctx.db.insert("adaptiveWeights", {
          userId,
          symbol: signal.symbol,
          exchange: signal.exchange,
          marketType,
          category: cs.category,
          wins: 0,
          losses: 0,
        });
        const created = await ctx.db.get(id);
        if (!created) continue;
        row = created;
      }
      // 14.2/14.5: plan the update in the pure engine (cooldown, bounded
      // changes, significance accounting), then apply the planned state.
      const rec = planAdaptation({
        symbol: signal.symbol,
        category: cs.category as Category,
        outcome: positive ? "win" : "loss",
        current: { win: row.wins, loss: row.losses, lastUpdatedAtMs: row.lastUpdatedAt },
        nowMs: now,
      });
      await ctx.db.patch(row._id, {
        wins: rec.row.win,
        losses: rec.row.loss,
        lastUpdatedAt: rec.row.lastUpdatedAtMs, // time-decay anchor (Phase 8/M14)
      });
      // 14.5 adaptation audit — one ledger row per adapted category. A ledger
      // failure must never break feedback: recorded fire-and-forget style.
      try {
        await ctx.runMutation(internal.observability.recordEventInternal, {
          userId,
          kind: "adaptation",
          ok: true,
          scope: `${signal.exchange} ${signal.symbol} ${cs.category} ${marketType}`,
          detail: rec.explanation.slice(0, 300),
          createdAt: now,
        });
      } catch {
        // observability must never break the observed action
      }
    }
  },
});

export const getAdaptiveStats = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    return await ctx.db
      .query("adaptiveWeights")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId))
      .collect();
  },
});

// =========================
// GROQ AI NARRATIVE
// =========================
export const saveAnalysisInternal = internalMutation({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: marketTypeArg,
    summary: v.string(),
    model: v.string(),
  },
  handler: async (ctx, { symbol, exchange, timeframe, marketType, summary, model }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const existing = await ctx.db
      .query("aiAnalyses")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", symbol))
      .collect();
    const match = existing.find(
      (a) =>
        a.exchange === exchange &&
        a.timeframe === timeframe &&
        (a.marketType ?? "SPOT") === marketType,
    );
    if (match) {
      await ctx.db.patch(match._id, { summary, model, createdAt: Date.now() });
      return match._id;
    }
    return await ctx.db.insert("aiAnalyses", {
      userId,
      symbol,
      exchange,
      timeframe,
      marketType,
      summary,
      model,
      createdAt: Date.now(),
    });
  },
});

export const listAnalyses = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const rows = await ctx.db
      .query("aiAnalyses")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId))
      .collect();
    return rows.sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
  },
});

export const getAnalysis = query({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: marketTypeArg,
  },
  handler: async (ctx, { symbol, exchange, timeframe, marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const rows = await ctx.db
      .query("aiAnalyses")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", symbol))
      .collect();
    const match = rows
      .filter(
        (a) =>
          a.exchange === exchange &&
          a.timeframe === timeframe &&
          (a.marketType ?? "SPOT") === marketType,
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    return match[0] ?? null;
  },
});

async function analyzeWithAIImpl(
  ctx: ActionCtx,
  { symbol, exchange, timeframe, marketType }: {
    symbol: string;
    exchange: string;
    timeframe: string;
    marketType: "SPOT" | "FUTURES";
  },
) {
  // Explicit auth gate — never burn LLM quota for unauthenticated callers.
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Not authenticated");
  // S2: paid LLM tokens are rate-limited per user (reserve-style: the slot
  // is consumed even when the Groq call fails, since capacity was reserved).
  await enforceRateLimit(ctx, userId, "ai_analysis");
  const signal = await ctx.runQuery(internal.signals.latestSignalInternal, {
    symbol,
    exchange,
    timeframe,
    marketType,
  });
  if (!signal) {
    throw new Error(`Scan ${symbol} first, then run the AI analysis.`);
  }

  const context = [
    `Symbol: ${symbol} (${exchange}, ${marketType}, ${timeframe})`,
    `Side: ${signal.side} | Score: ${signal.score} | Gate: ${signal.gate} | Win probability: ${signal.probability}%`,
    `Price: ${signal.price} | 24h change: ${signal.priceChangePct24h}%`,
    `RSI: ${signal.rsi} | MACD hist: ${signal.macdHist} | ATR: ${signal.atrPct}% | EMA stack: ${signal.emaStack}`,
    `Category scores: ${signal.categoryScores.map((c) => `${c.category} ${c.score}`).join(", ")}`,
    ...(signal.marketType === "FUTURES" && signal.unavailable?.length
      ? [`Derivatives data excluded: ${signal.unavailable.join("; ")}`]
      : []),
    `Reasons: ${signal.reasons.join("; ")}`,
  ].join("\n");

  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

  let summary: string;
  let usedModel: string;

  if (apiKey) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        max_tokens: 600,
        messages: [
          {
            role: "system",
            content:
              "You are a crypto trading signal analyst. Given a quantitative scan of a market, write a concise trading-desk note (max 180 words). Structure: verdict line, then 3-5 bullet points covering trend, momentum, volatility/volume risk, the ML gate, and (for futures) derivatives positioning. Use plain text with dashes for bullets. Be direct and quantitative; no disclaimers.",
          },
          { role: "user", content: context },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new Error(`Groq API error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error("Groq returned an empty response.");
    summary = content;
    usedModel = model;
  } else {
    // Rule-based fallback so the feature works without a key
    const lines: string[] = [];
    lines.push(
      `${signal.side} bias on ${symbol} ${marketType} ${timeframe} — score ${signal.score}, gate ${signal.gate} at ${signal.probability}% win probability.`,
    );
    const trend = signal.categoryScores.find((c) => c.category === "TREND");
    if (trend) lines.push(`- Trend: EMA stack ${signal.emaStack} (score ${trend.score}).`);
    const mom = signal.categoryScores.find((c) => c.category === "MOMENTUM");
    if (mom) lines.push(`- Momentum: RSI ${signal.rsi}, MACD hist ${signal.macdHist} (score ${mom.score}).`);
    lines.push(`- Volatility: ATR ${signal.atrPct}% of price; 24h move ${signal.priceChangePct24h}%.`);
    if (signal.marketType === "FUTURES") {
      const fund = signal.categoryScores.find((c) => c.category === "FUNDING");
      const oi = signal.categoryScores.find((c) => c.category === "OPEN_INTEREST");
      if (fund) lines.push(`- Funding: score ${fund.score}.`);
      if (oi) lines.push(`- Open interest: score ${oi.score}.`);
      if (signal.unavailable?.length) {
        lines.push(`- Data excluded: ${signal.unavailable.join("; ")}.`);
      }
    }
    lines.push(
      signal.gate === "PASS"
        ? `- Gate passed — setup meets the ${ML_WARN_PROB}% confidence threshold.`
        : signal.gate === "WARN"
          ? `- Gate warning — confidence below ${ML_WARN_PROB}%; reduce size or wait.`
          : `- Gate blocked — confidence under ${ML_HARD_BLOCK_PROB}%; stand aside.`,
    );
    summary = lines.join("\n");
    usedModel = "rule-based";
  }

  await ctx.runMutation(internal.signals.saveAnalysisInternal, {
    symbol,
    exchange,
    timeframe,
    marketType,
    summary,
    model: usedModel,
  });
  return { summary, model: usedModel };
}

/**
 * Public action: auth + Phase 11 event ledger around the AI-analysis pipeline.
 * LLM calls are paid tokens (S2); their outcome, duration, and first error are
 * recorded per run. Rate limiting and the scan-first guard stay inside the
 * implementation, unchanged.
 */
export const analyzeWithAI = action({
  args: {
    symbol: v.string(),
    exchange: exchangeArg,
    timeframe: timeframeArg,
    marketType: marketTypeArg,
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    return await withEventRecording(
      ctx,
      userId,
      "ai_analysis",
      scopeKey(args.exchange, args.symbol, args.timeframe, args.marketType),
      () => analyzeWithAIImpl(ctx, args),
    );
  },
});
