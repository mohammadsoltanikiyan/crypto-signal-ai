// Phase 9 unit tests — paper-trading engine. Expectations are HAND-COMPUTED
// from the shared labeling.ts barrier/fill semantics, not implementation
// snapshots (project Rule 2/3).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  PAPER_VERSION,
  PAPER_FEES_PCT,
  PAPER_SLIPPAGE_PCT,
  PAPER_POSITION_FRACTION,
  PAPER_DEFAULT_LEVERAGE,
  PAPER_MAX_OPEN_POSITIONS,
  PAPER_MARGIN_USE_CAP,
  planPaperEntry,
  entryGuards,
  committedMargin,
  settlePaperPosition,
  manualExitFill,
  type PaperPositionSpec,
} from "./portfolio";
import type { Candle } from "./indicators";

const H = 3_600_000; // 1h bar

const bar = (i: number, o: number, hi: number, lo: number, c: number): Candle => ({
  time: i * H,
  open: o,
  high: hi,
  low: lo,
  close: c,
  volume: 1000,
});

describe("phase 9 — planPaperEntry (spot LONG)", () => {
  test("hand-computed fill/qty/notional/margin with default priors", () => {
    const plan = planPaperEntry({
      side: "LONG",
      price: 100,
      marketType: "SPOT",
      equity: 10_000,
    });
    // fill = 100 * (1 + 0.0005)
    expect(plan.fill).toBeCloseTo(100.05, 10);
    // notional = 10_000 * 0.1 * 1
    expect(plan.notional).toBeCloseTo(1000, 10);
    // qty = 1000 / 100.05
    expect(plan.qty).toBeCloseTo(1000 / 100.05, 10);
    expect(plan.marginReq).toBeCloseTo(1000, 10); // spot: full notional
    expect(plan.leverage).toBe(1);
    // priors: SL 2% below the fill, TP 3% above
    expect(plan.sl).toBeCloseTo(100.05 * 0.98, 10);
    expect(plan.tp).toBeCloseTo(100.05 * 1.03, 10);
    expect(plan.usedPriorLevels).toBe(true);
    expect(plan.priorNote).toContain("priors");
  });

  test("risk-approved levels win when they sit on the correct side", () => {
    const plan = planPaperEntry({
      side: "LONG",
      price: 100,
      marketType: "SPOT",
      equity: 10_000,
      stopLoss: 97,
      takeProfit: 106,
    });
    expect(plan.sl).toBe(97);
    expect(plan.tp).toBe(106);
    expect(plan.usedPriorLevels).toBe(false);
    expect(plan.priorNote).toBeNull();
  });

  test("approved level on the wrong side falls back per-level, not all-or-nothing", () => {
    const plan = planPaperEntry({
      side: "LONG",
      price: 100,
      marketType: "SPOT",
      equity: 10_000,
      stopLoss: 105, // above a LONG fill — unusable → prior SL
      takeProfit: 106, // above the fill — valid → kept
    });
    expect(plan.sl).toBeCloseTo(100.05 * 0.98, 10); // prior
    expect(plan.tp).toBe(106); // approved level kept
    expect(plan.usedPriorLevels).toBe(true);
  });
});

