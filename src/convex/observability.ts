// Observability Convex layer (Phase 11, T9) — a per-user system-event ledger
// for cost-bearing actions. Pure summarization math lives in
// src/engine/observability.ts; this module is the write path (with retention)
// and the read path (summary + recent events for the SYSTEM tab).
//
// Design:
//   • recordEventInternal — internalMutation, called via ctx.runMutation from
//     the cost-bearing actions. Event recording must NEVER break the action it
//     observes: the writers here throw nothing on bad optional input (they
//     sanitize), and actions call them after their own try/catch so a ledger
//     failure cannot mask the real result.
//   • Retention is enforced by the WRITER (prune oldest rows after insert) so
//     the ledger is bounded even if the SYSTEM tab is never opened.
//   • Reads are user-scoped via getAuthUserId — a user only ever sees their
//     own events.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, query, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  OBS_VERSION,
  RETENTION_MAX_EVENTS,
  MAX_DETAIL_CHARS,
  pruneCount,
  summarizeEvents,
  truncateDetail,
  type EventRec,
} from "../engine/observability";

/** Write one event and enforce retention. Internal: actions call via ctx.runMutation. */
export const recordEventInternal = internalMutation({
  args: {
    userId: v.id("users"),
    kind: v.string(),
    ok: v.boolean(),
    durationMs: v.optional(v.number()),
    scope: v.optional(v.string()),
    detail: v.optional(v.string()),
    createdAt: v.optional(v.number()), // injectable for tests; defaults to now
  },
  handler: async (ctx, { userId, kind, ok, durationMs, scope, detail, createdAt }) => {
    await ctx.db.insert("systemEvents", {
      userId,
      kind,
      ok,
      durationMs: typeof durationMs === "number" && Number.isFinite(durationMs) ? durationMs : undefined,
      scope: scope ? truncateDetail(scope, 80) : undefined,
      detail: truncateDetail(detail, MAX_DETAIL_CHARS),
      createdAt: createdAt ?? Date.now(),
    });

    // Retention: delete the OLDEST rows beyond the cap. The by_user_time index
    // gives oldest-first order, so prune is a bounded range read + deletes.
    const all = await ctx.db
      .query("systemEvents")
      .withIndex("by_user_time", (q) => q.eq("userId", userId))
      .collect();
    const excess = pruneCount(all.length, RETENTION_MAX_EVENTS);
    for (let i = 0; i < excess; i++) {
      const row = all[i];
      if (row) await ctx.db.delete(row._id);
    }
  },
});

/**
 * Run `fn`, measure its duration, and record the outcome as a system event.
 *
 * Contract: instrumentation is fail-safe. If RECORDING throws (including the
 * outcome callback), the ORIGINAL result/error is returned/rethrown untouched
 * — the ledger can never break the action it observes. Errors from `fn` are
 * recorded as ok:false with the message as detail, then rethrown so caller
 * behavior is unchanged.
 *
 * `outcomeFn` lets actions that report failure in their RETURN VALUE (instead
 * of throwing) still record honestly: scanAll collects per-pair errors and
 * marks the run failed when any pair failed.
 */
export async function withEventRecording<T>(
  ctx: ActionCtx,
  userId: Id<"users">,
  kind: string,
  scope: string | undefined,
  fn: () => Promise<T>,
  outcomeFn?: (value: T) => { ok: boolean; detail?: string } | undefined,
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await fn();
    try {
      const override = outcomeFn ? outcomeFn(result) : undefined;
      await ctx.runMutation(internal.observability.recordEventInternal, {
        userId,
        kind,
        ok: override ? override.ok : true,
        durationMs: Date.now() - startedAt,
        scope,
        ...(override?.detail ? { detail: override.detail } : {}),
      });
    } catch {
      // ledger write failed — the action result stands
    }
    return result;
  } catch (e) {
    try {
      await ctx.runMutation(internal.observability.recordEventInternal, {
        userId,
        kind,
        ok: false,
        durationMs: Date.now() - startedAt,
        scope,
        detail: e instanceof Error ? e.message : String(e),
      });
    } catch {
      // ledger write failed — the original error still propagates
    }
    throw e;
  }
}

/** Recent events (newest first) for the SYSTEM tab. */
export const listRecentEvents = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return { version: OBS_VERSION, events: [] as EventRecView[] };
    const cap = Math.max(1, Math.min(100, limit ?? 40));
    const rows = await ctx.db
      .query("systemEvents")
      .withIndex("by_user_time", (q) => q.eq("userId", userId))
      .order("desc")
      .take(cap);
    return {
      version: OBS_VERSION,
      events: rows.map((r) => ({
        _id: r._id,
        kind: r.kind,
        ok: r.ok,
        durationMs: r.durationMs,
        scope: r.scope,
        detail: r.detail,
        createdAt: r.createdAt,
      })),
    };
  },
});

export interface EventRecView {
  _id: string;
  kind: string;
  ok: boolean;
  durationMs?: number;
  scope?: string;
  detail?: string;
  createdAt: number;
}

/** Per-kind summary over the 24 h window (pure engine math, server-side). */
export const getEventSummary = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return { version: OBS_VERSION, summary: [], windowMs: 0, sampled: 0 };
    const rows = await ctx.db
      .query("systemEvents")
      .withIndex("by_user_time", (q) => q.eq("userId", userId))
      .collect();
    const events: EventRec[] = rows.map((r) => ({
      kind: r.kind,
      ok: r.ok,
      durationMs: r.durationMs,
      scope: r.scope,
      detail: r.detail,
      createdAt: r.createdAt,
    }));
    return {
      version: OBS_VERSION,
      summary: summarizeEvents(events, Date.now()),
      windowMs: 24 * 3_600_000,
      sampled: events.length,
    };
  },
});

/** Compact scope line for ledger rows, e.g. "binance BTC/USDT 1h SPOT". */
export function scopeKey(
  exchange: string,
  symbol: string,
  timeframe: string,
  marketType?: "SPOT" | "FUTURES",
): string {
  return `${exchange} ${symbol} ${timeframe} ${marketType ?? "SPOT"}`;
}
