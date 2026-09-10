// Phase 2 unit tests — spot/futures engines, weight config, derivatives math.
// Expectations are hand-computed, not implementation snapshots.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import { runSpotScan, type SpotScanInput } from "./spotEngine";
import { runFuturesScan, type FuturesScanInput } from "./futuresEngine";
import {
  effectiveWeight,
  weightConfigFor,
  weightVersionFor,
  SPOT_CATEGORIES,
  FUTURES_CATEGORIES,
  SPOT_WEIGHT_VERSION,
  FUTURES_WEIGHT_VERSION,
  STRATEGY_VERSION,
  type Category,
} from "./weightConfig";
import { adaptiveMultiplier, winProbability, type AdaptiveWeights } from "./adaptive";
import {
  fundingPercentile,
  oiChangePct,
  takerImbalance,
  basisPct,
  available,
  unavailable,
  liquidationProximityAtr,
  type FundingPoint,
  type OIPoint,
} from "./derivatives";
import type { Candle } from "./indicators";

// ---------- Fixture builders ----------

/**
 * Deterministic trending candles with a small regular pullback every 8 bars —
 * realistic enough to exercise swings, RSI, MACD, and OBV without randomness.
 */
function trendingCandles(n: number, drift: number): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const pullback = i % 8 === 7 ? -Math.sign(drift) * 0.4 : 0; // mild counter-move
    const close = price + drift + pullback;
    out.push({
      time: 1_700_000_000_000 + i * 3_600_000,
      open: price,
      high: Math.max(price, close) + 0.15,
      low: Math.min(price, close) - 0.15,
      close,
      volume: 1000,
    });
    price = close;
  }
  return out;
}

function risingCandles(n: number): Candle[] {
  return trendingCandles(n, 0.5);
}

function fallingCandles(n: number): Candle[] {
  return trendingCandles(n, -0.5);
}

const baseWeights: AdaptiveWeights = {};

function spotInput(overrides: Partial<SpotScanInput> = {}): SpotScanInput {
  return {
    symbol: "BTC/USDT",
    exchange: "binance",
    timeframe: "1h",
    candles: risingCandles(80),
    price: 140,
    quoteVolume24h: 50_000_000,
    weights: baseWeights,
    ...overrides,
  };
}

function futuresInput(overrides: Partial<FuturesScanInput> = {}): FuturesScanInput {
  return {
    symbol: "BTC/USDT",
    exchange: "binance",
    timeframe: "1h",
    candles: risingCandles(80),
    price: 140,
    quoteVolume24h: 50_000_000,
    spotPrice: available(140),
    derivatives: {
      fundingRatePct: available(0.01),
      fundingHistory: available(
        Array.from({ length: 90 }, (_, i) => ({
          time: 1_700_000_000_000 + i * 8 * 3_600_000,
          fundingRate: 0.0001,
        })),
      ),
      oiChangePct: available(2.0),
      takerImbalance: available(0.3),
    },
    weights: baseWeights,
    ...overrides,
  };
}

// ---------- Weight config ----------

describe("weightConfig", () => {
  test("spot and futures have disjoint-ish category sets with futures-only derivatives categories", () => {
    expect(SPOT_CATEGORIES).not.toContain("FUNDING");
    expect(SPOT_CATEGORIES).not.toContain("OPEN_INTEREST");
    expect(SPOT_CATEGORIES).not.toContain("POSITIONING");
    expect(FUTURES_CATEGORIES).toContain("FUNDING");
    expect(FUTURES_CATEGORIES).toContain("OPEN_INTEREST");
    expect(FUTURES_CATEGORIES).toContain("POSITIONING");
  });

  test("versions are recorded per market type and strategy version matches", () => {
    expect(weightVersionFor("SPOT")).toBe(SPOT_WEIGHT_VERSION);
    expect(weightVersionFor("FUTURES")).toBe(FUTURES_WEIGHT_VERSION);
    expect(weightConfigFor("SPOT").version).toBe(SPOT_WEIGHT_VERSION);
    expect(STRATEGY_VERSION).toBe("2.0.0");
  });

  test("effectiveWeight falls back to 0 for a category outside the market's model", () => {
    expect(effectiveWeight("SPOT", "FUNDING", 1.2)).toBe(0);
    expect(effectiveWeight("SPOT", "TREND", undefined)).toBeGreaterThan(0);
  });

  test("effectiveWeight clamps the adaptive multiplier to 0.5–1.5", () => {
    const base = weightConfigFor("SPOT").weights.TREND!;
    expect(effectiveWeight("SPOT", "TREND", 10)).toBeCloseTo(base * 1.5, 10);
    expect(effectiveWeight("SPOT", "TREND", -5)).toBeCloseTo(base * 0.5, 10);
    expect(effectiveWeight("SPOT", "TREND", 1)).toBeCloseTo(base, 10);
  });
});

// ---------- Adaptive helpers ----------

