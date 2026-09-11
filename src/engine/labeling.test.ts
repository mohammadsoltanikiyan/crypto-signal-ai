// Phase 5 unit tests — triple-barrier labeling.
// Every expectation is hand-computed from the documented method in
// labeling.ts, not snapshotted from the implementation.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import { labelAt, labelSignals, type TripleBarrierConfig } from "./labeling";
import type { Candle } from "./indicators";

function bar(o: number, h: number, l: number, c: number, i: number): Candle {
  return { time: 1_700_000_000_000 + i * 3_600_000, open: o, high: h, low: l, close: c, volume: 1000 };
}

const BASE: TripleBarrierConfig = {
  tpPct: 0.01,
  slPct: 0.02,
  maxHoldingBars: 5,
  feesPct: 0.0004,
  slippagePct: 0,
};

describe("labelAt — LONG", () => {
  test("TP touched on entry bar: exit at barrier, net subtracts round-trip fees", () => {
    // entry fill = open(100); tp = 101, sl = 98. high 101.5 ≥ 101 → TP.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 99.5, 101, 1)];
    const l = labelAt(candles, 0, "LONG", BASE);
    expect(l).not.toBeNull();
    if (!l) return;
    expect(l.outcome).toBe("TP");
    expect(l.entryIndex).toBe(1);
    expect(l.entryPrice).toBe(100);
    expect(l.exitIndex).toBe(1);
    expect(l.exitPrice).toBe(101); // raw barrier, zero slippage
    expect(l.grossReturnPct).toBeCloseTo(0.01, 12);
    expect(l.netReturnPct).toBeCloseTo(0.01 - 2 * 0.0004, 12);
    expect(l.mfePct).toBeCloseTo(0.015, 12); // (101.5-100)/100
    expect(l.maePct).toBeCloseTo(0.005, 12); // (100-99.5)/100
    expect(l.barsHeld).toBe(1);
  });

  test("SL touched on entry bar: pessimistic loss", () => {
    // low 97 ≤ 98 → SL. high 100.4 < 101 so TP not touched.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 100.4, 97, 97.5, 1)];
    const l = labelAt(candles, 0, "LONG", BASE)!;
    expect(l.outcome).toBe("SL");
    expect(l.exitPrice).toBe(98);
    expect(l.grossReturnPct).toBeCloseTo(-0.02, 12);
    expect(l.netReturnPct).toBeCloseTo(-0.02 - 0.0008, 12);
    expect(l.maePct).toBeCloseTo(0.03, 12);
    expect(l.mfePct).toBeCloseTo(0.004, 12);
  });

  test("both barriers in one candle + pessimistic → SL wins", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 97, 99, 1)];
    const l = labelAt(candles, 0, "LONG", BASE)!;
    expect(l.outcome).toBe("SL");
    expect(l.grossReturnPct).toBeCloseTo(-0.02, 12);
  });

  test("both barriers in one candle + optimistic → TP wins", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 97, 99, 1)];
    const l = labelAt(candles, 0, "LONG", { ...BASE, intrabarAssumption: "optimistic" })!;
    expect(l.outcome).toBe("TP");
    expect(l.grossReturnPct).toBeCloseTo(0.01, 12);
  });

  test("vertical barrier: TIME exit at close of the last permitted bar", () => {
    // 3 bars with no touch (highs ≤ 100.9, lows ≥ 98.5); close of bar 3 = 100.2.
    const candles = [
      bar(100, 100.5, 99.5, 100, 0),
      bar(100, 100.5, 98.5, 100, 1),
      bar(100, 100.9, 99.6, 100.1, 2),
      bar(100.1, 100.9, 99.8, 100.2, 3),
    ];
    const l = labelAt(candles, 0, "LONG", { ...BASE, maxHoldingBars: 3 })!;
    expect(l.outcome).toBe("TIME");
    expect(l.exitIndex).toBe(3);
    expect(l.exitPrice).toBe(100.2);
    expect(l.grossReturnPct).toBeCloseTo(0.002, 12);
    expect(l.netReturnPct).toBeCloseTo(0.002 - 0.0008, 12);
    expect(l.barsHeld).toBe(3);
    expect(l.mfePct).toBeCloseTo(0.009, 12);
    expect(l.maePct).toBeCloseTo(0.015, 12);
  });

  test("MFE/MAE accumulate across bars until the barrier bar", () => {
    const candles = [
      bar(100, 100.5, 99.5, 100, 0),
      bar(100, 100.5, 99.8, 100.2, 1), // mfe 0.005, mae 0.002
      bar(100.2, 103, 100.1, 102, 2), // TP 101 touched; mfe 0.03
    ];
    const l = labelAt(candles, 0, "LONG", BASE)!;
    expect(l.outcome).toBe("TP");
    expect(l.barsHeld).toBe(2);
    expect(l.mfePct).toBeCloseTo(0.03, 12);
    expect(l.maePct).toBeCloseTo(0.002, 12);
  });

  test("slippage: entry pays up, TP exit is (1+tp)(1-slip)-1 exactly", () => {
    // fill = 100×1.001 = 100.1; tp = 101.101 (high 102 touches); exit fill = tp×0.999.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 102, 99.9, 101.5, 1)];
    const l = labelAt(candles, 0, "LONG", { ...BASE, slippagePct: 0.001 })!;
    expect(l.entryPrice).toBeCloseTo(100.1, 12);
    expect(l.outcome).toBe("TP");
    expect(l.exitPrice).toBeCloseTo(101.101 * 0.999, 12);
    expect(l.grossReturnPct).toBeCloseTo(1.01 * 0.999 - 1, 12); // 0.00899
  });
});

describe("labelAt — SHORT", () => {
  test("TP (downside) touched: symmetric hand-computed math", () => {
    // fill = 100; tp = 99, sl = 102. low 98.5 ≤ 99 → TP.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 100.4, 98.5, 99, 1)];
    const l = labelAt(candles, 0, "SHORT", BASE)!;
    expect(l.outcome).toBe("TP");
    expect(l.exitPrice).toBe(99);
    expect(l.grossReturnPct).toBeCloseTo(0.01, 12);
    expect(l.netReturnPct).toBeCloseTo(0.0092, 12);
    expect(l.mfePct).toBeCloseTo(0.015, 12);
    expect(l.maePct).toBeCloseTo(0.004, 12);
  });

  test("SL (upside) touched on a squeeze", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 102.5, 100.1, 102, 1)];
    const l = labelAt(candles, 0, "SHORT", BASE)!;
    expect(l.outcome).toBe("SL");
    expect(l.exitPrice).toBe(102);
    expect(l.grossReturnPct).toBeCloseTo(-0.02, 12);
  });

  test("pessimistic tie on a SHORT favors SL too", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 102.5, 98.5, 100, 1)];
    const l = labelAt(candles, 0, "SHORT", BASE)!;
    expect(l.outcome).toBe("SL");
  });
});

describe("labelAt — safety", () => {
  test("no next bar → null (no fabrication of an outcome)", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0)];
    expect(labelAt(candles, 0, "LONG", BASE)).toBeNull();
  });

  test("labels only when a fill exists; unfillable signals are skipped", () => {
    const candles = [
      bar(100, 100.5, 99.5, 100, 0),
      bar(100, 101.5, 99.5, 101, 1),
      bar(101, 101.4, 100.6, 101.1, 2),
    ];
    const labels = labelSignals(candles, [
      { index: 0, side: "LONG" },
      { index: 2, side: "LONG" }, // no bar 3 → skipped
    ], BASE);
    expect(labels.length).toBe(1);
    expect(labels[0]?.signalIndex).toBe(0);
  });
});
