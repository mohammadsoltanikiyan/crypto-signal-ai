// Observability engine (Phase 11, spec §45 discipline) — pure event
// summarization and retention math for the system-event ledger.
//
// Pure module: no Convex, no network, no clock reads except through the
// injected `nowMs` — deterministic and unit-testable, like every engine layer.
//
// Honesty rules (same as the metrics layer, ml/metrics.ts):
//   • Percentiles are null when no duration was recorded — never fabricated.
//   • Error rate is count-based, not invented from vibes.
//   • Events outside the summary window are excluded, not silently averaged in.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export const OBS_VERSION = "obs-1.0.0";

/** Summary window: only events newer than this are aggregated. */
export const OBS_WINDOW_MS = 24 * 3_600_000; // 24 h

/** Retention cap applied by the writer after every insert. */
export const RETENTION_MAX_EVENTS = 500;

/** Server truncates free-text detail before persisting (bound row size). */
export const MAX_DETAIL_CHARS = 300;

export interface EventRec {
  kind: string; // "scan_all" | "scan_one" | "ai_analysis" | "train_model" | "paper_open" | ...
  ok: boolean;
  durationMs?: number;
  scope?: string; // e.g. "binance BTC/USDT 1h SPOT"
  detail?: string; // short error/note (already truncated server-side)
  createdAt: number; // ms epoch
}

export interface KindSummary {
  kind: string;
  count: number;
  errorCount: number;
  /** errorCount / count — exact, 0 when count is 0 (vacuous truth, documented). */
  errorRate: number;
  /** Mean duration over events that recorded one; null when none did. */
  avgMs: number | null;
  /** Nearest-rank p95 over recorded durations; null when none did. */
  p95Ms: number | null;
  /** Timestamp of the newest event of this kind inside the window. */
  lastAt: number | null;
  lastOk: boolean | null;
}

/**
 * Nearest-rank percentile (1-based): sorted ascending, take element
 * ceil(p · n), clamped to n. Documented and unit-tested so the number in the
 * UI has one unambiguous definition.
 */
export function nearestRankPercentile(sortedAsc: number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(sortedAsc.length, Math.max(1, Math.ceil(p * sortedAsc.length)));
  return sortedAsc[idx - 1];
}

/** Group + summarize events inside the window (events assumed any order). */
export function summarizeEvents(events: EventRec[], nowMs: number, windowMs = OBS_WINDOW_MS): KindSummary[] {
  const since = nowMs - windowMs;
  const byKind = new Map<string, EventRec[]>();
  for (const e of events) {
    if (e.createdAt < since) continue; // outside the window — excluded, not averaged in
    const arr = byKind.get(e.kind);
    if (arr) arr.push(e);
    else byKind.set(e.kind, [e]);
  }
  const out: KindSummary[] = [];
  for (const [kind, evs] of byKind) {
    const count = evs.length;
    const errorCount = evs.filter((e) => !e.ok).length;
    const durations = evs
      .map((e) => e.durationMs)
      .filter((d): d is number => typeof d === "number" && Number.isFinite(d))
      .sort((a, b) => a - b);
    let last: EventRec | undefined;
    for (const e of evs) {
      if (last === undefined || e.createdAt > last.createdAt) last = e;
    }
    out.push({
      kind,
      count,
      errorCount,
      errorRate: count === 0 ? 0 : errorCount / count,
      avgMs: durations.length === 0 ? null : durations.reduce((a, b) => a + b, 0) / durations.length,
      p95Ms: nearestRankPercentile(durations, 0.95),
      lastAt: last?.createdAt ?? null,
      lastOk: last ? last.ok : null,
    });
  }
  // Stable, readable order: by volume desc, then kind name.
  return out.sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/**
 * Retention: after inserting, how many OLDEST rows must be deleted to keep
 * the user's ledger at `maxEvents` rows. 0 when under the cap.
 */
export function pruneCount(currentCount: number, maxEvents = RETENTION_MAX_EVENTS): number {
  return currentCount > maxEvents ? currentCount - maxEvents : 0;
}

/**
 * Master Phase 18: bounded signal history. Every scan inserts a signal row;
 * without a cap the per-scope table grows forever (thousands of stale rows
 * per pair) and every history-backed UI read pays for it. The terminal
 * charts use the most recent 40 per scope, so 40 is the honest cap: older
 * rows are pure garbage and the writer prunes them on insert (same
 * writer-enforced pattern as the systemEvents ledger and the actionLog).
 */
export const SIGNALS_PER_SCOPE_CAP = 40;

/**
 * Count of OLDEST rows to delete after a scan inserted one signal, keeping
 * the (user, symbol, exchange, timeframe, marketType) scope at the cap.
 */
export function signalPruneCount(currentCount: number, cap = SIGNALS_PER_SCOPE_CAP): number {
  return currentCount > cap ? currentCount - cap : 0;
}

/** Bound a free-text detail string (server applies this before persisting). */
export function truncateDetail(detail: string | undefined, max = MAX_DETAIL_CHARS): string | undefined {
  if (detail === undefined) return undefined;
  return detail.length > max ? `${detail.slice(0, max)}…` : detail;
}
