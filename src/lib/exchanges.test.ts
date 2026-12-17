// Pre-Phase-20 R (mandate §26) — failure injection & edge-case regression tests.
// Covers: malformed exchange responses, closed-candle policy, duplicate /
// missing / stale / forming candles, NaN/Infinity, zero volume, extreme
// volatility, funding sign conventions, and exact net accounting.
//
// Hand-computed expectations; no implementation snapshots.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  parseKlinesGeneric,
  nextHistoricalKlineCursor,
  historicalKlineStartTime,
  fetchBinanceSpotKlinesPaged,
  normalizeClosedCandles,
  isUsableTicker,
  LIVE_TICKER_CACHE_TTL_MS,
  type KlineLayout,
} from "./exchanges";
import { checkCandleQuality, TF_MS } from "../engine/dataQuality";
import type { Candle } from "../engine/indicators";
import { netReturnPctOf } from "../engine/labeling";

const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;

function bar(time: number, open = 100, close = 101): Candle {
  return {
    time,
    open,
    high: Math.max(open, close) + 0.5,
    low: Math.min(open, close) - 0.5,
    close,
    volume: 1000,
  };
}

/** n closed 1h bars ending 2h before NOW. */
function closedSeries(n: number): Candle[] {
  const out: Candle[] = [];
  const t0 = NOW - 2 * HOUR - (n - 1) * HOUR;
  for (let i = 0; i < n; i++) out.push(bar(t0 + i * HOUR));
  return out;
}

describe("R: malformed exchange responses (parser never throws)", () => {
  test("binance: non-array body → []", () => {
    expect(parseKlinesGeneric({ error: "nope" }, "binance" as KlineLayout)).toEqual([]);
  });
  test("binance: rows of wrong shape → [] (all rows dropped)", () => {
    expect(parseKlinesGeneric([[1, 2, 3], "garbage", null], "binance" as KlineLayout)).toEqual([]);
  });
  test("binance: partially corrupt rows keep only the finite ones", () => {
    const raw = [
      [NOW - HOUR, "100", "101", "99", "100.5", "10", 0, 0, 0, "5"],
      [NOW, "x", "y", "z", "w", "0"], // non-numeric OHLC → dropped
    ];
    const out = parseKlinesGeneric(raw, "binance" as KlineLayout);
    expect(out).toHaveLength(1);
    expect(out[0]!.close).toBeCloseTo(100.5, 10);
    expect(out[0]!.takerBuyVolume).toBe(5);
  });
  test("bybit: missing result.list → []", () => {
    expect(parseKlinesGeneric({}, "bybit" as KlineLayout)).toEqual([]);
    expect(parseKlinesGeneric({ result: {} }, "bybit" as KlineLayout)).toEqual([]);
  });
  test("bybit: newest-first list is normalized to oldest-first", () => {
    const raw = {
      result: {
        list: [
          [String(NOW - HOUR), "100", "101", "99", "100.5", "10"],
          [String(NOW - 2 * HOUR), "99", "100", "98", "99.5", "11"],
        ],
      },
    };
    const out = parseKlinesGeneric(raw, "bybit" as KlineLayout);
    expect(out.map((c) => c.time)).toEqual([NOW - 2 * HOUR, NOW - HOUR]);
  });
  test("kucoin: missing data → []", () => {
    expect(parseKlinesGeneric({}, "kucoin" as KlineLayout)).toEqual([]);
  });
  test("okx: missing data → []", () => {
    expect(parseKlinesGeneric({ retCode: "0" }, "okx" as KlineLayout)).toEqual([]);
  });
  test("null body → [] for every layout", () => {
    for (const layout of ["binance", "bybit", "kucoin", "okx"] as const) {
      expect(parseKlinesGeneric(null, layout)).toEqual([]);
    }
  });
});