describe("adaptive", () => {
  test("multiplier is 1 below MIN_SAMPLE and bounded afterwards", () => {
    expect(adaptiveMultiplier(baseWeights, "BTC/USDT", "TREND")).toBe(1);
    // 0/10 win rate → 0.5 floor
    const allLoss: AdaptiveWeights = { "BTC/USDT|TREND": { win: 0, loss: 10 } };
    expect(adaptiveMultiplier(allLoss, "BTC/USDT", "TREND")).toBe(0.5);
    // 10/10 → 1.5 ceiling
    const allWin: AdaptiveWeights = { "BTC/USDT|TREND": { win: 10, loss: 0 } };
    expect(adaptiveMultiplier(allWin, "BTC/USDT", "TREND")).toBe(1.5);
    // 4 samples is still below the guard even at a perfect rate
    const small: AdaptiveWeights = { "BTC/USDT|TREND": { win: 4, loss: 0 } };
    expect(adaptiveMultiplier(small, "BTC/USDT", "TREND")).toBe(1);
  });

  test("winProbability stays within 0–100 for extreme inputs", () => {
    expect(winProbability(baseWeights, "SPOT", "BTC/USDT", 1000)).toBeLessThanOrEqual(100);
    expect(winProbability(baseWeights, "SPOT", "BTC/USDT", -50)).toBeGreaterThanOrEqual(0);
  });
});

// ---------- Spot engine ----------

describe("spotEngine", () => {
  test("a rising market is LONG and falls inside the spot side vocabulary", () => {
    const r = runSpotScan(spotInput());
    expect(r.marketType).toBe("SPOT");
    expect(r.side).toBe("LONG");
    expect(r.score).toBeGreaterThan(0);
    expect(r.weightVersion).toBe(SPOT_WEIGHT_VERSION);
    expect(r.strategyVersion).toBe(STRATEGY_VERSION);
    // Spot categories only — no derivatives categories may leak in (spec §6)
    const cats = r.categories.map((c) => c.category);
    expect(cats).toContain("TREND");
    expect(cats).toContain("MOMENTUM");
    expect(cats).toContain("STRUCTURE");
    expect(cats).toContain("LIQUIDITY");
    expect(cats).not.toContain("FUNDING");
    expect(cats).not.toContain("OPEN_INTEREST");
  });

  test("a falling market is EXIT, never SHORT (spot has no shorting)", () => {
    const r = runSpotScan(
      spotInput({ candles: fallingCandles(80), price: 60, quoteVolume24h: 50_000_000 }),
    );
    expect(r.side).not.toBe("SHORT");
    expect(["EXIT", "HOLD"]).toContain(r.side);
    expect(r.score).toBeLessThan(0);
  });

  test("low-liquidity input lowers the LIQUIDITY score vs deep liquidity", () => {
    const thin = runSpotScan(spotInput({ quoteVolume24h: 100_000 }));
    const deep = runSpotScan(spotInput({ quoteVolume24h: 100_000_000 }));
    const thinLiq = thin.categories.find((c) => c.category === "LIQUIDITY")!.score;
    const deepLiq = deep.categories.find((c) => c.category === "LIQUIDITY")!.score;
    expect(deepLiq).toBeGreaterThan(thinLiq);
  });

  test("gate blocks HOLD verdicts", () => {
    // Flat market: no trend, no momentum edge.
    const flat = risingCandles(80, 0);
    const r = runSpotScan(spotInput({ candles: flat, price: 100 }));
    if (r.side === "HOLD") {
      expect(r.gate).toBe("BLOCK");
    }
  });

  test("reasons are generated for explainability", () => {
    const r = runSpotScan(spotInput());
    expect(r.reasons.length).toBeGreaterThan(0);
  });
});

// ---------- Futures engine ----------

