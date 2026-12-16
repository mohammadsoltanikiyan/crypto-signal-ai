// S2 — per-user rate/cost limits for cost-bearing actions (scan/AI/train).
// Baseline finding S2: "a signed-in user can loop scans and burn exchange
// goodwill + Groq quota." Rows in the append-only `actionLog` table are the
// ledger; the limits below are documented engineering priors, tunable.
//
// Reserve-style enforcement: a slot is consumed BEFORE the expensive work so
// bursts are blocked even when the upstream call fails — a failed action still
// consumed the external capacity it reserved.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { v } from "convex/values";
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";

export const RATE_LIMITS = {
  /** Single-pair scan: one exchange klines+ticker round (cached 2 min). */
  scan_one: { max: 60, windowMs: 10 * 60_000 },
  /** Scan-all: one pass over the whole watchlist (exchange burst). */
  scan_all: { max: 6, windowMs: 10 * 60_000 },
  /** Dashboard quote polling: 15s interval, bounded independently from scans. */
  live_quotes: { max: 45, windowMs: 10 * 60_000 },
  /** Groq LLM narrative (paid tokens). */
  ai_analysis: { max: 10, windowMs: 60 * 60_000 },
  /** ML training action (fetches long history through exchange APIs). */
  train_model: { max: 5, windowMs: 60 * 60_000 },
} as const;

// Phase 12 audit (P12-4): the actionLog ledger is bounded per (user, kind) —
// no (user, kind) can ever need more rows than its own window cap, so older
// rows are pure garbage. The writer prunes them on insert (same pattern as
// the Phase 11 systemEvents retention) so the table stays O(cap) per user
// per kind forever, with no cron dependency.
const ACTION_LOG_HEADROOM = 10;

async function pruneActionLog(
  ctx: MutationCtx,
  userId: Id<"users">,
  kind: string,
  cap: number,
): Promise<void> {
  const rows = await ctx.db
    .query("actionLog")
    .withIndex("by_user_kind_time", (q) => q.eq("userId", userId).eq("kind", kind))
    .order("desc")
    .collect();
  for (const row of rows.slice(cap)) {
    await ctx.db.delete(row._id);
  }
}

export type RateLimitKind = keyof typeof RATE_LIMITS;

export const countRecent = internalQuery({
  args: { userId: v.id("users"), kind: v.string(), since: v.number() },
  handler: async (ctx, { userId, kind, since }) => {
    const rows = await ctx.db
      .query("actionLog")
      .withIndex("by_user_kind_time", (q) =>
        q.eq("userId", userId).eq("kind", kind).gte("createdAt", since),
      )
      .collect();
    return rows.length;
  },
});

export const log = internalMutation({
  args: { userId: v.id("users"), kind: v.string() },
  handler: async (ctx, { userId, kind }) => {
    await ctx.db.insert("actionLog", { userId, kind, createdAt: Date.now() });
    // Bounded ledger: prune older rows beyond the window cap + headroom.
    const cfg = RATE_LIMITS[kind as RateLimitKind];
    if (cfg) {
      await pruneActionLog(ctx, userId, kind, cfg.max + ACTION_LOG_HEADROOM);
    }
  },
});

/** Check + reserve a rate-limit slot for `kind`. Throws when exhausted. */
export async function enforceRateLimit(
  ctx: ActionCtx,
  userId: Id<"users">,
  kind: RateLimitKind,
): Promise<void> {
  const { max, windowMs } = RATE_LIMITS[kind];
  const since = Date.now() - windowMs;
  const used = await ctx.runQuery(internal.limits.countRecent, { userId, kind, since });
  if (used >= max) {
    const mins = Math.round(windowMs / 60_000);
    throw new Error(
      `Rate limit reached: ${max} ${kind.replace("_", " ")} actions per ${mins} min. Try again later.`,
    );
  }
  await ctx.runMutation(internal.limits.log, { userId, kind });
}
