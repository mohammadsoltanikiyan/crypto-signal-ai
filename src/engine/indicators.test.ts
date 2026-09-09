/// <reference types="bun-types" />
// Unit tests for the pure indicator library (bun test runner).
// Every expectation below is derived from hand-computed values, not snapshots
// of the implementation, so a regression in the math actually fails here.
import { describe, expect, test } from "bun:test";
import {
  atr,
  donchian,
  ema,
  macd,
  marketStructure,
  obv,
  realizedVolPct,
  roc,
  rsi,
  sma,
  swingPoints,
  volumeRatio,
  vwap,
  type Candle,
} from "./indicators";

function candles(highs: number[], lows: number[], n = highs.length): Candle[] {
  return Array.from({ length: n }, (_, i) => ({
    time: i,
    open: (highs[i] + lows[i]) / 2,
    high: highs[i],
    low: lows[i],
    close: (highs[i] + lows[i]) / 2,
    volume: 1,
  }));
}

describe("ema", () => {
  test("constant series stays constant", () => {
    const out = ema([5, 5, 5, 5, 5], 3);
    expect(out.length).toBe(3);
    for (const v of out) expect(v).toBe(5);
  });
  test("insufficient data returns empty", () => {
    expect(ema([1, 2], 3)).toEqual([]);
  });
  test("rises toward an upward series", () => {
    const out = ema([1, 1, 1, 1, 10, 10, 10, 10], 2);
    expect(out[out.length - 1]).toBeGreaterThan(out[0]);
  });
});

describe("sma", () => {
  test("known mean", () => {
    expect(sma([1, 2, 3, 4], 2)).toBe(3.5);
  });
  test("insufficient data returns null", () => {
    expect(sma([1], 2)).toBeNull();
  });
});

describe("rsi", () => {
  test("all-up series → 100", () => {
    expect(rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 14)).toBe(100);
  });
  test("all-down series → 0", () => {
    expect(rsi([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], 14)).toBe(0);
  });
  test("flat series → neutral 50 (regression: was incorrectly 100)", () => {
    expect(rsi(Array(20).fill(100), 14)).toBe(50);
  });
  test("insufficient data → 50", () => {
    expect(rsi([1, 2], 14)).toBe(50);
  });
  test("alternating series stays near 50", () => {
    const alt = Array.from({ length: 40 }, (_, i) => 100 + (i % 2 ? 1 : -1));
    const r = rsi(alt, 14);
    expect(r).toBeGreaterThan(40);
    expect(r).toBeLessThan(60);
  });
});

describe("macd", () => {
  test("flat series → zero histogram", () => {
    const m = macd(Array(40).fill(100));
    expect(m.macd).toBe(0);
    expect(m.histogram).toBe(0);
  });
  test("sustained uptrend → positive macd", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i);
    const m = macd(closes);
    expect(m.macd).toBeGreaterThan(0);
  });
  test("insufficient data → zeros", () => {
    const m = macd(Array(20).fill(100));
    expect(m.macd).toBe(0);
    expect(m.signal).toBe(0);
    expect(m.histogram).toBe(0);
  });
});

describe("roc", () => {
  test("known percent change", () => {
    expect(roc([100, 101, 102, 103, 104, 110], 5)).toBeCloseTo(10, 6);
  });
  test("insufficient data → 0", () => {
    expect(roc([1, 2], 5)).toBe(0);
  });
});

describe("atr", () => {
  test("constant true range → that range", () => {
    const highs = Array(20).fill(10);
    const lows = Array(20).fill(8);
    const closes = Array(20).fill(9);
    expect(atr(highs, lows, closes, 14)).toBeCloseTo(2, 10);
  });
  test("insufficient data → 0", () => {
    expect(atr([1, 2, 3], [0.5, 1, 2], [0.8, 1.5, 2.5], 14)).toBe(0);
  });
});

describe("realizedVolPct", () => {
  test("constant prices → 0", () => {
    expect(realizedVolPct(Array(40).fill(100), 30)).toBe(0);
  });
  test("jumpy prices → positive", () => {
    const closes = Array.from({ length: 40 }, (_, i) => 100 + (i % 2 === 0 ? 10 : -10) * (i + 1) * 0.1);
    expect(realizedVolPct(closes, 30)).toBeGreaterThan(0);
  });
  test("insufficient data → 0", () => {
    expect(realizedVolPct([100, 101], 30)).toBe(0);
  });
});