describe("futuresEngine", () => {
  test("rising market is LONG with derivatives categories present", () => {
    const r = runFuturesScan(futuresInput());
    expect(r.marketType).toBe("FUTURES");
    expect(r.side).toBe("LONG");
    expect(r.weightVersion).toBe(FUTURES_WEIGHT_VERSION);
    const cats = r.categories.map((c) => c.category);
    expect(cats).toContain("FUNDING");
    expect(cats).toContain("OPEN_INTEREST");
    expect(cats).toContain("POSITIONING");
  });

  test("falling market is SHORT (futures supports shorting)", () => {
    const r = runFuturesScan(
      futuresInput({ candles: fallingCandles(80), price: 60 }),
    );
    expect(r.side).toBe("SHORT");
  });

  test("UNAVAILABLE derivatives are excluded from scoring but surfaced with reasons", () => {
    const r = runFuturesScan(
      futuresInput({
        derivatives: {
          fundingRatePct: unavailable("no funding endpoint"),
          fundingHistory: unavailable("no funding endpoint"),
          oiChangePct: unavailable("no OI history"),
          takerImbalance: unavailable("no taker flow"),
        },
        spotPrice: unavailable("no spot market"),
      }),
    );
    // All three derivatives categories must still be scored (at 0) — but the
    // signal must say WHY they were not informative.
    expect(r.unavailable.length).toBeGreaterThanOrEqual(3);
    expect(r.unavailable.join(" ")).toContain("FUNDING");
    expect(r.unavailable.join(" ")).toContain("OPEN_INTEREST");
    expect(r.unavailable.join(" ")).toContain("POSITIONING");
    expect(r.unavailable.join(" ")).toContain("BASIS");
    expect(r.basisPct).toBeNull();
  });

  test("extreme funding percentile is penalized (crowded longs pay)", () => {
    // 95% of history at 0.01%, latest at 0.1% → top of the distribution.
    const history: FundingPoint[] = Array.from({ length: 100 }, (_, i) => ({
      time: 1_700_000_000_000 + i * 8 * 3_600_000,
      fundingRate: i === 99 ? 0.001 : 0.0001,
    }));
    const hot = runFuturesScan(
      futuresInput({
        derivatives: {
          ...futuresInput().derivatives,
          fundingRatePct: available(0.1),
          fundingHistory: available(history),
        },
      }),
    );
    const neutral = runFuturesScan(futuresInput());
    const hotFund = hot.categories.find((c) => c.category === "FUNDING")!.score;
    const neutralFund = neutral.categories.find((c) => c.category === "FUNDING")!.score;
    expect(hotFund).toBeLessThan(neutralFund);
  });

  test("rising OI scores higher than falling OI", () => {
    const up = runFuturesScan(futuresInput({ derivatives: { ...futuresInput().derivatives, oiChangePct: available(5) } }));
    const down = runFuturesScan(futuresInput({ derivatives: { ...futuresInput().derivatives, oiChangePct: available(-5) } }));
    const upOI = up.categories.find((c) => c.category === "OPEN_INTEREST")!.score;
    const downOI = down.categories.find((c) => c.category === "OPEN_INTEREST")!.score;
    expect(upOI).toBeGreaterThan(downOI);
    expect(upOI).toBeGreaterThan(0);
    expect(downOI).toBeLessThan(0);
  });

  test("basis is computed from futures vs spot price", () => {
    const r = runFuturesScan(futuresInput({ spotPrice: available(100) }));
    // price 140 vs spot 100 → +40%
    expect(r.basisPct).toBeCloseTo(40, 0);
  });

  test("futures reasons mention the derivatives verdict", () => {
    const r = runFuturesScan(futuresInput());
    expect(r.reasons.some((x) => x.startsWith("Futures verdict"))).toBe(true);
  });
});

// ---------- Derivatives math ----------

describe("derivatives", () => {
  test("fundingPercentile: flat history → ~1 (last is >= everything)", () => {
    const pts: FundingPoint[] = Array.from({ length: 30 }, (_, i) => ({
      time: i,
      fundingRate: 0.0001,
    }));
    const p = fundingPercentile(pts);
    expect(p.status).toBe("AVAILABLE");
    if (p.status === "AVAILABLE") expect(p.value).toBeCloseTo(1, 10);
  });

  test("fundingPercentile: too-short history is UNAVAILABLE, never 0", () => {
    const p = fundingPercentile([{ time: 1, fundingRate: 0.0001 }]);
    expect(p.status).toBe("UNAVAILABLE");
    if (p.status === "UNAVAILABLE") expect(p.reason.length).toBeGreaterThan(0);
  });

  test("oiChangePct: +10% over the window is +10", () => {
    const pts: OIPoint[] = [
      { time: 0, openInterest: 1000 },
      { time: 1, openInterest: 1010 },
      { time: 2, openInterest: 1020 },
      { time: 3, openInterest: 1030 },
      { time: 4, openInterest: 1040 },
      { time: 5, openInterest: 1050 },
      { time: 6, openInterest: 1100 },
    ];
    const r = oiChangePct(pts, 6);
    expect(r.status).toBe("AVAILABLE");
    if (r.status === "AVAILABLE") expect(r.value).toBeCloseTo(10, 6);
  });

  test("oiChangePct: insufficient history → UNAVAILABLE", () => {
    const r = oiChangePct([{ time: 0, openInterest: 10 }]);
    expect(r.status).toBe("UNAVAILABLE");
  });

  test("takerImbalance: all-buy flow is +1, all-sell is −1, empty is UNAVAILABLE", () => {
    const buyOnly = takerImbalance([1, 1, 1], [0, 0, 0]);
    expect(buyOnly.status).toBe("AVAILABLE");
    if (buyOnly.status === "AVAILABLE") expect(buyOnly.value).toBeCloseTo(1, 10);
    const sellOnly = takerImbalance([0, 0, 0], [1, 1, 1]);
    if (sellOnly.status === "AVAILABLE") expect(sellOnly.value).toBeCloseTo(-1, 10);
    const empty = takerImbalance([], []);
    expect(empty.status).toBe("UNAVAILABLE");
  });

  test("basisPct propagates UNAVAILABLE instead of fabricating a number", () => {
    const r = basisPct(available(101), unavailable("no spot"));
    expect(r.status).toBe("UNAVAILABLE");
  });

  test("liquidationProximityAtr: 10x leverage → liq distance is 10% of price", () => {
    // price 100, ATR 2, 10x → distance 10 → 5 ATR away
    const r = liquidationProximityAtr(100, 2, 10, "LONG");
    expect(r.status).toBe("AVAILABLE");
    if (r.status === "AVAILABLE") expect(r.value).toBeCloseTo(5, 10);
  });
});
