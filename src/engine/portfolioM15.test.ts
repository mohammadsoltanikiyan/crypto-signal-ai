// Master Phase 15 (🧪 Paper Trading) unit tests — execution realism.
// Spec: size-aware slippage (entry + exit), side-aware funding as the single
// source of truth, honest fallback when ADV is missing. Hand-computed
// expectations; no empirically tuned parameters.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  PAPER_SLIPPAGE_IMPACT_COEF,
  PAPER_SLIPPAGE_MAX_PCT,
  PAPER_SLIPPAGE_MIN_ADV_QUOTE,
  PAPER_SLIPPAGE_PCT,
  PAPER_VERSION,
  fundingPaidQuote,
  fundingPerBarPctOf,
  planPaperEntry,
  settlePaperPosition,
  sizeAwareSlippagePct,
  type PaperPositionSpec,
} from "./portfolio";
import { entryFill, exitFill } from "./labeling";

describe("M15 — sizeAwareSlippagePct", () => {
  test("missing / below-floor ADV degrades to the flat base with usedFallback", () => {
    for (const adv of [undefined, 0, NaN, PAPER_SLIPPAGE_MIN_ADV_QUOTE - 1]) {
      const e = sizeAwareSlippagePct({ notionalQuote: 1_000_000, advQuote24h: adv });
      expect(e.pct).toBe(PAPER_SLIPPAGE_PCT);
      expect(e.capped).toBe(false);
      expect(e.usedFallback).toBe(true);
    }
  });

  test("impact grows with the square root of the ADV footprint", () => {
    const e = sizeAwareSlippagePct({ notionalQuote: 25_000, advQuote24h: 1_000_000 });
    // ratio = 0.025 → √ratio ≈ 0.1581138830
    const expected = PAPER_SLIPPAGE_PCT + PAPER_SLIPPAGE_IMPACT_COEF * Math.sqrt(0.025);
    expect(e.pct).toBeCloseTo(expected, 12);
    expect(e.capped).toBe(false);
    expect(e.usedFallback).toBe(false);
    // Larger order → strictly larger slippage, sublinearly (√ law).
    const big = sizeAwareSlippagePct({ notionalQuote: 100_000, advQuote24h: 1_000_000 });
    expect(big.pct).toBeGreaterThan(e.pct);
    expect(big.pct - PAPER_SLIPPAGE_PCT).toBeLessThan(4 * (e.pct - PAPER_SLIPPAGE_PCT));
  });

  test("raw estimates above the cap are clamped and disclosed as capped", () => {
    // ratio = 3 → raw = 0.0005 + 0.0025·√3 ≈ 0.00483 > cap 0.004
    const e = sizeAwareSlippagePct({ notionalQuote: 3_000_000, advQuote24h: 1_000_000 });
    expect(e.pct).toBe(PAPER_SLIPPAGE_MAX_PCT);
    expect(e.capped).toBe(true);
    expect(e.usedFallback).toBe(false);
  });

  test("negative notional is treated as zero footprint (base slippage)", () => {
    const e = sizeAwareSlippagePct({ notionalQuote: -5, advQuote24h: 1_000_000 });
    expect(e.pct).toBe(PAPER_SLIPPAGE_PCT);
    expect(e.capped).toBe(false);
  });
});

describe("M15 — fundingPaidQuote (single source of truth)", () => {
  test("LONG pays when the rate is positive, receives when negative", () => {
    expect(
      fundingPaidQuote({ side: "LONG", notionalQuote: 10_000, fundingPctPerInterval: 0.0001, periods: 3 }),
    ).toBeCloseTo(3, 10); // 0.0001 × 10000 × 3 = 3 (cost)
    expect(
      fundingPaidQuote({ side: "LONG", notionalQuote: 10_000, fundingPctPerInterval: -0.0001, periods: 2 }),
    ).toBeCloseTo(-2, 10); // receives 2
  });

  test("SHORT is mirrored: receives when positive, pays when negative", () => {
    expect(
      fundingPaidQuote({ side: "SHORT", notionalQuote: 10_000, fundingPctPerInterval: 0.0001, periods: 3 }),
    ).toBeCloseTo(-3, 10);
    expect(
      fundingPaidQuote({ side: "SHORT", notionalQuote: 10_000, fundingPctPerInterval: -0.0001, periods: 2 }),
    ).toBeCloseTo(2, 10);
  });

  test("zero rate or zero periods cost nothing", () => {
    expect(
      fundingPaidQuote({ side: "LONG", notionalQuote: 10_000, fundingPctPerInterval: 0, periods: 5 }),
    ).toBeCloseTo(0, 12);
    expect(
      fundingPaidQuote({ side: "SHORT", notionalQuote: 10_000, fundingPctPerInterval: 0.0001, periods: 0 }),
    ).toBeCloseTo(0, 12);
  });

  test("fundingPerBarPctOf is the 8h-interval fraction of the bar", () => {
    expect(fundingPerBarPctOf(0.0001, 3_600_000)).toBeCloseTo(0.0001 / 8, 15);
    expect(fundingPerBarPctOf(0.0001, 8 * 3_600_000)).toBeCloseTo(0.0001, 15);
  });
});

