// Phase 3 unit tests — data-quality layer (spec §36).
// Expectations are hand-computed, not implementation snapshots.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import { checkCandleQuality, TF_MS } from "./dataQuality";
import type { Candle } from "./indicators";

const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;

/** Clean 1h series of `n` CLOSED candles ending 70 minutes before `nowMs`.
 *  (Pre-Phase-20 B: every fixture bar satisfies the formal closed-candle
 *  policy — now ≥ open + 1h — so tests target other integrity dimensions.) */
function cleanSeries(n: number, nowMs = NOW): Candle[] {
  const out: Candle[] = [];
  const t0 = nowMs - 70 * 60_000 - (n - 1) * HOUR;
  let price = 100;
  for (let i = 0; i < n; i++) {
    const drift = (i % 7) - 3; // small oscillation
    const open = price;
    const close = price + drift * 0.1;
    const high = Math.max(open, close) + 0.2;
    const low = Math.min(open, close) - 0.2;
    out.push({ time: t0 + i * HOUR, open, high, low, close, volume: 1000 + (i % 5) * 100 });
    price = close;
  }
  return out;
}

describe("checkCandleQuality — clean data", () => {
  test("clean 60-candle series passes with quality GOOD", () => {
    const r = checkCandleQuality(cleanSeries(60), "1h", "ms", NOW);
    expect(r.ok).toBe(true);
    expect(r.quality).toBe("GOOD");
    expect(r.issues).toHaveLength(0);
    expect(r.staleBars).toBe(0);
    expect(r.maxGap).toBe(0);
  });

  test("all app timeframes are in the TF table", () => {
    for (const tf of ["15m", "1h", "4h", "1d"]) {
      expect(TF_MS[tf]).toBeGreaterThan(0);
    }
  });
});

describe("checkCandleQuality — hard failures (engine must refuse)", () => {
  test("degenerate OHLC (high < low) is an error", () => {
    const cs = cleanSeries(60);
    cs[10] = { ...cs[10], high: 90, low: 110 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "DEGENERATE_OHLC" && i.severity === "error")).toBe(true);
  });

  test("close outside the high/low range is an error", () => {
    const cs = cleanSeries(60);
    cs[20] = { ...cs[20], close: cs[20].high + 5 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "DEGENERATE_OHLC")).toBe(true);
  });

  test("non-finite candle values are an error", () => {
    const cs = cleanSeries(60);
    cs[5] = { ...cs[5], close: NaN };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "INVALID_CANDLE")).toBe(true);
  });

  test("out-of-order timestamps are an error", () => {
    const cs = cleanSeries(60);
    const tmp = cs[30];
    cs[30] = { ...cs[30], time: cs[29].time - HOUR };
    cs[29] = tmp;
    // restore monotonic violation only at 30
    cs[29] = { ...cs[29], time: cs[30].time + HOUR };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "TIMESTAMP_OUT_OF_ORDER")).toBe(true);
  });

  test("duplicate timestamps are an error", () => {
    const cs = cleanSeries(60);
    cs[40] = { ...cs[40], time: cs[39].time };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "DUPLICATE_CANDLE")).toBe(true);
  });

  test("a 3-candle gap is an error with maxGap = 3", () => {
    const cs = cleanSeries(60);
    // drop indices 30,31,32 → adjacent spacing becomes 4h → 3 missing candles
    const gapped = [...cs.slice(0, 30), ...cs.slice(33)];
    const r = checkCandleQuality(gapped, "1h", "ms", NOW);
    expect(r.maxGap).toBe(3);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "MISSING_CANDLES" && i.severity === "error")).toBe(true);
  });

  test("a 1-candle gap is a warning (series still usable)", () => {
    const cs = cleanSeries(60);
    const gapped = [...cs.slice(0, 40), ...cs.slice(41)];
    const r = checkCandleQuality(gapped, "1h", "ms", NOW);
    expect(r.maxGap).toBe(1);
    expect(r.ok).toBe(true);
    expect(r.quality).toBe("DEGRADED");
  });

  test("stale data (newest candle > 2 bars old) is an error", () => {
    const cs = cleanSeries(60);
    const nowLater = NOW + 5 * HOUR; // newest candle now ~5.17 bars old
    const r = checkCandleQuality(cs, "1h", "ms", nowLater);
    expect(r.ok).toBe(false);
    expect(r.staleBars).toBe(5);
    expect(r.issues.some((i) => i.code === "STALE_CANDLES")).toBe(true);
  });

  test("insufficient candles is an error", () => {
    const r = checkCandleQuality(cleanSeries(30), "1h", "ms", NOW);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "INSUFFICIENT_CANDLES")).toBe(true);
  });
});

