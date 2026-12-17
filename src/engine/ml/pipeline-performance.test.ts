import { describe, expect, test } from "bun:test";
import { buildQuoteVolume24hSeries, quoteVolume24h } from "./pipeline";
import type { Candle } from "../indicators";

function candles(count: number): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    time: (i + 1) * 900_000,
    open: 100 + i / 1000,
    high: 101 + i / 1000,
    low: 99 + i / 1000,
    close: 100 + i / 1000,
    volume: 10 + (i % 17),
  }));
}

describe("historical quote-volume precomputation", () => {
  test("matches the existing trailing 24h calculation at every index", () => {
    const data = candles(2_000);
    const actual = buildQuoteVolume24hSeries(data, 15 * 60_000);
    for (let i = 0; i < data.length; i++) {
      expect(Math.abs(actual[i]! - quoteVolume24h(data, i, 15 * 60_000))).toBeLessThan(1e-8);
    }
  });

  test("handles a one-million-row series and correct tail window", () => {
    const data = candles(1_000_000);
    const actual = buildQuoteVolume24hSeries(data, 15 * 60_000);
    expect(actual.length).toBe(1_000_000);
    expect(Math.abs(actual[999_999]! - quoteVolume24h(data, 999_999, 15 * 60_000))).toBeLessThan(1e-6);
  });

  test("rejects an invalid bar interval", () => {
    expect(() => buildQuoteVolume24hSeries([], 0)).toThrow("INVALID_BAR_INTERVAL");
  });
});