describe("M15 — planPaperEntry size-aware slippage", () => {
  test("entry fill uses the size-aware estimate when ADV is provided", () => {
    const plan = planPaperEntry({
      side: "LONG",
      price: 100,
      marketType: "SPOT",
      equity: 10_000,
      notionalOverride: 25_000,
      advQuote24h: 1_000_000,
    });
    const slip = PAPER_SLIPPAGE_PCT + PAPER_SLIPPAGE_IMPACT_COEF * Math.sqrt(0.025);
    expect(plan.fill).toBeCloseTo(entryFill("LONG", 100, slip), 12);
    expect(plan.slippagePct).toBeCloseTo(slip, 12);
    expect(plan.slippageNote).toBe(null);
    expect(PAPER_VERSION).toBe("paper-2.1.0"); // Pre-Phase-20 K: exact net accounting
  });

  test("missing ADV falls back to the flat base WITH a disclosure", () => {
    const plan = planPaperEntry({
      side: "LONG",
      price: 100,
      marketType: "SPOT",
      equity: 10_000,
      notionalOverride: 25_000,
    });
    expect(plan.fill).toBeCloseTo(entryFill("LONG", 100, PAPER_SLIPPAGE_PCT), 12);
    expect(plan.slippagePct).toBe(PAPER_SLIPPAGE_PCT);
    expect(plan.slippageNote).toContain("ADV unavailable");
  });

  test("capped impact is disclosed too", () => {
    const plan = planPaperEntry({
      side: "LONG",
      price: 100,
      marketType: "SPOT",
      equity: 10_000,
      notionalOverride: 5_000_000,
      advQuote24h: 1_000_000,
    });
    expect(plan.slippagePct).toBe(PAPER_SLIPPAGE_MAX_PCT);
    expect(plan.slippageNote).toContain("cap");
  });
});

describe("M15 — settlePaperPosition size-aware exit + side-aware funding", () => {
  const H = 3_600_000;
  const bar = (h: number, o: number, hi: number, lo: number, c: number) => ({
    time: h * H,
    open: o,
    high: hi,
    low: lo,
    close: c,
    volume: 0,
  });
  const base = (over: Partial<PaperPositionSpec>): PaperPositionSpec => ({
    side: "LONG",
    entryPrice: 50,
    qty: 20,
    notional: 1000,
    leverage: 1,
    tp: 55,
    sl: 45,
    maxHoldingBars: 10,
    entryTime: 0,
    feesPct: 0.0004,
    slippagePct: 0.0005,
    barMs: H,
    ...over,
  });

  test("exit slippage scales with the exiting notional and is reported", () => {
    const candles = [
      bar(0, 50, 50.5, 49.5, 50), // anchor
      bar(1, 50.2, 61, 49, 52), // TP 55 touched → barsHeld 1
    ];
    const s = settlePaperPosition(
      candles,
      base({ advQuote24h: 10_000 }), // 20×55 ≈ 1100 exit → ratio 0.11 → impact term
    );
    expect(s.outcome).toBe("TP");
    const exitSlip = Math.min(
      PAPER_SLIPPAGE_MAX_PCT,
      PAPER_SLIPPAGE_PCT + PAPER_SLIPPAGE_IMPACT_COEF * Math.sqrt(20 * 55 / 10_000),
    );
    expect(s.exitSlippagePct).toBeCloseTo(exitSlip, 12);
    expect(s.rawExitPrice).toBe(55);
    expect(s.exitPrice).toBeCloseTo(exitFill("LONG", 55, exitSlip), 12);
  });

  test("SHORT position with positive funding RECEIVES (negative fundingPaid)", () => {
    const candles = [
      bar(0, 50, 50.5, 49.5, 50), // anchor
      bar(1, 50.2, 55, 49, 52), // high 55 < SL 60, low 49 > TP 40 — no touch
      bar(2, 52, 61, 54, 58), // SL 60 touched (high 61) — barsHeld 2
    ];
    const s = settlePaperPosition(
      candles,
      base({ side: "SHORT", tp: 40, sl: 60, fundingPctPer8h: 0.0001 }),
    );
    expect(s.outcome).toBe("SL");
    expect(s.barsHeld).toBe(2);
    const perBar = fundingPerBarPctOf(0.0001, H);
    expect(s.fundingPaid).toBeCloseTo(-perBar * 1000 * 2, 12);
    expect(s.fundingPaid!).toBeLessThan(0);
  });

  test("LONG position with positive funding PAYS (positive fundingPaid)", () => {
    const candles = [
      bar(0, 50, 50.5, 49.5, 50), // anchor
      bar(1, 50.2, 61, 49, 52), // TP 55 touched — barsHeld 1
    ];
    const s = settlePaperPosition(
      candles,
      base({ tp: 55, sl: 45, fundingPctPer8h: 0.0001 }),
    );
    expect(s.outcome).toBe("TP");
    expect(s.barsHeld).toBe(1);
    const perBar = fundingPerBarPctOf(0.0001, H);
    expect(s.fundingPaid).toBeCloseTo(perBar * 1000 * 1, 12);
    expect(s.fundingPaid!).toBeGreaterThan(0);
  });

  test("zero funding stays exactly zero for both sides", () => {
    const candles = [bar(0, 50, 50.5, 49.5, 50), bar(1, 50.2, 61, 49, 52)];
    for (const side of ["LONG", "SHORT"] as const) {
      const s = settlePaperPosition(candles, base({ side, tp: 55, sl: 45 }));
      expect(s.fundingPaid).toBeCloseTo(0, 12);
    }
  });

  test("open positions report null exit fields (no fake settlement)", () => {
    const candles = [bar(0, 50, 50.5, 49.5, 50), bar(1, 50.2, 50.4, 49.6, 50.1)];
    const s = settlePaperPosition(candles, base({}));
    expect(s.outcome).toBe("OPEN");
    expect(s.exitSlippagePct).toBe(null);
    expect(s.rawExitPrice).toBe(null);
    expect(s.pnlQuote).toBe(null);
  });
});
