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
} from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import {
  EXCHANGES,
  TIMEFRAMES,
  ML_HARD_BLOCK_PROB,
  ML_WARN_PROB,
  fetchMarketData,
  runScan,
  type ExchangeName,
  type Timeframe,
  type AdaptiveWeights,
  type ScanResult,
} from "./exchanges";

const exchangeArg = v.union(...EXCHANGES.map((e) => v.literal(e)));
const timeframeArg = v.union(...TIMEFRAMES.map((t) => v.literal(t)));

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
  args: { symbol: v.string(), exchange: exchangeArg, timeframe: timeframeArg },
  handler: async (ctx, { symbol, exchange, timeframe }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const clean = symbol.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(clean)) {
      throw new Error("Invalid symbol format. Use BASE/QUOTE like BTC/USDT.");
    }
    const existing = await ctx.db
      .query("watchlist")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", clean))
      .collect();
    if (existing.some((w) => w.exchange === exchange && w.timeframe === timeframe)) {
      return existing[0]._id;
    }
    return await ctx.db.insert("watchlist", {
      userId,
      symbol: clean,
      exchange,
      timeframe,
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
    await ctx.db.delete(id);
    // Remove related signals + adaptive weights for a clean slate
    const sigs = await ctx.db
      .query("signals")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", item.symbol))
      .collect();
    for (const s of sigs) {
      if (s.exchange === item.exchange && s.timeframe === item.timeframe) await ctx.db.delete(s._id);
    }
    const weights = await ctx.db
      .query("adaptiveWeights")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", item.symbol))
      .collect();
    for (const w of weights) {
      if (w.exchange === item.exchange) await ctx.db.delete(w._id);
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
  args: { exchange: v.string() },
  handler: async (ctx, { exchange }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return {} as AdaptiveWeights;
    const rows = await ctx.db
      .query("adaptiveWeights")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId))
      .collect();
    const map: AdaptiveWeights = {};
    for (const row of rows) {
      if (row.exchange === exchange) {
        map[`${row.symbol}|${row.category}`] = { win: row.wins, loss: row.losses };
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
    side: v.union(v.literal("LONG"), v.literal("SHORT"), v.literal("NEUTRAL")),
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
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    await ctx.db.insert("signals", { ...args, userId, createdAt: Date.now() });
  },
});

export const latestSignalInternal = internalQuery({
  args: { symbol: v.string(), exchange: v.string(), timeframe: v.string() },
  handler: async (ctx, { symbol, exchange, timeframe }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const rows = await ctx.db
      .query("signals")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", symbol))
      .collect();
    const matching = rows
      .filter((r) => r.exchange === exchange && r.timeframe === timeframe)
      .sort((a, b) => b.createdAt - a.createdAt);
    return matching[0] ?? null;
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

async function scanOne(
  ctx: RunCtx,
  item: { _id: string; symbol: string; exchange: string; timeframe: string },
): Promise<ScanResult> {
  const { exchange, symbol, timeframe } = item;
  const market = await fetchMarketData(exchange as ExchangeName, symbol, timeframe as Timeframe);
  if (!market) {
    throw new Error(
      `No market data for ${symbol} on ${exchange} ${timeframe}. Check that the pair is listed on this exchange.`,
    );
  }
  const weights = await ctx.runQuery(internal.signals.loadWeightsInternal, { exchange });
  const result = runScan({
    exchange: exchange as ExchangeName,
    symbol,
    timeframe: timeframe as Timeframe,
    klines: market.klines,
    ticker: market.ticker,
    weights,
  });
  await ctx.runMutation(internal.signals.insertSignalInternal, {
    symbol,
    exchange,
    timeframe,
    side: result.side,
    score: result.score,
    price: result.price,
    priceChangePct24h: result.priceChangePct24h,
    rsi: result.rsi,
    macdHist: result.macdHist,
    atrPct: result.atrPct,
    emaStack: result.emaStack,
    probability: result.probability,
    gate: result.gate,
    reasons: result.reasons,
    categoryScores: result.categoryScores,
  });
  return result;
}

export const runScanAction = action({
  args: { watchlistId: v.id("watchlist") },
  handler: async (ctx, { watchlistId }): Promise<ScanResult> => {
    const item = await ctx.runQuery(internal.signals.getWatchlistItemInternal, { id: watchlistId });
    if (!item) throw new Error("Watchlist item not found");
    return await scanOne(ctx, {
      _id: item._id,
      symbol: item.symbol,
      exchange: item.exchange,
      timeframe: item.timeframe,
    });
  },
});

export const scanAllAction = action({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ symbol: string; exchange: string; timeframe: string; ok: boolean; error?: string }[]> => {
    const items = await ctx.runQuery(internal.signals.listWatchlistInternal, {});
    const results: { symbol: string; exchange: string; timeframe: string; ok: boolean; error?: string }[] = [];
    // Sequential to respect per-exchange rate limits
    for (const item of items) {
      try {
        await scanOne(ctx, item);
        results.push({ symbol: item.symbol, exchange: item.exchange, timeframe: item.timeframe, ok: true });
      } catch (e) {
        results.push({
          symbol: item.symbol,
          exchange: item.exchange,
          timeframe: item.timeframe,
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return results;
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
    const rows = await ctx.db
      .query("signals")
      .withIndex("by_user_created", (q) => q.eq("userId", userId))
      .order("desc")
      .take(limit ?? 50);
    return rows;
  },
});

// =========================
// FEEDBACK — record win/loss, update adaptive weights
// =========================
export const giveFeedback = mutation({
  args: { signalId: v.id("signals"), outcome: v.union(v.literal("win"), v.literal("loss")) },
  handler: async (ctx, { signalId, outcome }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const signal = await ctx.db.get(signalId);
    if (!signal || signal.userId !== userId) throw new Error("Not found");
    if (signal.side === "NEUTRAL") throw new Error("Neutral signals cannot get feedback");
    if (signal.feedback) return;

    await ctx.db.patch(signalId, { feedback: outcome });

    // Positive category scores on a WIN (or negative on a LOSS) reinforce that category.
    for (const cs of signal.categoryScores) {
      if (cs.score === 0) continue;
      const positive = (outcome === "win") === cs.score > 0;
      const existing = await ctx.db
        .query("adaptiveWeights")
        .withIndex("by_user_symbol", (q) =>
          q.eq("userId", userId).eq("symbol", signal.symbol).eq("exchange", signal.exchange).eq("category", cs.category),
        )
        .collect();
      let row = existing[0];
      if (!row) {
        const id = await ctx.db.insert("adaptiveWeights", {
          userId,
          symbol: signal.symbol,
          exchange: signal.exchange,
          category: cs.category,
          wins: 0,
          losses: 0,
        });
        const created = await ctx.db.get(id);
        if (!created) continue;
        row = created;
      }
      await ctx.db.patch(row._id, {
        wins: row.wins + (positive ? 1 : 0),
        losses: row.losses + (positive ? 0 : 1),
      });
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
  args: { symbol: v.string(), exchange: v.string(), timeframe: v.string(), summary: v.string(), model: v.string() },
  handler: async (ctx, { symbol, exchange, timeframe, summary, model }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const existing = await ctx.db
      .query("aiAnalyses")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", symbol))
      .collect();
    const match = existing.find((a) => a.exchange === exchange && a.timeframe === timeframe);
    if (match) {
      await ctx.db.patch(match._id, { summary, model, createdAt: Date.now() });
      return match._id;
    }
    return await ctx.db.insert("aiAnalyses", { userId, symbol, exchange, timeframe, summary, model, createdAt: Date.now() });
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
  args: { symbol: v.string(), exchange: v.string(), timeframe: v.string() },
  handler: async (ctx, { symbol, exchange, timeframe }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const rows = await ctx.db
      .query("aiAnalyses")
      .withIndex("by_user_symbol", (q) => q.eq("userId", userId).eq("symbol", symbol))
      .collect();
    const match = rows
      .filter((a) => a.exchange === exchange && a.timeframe === timeframe)
      .sort((a, b) => b.createdAt - a.createdAt);
    return match[0] ?? null;
  },
});

export const analyzeWithAI = action({
  args: { symbol: v.string(), exchange: exchangeArg, timeframe: timeframeArg },
  handler: async (ctx, { symbol, exchange, timeframe }) => {
    // Explicit auth gate — never burn LLM quota for unauthenticated callers.
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    const signal = await ctx.runQuery(internal.signals.latestSignalInternal, { symbol, exchange, timeframe });
    if (!signal) {
      throw new Error(`Scan ${symbol} first, then run the AI analysis.`);
    }

    const context = [
      `Symbol: ${symbol} (${exchange}, ${timeframe})`,
      `Side: ${signal.side} | Score: ${signal.score} | Gate: ${signal.gate} | Win probability: ${signal.probability}%`,
      `Price: ${signal.price} | 24h change: ${signal.priceChangePct24h}%`,
      `RSI: ${signal.rsi} | MACD hist: ${signal.macdHist} | ATR: ${signal.atrPct}% | EMA stack: ${signal.emaStack}`,
      `Category scores: ${signal.categoryScores.map((c) => `${c.category} ${c.score}`).join(", ")}`,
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
                "You are a crypto trading signal analyst. Given a quantitative scan of a market, write a concise trading-desk note (max 180 words). Structure: verdict line, then 3-5 bullet points covering trend, momentum, volatility/volume risk, and the ML gate. Use plain text with dashes for bullets. Be direct and quantitative; no disclaimers.",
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
        `${signal.side} bias on ${symbol} ${timeframe} — score ${signal.score}, gate ${signal.gate} at ${signal.probability}% win probability.`,
      );
      lines.push(`- Trend: EMA stack ${signal.emaStack}${signal.categoryScores.find((c) => c.category === "TREND") ? ` (score ${signal.categoryScores.find((c) => c.category === "TREND")!.score})` : ""}.`);
      const mom = signal.categoryScores.find((c) => c.category === "MOMENTUM");
      if (mom) lines.push(`- Momentum: RSI ${signal.rsi}, MACD hist ${signal.macdHist} (score ${mom.score}).`);
      lines.push(`- Volatility: ATR ${signal.atrPct}% of price; 24h move ${signal.priceChangePct24h}%.`);
      lines.push(
        signal.gate === "PASS"
          ? `- ML gate passed — setup meets the ${ML_WARN_PROB}% confidence threshold.`
          : signal.gate === "WARN"
            ? `- ML gate warning — confidence below ${ML_WARN_PROB}%; reduce size or wait.`
            : `- ML gate blocked — confidence under ${ML_HARD_BLOCK_PROB}%; stand aside.`,
      );
      summary = lines.join("\n");
      usedModel = "rule-based";
    }

    await ctx.runMutation(internal.signals.saveAnalysisInternal, {
      symbol,
      exchange,
      timeframe,
      summary,
      model: usedModel,
    });
    return { summary, model: usedModel };
  },
});
