// Hand-computed tests (Rule 2/3) for the Phase 11 observability engine.
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  nearestRankPercentile,
  pruneCount,
  signalPruneCount,
  summarizeEvents,
  truncateDetail,
  OBS_VERSION,
  OBS_WINDOW_MS,
  RETENTION_MAX_EVENTS,
  SIGNALS_PER_SCOPE_CAP,
  type EventRec,
} from "./observability";

const NOW = 1_000_000_000_000;

function ev(partial: Partial<EventRec> & { kind: string; ok: boolean }): EventRec {
  return { createdAt: NOW - 60_000, ...partial };
}

describe("nearestRankPercentile", () => {
  test("empty input → null (never fabricated)", () => {
    expect(nearestRankPercentile([], 0.95)).toBe(null);
  });
  test("single element → itself", () => {
    expect(nearestRankPercentile([7], 0.95)).toBe(7);
  });
  test("hand-computed: n=20, p=0.95 → ceil(19)=19 → element 19 (1-based)", () => {
    const xs = Array.from({ length: 20 }, (_, i) => i + 1); // 1..20 asc
    expect(nearestRankPercentile(xs, 0.95)).toBe(19);
  });
  test("hand-computed: n=3, p=0.95 → ceil(2.85)=3 → max", () => {
    expect(nearestRankPercentile([5, 1, 9], 0.95)).toBe(9);
  });
  test("clamped: n=1, p=1 → element 1", () => {
    expect(nearestRankPercentile([42], 1)).toBe(42);
  });
});

describe("summarizeEvents", () => {
  test("window exclusion: events older than the window are not counted", () => {
    const events: EventRec[] = [
      ev({ kind: "scan_all", ok: true, createdAt: NOW - OBS_WINDOW_MS - 1 }), // just outside
      ev({ kind: "scan_all", ok: true, createdAt: NOW - OBS_WINDOW_MS }), // exactly at boundary → inside
    ];
    const s = summarizeEvents(events, NOW);
    expect(s).toHaveLength(1);
    expect(s[0].count).toBe(1);
  });

  test("hand-computed counts, error rate, and last-event selection", () => {
    const events: EventRec[] = [
      ev({ kind: "scan_all", ok: true, durationMs: 1000, createdAt: NOW - 300_000 }),
      ev({ kind: "scan_all", ok: false, durationMs: 3000, detail: "boom", createdAt: NOW - 200_000 }),
      ev({ kind: "scan_all", ok: true, durationMs: 2000, createdAt: NOW - 100_000 }),
      ev({ kind: "ai_analysis", ok: true, durationMs: 10_000, createdAt: NOW - 50_000 }),
    ];
    const s = summarizeEvents(events, NOW);
    const scans = s.find((k) => k.kind === "scan_all")!;
    expect(scans.count).toBe(3);
    expect(scans.errorCount).toBe(1);
    expect(scans.errorRate).toBe(1 / 3);
    // durations 1000/2000/3000 → mean 2000; nearest-rank p95 (n=3) → 3000
    expect(scans.avgMs).toBe(2000);
    expect(scans.p95Ms).toBe(3000);
    expect(scans.lastAt).toBe(NOW - 100_000);
    expect(scans.lastOk).toBe(true);

    const ai = s.find((k) => k.kind === "ai_analysis")!;
    expect(ai.count).toBe(1);
    expect(ai.errorRate).toBe(0);
    expect(ai.p95Ms).toBe(10_000);
    // Ordering: higher volume first.
    expect(s[0].kind).toBe("scan_all");
  });

  test("failure-only summary and lastOk=false", () => {
    const events: EventRec[] = [
      ev({ kind: "train_model", ok: false, createdAt: NOW - 90_000 }),
      ev({ kind: "train_model", ok: false, createdAt: NOW - 30_000 }),
    ];
    const s = summarizeEvents(events, NOW);
    expect(s[0].errorRate).toBe(1);
    expect(s[0].lastOk).toBe(false);
    expect(s[0].avgMs).toBe(null); // no durations recorded → null, never 0
    expect(s[0].p95Ms).toBe(null);
  });

  test("non-finite durations are dropped before stats (no NaN poisoning)", () => {
    const events: EventRec[] = [
      ev({ kind: "paper_open", ok: true, durationMs: Number.NaN, createdAt: NOW - 10_000 }),
      ev({ kind: "paper_open", ok: true, durationMs: 400, createdAt: NOW - 5_000 }),
    ];
    const s = summarizeEvents(events, NOW);
    expect(s[0].avgMs).toBe(400);
    expect(s[0].p95Ms).toBe(400);
  });
});

describe("retention + truncation", () => {
  test("pruneCount: under cap → 0; over cap → exact oldest-count", () => {
    expect(pruneCount(0)).toBe(0);
    expect(pruneCount(RETENTION_MAX_EVENTS)).toBe(0);
    expect(pruneCount(RETENTION_MAX_EVENTS + 7)).toBe(7);
  });

  test("truncateDetail bounds length and preserves short strings", () => {
    expect(truncateDetail(undefined)).toBeUndefined();
    expect(truncateDetail("short")).toBe("short");
    const long = "x".repeat(400);
    const cut = truncateDetail(long)!;
    expect(cut.length).toBe(301); // 300 chars + ellipsis
    expect(cut.startsWith("xxx")).toBe(true);
  });

  test("version constant is recorded", () => {
    expect(OBS_VERSION).toBe("obs-1.0.0");
  });
});

describe("Master Phase 18 · bounded signal history", () => {
  test("signalPruneCount mirrors the retention contract at the signal cap", () => {
    expect(signalPruneCount(0)).toBe(0);
    expect(signalPruneCount(SIGNALS_PER_SCOPE_CAP)).toBe(0);
    expect(signalPruneCount(SIGNALS_PER_SCOPE_CAP + 1)).toBe(1);
    expect(signalPruneCount(SIGNALS_PER_SCOPE_CAP + 25)).toBe(25);
  });

  test("cap matches the UI's history window (40 per scope)", () => {
    // The terminal reads the newest 40 per scope (listSignalHistory cap);
    // the retention cap must never be tighter than what the UI consumes.
    expect(SIGNALS_PER_SCOPE_CAP).toBe(40);
  });
});
