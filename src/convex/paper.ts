// Paper trading (Phase 9, spec §25) — simulated execution with NO real orders,
// NO exchange keys, NO withdrawals. Every fill reuses the labeling.ts fill and
// barrier functions so paper results and backtests can never diverge.
//
// Accounting model (quote-currency exact):
//   • cashQuote holds REALIZED equity only. Opening a position reserves its
//     margin (spot: full notional; futures: notional / leverage) from cash.
//   • Unrealized PnL is never stored as equity — it is computed live by the
//     settle pass (markPrice/unrealizedPnlQuote on open rows) and shown as a
//     separate "unrealized" figure in the UI.
//   • Closing realizes the exact quote PnL (fees + funding inclusive) into
//     cash. cashQuote can go negative on futures losses — surfaced honestly.
//   • Rate limit: entries and closes share the scan_all ledger (they fetch
//     candles) — 6 settle passes / 10 min max.
//
// Phase 11 (T9): the three cost-bearing pipelines (open / settle / close) keep
// their bodies as plain impl functions; the public actions wrap them in
// withEventRecording, which appends one systemEvents row per run (ok/failed,
// duration, scope) without ever being able to alter the result.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, internalMutation, internalQuery, query, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  fetchFundingRatePct,
  fetchKlinesHistory,
  fetchTicker,
  timeUnitFor,
  type ExchangeName,
  type Timeframe,
} from "./exchanges";
import { TF_MS } from "../engine/dataQuality";
import { netReturnPctOf } from "../engine/labeling";
import {
  PAPER_VERSION,
  PAPER_FEES_PCT,
  PAPER_SLIPPAGE_PCT,
  PAPER_MAX_HOLDING_BARS,
  planPaperEntry,
  entryGuards,
  settlePaperPosition,
  fundingPaidQuote,
  manualExitFill,
  type PaperPositionSpec,
} from "../engine/portfolio";
import { STRATEGY_VERSION } from "../engine/weightConfig";
import {
  assessPortfolioRisk,
  planPosition,
  RISK_PER_TRADE_PCT,
  RISK_VERSION,
  MAX_LEVERAGE_FUTURES,
  type PortfolioRiskAssessment,
} from "../engine/risk";
import {
  assessConcentrationEntry,
  concentrationReport,
  fingerprintOf,
  CORR_VERSION,
  MAX_BASE_CONCENTRATION_PCT,
  MAX_GROUP_CONCENTRATION_PCT,
  MAX_EFFECTIVE_OPEN_RISK_PCT,
} from "../engine/correlation";
import { enforceRateLimit } from "./limits";
import { withEventRecording, scopeKey } from "./observability";

const marketTypeArg = v.union(v.literal("SPOT"), v.literal("FUTURES"));

// =========================
// QUERIES
// =========================