describe("checkCandleQuality — warnings (degraded but usable)", () => {
  test("zero-volume candles warn without blocking", () => {
    const cs = cleanSeries(60);
    for (let i = 0; i < 5; i++) cs[i] = { ...cs[i], volume: 0 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.ok).toBe(true);
    expect(r.quality).toBe("DEGRADED");
    expect(r.issues.some((i) => i.code === "ZERO_VOLUME" && i.severity === "warn")).toBe(true);
  });

  test("abnormal last-bar volume (>6σ) warns", () => {
    const cs = cleanSeries(60);
    cs[59] = { ...cs[59], volume: cs[59].volume * 100 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "ABNORMAL_VOLUME")).toBe(true);
    expect(r.ok).toBe(true);
  });

  test("partial final candle (>4x prior max range) warns", () => {
    const cs = cleanSeries(60);
    // cleanSeries bars have range ≈ 0.4–0.9 (drift ±0.3 + 0.2 wicks) → the
    // injected bar needs range > 4 × maxPriorRange (≈2.8); 5.0 clears it.
    cs[59] = { time: cs[59].time, open: 100, high: 105, low: 100, close: 104, volume: 1000 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    // Pre-Phase-20 B: renamed from PARTIAL_FINAL_CANDLE — candle range is NOT
    // proof of partiality; this is an anomaly detector on the CLOSED tail.
    expect(r.issues.some((i) => i.code === "SUSPICIOUS_LAST_CANDLE" && i.severity === "warn")).toBe(true);
    expect(r.ok).toBe(true);
  });

  test("forming final candle (now < open + interval) is classified not-closed", () => {
    const cs = cleanSeries(60);
    cs[59] = { ...cs[59], time: NOW - 10 * 60_000 }; // opened 10 min ago, 1h bar
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.lastCandleClosed).toBe(false);
    expect(r.lastCloseTimeMs).toBe(cs[59].time + HOUR);
    expect(r.issues.some((i) => i.code === "FORMING_FINAL_CANDLE" && i.severity === "info")).toBe(true);
    // A forming bar is NOT staleness — the bar simply has not finished.
    expect(r.staleBars).toBe(0);
    expect(r.ok).toBe(true);
  });

  test("just-closed final candle is classified closed and 0 bars stale", () => {
    const cs = cleanSeries(60);
    cs[59] = { ...cs[59], time: NOW - HOUR - 60_000 }; // closed 1 min ago
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.lastCandleClosed).toBe(true);
    expect(r.staleBars).toBe(0);
    expect(r.lastCloseTimeMs).toBe(cs[59].time + HOUR);
  });
});

describe("checkCandleQuality — timestamp units", () => {
  test("seconds-based series (KuCoin) staleness uses the right unit", () => {
    const cs = cleanSeries(60).map((c) => ({ ...c, time: Math.floor(c.time / 1000) }));
    const nowLater = NOW + 5 * HOUR;
    const r = checkCandleQuality(cs, "1h", "s", nowLater);
    expect(r.staleBars).toBe(5);
    expect(r.ok).toBe(false);
  });

  test("seconds-based clean series passes", () => {
    const cs = cleanSeries(60).map((c) => ({ ...c, time: Math.floor(c.time / 1000) }));
    const r = checkCandleQuality(cs, "1h", "s", NOW);
    expect(r.ok).toBe(true);
    expect(r.quality).toBe("GOOD");
  });

  test("unknown timeframe degrades to warn, not crash", () => {
    const r = checkCandleQuality(cleanSeries(60), "3m", "ms", NOW);
    expect(r.issues.some((i) => i.code === "UNKNOWN_TIMEFRAME")).toBe(true);
    expect(r.ok).toBe(true);
  });
});