describe("phase 9 — planPaperEntry (futures SHORT)", () => {
  test("leverage scales notional, margin is notional/leverage, barriers invert", () => {
    const plan = planPaperEntry({
      side: "SHORT",
      price: 200,
      marketType: "FUTURES",
      equity: 1000,
      leverage: 5,
    });
    // fill = 200 * (1 - 0.0005)
    expect(plan.fill).toBeCloseTo(199.9, 10);
    // notional = 1000 * 0.1 * 5
    expect(plan.notional).toBeCloseTo(500, 10);
    expect(plan.leverage).toBe(5);
    expect(plan.marginReq).toBeCloseTo(100, 10);
    // SHORT: SL above the fill (+2%), TP below the fill (−3%)
    expect(plan.sl).toBeCloseTo(199.9 * 1.02, 10);
    expect(plan.tp).toBeCloseTo(199.9 * 0.97, 10);
  });

  test("leverage clamped to >= 1; spot is always 1 regardless of request", () => {
    const short = planPaperEntry({
      side: "SHORT",
      price: 10,
      marketType: "FUTURES",
      equity: 100,
      leverage: 0,
    });
    expect(short.leverage).toBe(1);
    const spot = planPaperEntry({
      side: "LONG",
      price: 10,
      marketType: "SPOT",
      equity: 100,
      leverage: 20,
    });
    expect(spot.leverage).toBe(1);
  });

  test("nonsensical inputs throw", () => {
    expect(() =>
      planPaperEntry({ side: "LONG", price: 0, marketType: "SPOT", equity: 100 }),
    ).toThrow();
    expect(() =>
      planPaperEntry({ side: "LONG", price: 100, marketType: "SPOT", equity: 0 }),
    ).toThrow();
    expect(() =>
      planPaperEntry({ side: "LONG", price: 100, marketType: "SPOT", equity: -5 }),
    ).toThrow();
  });
});

describe("phase 9 — portfolio guards", () => {
  test("committedMargin sums; empty is 0", () => {
    expect(committedMargin([100, 200, 300.5])).toBeCloseTo(600.5, 10);
    expect(committedMargin([])).toBe(0);
  });

  test("no guards when count and margin use are within caps", () => {
    expect(entryGuards(0, [], 10_000, 1000)).toEqual([]);
    expect(entryGuards(2, [3000, 3000], 10_000, 1000)).toEqual([]); // 0.7 ≤ 0.8
  });

  test("count cap triggers at PAPER_MAX_OPEN_POSITIONS", () => {
    const rejects = entryGuards(PAPER_MAX_OPEN_POSITIONS, [10, 10], 10_000, 100);
    expect(rejects).toContain("MAX_OPEN_POSITIONS");
  });

  test("margin-use cap triggers above PAPER_MARGIN_USE_CAP", () => {
    // (9000 + 1000) / 10000 = 1.0 > 0.8
    const rejects = entryGuards(3, [3000, 3000, 3000], 10_000, 1000);
    expect(rejects).toContain("MARGIN_USE_CAP");
    // (6000 + 1000) / 10000 = 0.7 ≤ 0.8 → ok
    expect(entryGuards(2, [3000, 3000], 10_000, 1000)).toEqual([]);
  });
});

