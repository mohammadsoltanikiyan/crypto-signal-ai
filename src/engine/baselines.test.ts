// Phase 5 unit tests — baseline strategies.
// The cross-detection logic and index alignment are hand-verified; ema()/rsi()
// themselves are covered by indicators.test.ts.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import { buyAndHoldSignals, emaCrossSignals, randomSignals, rsiSignals } from "./baselines";
import { rsi, type Candle } from "./indicators";
import { runBacktest, type BacktestConfig } from "./backtest";

function flat(c: number, i: number): Candle {
  return { time: 1_700_000_000_000 + i * 3_600_000, open: c, high: c, low: c, close: c, volume: 1000 };
}

/** 12 bars flat at 100 → 12 bars +2/bar → 12 bars −2/bar (no wicks). */
function trendSeries(): Candle[] {
  const closes = [
    ...Array.from({ length: 12 }, () => 100),
    ...Array.from({ length: 12 }, (_, k) => 100 + 2 * (k + 1)),
    ...Array.from({ length: 12 }, (_, k) => 122 - 2 * (k + 1)),
  ];
  return closes.map((c, i) => flat(c, i));
}

describe("buyAndHoldSignals", () => {
  test("one LONG at bar 0; nothing for insufficient data", () => {
    expect(buyAndHoldSignals([flat(100, 0), flat(101, 1)])).toEqual([{ index: 0, side: "LONG" }]);
    expect(buyAndHoldSignals([flat(100, 0)])).toEqual([]);
    expect(buyAndHoldSignals([])).toEqual([]);
  });
});

describe("emaCrossSignals", () => {
  test("alignment: no signals before the slow seed window", () => {
    const s = emaCrossSignals(trendSeries(), 3, 5);
    expect(s.every((x) => x.index >= 5)).toBe(true);
  });

  test("flat→rise→fall produces exactly one LONG then one SHORT (hand-checked)", () => {
    // Flat: both EMAs = 100 (no strict cross). First rise bar (i=12):
    // EMA3 = 101 > EMA5 ≈ 100.67 with f1 = s1 = 100 → LONG at exactly 12.
    // The death cross lands inside the decline window (index ≥ 24).
    const s = emaCrossSignals(trendSeries(), 3, 5);
    expect(s.length).toBe(2);
    expect(s[0]).toEqual({ index: 12, side: "LONG" });
    expect(s[1]?.side).toBe("SHORT");
    expect(s[1]!.index).toBeGreaterThanOrEqual(24);
  });

  test("insufficient data → no signals", () => {
    expect(emaCrossSignals(trendSeries().slice(0, 5), 3, 5)).toEqual([]);
  });
});

describe("rsiSignals", () => {
  test("oversold recovery → LONG; overbought reversal → SHORT (engine math tie-in)", () => {
    const closes = [
      ...Array.from({ length: 16 }, (_, i) => 100 - i), // 16 declines → RSI 0
      85, 86, // two strong up bars → cross up through 30
      ...Array.from({ length: 16 }, (_, k) => 86 + k + 1), // climb → RSI → ~100
      101, // reversal bar → cross down through 70
    ];
    const candles = closes.map((c, i) => flat(c, i));
    const s = rsiSignals(candles, 14, 30, 70);
    const long = s.find((x) => x.side === "LONG");
    const short = s.find((x) => x.side === "SHORT");
    expect(long).toBeDefined();
    expect(short).toBeDefined();
    expect(long!.index).toBeGreaterThanOrEqual(14); // needs period+1 history

    // Tie-in: verify the cross condition using the engine's own rsi().
    const li = long!.index;
    expect(rsi(closes.slice(0, li), 14)).toBeLessThan(30);
    expect(rsi(closes.slice(0, li + 1), 14)).toBeGreaterThanOrEqual(30);
    const si = short!.index;
    expect(rsi(closes.slice(0, si), 14)).toBeGreaterThan(70);
    expect(rsi(closes.slice(0, si + 1), 14)).toBeLessThanOrEqual(70);
  });

  test("insufficient data → no signals", () => {
    expect(rsiSignals(trendSeries().slice(0, 15), 14, 30, 70)).toEqual([]);
  });
});

describe("randomSignals", () => {
  const candles = trendSeries();
  const c200 = Array.from({ length: 200 }, (_, i) => flat(100 + Math.sin(i) * 5, i));

  test("same seed → identical signals (determinism)", () => {
    expect(randomSignals(c200, 42, 0.05)).toEqual(randomSignals(c200, 42, 0.05));
  });

  test("different seed → different signals", () => {
    expect(randomSignals(c200, 42, 0.05)).not.toEqual(randomSignals(c200, 43, 0.05));
  });

  test("signal shape and bounds; entryProb 0 → none", () => {
    const s = randomSignals(c200, 42, 0.05);
    expect(s.length).toBeGreaterThan(0);
    expect(s.length).toBeLessThan(60);
    for (const x of s) {
      expect(x.side === "LONG" || x.side === "SHORT").toBe(true);
      expect(x.index).toBeLessThanOrEqual(c200.length - 2); // must leave a fill bar
    }
    expect(randomSignals(candles, 42, 0)).toEqual([]);
  });
});

describe("integration: baselines run through the same backtester as the engine", () => {
  const CFG: BacktestConfig = {
    initialCapital: 10_000,
    positionFraction: 1,
    leverage: 1,
    barMs: 3_600_000,
    tpPct: 0.02,
    slPct: 0.02,
    maxHoldingBars: 12,
    feesPct: 0.001,
    slippagePct: 0,
  };

  test("EMA cross trades: fills at next open, outcomes valid, cash conserved", () => {
    const candles = trendSeries();
    const signals = emaCrossSignals(candles, 3, 5);
    const r = runBacktest(candles, signals, CFG);
    expect(r.trades.length).toBe(2);
    // Trade 1: LONG at 12 → fills bar13 open = close(12) = 102.
    expect(r.trades[0]?.side).toBe("LONG");
    expect(r.trades[0]?.entryPrice).toBeCloseTo(candles[13]!.open, 12);
    // Trade 2: SHORT at 26 → fills bar27 open = close(26) = 116.
    expect(r.trades[1]?.side).toBe("SHORT");
    expect(r.trades[1]?.entryPrice).toBeCloseTo(candles[27]!.open, 12);
    for (const t of r.trades) {
      expect(["TP", "SL", "TIME"]).toContain(t.outcome);
      expect(t.exitIndex).toBeGreaterThanOrEqual(t.entryIndex);
    }
    expect(r.finalEquity).toBeCloseTo(10_000 + r.trades.reduce((a, t) => a + t.pnlQuote, 0), 8);
  });
});