describe("R: closed-candle policy (normalizeClosedCandles)", () => {
  test("historical cursor advances exactly one bar and rejects invalid input", () => {
    expect(nextHistoricalKlineCursor(NOW - HOUR, HOUR)).toBe(NOW);
    expect(() => nextHistoricalKlineCursor(0, HOUR)).toThrow("INVALID_HISTORICAL_KLINE_CURSOR");
    expect(() => nextHistoricalKlineCursor(NOW, 0)).toThrow("INVALID_HISTORICAL_KLINE_CURSOR");
    expect(historicalKlineStartTime(Math.floor(NOW / HOUR) * HOUR - 1, HOUR, 3)).toBe(Math.floor(NOW / HOUR) * HOUR - 3 * HOUR);
    const end = Math.floor(NOW / HOUR) * HOUR - 1;
    const requested = historicalKlineStartTime(end, 15 * 60_000, 200_000);
    const overfetched = historicalKlineStartTime(end, 15 * 60_000, 201_000);
    expect(requested - overfetched).toBe(1_000 * 15 * 60_000);
    expect(() => historicalKlineStartTime(NOW, HOUR, 0)).toThrow("INVALID_HISTORICAL_KLINE_RANGE");
  });

  test("dedupes by open time keeping the LAST row", () => {
    const a = bar(NOW - 3 * HOUR);
    const aSnapshot = { ...a, close: 999 }; // earlier fetch snapshot
    const b = bar(NOW - 2 * HOUR);
    const out = normalizeClosedCandles([aSnapshot, a, b], HOUR, NOW);
    expect(out).toHaveLength(2);
    expect(out[0]!.close).toBe(a.close); // the later row won
  });

  test("sorts oldest → newest regardless of input order", () => {
    const c1 = bar(NOW - 2 * HOUR);
    const c2 = bar(NOW - 3 * HOUR);
    const out = normalizeClosedCandles([c1, c2], HOUR, NOW);
    expect(out.map((c) => c.time)).toEqual([NOW - 3 * HOUR, NOW - 2 * HOUR]);
  });

  test("drops the still-forming bar; keeps bars closed exactly at now", () => {
    const closedAtNow = bar(NOW - HOUR); // open = now − 1h → closes exactly now
    const forming = bar(NOW - 10 * 60_000); // opened 10 min ago
    const older = bar(NOW - 2 * HOUR);
    const out = normalizeClosedCandles([older, forming, closedAtNow], HOUR, NOW);
    expect(out.map((c) => c.time)).toEqual([NOW - 2 * HOUR, NOW - HOUR]);
  });

  test("KuCoin seconds venue: interval/stamps are pre-normalized by the caller", () => {
    // The chokepoint multiplies the unit through; the pure function sees ms.
    const t = NOW - 2 * HOUR;
    const out = normalizeClosedCandles([{ time: t / 1000, v: 1 }], HOUR / 1000, NOW / 1000);
    expect(out).toHaveLength(1);
  });

  test("unknown interval (≤ 0) keeps everything (DQ flags the timeframe)", () => {
    const forming = bar(NOW - 1_000);
    const out = normalizeClosedCandles([forming], 0, NOW);
    expect(out).toHaveLength(1);
  });
});

describe("historical Binance paging with missing older intervals", () => {
  test("over-fetches older rows and returns the latest exact target count", async () => {
    const interval = 15 * 60_000;
    const asOf = Date.UTC(2024, 0, 2, 12, 0, 0);
    const endTime = Math.floor(asOf / interval) * interval - 1;
    const start = historicalKlineStartTime(endTime, interval, 1_200);
    // Simulate 59 unavailable historical intervals at the beginning of the
    // requested window, while all recent bars remain available.
    const availableTimes = Array.from({ length: 1_200 - 59 }, (_, i) => start + (i + 59) * interval);
    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests++;
      const url = new URL(String(input));
      const cursor = Number(url.searchParams.get("startTime"));
      const rows = availableTimes.filter(time => time >= cursor).slice(0, 1_000)
        .map(time => [time, "100", "101", "99", "100.5", "10", 0, 0, 0, "5"]);
      return new Response(JSON.stringify(rows), { status: 200 });
    }) as typeof fetch;
    try {
      const result = await fetchBinanceSpotKlinesPaged("BTC/USDT", "15m", 200, asOf);
      expect(result).toHaveLength(200);
      expect(result?.[0]?.time).toBe(start + 1_000 * interval);
      expect(result?.[result.length - 1]?.time).toBe(asOf - interval);
      expect(requests).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("R: candle edge cases through the DQ gate", () => {
  test("duplicate candles are an error", () => {
    const cs = closedSeries(60);
    cs[30] = { ...cs[29] };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "DUPLICATE_CANDLE" && i.severity === "error")).toBe(true);
    expect(r.ok).toBe(false);
  });

  test("out-of-order timestamps are an error", () => {
    const cs = closedSeries(60);
    const tmp = cs[10]!;
    cs[10] = cs[11]!;
    cs[11] = tmp;
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "TIMESTAMP_OUT_OF_ORDER")).toBe(true);
    expect(r.ok).toBe(false);
  });

  test("NaN/Infinity candles are an error", () => {
    const cs = closedSeries(60);
    cs[20] = { ...cs[20]!, close: NaN };
    cs[40] = { ...cs[40]!, high: Infinity };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "INVALID_CANDLE" && i.severity === "error")).toBe(true);
    expect(r.ok).toBe(false);
  });

  test("OHLC invariant violations are an error (high < low, close outside range)", () => {
    const cs = closedSeries(60);
    cs[25] = { time: cs[25]!.time, open: 100, high: 90, low: 110, close: 100, volume: 5 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "DEGENERATE_OHLC")).toBe(true);
    expect(r.ok).toBe(false);
  });

  test("zero-volume candles warn without blocking", () => {
    const cs = closedSeries(60);
    cs[5] = { ...cs[5]!, volume: 0 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "ZERO_VOLUME")).toBe(true);
    expect(r.ok).toBe(true);
  });

  test("extreme volatility on the closed tail warns (anomaly, not partiality)", () => {
    const cs = closedSeries(60);
    cs[59] = { time: cs[59]!.time, open: 100, high: 150, low: 90, close: 145, volume: 1000 };
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.issues.some((i) => i.code === "SUSPICIOUS_LAST_CANDLE")).toBe(true);
    expect(r.ok).toBe(true); // genuine volatility must not fabricate a block
  });

  test("stale closed series (last close > 2 bars ago) is an error", () => {
    const cs = closedSeries(60);
    // Fixture's last bar closes at NOW − 1h; at NOW + 5h that is 6 bars old.
    const r = checkCandleQuality(cs, "1h", "ms", NOW + 5 * HOUR);
    expect(r.staleBars).toBe(6);
    expect(r.ok).toBe(false);
  });

  test("missing middle candle produces a gap report", () => {
    const cs = closedSeries(60);
    cs.splice(30, 1); // one missing bar
    const r = checkCandleQuality(cs, "1h", "ms", NOW);
    expect(r.maxGap).toBe(1);
    expect(r.ok).toBe(true); // 1-bar gap degrades, does not block
  });

  test("below the feature-engine floor (51) is INSUFFICIENT_DATA", () => {
    const r = checkCandleQuality(closedSeries(45), "1h", "ms", NOW);
    const issue = r.issues.find((i) => i.code === "INSUFFICIENT_CANDLES");
    expect(issue).toBeDefined();
    expect(issue!.message).toContain("INSUFFICIENT_DATA");
    expect(r.ok).toBe(false);
  });

  test("all app timeframes resolve to positive intervals", () => {
    for (const tf of ["1m", "5m", "15m", "1h", "4h", "1d"]) {
      expect(TF_MS[tf]!).toBeGreaterThan(0);
    }
  });
});

