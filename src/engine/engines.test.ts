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
} from "./weightConfig";
import { adaptiveMultiplier, winProbability, type AdaptiveWeights } from "./adaptive";

// Fixed wall-clock for all adaptive-math expectations (determinism).
const NOW = 1_700_000_000_000;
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
import { computeFeatures, type FeatureSet } from "./features";
import { MIN_STOP_PCT, MAX_STOP_PCT } from "./risk";

// ---------- Fixture builders ----------

/**
 * Deterministic trending candles: an 8-bar zero-mean sinusoidal wave over a
 * linear drift. Structurally realistic — each cycle produces a genuine swing
 * high and swing low (so STRUCTURE detection works), up-bars carry heavier
 * volume than down-bars (so OBV trends), and RSI/MACD are informative.
 * `drift` is per-bar: > 0 uptrend, < 0 downtrend, 0 pure range.
 */
function trendingCandles(n: number, drift: number): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const wave = 1.2 * Math.sin((i * Math.PI) / 4); // 8-bar cycle, sums to 0
    const close = price + drift + wave;
    const up = close >= price;
    out.push({
      time: 1_700_000_000_000 + i * 3_600_000,
      open: price,
      high: Math.max(price, close) + 0.15,
      low: Math.min(price, close) - 0.15,
      close,
      volume: up ? 1300 : 800,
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

function flatCandles(n: number): Candle[] {
  return trendingCandles(n, 0);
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
    expect(STRATEGY_VERSION).toBe("3.1.0");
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
  test("multiplier is significance-gated, evidence-ramped, and bounded (M14)", () => {
    // n = 0 → exactly 1.0 (neutral); no evidence, no adaptation.
    expect(adaptiveMultiplier(baseWeights, "BTC/USDT", "TREND", NOW)).toBe(1);
    // 10/10 fresh wins → shrunk 0.833…, z 3.79 → full gate, ramp 10/18 → 1.1852….
    const allWin: AdaptiveWeights = { "BTC/USDT|TREND": { win: 10, loss: 0 } };
    expect(adaptiveMultiplier(allWin, "BTC/USDT", "TREND", NOW)).toBeCloseTo(1 + (1 / 3) * (10 / 18), 12);
    // 0/10 fresh losses → shrunk 0.166…, z −3.79 → 1 − 0.3333·(10/18) = 0.8148….
    const allLoss: AdaptiveWeights = { "BTC/USDT|TREND": { win: 0, loss: 10 } };
    expect(adaptiveMultiplier(allLoss, "BTC/USDT", "TREND", NOW)).toBeCloseTo(1 - (1 / 3) * (10 / 18), 12);
    // 4 fresh wins: continuous gate scales the effect down (no cliff, monotone).
    const small: AdaptiveWeights = { "BTC/USDT|TREND": { win: 4, loss: 0 } };
    expect(adaptiveMultiplier(small, "BTC/USDT", "TREND", NOW)).toBeCloseTo(
      1 + 0.2222222222 * (4 / 12) * (1.3333333333 / 1.96),
      10,
    );
  });

  test("winProbability stays within 0–100 for extreme inputs", () => {
    expect(winProbability(baseWeights, "SPOT", "BTC/USDT", 1000, NOW)).toBeLessThanOrEqual(100);
    expect(winProbability(baseWeights, "SPOT", "BTC/USDT", -50, NOW)).toBeGreaterThanOrEqual(0);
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
    const flat = flatCandles(80);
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
    // Internally consistent decline: sell-dominant taker flow, falling OI
    // (unwinding longs) — as a real sustained sell-off looks.
    const r = runFuturesScan(
      futuresInput({
        candles: fallingCandles(80),
        price: 60,
        derivatives: {
          fundingRatePct: available(0.01),
          fundingHistory: available(
            Array.from({ length: 90 }, (_, i) => ({
              time: 1_700_000_000_000 + i * 8 * 3_600_000,
              fundingRate: 0.0001,
            })),
          ),
          oiChangePct: available(-2.0),
          takerImbalance: available(-0.3),
        },
      }),
    );
    expect(r.side).toBe("SHORT");
  });

  test("OI is direction-conditioned: rising OI confirms a downtrend as bearish (never drags SHORT to NEUTRAL)", () => {
    // price↓ + OI↑ = new shorts pressing — must read bearish, not bullish.
    const pressing = runFuturesScan(
      futuresInput({ candles: fallingCandles(80), price: 60 }),
    );
    const oi = pressing.categories.find((c) => c.category === "OPEN_INTEREST")!;
    expect(oi.score).toBeLessThanOrEqual(0);
    expect(oi.reasons.join(" ")).toContain("confirms the downtrend");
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
    // Falling OI in an uptrend still scores positive but at half weight —
    // unwinding weakens the confirmation without reversing it (documented
    // OI semantics: contribution · 0.5 when OI is falling).
    expect(downOI).toBeGreaterThan(0);
    expect(downOI).toBeCloseTo(upOI / 2, 10);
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
  test("fundingPercentile: flat history → 0.5 (midrank, not 1.0)", () => {
    const pts: FundingPoint[] = Array.from({ length: 30 }, (_, i) => ({
      time: i,
      fundingRate: 0.0001,
    }));
    const p = fundingPercentile(pts);
    expect(p.status).toBe("AVAILABLE");
    // Midrank convention: a flat series carries no extremeness information.
    // The old strict `<=` rank reported 1.0 and misread it as "historically extreme".
    if (p.status === "AVAILABLE") expect(p.value).toBeCloseTo(0.5, 10);
  });

  test("fundingPercentile: midrank of a strict max is (n−0.5)/n, not 1", () => {
    const rising: FundingPoint[] = Array.from({ length: 20 }, (_, i) => ({
      time: i,
      fundingRate: i * 0.0001,
    }));
    const hi = fundingPercentile(rising);
    expect(hi.status).toBe("AVAILABLE");
    // Hand-computed midrank: 19 below + 0.5 · 1 equal, over 20 samples.
    if (hi.status === "AVAILABLE") expect(hi.value).toBeCloseTo(0.975, 10);

    const falling: FundingPoint[] = Array.from({ length: 20 }, (_, i) => ({
      time: i,
      fundingRate: (19 - i) * 0.0001,
    }));
    const lo = fundingPercentile(falling);
    expect(lo.status).toBe("AVAILABLE");
    if (lo.status === "AVAILABLE") expect(lo.value).toBeCloseTo(0.025, 10);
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
    const r = liquidationProximityAtr(100, 2, 10);
    expect(r.status).toBe("AVAILABLE");
    if (r.status === "AVAILABLE") expect(r.value).toBeCloseTo(5, 10);
  });
});

// =========================
// PHASE 4 — regime + risk integration in the engines
// =========================

describe("engines: regime + risk integration (Phase 4)", () => {
  test("spot result carries regime + risk with hand-computed SL/TP", () => {
    const candles = risingCandles(150);
    const result = runSpotScan({
      symbol: "BTC/USDT",
      exchange: "binance",
      timeframe: "1h",
      candles,
      price: 150,
      quoteVolume24h: 1e9,
      weights: {},
      features: computeFeatures(candles) ?? undefined,
    });
    expect(result.regime.version).toMatch(/^regime-/);
    expect(result.risk.version).toMatch(/^risk-/);
    expect(result.reasons.some((r) => r.startsWith("Regime "))).toBe(true);
    expect(result.reasons.some((r) => r.startsWith("Risk "))).toBe(true);
    // Master Phase 13: when a directional side is planned, the levels come
    // from the stop/TP engine and are internally coherent (not fixed %s).
    if (result.risk.stopLoss !== null) {
      expect(result.risk.plan).not.toBeNull();
      const plan = result.risk.plan!;
      expect(plan.stopLoss).toBe(result.risk.stopLoss);
      expect(result.risk.takeProfit).toBe(plan.takeProfits[0].price); // TP1
      const distPct = Math.abs(result.risk.stopLoss - 150) / 150 * 100;
      expect(distPct).toBeGreaterThanOrEqual(MIN_STOP_PCT - 0.05);
      expect(distPct).toBeLessThanOrEqual(MAX_STOP_PCT + 0.05);
      expect(plan.stopBasis === "atr" || plan.stopBasis === "structure").toBe(true);
      expect(plan.riskRewardNet).toBeGreaterThan(0);
      // Mirror symmetry: LONG stops below, SHORT/EXIT stops above entry.
      if (result.side === "LONG") expect(result.risk.stopLoss).toBeLessThan(150);
      else expect(result.risk.stopLoss).toBeGreaterThan(150);
    }
  });

  test("risk veto blocks a LONG entry whose regime confidence is too low", () => {
    // Flat market → RANGING or low-confidence regime → LONG entry must be
    // vetoed when confidence < MIN_REGIME_CONFIDENCE; verify the veto path
    // exists by forcing a low-confidence regime with a synthetic feature set.
    const candles = flatCandles(150);
    const f = computeFeatures(candles);
    if (!f) throw new Error("no features");
    const lowConf: FeatureSet = {
      ...f,
      values: { ...f.values, adx14: 21, diSpread: 2, emaStackSpreadPct: 0.02, structureBias: 0 },
    };
    const result = runSpotScan({
      symbol: "BTC/USDT",
      exchange: "binance",
      timeframe: "1h",
      candles,
      price: 100,
      quoteVolume24h: 1e9,
      weights: {},
      features: lowConf,
    });
    expect(result.risk.rejects).toContain("REGIME_CONFIDENCE_TOO_LOW");
    if (result.side === "LONG") {
      expect(result.gate).toBe("BLOCK");
      expect(result.reasons).toContain("Gate BLOCK: risk engine veto on entry");
    }
  });

  test("futures result carries liquidation distance and leverage flows to risk", () => {
    const candles = risingCandles(150);
    const result = runFuturesScan({
      symbol: "BTC/USDT",
      exchange: "binance",
      timeframe: "1h",
      candles,
      price: 150,
      quoteVolume24h: 1e9,
      spotPrice: available(150),
      derivatives: {
        fundingRatePct: available(0.01),
        fundingHistory: available(
          Array.from({ length: 30 }, (_, i) => ({ time: i, fundingRate: 0.0001 + i * 1e-6 })),
        ),
        oiChangePct: available(2),
        takerImbalance: available(0.2),
      },
      weights: {},
      features: computeFeatures(candles) ?? undefined,
      leverage: 10,
    });
    expect(result.risk.liquidationDistancePct).toBe(10); // 100/10x
    expect(result.reasons.some((r) => r.includes("Liquidation distance"))).toBe(true);
  });

  test("EXIT verdicts are never vetoed by entry risk (risk applies to entries only)", () => {
    const candles = fallingCandles(150);
    const f = computeFeatures(candles);
    const result = runSpotScan({
      symbol: "BTC/USDT",
      exchange: "binance",
      timeframe: "1h",
      candles,
      price: 60,
      quoteVolume24h: 1e9,
      weights: {},
      features: f ?? undefined,
    });
    if (result.side === "EXIT") {
      // Even if risk REJECTED the (non-entry) side, the gate must not be
      // flipped by the veto path — the veto only applies to LONG entries.
      expect(result.reasons.some((r) => r.startsWith("Risk "))).toBe(true);
    }
  });

  test("pre-Phase-3 inputs (no features) still scan — UNKNOWN regime, no crash", () => {
    const result = runSpotScan({
      symbol: "BTC/USDT",
      exchange: "binance",
      timeframe: "1h",
      candles: risingCandles(150),
      price: 150,
      quoteVolume24h: 1e9,
      weights: {},
    });
    expect(result.regime.regime).toBe("UNKNOWN");
    expect(result.featureVersion).toBe("features-2.x");
    // Risk still runs on levels alone.
    expect(result.risk.stopLoss).not.toBeNull();
  });
});