/** Account for the signed-in user (created lazily by resetPaperAccount). */
export const getPaperAccount = query({
  args: { marketType: marketTypeArg },
  handler: async (ctx, { marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const rows = await ctx.db
      .query("paperAccounts")
      .withIndex("by_user_market", (q) => q.eq("userId", userId).eq("marketType", marketType))
      .collect();
    return rows[0] ?? null;
  },
});

export const listPaperPositions = query({
  args: { marketType: marketTypeArg },
  handler: async (ctx, { marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return { open: [], closed: [] };
    const accountRows = await ctx.db
      .query("paperAccounts")
      .withIndex("by_user_market", (q) => q.eq("userId", userId).eq("marketType", marketType))
      .collect();
    const account = accountRows[0];
    if (!account) return { open: [], closed: [] };
    const rows = await ctx.db
      .query("paperPositions")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .collect();
    const open = rows
      .filter((r) => r.status === "OPEN")
      .sort((a, b) => b.entryTime - a.entryTime);
    const closed = rows
      .filter((r) => r.status === "CLOSED")
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
      .slice(0, 50);
    return { open, closed };
  },
});

/**
 * Master Phase 16: portfolio-level snapshot of the open book — correlation-
 * weighted aggregate risk, concentration shares, per-cluster exposure, and
 * capital accounting. All math lives in the pure correlation engine; this is
 * the auth-scoped read path for the PAPER tab.
 */
export const getPortfolioSummary = query({
  args: { marketType: marketTypeArg },
  handler: async (ctx, { marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const accountRows = await ctx.db
      .query("paperAccounts")
      .withIndex("by_user_market", (q) => q.eq("userId", userId).eq("marketType", marketType))
      .collect();
    const account = accountRows[0];
    if (!account) return null;
    const rows = await ctx.db
      .query("paperPositions")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .collect();
    const open = rows.filter((r) => r.status === "OPEN");
    const closed = rows.filter((r) => r.status === "CLOSED");
    const book = open.map((p) => ({
      symbol: p.symbol,
      side: p.side,
      riskAmount: Math.abs(p.entryPrice - p.stopLoss) * p.qty,
    }));
    const rep = concentrationReport(book, account.cashQuote);
    const grossPct = account.cashQuote > 0 ? (rep.grossRiskQuote / account.cashQuote) * 100 : 0;
    const effPct = account.cashQuote > 0 ? (rep.effectiveRiskQuote / account.cashQuote) * 100 : 0;
    return {
      // Capital accounting (margin = committed, cash = free realized equity).
      equity: account.cashQuote,
      marginUsed: open.reduce((a, r) => a + r.marginReq, 0),
      marginAvailable: Math.max(0, account.cashQuote),
      leverageInUse:
        open.length > 0 && account.cashQuote > 0
          ? open.reduce((a, r) => a + r.notional, 0) /
            Math.max(1e-9, open.reduce((a, r) => a + r.marginReq, 0))
          : 0,
      // PnL aggregation.
      openCount: open.length,
      unrealizedPnlQuote: open.reduce((a, r) => a + (r.unrealizedPnlQuote ?? 0), 0),
      realizedPnlQuote: closed.reduce((a, r) => a + (r.pnlQuote ?? 0), 0),
      // Aggregate risk (correlation-aware).
      grossOpenRiskQuote: rep.grossRiskQuote,
      grossOpenRiskPct: grossPct,
      effectiveOpenRiskQuote: rep.effectiveRiskQuote,
      effectiveOpenRiskPct: effPct,
      caps: {
        maxBasePct: MAX_BASE_CONCENTRATION_PCT,
        maxGroupPct: MAX_GROUP_CONCENTRATION_PCT,
        maxEffectivePct: MAX_EFFECTIVE_OPEN_RISK_PCT,
      },
      // Concentration structure.
      hhiBase: rep.hhiBase,
      perBase: rep.perBase.slice(0, 8),
      perTheme: rep.perTheme.slice(0, 8),
      perQuote: rep.perQuote.slice(0, 8),
      corrVersion: CORR_VERSION,
    };
  },
});

/** Aggregated realized performance for the account. */
export const getPaperStats = query({
  args: { marketType: marketTypeArg },
  handler: async (ctx, { marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const accountRows = await ctx.db
      .query("paperAccounts")
      .withIndex("by_user_market", (q) => q.eq("userId", userId).eq("marketType", marketType))
      .collect();
    const account = accountRows[0];
    if (!account) return null;
    const rows = await ctx.db
      .query("paperPositions")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .collect();
    const closed = rows.filter((r) => r.status === "CLOSED");
    const open = rows.filter((r) => r.status === "OPEN");
    const wins = closed.filter((r) => (r.pnlQuote ?? 0) > 0);
    const losses = closed.filter((r) => (r.pnlQuote ?? 0) <= 0);
    const grossWin = wins.reduce((a, r) => a + (r.pnlQuote ?? 0), 0);
    const grossLoss = -losses.reduce((a, r) => a + (r.pnlQuote ?? 0), 0);
    return {
      startingEquity: account.startingEquity,
      cashQuote: account.cashQuote,
      openCount: open.length,
      openUnrealizedQuote: open.reduce((a, r) => a + (r.unrealizedPnlQuote ?? 0), 0),
      openMargin: open.reduce((a, r) => a + r.marginReq, 0),
      closedCount: closed.length,
      winCount: wins.length,
      lossCount: losses.length,
      winRate: closed.length ? wins.length / closed.length : null,
      grossWinQuote: grossWin,
      grossLossQuote: grossLoss,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      totalFeesQuote: closed.reduce((a, r) => a + (r.feesQuote ?? 0), 0),
      totalFundingQuote: closed.reduce((a, r) => a + (r.fundingPaid ?? 0), 0),
      realizedPnlQuote: closed.reduce((a, r) => a + (r.pnlQuote ?? 0), 0),
    };
  },
});

// =========================
// INTERNAL HELPERS
// =========================

/** Internal read of an open paper position by id (auth checked in the action). */
export const getPaperPositionInternal = internalQuery({
  args: { id: v.id("paperPositions") },
  handler: async (ctx, { id }) => ctx.db.get(id),
});

/** Master Phase 15: origin-signal model stamp (position reproducibility audit). */
export const getSignalMetaInternal = internalQuery({
  args: { id: v.id("signals") },
  handler: async (ctx, { id }) => {
    const s = await ctx.db.get(id);
    return s ? { mlModelVersion: s.mlModelVersion ?? null } : null;
  },
});

/**
 * Pre-Phase-20 N (mandate §22): full integrity check of a claimed origin
 * signal before a paper position may reference it. Auth-scoped and
 * ownership-checked inside the query — a foreign or nonexistent id is
 * indistinguishable to the caller (SIGNAL_NOT_FOUND) so no cross-user
 * probing is possible.
 */
export const getSignalForPaperIntegrityInternal = internalQuery({
  args: {
    id: v.id("signals"),
    userId: v.id("users"),
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
    side: v.union(v.literal("LONG"), v.literal("SHORT")),
  },
  handler: async (ctx, { id, userId, symbol, exchange, timeframe, marketType, side }) => {
    const s = await ctx.db.get(id);
    if (!s) return { ok: false as const, reason: "SIGNAL_NOT_FOUND" };
    if (s.userId !== userId) return { ok: false as const, reason: "SIGNAL_NOT_FOUND" };
    const mismatches: string[] = [];
    if (s.symbol !== symbol) mismatches.push("symbol");
    if (s.exchange !== exchange) mismatches.push("exchange");
    if (s.timeframe !== timeframe) mismatches.push("timeframe");
    if (s.marketType !== marketType) mismatches.push("marketType");
    if (s.side !== side) mismatches.push("side");
    if (mismatches.length > 0) {
      return { ok: false as const, reason: `SIGNAL_MISMATCH(${mismatches.join(",")})` };
    }
    return { ok: true as const, mlModelVersion: s.mlModelVersion ?? null };
  },
});

/**
 * Master Phase 15: append one simulated fill to the order ledger. Append-only:
 * entries can never be rewritten, so the fill history is a faithful record of
 * what the simulator actually executed.
 */
export const insertPaperFillInternal = internalMutation({
  args: {
    userId: v.id("users"),
    positionId: v.id("paperPositions"),
    accountId: v.id("paperAccounts"),
    kind: v.union(v.literal("ENTRY"), v.literal("EXIT")),
    side: v.union(v.literal("LONG"), v.literal("SHORT")),
    symbol: v.string(),
    marketType: marketTypeArg,
    qty: v.number(),
    price: v.number(), // raw market price at the fill
    fillPrice: v.number(), // after adverse slippage
    notionalQuote: v.number(),
    feesQuote: v.number(), // one-way fee on this fill
    slippagePct: v.number(),
    volumeRefPct: v.optional(v.number()), // notional / 24h ADV (absent = ADV unknown)
    fundingQuote: v.optional(v.number()), // EXIT only: net funding over the hold
    outcome: v.optional(v.string()), // EXIT: TP / SL / TIME / MANUAL
    createdAt: v.number(),
  },
  handler: async (ctx, args) => ctx.db.insert("paperFills", args),
});

/** Master Phase 15: fills for one position (order lifecycle, newest last). */
export const listPaperFills = query({
  args: { positionId: v.id("paperPositions") },
  handler: async (ctx, { positionId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const pos = await ctx.db.get(positionId);
    if (!pos || pos.userId !== userId) return [];
    return await ctx.db
      .query("paperFills")
      .withIndex("by_position", (q) => q.eq("positionId", positionId))
      .collect();
  },
});

/** Append-only insert so entries can never overwrite settlement history. */
export const insertPaperPositionInternal = internalMutation({
  args: {
    userId: v.id("users"),
    accountId: v.id("paperAccounts"),
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: marketTypeArg,
    signalId: v.optional(v.id("signals")),
    side: v.union(v.literal("LONG"), v.literal("SHORT")),
    entryPrice: v.number(),
    qty: v.number(),
    notional: v.number(),
    marginReq: v.number(),
    leverage: v.number(),
    stopLoss: v.number(),
    takeProfit: v.number(),
    maxHoldingBars: v.number(),
    barMs: v.number(),
    entryTime: v.number(),
    feesPct: v.number(),
    slippagePct: v.number(),
    version: v.string(),
    /** Master Phase 13: risk-engine version at entry (sizing + guards audit). */
    riskVersion: v.optional(v.string()),
    usedPriorLevels: v.optional(v.boolean()),
    // Master Phase 15: execution realism + reproducibility stamps.
    entrySlippagePct: v.optional(v.number()),
    entryVolumeRefPct: v.optional(v.number()),
    slippageNote: v.optional(v.string()),
    fundingPctPer8h: v.optional(v.number()),
    strategyVersion: v.optional(v.string()),
    mlModelVersion: v.optional(v.string()),
    // Master Phase 16: cluster identity + guard audit.
    baseAsset: v.optional(v.string()),
    quoteAsset: v.optional(v.string()),
    corrVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => ctx.db.insert("paperPositions", { ...args, status: "OPEN" }),
});

/** Entry-time cash reservation — one authoritative debit per position. */
export const reserveMarginInternal = internalMutation({
  args: { accountId: v.id("paperAccounts"), marginReq: v.number() },
  handler: async (ctx, { accountId, marginReq }) => {
    const account = await ctx.db.get(accountId);
    if (!account) throw new Error("Paper account not found");
    if (account.cashQuote < marginReq) throw new Error("Insufficient paper cash for margin");
    await ctx.db.patch(accountId, { cashQuote: account.cashQuote - marginReq });
  },
});

/** Close-time settlement write: patches the row and realizes PnL into cash. */
export const applySettlementInternal = internalMutation({
  args: {
    positionId: v.id("paperPositions"),
    accountId: v.id("paperAccounts"),
    outcome: v.union(
      v.literal("TP"),
      v.literal("SL"),
      v.literal("TIME"),
      v.literal("MANUAL"),
    ),
    exitTime: v.number(),
    exitPrice: v.number(),
    grossReturnPct: v.number(),
    netReturnPct: v.number(),
    mfePct: v.number(),
    maePct: v.number(),
    barsHeld: v.number(),
    feesQuote: v.number(),
    fundingPaid: v.number(),
    exitSlippagePct: v.optional(v.number()), // M15: applied one-way exit slippage
    pnlQuote: v.number(),
  },
  handler: async (ctx, args) => {
    const pos = await ctx.db.get(args.positionId);
    if (!pos || pos.status !== "OPEN") return; // idempotent: already settled
    await ctx.db.patch(args.positionId, {
      status: "CLOSED",
      outcome: args.outcome,
      exitTime: args.exitTime,
      exitPrice: args.exitPrice,
      grossReturnPct: args.grossReturnPct,
      netReturnPct: args.netReturnPct,
      mfePct: args.mfePct,
      maePct: args.maePct,
      barsHeld: args.barsHeld,
      feesQuote: args.feesQuote,
      fundingPaid: args.fundingPaid,
      exitSlippagePct: args.exitSlippagePct,
      pnlQuote: args.pnlQuote,
      closedAt: Date.now(),
    });
    // Release margin + realize realized PnL (fees/funding inclusive).
    const account = await ctx.db.get(args.accountId);
    if (account) {
      await ctx.db.patch(args.accountId, {
        cashQuote: account.cashQuote + pos.marginReq + args.pnlQuote,
      });
    }
  },
});

/** Live-mark update for open positions (never touches cash). */
export const markPositionInternal = internalMutation({
  args: {
    positionId: v.id("paperPositions"),
    markPrice: v.number(),
    unrealizedPnlQuote: v.number(),
  },
  handler: async (ctx, { positionId, markPrice, unrealizedPnlQuote }) => {
    const pos = await ctx.db.get(positionId);
    if (!pos || pos.status !== "OPEN") return;
    await ctx.db.patch(positionId, { markPrice, unrealizedPnlQuote });
  },
});

// =========================
// ACTIONS
// =========================

/** Create or reset a paper account. Not rate-limited (no external calls). */
export const resetPaperAccount = action({
  args: {
    marketType: marketTypeArg,
    startingEquity: v.number(),
    leverageCap: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { marketType, startingEquity, leverageCap },
  ): Promise<{ reset: boolean }> => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    if (!(startingEquity >= 100 && startingEquity <= 10_000_000)) {
      throw new Error("Starting equity must be between 100 and 10,000,000 quote units");
    }
    const cap = marketType === "FUTURES" ? Math.max(1, Math.min(20, leverageCap ?? 3)) : 1;
    const existing = await ctx.runQuery(internal.paper.getAccountInternal, {
      userId,
      marketType,
    });
    if (existing) {
      // Refuse to destroy history implicitly — resets open a NEW epoch only
      // when there are no open positions; closed trades are kept.
      const rows = await ctx.runQuery(internal.paper.listOpenInternal, { accountId: existing._id });
      if (rows.length > 0) {
        throw new Error("Close all open paper positions before resetting the account.");
      }
      await ctx.runMutation(internal.paper.resetAccountInternal, {
        accountId: existing._id,
        startingEquity,
        leverageCap: cap,
      });
      return { reset: true };
    }
    await ctx.runMutation(internal.paper.createAccountInternal, {
      userId,
      marketType,
      startingEquity,
      leverageCap: cap,
    });
    return { reset: false };
  },
});

export const getAccountInternal = internalQuery({
  args: { userId: v.id("users"), marketType: marketTypeArg },
  handler: async (ctx, { userId, marketType }) => {
    const rows = await ctx.db
      .query("paperAccounts")
      .withIndex("by_user_market", (q) => q.eq("userId", userId).eq("marketType", marketType))
      .collect();
    return rows[0] ?? null;
  },
});

export const listOpenInternal = internalQuery({
  args: { accountId: v.id("paperAccounts") },
  handler: async (ctx, { accountId }) =>
    await ctx.db
      .query("paperPositions")
      .withIndex("by_account_status", (q) => q.eq("accountId", accountId).eq("status", "OPEN"))
      .collect(),
});

/** Most-recent-first closed positions (bounded) — drawdown-guard input (M13). */
export const listClosedInternal = internalQuery({
  args: { accountId: v.id("paperAccounts"), limit: v.number() },
  handler: async (ctx, { accountId, limit }) => {
    const rows = await ctx.db
      .query("paperPositions")
      .withIndex("by_account", (q) => q.eq("accountId", accountId))
      .collect();
    return rows
      .filter((r) => r.status === "CLOSED")
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
      .slice(0, Math.max(1, Math.min(500, limit)));
  },
});

export const createAccountInternal = internalMutation({
  args: {
    userId: v.id("users"),
    marketType: marketTypeArg,
    startingEquity: v.number(),
    leverageCap: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("paperAccounts", {
      ...args,
      cashQuote: args.startingEquity,
      createdAt: Date.now(),
    });
  },
});

export const resetAccountInternal = internalMutation({
  args: {
    accountId: v.id("paperAccounts"),
    startingEquity: v.number(),
    leverageCap: v.number(),
  },
  handler: async (ctx, { accountId, startingEquity, leverageCap }) => {
    await ctx.db.patch(accountId, {
      cashQuote: startingEquity,
      startingEquity,
      leverageCap,
    });
  },
});

/**
 * Open a paper position from a signal (or a manual decision when no signal id
 * is given). Fetches fresh candles ONLY to sanity-check liquidity of history;
 * the entry fill uses the signal price with shared adverse slippage. Barriers
 * come from the risk-engine-approved levels when usable, else priors.
 * Body unchanged from the Phase 9 action; the public wrapper adds the ledger.
 */
async function openPaperPositionImpl(
  ctx: ActionCtx,
  args: {
    symbol: string;
    exchange: string;
    timeframe: string;
    marketType: "SPOT" | "FUTURES";
    signalId?: Id<"signals">;
    side: "LONG" | "SHORT";
    price: number;
    stopLoss?: number;
    takeProfit?: number;
    leverage?: number;
  },
): Promise<{ fill: number; qty: number; tp: number; sl: number; note: string | null }> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Not authenticated");
  await enforceRateLimit(ctx, userId, "scan_all"); // candle-fetching action

  if (!(args.price > 0) || !Number.isFinite(args.price)) {
    throw new Error("Invalid entry price — scan the pair first.");
  }
  // Pre-Phase-20 N: entry-price sanity against the LIVE price. A stale signal
  // price (or a typo'd manual entry) must be refused, not filled — paper or
  // not, a position at a nonexistent price corrupts every downstream statistic.
  try {
    const tk = await fetchTicker(args.exchange as ExchangeName, args.symbol, args.marketType);
    if (tk && Number.isFinite(tk.price) && tk.price > 0) {
      if (args.price > tk.price * 1.25 || args.price < tk.price * 0.75) {
        throw new Error(
          `Entry price ${args.price} is far from the live price ${tk.price} — re-scan the pair and enter at the current price.`,
        );
      }
    }
    // Ticker unavailable → no opinion; the fill is still slippage-adjusted.
  } catch (e) {
    if (e instanceof Error && e.message.includes("live price")) throw e; // sanity rejection is real
    // genuine fetch failure → sanity check unavailable, proceed without it
  }
  // Pre-Phase-20 N (mandate §22): when the open cites an origin signal, the
  // link is VALIDATED, not trusted — same user, and symbol/exchange/timeframe/
  // marketType/side must all match. Foreign ids are rejected (indistinguishable
  // from nonexistent — no cross-user probing). This prevents mismatched
  // signal/position records forever.
  let signalMlVersion: string | undefined;
  if (args.signalId) {
    const integrity = (await ctx.runQuery(
      internal.paper.getSignalForPaperIntegrityInternal,
      {
        id: args.signalId,
        userId,
        symbol: args.symbol,
        exchange: args.exchange,
        timeframe: args.timeframe,
        marketType: args.marketType,
        side: args.side,
      },
    )) as { ok: boolean; reason?: string; mlModelVersion?: string | null };
    if (!integrity.ok) {
      throw new Error(`Signal integrity check failed: ${integrity.reason}`);
    }
    signalMlVersion = integrity.mlModelVersion ?? undefined;
  }

  const account = await ctx.runQuery(internal.paper.getAccountInternal, {
    userId,
    marketType: args.marketType,
  });
  if (!account) {
    throw new Error("No paper account — create one in the PAPER tab first.");
  }

  // --- MASTER PHASE 15: execution realism inputs ---
  // 24h quote ADV (for size-aware slippage) and, on futures, the REAL funding
  // rate for accrual. Both degrade honestly: ADV unknown → flat base slippage
  // with a disclosure; funding unknown → 0 accrual with a disclosure. No rate
  // is ever invented.
  let advQuote24h: number | undefined;
  let fundingPctPer8h = 0;
  let fundingNote: string | null =
    args.marketType === "FUTURES"
      ? "Funding rate unavailable — accrual modeled at 0"
      : null;
  try {
    const tk = await fetchTicker(args.exchange as ExchangeName, args.symbol, args.marketType);
    if (tk && Number.isFinite(tk.quoteVolume24h) && tk.quoteVolume24h > 0) {
      advQuote24h = tk.quoteVolume24h;
    }
  } catch {
    // ADV stays unknown — the engine discloses the fallback.
  }
  if (args.marketType === "FUTURES") {
    const fr = await fetchFundingRatePct(args.exchange as ExchangeName, args.symbol).catch(() => null);
    if (fr != null) {
      fundingPctPer8h = fr;
      fundingNote = null;
    }
  }

  // Open-position + margin-use guards run against live state.
  const open = await ctx.runQuery(internal.paper.listOpenInternal, {
    accountId: account._id,
  });
  const leverage =
    args.marketType === "FUTURES"
      ? Math.max(1, Math.min(account.leverageCap ?? 3, args.leverage ?? 3, MAX_LEVERAGE_FUTURES))
      : 1;

  // --- MASTER PHASE 13: portfolio-level risk guards (13.5/13.6) ---
  // Deterministic drawdown protection from realized account history:
  // consecutive losses, daily loss vs 24h-ago mark, rolling drawdown from the
  // high-water mark, and total open risk (sum of open |SL−fill| × qty).
  const closedRows = await ctx.runQuery(internal.paper.listClosedInternal, {
    accountId: account._id,
    limit: 100,
  });
  const now = Date.now();
  const dayAgo = now - 24 * 3_600_000;
  const recentClosed = closedRows.filter((r) => (r.closedAt ?? 0) >= dayAgo);
  // Streak: walk most-recent-first, stop at the first win.
  let consecutiveLosses = 0;
  for (const r of closedRows) {
    if ((r.pnlQuote ?? 0) > 0) break;
    consecutiveLosses++;
  }
  // High-water mark over realized history; the starting equity anchors it.
  let highWaterEquity = account.startingEquity;
  let running = account.startingEquity;
  for (const r of [...closedRows].reverse()) {
    running += r.pnlQuote ?? 0;
    if (running > highWaterEquity) highWaterEquity = running;
  }
  // Day-start equity: current realized equity minus PnL realized in the last 24h.
  const dayPnl = recentClosed.reduce((a, r) => a + (r.pnlQuote ?? 0), 0);
  const dayStartEquity = account.cashQuote - dayPnl;
  // Open risk: what each open position loses at its stop (spot: full qty;
  // futures: qty is identical — the loss at stop is the same number).
  const openRiskAmount = open.reduce(
    (a, p) => a + Math.abs(p.entryPrice - p.stopLoss) * p.qty,
    0,
  );
  const portfolioRisk: PortfolioRiskAssessment = assessPortfolioRisk({
    marketType: args.marketType,
    equity: account.cashQuote,
    highWaterEquity,
    dayStartEquity,
    consecutiveLosses,
    openRiskAmount,
  });
  if (portfolioRisk.blocked.length > 0) {
    throw new Error(
      `Entry blocked by risk engine: ${portfolioRisk.blocked.join(", ")}`,
    );
  }

  // --- MASTER PHASE 16: correlated/concentrated exposure guard (spec §10) ---
  // The candidate's stop-risk (from the same sizing math the entry will use)
  // is checked against the live book BEFORE any reservation: duplicate same-
  // side base, base/theme concentration, and correlation-aware effective open
  // risk. Ten individually "good" signals can still be one large bet — this
  // is the guard that catches it.
  const priorStopM16 = args.side === "LONG" ? args.price * 0.98 : args.price * 1.02;
  const candidatePlan = planPosition({
    marketType: args.marketType,
    side: args.side,
    entry: args.price,
    stop: args.stopLoss ?? priorStopM16,
    equity: account.cashQuote,
    riskPerTradePct: RISK_PER_TRADE_PCT,
    leverage,
    maxNotional: leverage * account.cashQuote * 0.95,
    minNotional: 1,
  });
  const concentration = assessConcentrationEntry({
    book: open.map((p) => ({
      symbol: p.symbol,
      side: p.side,
      riskAmount: Math.abs(p.entryPrice - p.stopLoss) * p.qty,
    })),
    candidate: {
      symbol: args.symbol,
      side: args.side,
      riskAmount: candidatePlan.ok ? candidatePlan.riskAmount : 0,
    },
    equity: account.cashQuote,
  });
  if (concentration.blocked.length > 0) {
    throw new Error(
      `Entry blocked by portfolio concentration guard: ${concentration.blocked.join(", ")}`,
    );
  }

  // --- MASTER PHASE 13: position sizing (13.4) ---
  // Size = equity × risk% ÷ stop distance, with spot/futures-specific caps.
  // The levels come from the risk-engine-approved plan when provided; else
  // the SL_PCT prior. Sizing NEVER derives from leverage alone.
  const priorStop =
    args.side === "LONG" ? args.price * 0.98 : args.price * 1.02;
  const slRef = args.stopLoss ?? priorStop;
  const sizePlan = planPosition({
    marketType: args.marketType,
    side: args.side,
    entry: args.price,
    stop: slRef,
    equity: account.cashQuote,
    riskPerTradePct: RISK_PER_TRADE_PCT,
    leverage,
    // Keep the paper portfolio guards (count/margin cap) authoritative.
    maxNotional: leverage * account.cashQuote * 0.95,
    minNotional: 1,
  });
  if (!sizePlan.ok) {
    throw new Error(`Position sizing rejected: ${sizePlan.rejects.join(", ")}`);
  }

  const plan = planPaperEntry({
    side: args.side,
    price: args.price,
    marketType: args.marketType,
    equity: account.cashQuote,
    stopLoss: args.stopLoss ?? null,
    takeProfit: args.takeProfit ?? null,
    leverage,
    notionalOverride: sizePlan.notional,
    advQuote24h,
  });
  const rejects = entryGuards(
    open.length,
    open.map((p) => p.marginReq),
    account.cashQuote,
    plan.marginReq,
  );
  if (rejects.length > 0) {
    throw new Error(`Entry rejected by portfolio guards: ${rejects.join(", ")}`);
  }
  if (plan.marginReq > account.cashQuote) {
    throw new Error("Insufficient paper cash for the requested margin.");
  }

  await ctx.runMutation(internal.paper.reserveMarginInternal, {
    accountId: account._id,
    marginReq: plan.marginReq,
  });
  const positionId = await ctx.runMutation(internal.paper.insertPaperPositionInternal, {
    userId,
    accountId: account._id,
    symbol: args.symbol,
    exchange: args.exchange,
    timeframe: args.timeframe,
    marketType: args.marketType,
    signalId: args.signalId,
    side: args.side,
    entryPrice: plan.fill,
    qty: plan.qty,
    notional: plan.notional,
    marginReq: plan.marginReq,
    leverage: plan.leverage,
    stopLoss: plan.sl,
    takeProfit: plan.tp,
    maxHoldingBars: PAPER_MAX_HOLDING_BARS,
    barMs: TF_MS[args.timeframe] ?? 3_600_000,
    entryTime: Date.now(),
    feesPct: PAPER_FEES_PCT,
    // Base prior stays the exit-slippage base; the realized size-aware ENTRY
    // value is recorded separately in entrySlippagePct (no compounding).
    slippagePct: PAPER_SLIPPAGE_PCT,
    version: PAPER_VERSION,
    riskVersion: RISK_VERSION,
    usedPriorLevels: plan.usedPriorLevels,
    entrySlippagePct: plan.slippagePct,
    entryVolumeRefPct: advQuote24h ? plan.notional / advQuote24h : undefined,
    slippageNote: (plan.slippageNote ?? fundingNote) ?? undefined,
    fundingPctPer8h: args.marketType === "FUTURES" ? fundingPctPer8h : undefined,
    strategyVersion: STRATEGY_VERSION,
    mlModelVersion: signalMlVersion,
    // Master Phase 16: cluster identity + guard audit.
    baseAsset: fingerprintOf(args.symbol).base,
    quoteAsset: fingerprintOf(args.symbol).quote,
    corrVersion: CORR_VERSION,
  });
  // M15: ENTRY fill in the order ledger (raw price vs slipped fill recorded).
  await ctx.runMutation(internal.paper.insertPaperFillInternal, {
    userId,
    positionId,
    accountId: account._id,
    kind: "ENTRY",
    side: args.side,
    symbol: args.symbol,
    marketType: args.marketType,
    qty: plan.qty,
    price: args.price,
    fillPrice: plan.fill,
    notionalQuote: plan.notional,
    feesQuote: PAPER_FEES_PCT * plan.notional,
    slippagePct: plan.slippagePct,
    volumeRefPct: advQuote24h ? plan.notional / advQuote24h : undefined,
    createdAt: Date.now(),
  });
  return {
    fill: plan.fill,
    qty: plan.qty,
    tp: plan.tp,
    sl: plan.sl,
    note: plan.priorNote ?? plan.slippageNote ?? fundingNote,
  };
}

/** Public action: auth + Phase 11 event ledger around the paper-entry pipeline. */
export const openPaperPosition = action({
  args: {
    symbol: v.string(),
    exchange: v.string(),
    timeframe: v.string(),
    marketType: marketTypeArg,
    signalId: v.optional(v.id("signals")),
    side: v.union(v.literal("LONG"), v.literal("SHORT")),
    price: v.number(),
    stopLoss: v.optional(v.number()),
    takeProfit: v.optional(v.number()),
    leverage: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    return await withEventRecording(
      ctx,
      userId,
      "paper_open",
      scopeKey(args.exchange, args.symbol, args.timeframe, args.marketType),
      () => openPaperPositionImpl(ctx, args),
    );
  },
});

/**
 * Settle pass: fetch candles for every open position and evaluate the shared
 * barrier semantics strictly after each entry anchor. Triggered per position
 * (settlePaperPosition) so the user controls API spend; also updates live
 * marks for positions that remain open.
 * Body unchanged from the Phase 9 action; the public wrapper adds the ledger.
 */
async function settlePaperPositionsImpl(
  ctx: ActionCtx,
  marketType: "SPOT" | "FUTURES",
): Promise<{ symbol: string; outcome: string; pnlQuote: number | null }[]> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Not authenticated");
  await enforceRateLimit(ctx, userId, "scan_all");

  const account = await ctx.runQuery(internal.paper.getAccountInternal, {
    userId,
    marketType,
  });
  if (!account) throw new Error("No paper account — create one first.");
  const open = await ctx.runQuery(internal.paper.listOpenInternal, {
    accountId: account._id,
  });

  const results: { symbol: string; outcome: string; pnlQuote: number | null }[] = [];
  for (const pos of open) {
    const requested = Math.min(
      PAPER_MAX_HOLDING_BARS + 10,
      pos.exchange === "okx" ? 300 : 1000,
    );
    const raw = await fetchKlinesHistory(
      pos.exchange as ExchangeName,
      pos.symbol,
      pos.timeframe as Timeframe,
      pos.marketType,
      requested,
    );
    if (!raw || raw.length === 0) {
      results.push({ symbol: pos.symbol, outcome: "NO_DATA", pnlQuote: null });
      continue;
    }
    // Normalize OKX second-stamps to ms (same convention as the ML scripts).
    const candles = timeUnitFor(pos.exchange as ExchangeName) === "s"
      ? raw.map((k) => ({ ...k, time: k.time * 1000 }))
      : raw;    const spec: PaperPositionSpec = {
      side: pos.side,
      entryPrice: pos.entryPrice,
      qty: pos.qty,
      notional: pos.notional,
      leverage: pos.leverage,
      tp: pos.takeProfit,
      sl: pos.stopLoss,
      maxHoldingBars: pos.maxHoldingBars,
      entryTime: pos.entryTime,
      feesPct: pos.feesPct,
      slippagePct: pos.slippagePct,
      // M15: REAL per-position funding captured at entry (0 with a disclosure
      // when the venue did not expose a rate); size-aware exit slippage via ADV.
      fundingPctPer8h: pos.fundingPctPer8h ?? 0,
      advQuote24h: pos.entryVolumeRefPct != null ? pos.notional / pos.entryVolumeRefPct : undefined,
      barMs: pos.barMs,
    };
    const s = settlePaperPosition(candles, spec);
    if (s.outcome === "OPEN") {
      if (s.lastPrice != null) {
        await ctx.runMutation(internal.paper.markPositionInternal, {
          positionId: pos._id,
          markPrice: s.lastPrice,
          unrealizedPnlQuote: s.unrealizedPnlQuote,
        });
      }
      results.push({ symbol: pos.symbol, outcome: "OPEN", pnlQuote: s.unrealizedPnlQuote });
    } else {
      await ctx.runMutation(internal.paper.applySettlementInternal, {
        positionId: pos._id,
        accountId: account._id,
        outcome: s.outcome as "TP" | "SL" | "TIME",
        exitTime: s.exitTime!,
        exitPrice: s.exitPrice!,
        grossReturnPct: s.grossReturnPct!,
        netReturnPct: s.netReturnPct!,
        mfePct: s.mfePct,
        maePct: s.maePct,
        barsHeld: s.barsHeld,
        feesQuote: s.feesQuote!,
        fundingPaid: s.fundingPaid!,
        exitSlippagePct: s.exitSlippagePct!,
        pnlQuote: s.pnlQuote!,
      });
      // M15: EXIT fill in the order ledger — records funding over the hold and
      // the one-way fee on the exit leg (feesQuote on the row is ENTRY-leg only).
      await ctx.runMutation(internal.paper.insertPaperFillInternal, {
        userId,
        positionId: pos._id,
        accountId: account._id,
        kind: "EXIT",
        side: pos.side,
        symbol: pos.symbol,
        marketType: pos.marketType,
        qty: pos.qty,
        price: s.rawExitPrice!,
        fillPrice: s.exitPrice!,
        notionalQuote: pos.qty * s.exitPrice!,
        feesQuote: pos.feesPct * pos.qty * s.exitPrice!,
        slippagePct: s.exitSlippagePct!,
        volumeRefPct: pos.entryVolumeRefPct != null
          ? (pos.qty * s.exitPrice!) / (pos.notional / pos.entryVolumeRefPct)
          : undefined,
        fundingQuote: s.fundingPaid!,
        outcome: s.outcome,
        createdAt: Date.now(),
      });
      results.push({ symbol: pos.symbol, outcome: s.outcome, pnlQuote: s.pnlQuote });
    }
  }
  return results;
}

/** Public action: auth + Phase 11 event ledger around the settle pipeline. */
export const settlePaperPositions = action({
  args: { marketType: marketTypeArg },
  handler: async (ctx, { marketType }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    return await withEventRecording(
      ctx,
      userId,
      "paper_settle",
      marketType,
      () => settlePaperPositionsImpl(ctx, marketType),
    );
  },
});

/**
 * Manual close at the latest candle close with adverse slippage.
 * Body unchanged from the Phase 9 action; the public wrapper adds the ledger.
 */
async function closePaperPositionImpl(
  ctx: ActionCtx,
  positionId: Id<"paperPositions">,
): Promise<{ pnlQuote: number; fill: number }> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Not authenticated");
  await enforceRateLimit(ctx, userId, "scan_one");

  const pos = await ctx.runQuery(internal.paper.getPaperPositionInternal, { id: positionId });
  if (!pos || pos.userId !== userId) throw new Error("Position not found");
  if (pos.status !== "OPEN") throw new Error("Position already closed");

  const raw = await fetchKlinesHistory(
    pos.exchange as ExchangeName,
    pos.symbol,
    pos.timeframe as Timeframe,
    pos.marketType,
    5,
  );
  if (!raw || raw.length === 0) throw new Error("No market data to price the close");
  const candles = timeUnitFor(pos.exchange as ExchangeName) === "s"
    ? raw.map((k) => ({ ...k, time: k.time * 1000 }))
    : raw;
  const lastClose = candles[candles.length - 1].close;
  const fill = manualExitFill(pos.side, lastClose, pos.slippagePct);

  const exitNotional = pos.qty * fill;
  const feesQuote = pos.feesPct * (pos.notional + exitNotional);
  const grossQuote =
    pos.side === "LONG" ? (fill - pos.entryPrice) * pos.qty : (pos.entryPrice - fill) * pos.qty;
  const grossReturnPct = pos.side === "LONG" ? fill / pos.entryPrice - 1 : 1 - fill / pos.entryPrice;
  // M15: manual closes accrue real funding too — the paper PnL equals the
  // settlement PnL identity: gross − fees − funding (never a free close).
  const heldMs = Math.max(0, Date.now() - pos.entryTime);
  const fundingPaid = fundingPaidQuote({
    side: pos.side,
    notionalQuote: pos.notional,
    fundingPctPerInterval: ((pos.fundingPctPer8h ?? 0) * heldMs) / (8 * 3_600_000),
    periods: 1,
  });
  const pnlQuote = grossQuote - feesQuote - fundingPaid;

  await ctx.runMutation(internal.paper.applySettlementInternal, {
    positionId: pos._id,
    accountId: pos.accountId,
    outcome: "MANUAL",
    exitTime: Date.now(),
    exitPrice: fill,
    grossReturnPct,
    // Pre-Phase-20 K: EXACT net — funding over the actual hold is part of net.
    netReturnPct: netReturnPctOf({
      grossReturn: grossReturnPct,
      feeReturn: 2 * pos.feesPct,
      fundingReturn: pos.notional > 0 ? fundingPaid / pos.notional : 0,
    }),
    mfePct: 0, // excursion stats are settlement-time only; manual closes skip them
    maePct: 0,
    // (M15 funding + exit slippage are recorded with the values below)
    barsHeld: 0, // manual closes do not derive excursion stats from candles
    feesQuote,
    fundingPaid,
    exitSlippagePct: pos.slippagePct,
    pnlQuote,
  });
  // M15: MANUAL EXIT fill — funding over the ACTUAL hold, honestly accrued.
  await ctx.runMutation(internal.paper.insertPaperFillInternal, {
    userId,
    positionId: pos._id,
    accountId: pos.accountId,
    kind: "EXIT",
    side: pos.side,
    symbol: pos.symbol,
    marketType: pos.marketType,
    qty: pos.qty,
    price: lastClose,
    fillPrice: fill,
    notionalQuote: exitNotional,
    feesQuote: pos.feesPct * exitNotional,
    slippagePct: pos.slippagePct,
    volumeRefPct: pos.entryVolumeRefPct != null
      ? exitNotional / (pos.notional / pos.entryVolumeRefPct)
      : undefined,
    fundingQuote: fundingPaid,
    outcome: "MANUAL",
    createdAt: Date.now(),
  });
  return { pnlQuote, fill };
}

/** Public action: auth + Phase 11 event ledger around the manual-close pipeline. */
export const closePaperPosition = action({
  args: { positionId: v.id("paperPositions") },
  handler: async (ctx, { positionId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");
    return await withEventRecording(
      ctx,
      userId,
      "paper_close",
      `position ${positionId}`,
      () => closePaperPositionImpl(ctx, positionId),
    );
  },
});