describe("R: exact net accounting identity (mandate §17)", () => {
  test("net = gross − fees − funding (funding included, not ignored)", () => {
    expect(
      netReturnPctOf({ grossReturn: 0.05, feeReturn: 0.0008, fundingReturn: 0.0003 }),
    ).toBeCloseTo(0.05 - 0.0008 - 0.0003, 12);
  });

  test("funding income (short receiving a positive rate) raises net", () => {
    expect(
      netReturnPctOf({ grossReturn: 0.02, feeReturn: 0.0008, fundingReturn: -0.0003 }),
    ).toBeCloseTo(0.02 - 0.0008 + 0.0003, 12);
  });

  test("funding absent → net = gross − fees (no hidden zero-policy)", () => {
    expect(netReturnPctOf({ grossReturn: 0.01, feeReturn: 0.0008 })).toBeCloseTo(0.01 - 0.0008, 12);
  });
});


describe("Live ticker snapshot validation", () => {
  test("accepts finite positive prices and finite market metrics", () => {
    expect(isUsableTicker({ price: 65000, changePct24h: 1.25, quoteVolume24h: 2_000_000 })).toBe(true);
    expect(isUsableTicker({ price: 0.00001, changePct24h: -2, quoteVolume24h: 0 })).toBe(true);
  });

  test("rejects missing, non-positive, or non-finite prices", () => {
    expect(isUsableTicker(null)).toBe(false);
    expect(isUsableTicker({ price: 0, changePct24h: 0, quoteVolume24h: 1 })).toBe(false);
    expect(isUsableTicker({ price: -1, changePct24h: 0, quoteVolume24h: 1 })).toBe(false);
    expect(isUsableTicker({ price: NaN, changePct24h: 0, quoteVolume24h: 1 })).toBe(false);
    expect(isUsableTicker({ price: Infinity, changePct24h: 0, quoteVolume24h: 1 })).toBe(false);
  });

  test("rejects invalid change and volume fields", () => {
    expect(isUsableTicker({ price: 1, changePct24h: NaN, quoteVolume24h: 1 })).toBe(false);
    expect(isUsableTicker({ price: 1, changePct24h: 0, quoteVolume24h: Infinity })).toBe(false);
    expect(isUsableTicker({ price: 1, changePct24h: 0, quoteVolume24h: -1 })).toBe(false);
  });

  test("uses a five-second live quote cache, shorter than scan cache", () => {
    expect(LIVE_TICKER_CACHE_TTL_MS).toBe(5_000);
    expect(LIVE_TICKER_CACHE_TTL_MS).toBeLessThan(2 * 60_000);
  });
});