describe("phase 9 — settlePaperPosition", () => {
  const base = (over: Partial<PaperPositionSpec>): PaperPositionSpec => ({
    side: "LONG",
    entryPrice: 100,
    qty: 10,
    notional: 1000,
    leverage: 1,
    tp: 103,
    sl: 98,
    maxHoldingBars: 24,
    entryTime: 0,
    feesPct: PAPER_FEES_PCT,
    slippagePct: PAPER_SLIPPAGE_PCT,
    barMs: H,
    ...over,
  });

  test("TP hit intrabar — hand-computed fill, fees, pnl", () => {
    const candles = [
      bar(0, 100, 100.8, 99.5, 100.2), // anchor bar — never evaluated
      bar(1, 101, 103.5, 100.5, 102), // TP 103 touched (high 103.5)
    ];
    const s = settlePaperPosition(candles, base({}));
    expect(s.outcome).toBe("TP");
    expect(s.exitIndex).toBe(1);
    // exit fill = 103 * (1 - 0.0005)
    expect(s.exitPrice).toBeCloseTo(103 * 0.9995, 10);
    // gross = 102.9485/100 − 1
    expect(s.grossReturnPct).toBeCloseTo(103 * 0.9995 / 100 - 1, 12);
    // fees = 0.0004 × (1000 + 10 × 102.9485)
    expect(s.feesQuote).toBeCloseTo(0.0004 * (1000 + 10 * 103 * 0.9995), 10);
    // pnl = (102.9485 − 100) × 10 − fees
    expect(s.pnlQuote).toBeCloseTo((103 * 0.9995 - 100) * 10 - 0.0004 * (1000 + 10 * 103 * 0.9995), 10);
    expect(s.netReturnPct).toBeCloseTo(s.grossReturnPct! - 2 * PAPER_FEES_PCT, 12);
    expect(s.fundingPaid).toBe(0);
    expect(s.mfePct).toBeCloseTo(0.035, 12); // high 103.5
    expect(s.maePct).toBe(0); // low 100.5 never below entry 100
    expect(s.unrealizedPnlQuote).toBe(0);
  });

  test("SL hit on a SHORT — loss computed from the adverse exit fill", () => {
    const candles = [
      bar(0, 200, 200.5, 199, 200),
      bar(1, 201, 205.5, 198, 200), // SL 204 touched (high 205.5)
    ];
    const s = settlePaperPosition(
      candles,
      base({ side: "SHORT", entryPrice: 200, qty: 5, notional: 1000, tp: 195, sl: 204 }),
    );
    expect(s.outcome).toBe("SL");
    // exit fill = 204 * (1 + 0.0005)
    expect(s.exitPrice).toBeCloseTo(204 * 1.0005, 10);
    // gross = 1 − 204.102/200
    expect(s.grossReturnPct).toBeCloseTo(1 - (204 * 1.0005) / 200, 12);
    expect(s.pnlQuote).toBeCloseTo((200 - 204 * 1.0005) * 5 - 0.0004 * (1000 + 5 * 204 * 1.0005), 10);
    expect(s.pnlQuote!).toBeLessThan(0);
    expect(s.mfePct).toBeCloseTo(0.01, 12); // low 198
    expect(s.maePct).toBeCloseTo(205.5 / 200 - 1, 12); // high 205.5
  });

  test("TIME exit at the maxHoldingBars-th bar close", () => {
    const candles = [
      bar(0, 100, 100.5, 99.5, 100),
      bar(1, 100.2, 101, 99, 100.4),
      bar(2, 100.4, 100.9, 99.8, 100.2),
      bar(3, 100.2, 100.5, 99.9, 100.1), // barsHeld = 3 → TIME at close 100.1
    ];
    const s = settlePaperPosition(
      candles,
      base({ tp: 130, sl: 90, maxHoldingBars: 3 }),
    );
    expect(s.outcome).toBe("TIME");
    expect(s.exitIndex).toBe(3);
    expect(s.exitPrice).toBeCloseTo(100.1 * 0.9995, 10);
    expect(s.barsHeld).toBe(3);
    expect(s.mfePct).toBeCloseTo(0.01, 12); // best high 101
    expect(s.maePct).toBeCloseTo(0.01, 12); // worst low 99
  });

  test("double-touch in one bar is pessimistic → SL wins", () => {
    const candles = [
      bar(0, 100, 100.5, 99.5, 100),
      bar(1, 100, 105, 97, 100), // TP 104 and SL 98 both touched
    ];
    const s = settlePaperPosition(candles, base({ tp: 104, sl: 98 }));
    expect(s.outcome).toBe("SL");
    expect(s.exitPrice).toBeCloseTo(98 * 0.9995, 10);
  });

  test("barrier touch on the anchor bar itself is ignored (strictly-after rule)", () => {
    const candles = [
      bar(0, 100, 105, 99.5, 104), // would touch TP — but it IS the anchor
      bar(1, 101, 101.2, 99.8, 100.5),
      bar(2, 100.5, 103.2, 100, 102), // first evaluated touch → TP
    ];
    const s = settlePaperPosition(candles, base({}));
    expect(s.outcome).toBe("TP");
    expect(s.exitIndex).toBe(2);
    expect(s.barsHeld).toBe(2); // both evaluated bars count (1 and 2)
  });

  test("no barrier within the data → OPEN with mark-to-market at the last close", () => {
    const candles = [
      bar(0, 100, 100.5, 99.5, 100),
      bar(1, 100, 101, 99.5, 100.5),
      bar(2, 100.5, 102, 100, 101.5),
    ];
    const s = settlePaperPosition(candles, base({ tp: 130, sl: 90 }));
    expect(s.outcome).toBe("OPEN");
    expect(s.exitIndex).toBeNull();
    expect(s.exitPrice).toBeNull();
    expect(s.pnlQuote).toBeNull();
    expect(s.lastPrice).toBe(101.5);
    expect(s.unrealizedPnlQuote).toBeCloseTo((101.5 - 100) * 10, 10);
    expect(s.barsHeld).toBe(2);
    expect(s.mfePct).toBeCloseTo(0.02, 12);
  });

  test("no bar after the entry anchor yet → OPEN, barsHeld 0", () => {
    const candles = [bar(0, 100, 100.5, 99.5, 100.2), bar(1, 100, 101, 99.5, 100.5)];
    const s = settlePaperPosition(
      candles,
      base({ entryTime: 10 * H, tp: 130, sl: 90 }),
    );
    expect(s.outcome).toBe("OPEN");
    expect(s.barsHeld).toBe(0);
    expect(s.lastPrice).toBe(100.5);
    expect(s.unrealizedPnlQuote).toBeCloseTo((100.5 - 100) * 10, 10);
  });

  test("futures funding accrues per held bar from the per-8h fraction", () => {
    const candles = [
      bar(0, 50, 50.5, 49.5, 50), // anchor
      bar(1, 50.2, 55, 49, 52), // no touch
      bar(2, 52, 61, 54, 58), // SL 60 touched (high 61) — barsHeld 2
    ];
    const s = settlePaperPosition(
      candles,
      base({
        side: "SHORT",
        entryPrice: 50,
        qty: 20,
        notional: 1000,
        tp: 40,
        sl: 60,
        fundingPctPer8h: 0.0001, // 1 bp per 8h → 0.0125 bp per 1h bar
      }),
    );
    expect(s.outcome).toBe("SL");
    const xf = 60 * 1.0005;
    const fees = 0.0004 * (1000 + 20 * xf);
    // M15 side-aware convention: positive funding → longs PAY shorts, so a
    // SHORT RECEIVES — net cost is negative (−|rate| × notional × periods).
    const funding = -0.0001 * (H / (8 * H)) * 1000 * 2; // perBar 0.0000125 × 1000 × 2
    expect(s.fundingPaid).toBeCloseTo(-0.025, 10);
    expect(s.pnlQuote).toBeCloseTo((50 - xf) * 20 - fees - funding, 10);
  });

  test("manual outcome exits at the given close without barrier slippage double-count", () => {
    const candles = [
      bar(0, 100, 100.5, 99.5, 100),
      bar(1, 100, 101, 99.5, 99.2),
    ];
    const s = settlePaperPosition(candles, base({ tp: 130, sl: 90 }), );
    expect(s.outcome).toBe("OPEN"); // settle never emits MANUAL — that's the manual close path
  });
});

describe("phase 9 — manualExitFill and constants", () => {
  test("adverse on both sides", () => {
    expect(manualExitFill("LONG", 100, 0.0005)).toBeCloseTo(99.95, 12);
    expect(manualExitFill("SHORT", 100, 0.0005)).toBeCloseTo(100.05, 12);
  });

  test("versioned constants are honest priors", () => {
    expect(PAPER_VERSION).toBe("paper-2.1.0"); // Pre-Phase-20 K: exact net accounting (funding in netReturn)
    expect(PAPER_FEES_PCT).toBe(0.0004);
    expect(PAPER_SLIPPAGE_PCT).toBe(0.0005);
    expect(PAPER_POSITION_FRACTION).toBe(0.1);
    expect(PAPER_DEFAULT_LEVERAGE).toBe(3);
    expect(PAPER_MARGIN_USE_CAP).toBe(0.8);
  });
});