describe("obv", () => {
  test("uptrend accumulates volume", () => {
    const closes = [1, 2, 3, 4, 5];
    const vols = [1, 1, 1, 1, 1];
    const out = obv(closes, vols);
    expect(out[out.length - 1]).toBe(4);
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1]);
  });
  test("flat series stays flat", () => {
    const out = obv([5, 5, 5, 5], [10, 10, 10, 10]);
    for (const v of out) expect(v).toBe(0);
  });
});

describe("volumeRatio", () => {
  test("spike vs prior average", () => {
    const vols = [...Array(30).fill(10), 100];
    expect(volumeRatio(vols, 30)).toBeCloseTo(10, 10);
  });
  test("last bar excluded from its own baseline", () => {
    // If the last bar were included in the window, avg would be ~13.2 and the
    // ratio would not be exactly 10.
    const vols = [...Array(30).fill(10), 100];
    expect(volumeRatio(vols, 30)).not.toBeCloseTo(100 / (13 + 2 / 3), 3);
  });
  test("uniform volume → 1", () => {
    expect(volumeRatio(Array(10).fill(7), 5)).toBe(1);
  });
  test("single value → 1", () => {
    expect(volumeRatio([5], 30)).toBe(1);
  });
});

describe("vwap", () => {
  test("volume-weighted known value", () => {
    const cs: Candle[] = [
      { time: 0, open: 10, high: 10, low: 10, close: 10, volume: 1 },
      { time: 1, open: 20, high: 20, low: 20, close: 20, volume: 3 },
    ];
    // typical prices 10 and 20 → (10*1 + 20*3) / 4 = 17.5
    expect(vwap(cs, 10)).toBe(17.5);
  });
  test("zero volume → null", () => {
    const cs: Candle[] = [{ time: 0, open: 10, high: 10, low: 10, close: 10, volume: 0 }];
    expect(vwap(cs, 10)).toBeNull();
  });
});

describe("swingPoints (no-look-ahead)", () => {
  test("detects confirmed swing highs", () => {
    const cs = candles([3, 6, 3, 6, 3, 6], [1, 1, 1, 1, 1, 1]);
    const swings = swingPoints(cs, 1, 1);
    expect(swings.map((s) => s.index)).toEqual([1, 3]);
    expect(swings.every((s) => s.kind === "high")).toBe(true);
  });
  test("never reports a swing on the most recent bars (unconfirmed)", () => {
    // The last bar's high is the highest in the series but its right window
    // is not closed — reporting it would be look-ahead bias.
    const cs = candles([3, 6, 3, 6, 3, 9], [1, 1, 1, 1, 1, 1]);
    const swings = swingPoints(cs, 1, 1);
    expect(swings.length).toBeGreaterThan(0);
    expect(Math.max(...swings.map((s) => s.index))).toBeLessThan(cs.length - 1);
  });
});

describe("marketStructure", () => {
  test("higher highs + higher lows → UP", () => {
    const cs = candles(
      [2, 6, 3, 8, 4, 10, 5, 12],
      [1, 5, 2, 7, 3, 9, 4, 11],
    );
    expect(marketStructure(cs, 1, 1)).toBe("UP");
  });
  test("lower highs + lower lows → DOWN", () => {
    const cs = candles(
      [5, 10, 4, 8, 3, 6, 2],
      [4, 9, 3, 7, 2, 5, 1],
    );
    expect(marketStructure(cs, 1, 1)).toBe("DOWN");
  });
  test("mixed swings → RANGE", () => {
    const cs = candles([5, 6, 4.5, 7, 4, 5], [4, 5.5, 3.5, 6.5, 3, 4.5]);
    expect(marketStructure(cs, 1, 1)).toBe("RANGE");
  });
  test("too few swings → UNKNOWN", () => {
    expect(marketStructure(candles([1, 3, 2, 4], [0.5, 2, 1, 3]), 1, 1)).toBe("UNKNOWN");
  });
});

describe("donchian", () => {
  test("window extremes", () => {
    const cs = candles([5, 6, 7], [3, 2, 4]);
    expect(donchian(cs, 2)).toEqual({ high: 7, low: 2 });
  });
  test("empty → null", () => {
    expect(donchian([], 20)).toBeNull();
  });
});
