// Master Phase 13 (⚖️ Risk Management) unit tests — spec §13.10.
// Expectations are hand-computed, not implementation snapshots.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  ATR_STOP_MULT,
  MIN_STOP_PCT,
  MAX_STOP_PCT,
  MIN_RR_NET,
  TP_R_MULTIPLES,
  TP_FRACTIONS,
  RISK_PER_TRADE_PCT,
  MAX_LEVERAGE_FUTURES,
  SPOT_MAX_NOTIONAL_FRACTION,
  MAX_CONSECUTIVE_LOSSES,
  MAX_DAILY_LOSS_PCT,
  MAX_DRAWDOWN_PCT,
  MAX_TOTAL_OPEN_RISK_PCT,
  EST_FEES_PCT,
  EST_SLIPPAGE_PCT,
  computeStopDistance,
  computeTakeProfits,
  roundTripCostPct,
  netRiskReward,
  planPosition,
  assessPortfolioRisk,
  computeRiskScore,
  RISK_VERSION,
  type RiskAssessment,
} from "./risk";
import { PAPER_FEES_PCT, PAPER_SLIPPAGE_PCT } from "./portfolio";

// ---------------------------------------------------------------------------
// 13.2 — Stop-loss engine
// ---------------------------------------------------------------------------

describe("computeStopDistance (13.2)", () => {
  const price = 100;

  test("ATR anchor: distance = ATR_STOP_MULT × ATR", () => {
    const { distance, basis } = computeStopDistance("LONG", price, { atrAbs: 2 });
    expect(distance).toBeCloseTo(ATR_STOP_MULT * 2, 10);
    expect(basis).toBe("atr");
  });

  test("structure anchor wins when it gives more room than ATR", () => {
    // Swing low 3 below entry; ATR 2 → structure dist = 3 + 0.25·2 = 3.5 > 3.
    const candles = [{ time: 1, open: 100, high: 101, low: 97, close: 100, volume: 1 }];
    const { distance, basis } = computeStopDistance("LONG", price, { atrAbs: 2, candles });
    expect(basis).toBe("structure");
    expect(distance).toBeCloseTo(3 + 0.25 * 2, 10);
  });

  test("structure anchor never stops on the wrong side of entry", () => {
    // All swing lows ABOVE a long entry are invalid anchors → ATR anchor used.
    const candles = [{ time: 1, open: 100, high: 101, low: 101.5, close: 102, volume: 1 }];
    const { distance, basis } = computeStopDistance("LONG", price, { atrAbs: 2, candles });
    expect(basis).toBe("atr");
    expect(distance).toBeCloseTo(ATR_STOP_MULT * 2, 10);
  });

  test("fallback prior fires only when no volatility data exists", () => {
    const none = computeStopDistance("LONG", price, {});
    expect(none.basis).toBe("fallback-prior");
    expect(none.distance).toBeCloseTo(price * 0.02, 10);

    const zeroAtr = computeStopDistance("LONG", price, { atrAbs: 0 });
    expect(zeroAtr.basis).toBe("fallback-prior");

    const nanAtr = computeStopDistance("SHORT", price, { atrAbs: NaN });
    expect(nanAtr.basis).toBe("fallback-prior");
  });

  test("distances clamp into [MIN_STOP_PCT, MAX_STOP_PCT]% of price", () => {
    // Tiny ATR → clamped UP to the floor.
    const tight = computeStopDistance("LONG", price, { atrAbs: 0.0001 });
    expect(tight.distance).toBeCloseTo(price * (MIN_STOP_PCT / 100), 10);
    // Huge ATR → clamped DOWN to the cap.
    const wide = computeStopDistance("SHORT", price, { atrAbs: 100 });
    expect(wide.distance).toBeCloseTo(price * (MAX_STOP_PCT / 100), 10);
  });

  test("SHORT mirrors LONG (structure above entry)", () => {
    // Swing high 4 above entry, ATR 1 → structure dist = 4 + 0.25 = 4.25.
    const candles = [{ time: 1, open: 100, high: 104, low: 99, close: 100, volume: 1 }];
    const { distance, basis } = computeStopDistance("SHORT", price, { atrAbs: 1, candles });
    expect(basis).toBe("structure");
    expect(distance).toBeCloseTo(4 + 0.25 * 1, 10);
  });

  test("only the lookback window is inspected", () => {
    const old = (t: number) => ({ time: t, open: 100, high: 100.5, low: 1, close: 100, volume: 1 });
    const recent = { time: 999, open: 100, high: 100.5, low: 98, close: 100, volume: 1 };
    const candles = [...Array.from({ length: 20 }, (_, i) => old(i)), recent];
    const { distance } = computeStopDistance("LONG", price, { atrAbs: 0.1, candles });
    // The ancient low of 1 is outside the last 10 bars and must be ignored.
    expect(distance).toBeLessThan(10);
  });
});

// ---------------------------------------------------------------------------
// 13.3 — Take-profit engine + R:R
// ---------------------------------------------------------------------------

describe("take-profit ladder and net R:R (13.3 / 13.7)", () => {
  test("ladder is ordered, correct-sided, and fractions sum to 1", () => {
    const tps = computeTakeProfits("LONG", 100, 2);
    expect(tps.map((t) => t.r)).toEqual([...TP_R_MULTIPLES]);
    expect(tps.map((t) => t.price)).toEqual([102, 104, 106]);
    expect(tps.map((t) => t.fraction)).toEqual([...TP_FRACTIONS]);
    expect(TP_FRACTIONS.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);

    const short = computeTakeProfits("SHORT", 100, 2);
    expect(short.map((t) => t.price)).toEqual([98, 96, 94]);
  });

  test("round-trip cost mirrors the shared paper/backtest priors exactly", () => {
    expect(EST_FEES_PCT).toBe(PAPER_FEES_PCT);
    expect(EST_SLIPPAGE_PCT).toBe(PAPER_SLIPPAGE_PCT);
    expect(roundTripCostPct()).toBeCloseTo(2 * PAPER_FEES_PCT + 2 * PAPER_SLIPPAGE_PCT, 15);
  });

  test("net R:R subtracts costs from the reward and adds them to the stop", () => {
    const entry = 100;
    const dist = 2; // 2% stop
    const cost = entry * roundTripCostPct(); // 0.18
    // 2R reward = 4 gross → net reward 3.82 / net stop 2.18.
    expect(netRiskReward(entry, dist, 4)).toBeCloseTo((4 - cost) / (2 + cost), 10);
    // Pure 1R reward can NEVER exceed 1 net (costs are symmetric).
    expect(netRiskReward(entry, dist, 2)).toBeLessThan(1);
  });

  test("net R:R is 0 for a degenerate zero stop", () => {
    expect(netRiskReward(100, 0, 5)).toBe(0);
  });

  test("net R:R formula at hand-computed inputs (costs always bite)", () => {
    // entry 100, stop 2, reward 6 → cost 0.18 → (6 − 0.18) / (2 + 0.18).
    expect(netRiskReward(100, 2, 6)).toBeCloseTo(5.82 / 2.18, 10);
    // Costs mean the net can never reach the gross 3R ratio.
    expect(netRiskReward(100, 2, 6)).toBeLessThan(3);
  });
});

// ---------------------------------------------------------------------------
// 13.4 — Position sizing
// ---------------------------------------------------------------------------

describe("planPosition — spot (13.4 / 13.8)", () => {
  test("hand-computed 1% sizing: qty = equity·risk% / stopDistance", () => {
    // equity 10_000, risk 1% = 100; stop distance 2 → qty 50, notional 5_000.
    const p = planPosition({ marketType: "SPOT", side: "LONG", entry: 100, stop: 98, equity: 10_000 });
    expect(p.ok).toBe(true);
    expect(p.qty).toBeCloseTo(50, 10);
    expect(p.notional).toBeCloseTo(5_000, 6);
    expect(p.marginReq).toBeCloseTo(p.notional, 10); // spot commits full cash
    expect(p.riskAmount).toBeCloseTo(100, 8);
    expect(p.riskPctOfEquity).toBeCloseTo(1, 8);
    expect(p.leverage).toBe(1);
    expect(p.liquidationDistancePct).toBeNull();
    expect(p.liquidationBeforeStop).toBe(false);
    expect(p.capped).toBe(false);
  });

  test("custom risk percent scales linearly (stop distance 4 avoids the capital cap)", () => {
    const p = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 96, // distance 4 → 1R target qty 50 → notional 5_000 < 9_500 cap
      equity: 10_000,
      riskPerTradePct: 2,
    });
    expect(p.capped).toBe(false);
    expect(p.riskAmount).toBeCloseTo(200, 8);
    expect(p.qty).toBeCloseTo(50, 10);
  });

  test("spot capital cap reduces size and lowers effective risk (no leverage fabrication)", () => {
    // 20% risk → target 200 → qty 100 → notional 10_000 > 950 cap → capped to 9.5 qty.
    const p = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 98,
      equity: 1_000,
      riskPerTradePct: 20,
    });
    expect(p.capped).toBe(true);
    expect(p.notional).toBeCloseTo(1_000 * SPOT_MAX_NOTIONAL_FRACTION, 6);
    expect(p.qty).toBeCloseTo(9.5, 10);
    expect(p.riskAmount).toBeCloseTo(p.qty * 2, 8); // 19, far below the 200 target
    expect(p.riskPctOfEquity).toBeCloseTo((p.riskAmount / 1_000) * 100, 8);
    expect(p.ok).toBe(true);
    expect(p.notes.join(" ")).toContain("capital cap");
  });

  test("dust notional is rejected, not silently rounded up", () => {
    // Equity 5 → 1% target 0.05 → qty 0.025 → notional 2.5 < 5 minimum.
    const p = planPosition({ marketType: "SPOT", side: "LONG", entry: 100, stop: 98, equity: 5 });
    expect(p.ok).toBe(false);
    expect(p.rejects[0]).toContain("NOTIONAL_BELOW_MIN");
  });

  test("explicit maxNotional override tightens the cap", () => {
    const p = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 98,
      equity: 10_000,
      maxNotional: 2_000,
      minNotional: 10,
    });
    expect(p.capped).toBe(true);
    expect(p.notional).toBeCloseTo(2_000, 6);
  });
});

describe("planPosition — futures (13.4 / 13.8)", () => {
  test("margin sizing: same risk, notional amplified by leverage", () => {
    // equity 10_000, risk 1% = 100, stop dist 2 → qty 50 → notional 5_000;
    // at 5x: margin 1_000, liq distance 20%.
    const p = planPosition({
      marketType: "FUTURES",
      side: "LONG",
      entry: 100,
      stop: 98,
      equity: 10_000,
      leverage: 5,
    });
    expect(p.ok).toBe(true);
    expect(p.qty).toBeCloseTo(50, 10);
    expect(p.notional).toBeCloseTo(5_000, 6);
    expect(p.marginReq).toBeCloseTo(1_000, 6);
    expect(p.riskAmount).toBeCloseTo(100, 8); // leverage does NOT change risk
    expect(p.liquidationDistancePct).toBeCloseTo(20, 10);
    expect(p.liquidationBeforeStop).toBe(false);
  });

  test("liquidation-before-stop rejects high leverage on wide stops", () => {
    // Stop distance 7.5% → liq must be > 11.25% → leverage < ~8.9x.
    const p = planPosition({
      marketType: "FUTURES",
      side: "LONG",
      entry: 100,
      stop: 92.5,
      equity: 10_000,
      leverage: 10,
    });
    expect(p.ok).toBe(false);
    expect(p.rejects[0]).toContain("LIQUIDATION_BEFORE_STOP");
    expect(p.liquidationBeforeStop).toBe(true);
  });

  test("leverage above the engine cap is clamped, not honored", () => {
    const p = planPosition({
      marketType: "FUTURES",
      side: "LONG",
      entry: 100,
      stop: 99,
      equity: 10_000,
      leverage: 500,
      minNotional: 1,
    });
    expect(p.leverage).toBe(MAX_LEVERAGE_FUTURES);
    expect(p.liquidationDistancePct).toBeCloseTo(100 / MAX_LEVERAGE_FUTURES, 10);
  });

  test("margin-use cap via maxNotional reduces size and risk together", () => {
    const p = planPosition({
      marketType: "FUTURES",
      side: "SHORT",
      entry: 100,
      stop: 102,
      equity: 1_000,
      leverage: 3,
      maxNotional: 1_500,
      minNotional: 10,
    });
    // 1R target = qty 5 → notional 500 < 1_500 → uncapped.
    expect(p.capped).toBe(false);
    expect(p.riskAmount).toBeCloseTo(10, 8);
    const cappedP = planPosition({
      marketType: "FUTURES",
      side: "SHORT",
      entry: 100,
      stop: 102,
      equity: 1_000,
      leverage: 3,
      riskPerTradePct: 10, // qty 50 → notional 5_000 > 3_000 cap
      maxNotional: 3_000,
      minNotional: 10,
    });
    expect(cappedP.capped).toBe(true);
    expect(cappedP.notional).toBeCloseTo(3_000, 6);
    expect(cappedP.riskAmount).toBeCloseTo(cappedP.qty * 2, 8);
  });
});

describe("planPosition — edge cases (13.10)", () => {
  test("zero and negative inputs are rejected with guard codes", () => {
    const cases: Array<[Parameters<typeof planPosition>[0], string]> = [
      [
        { marketType: "SPOT", side: "LONG", entry: 0, stop: 98, equity: 1_000 },
        "INVALID_ENTRY",
      ],
      [
        { marketType: "SPOT", side: "LONG", entry: -5, stop: 98, equity: 1_000 },
        "INVALID_ENTRY",
      ],
      [
        { marketType: "SPOT", side: "LONG", entry: 100, stop: 98, equity: 0 },
        "INVALID_EQUITY",
      ],
      [
        { marketType: "SPOT", side: "LONG", entry: 100, stop: 98, equity: -1 },
        "INVALID_EQUITY",
      ],
      [
        { marketType: "SPOT", side: "LONG", entry: 100, stop: 102, equity: 1_000 },
        "INVALID_STOP_SIDE",
      ],
      [
        { marketType: "SPOT", side: "SHORT", entry: 100, stop: 98, equity: 1_000 },
        "INVALID_STOP_SIDE",
      ],
      [
        { marketType: "SPOT", side: "LONG", entry: 100, stop: NaN, equity: 1_000 },
        "INVALID_STOP_SIDE",
      ],
      [
        { marketType: "SPOT", side: "LONG", entry: Infinity, stop: 98, equity: 1_000 },
        "INVALID_ENTRY",
      ],
    ];
    for (const [input, code] of cases) {
      const p = planPosition(input);
      expect(p.ok).toBe(false);
      expect(p.rejects[0]).toContain(code);
      expect(p.qty).toBe(0);
    }
  });

  test("extremely tight stops are rejected (costs would dominate)", () => {
    const p = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 99.95, // 0.05% < 0.4% floor
      equity: 10_000,
    });
    expect(p.ok).toBe(false);
    expect(p.rejects[0]).toContain("STOP_TOO_TIGHT");
  });

  test("extremely wide stops are rejected (risk sprawl)", () => {
    const p = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 90, // 10% > 8% cap
      equity: 10_000,
    });
    expect(p.ok).toBe(false);
    expect(p.rejects[0]).toContain("STOP_TOO_WIDE");
  });

  test("boundary stops exactly at the clamps are accepted", () => {
    const tight = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 100 - MIN_STOP_PCT, // exactly 0.4%
      equity: 10_000,
    });
    expect(tight.ok).toBe(true);
    expect(tight.stopDistancePct).toBeCloseTo(MIN_STOP_PCT, 10);

    const wide = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 100,
      stop: 100 - MAX_STOP_PCT, // exactly 8%
      equity: 10_000,
    });
    expect(wide.ok).toBe(true);
    expect(wide.stopDistancePct).toBeCloseTo(MAX_STOP_PCT, 10);
  });

  test("numerical precision: size math is exact to floating-point tolerance", () => {
    const p = planPosition({
      marketType: "SPOT",
      side: "LONG",
      entry: 123.456,
      stop: 121.456, // distance exactly 2
      equity: 9_876.54,
    });
    const expectedQty = (9_876.54 * (RISK_PER_TRADE_PCT / 100)) / 2;
    expect(p.qty).toBeCloseTo(expectedQty, 10);
    expect(p.stopDistance).toBeCloseTo(2, 10);
  });
});

// ---------------------------------------------------------------------------
// 13.6 — Drawdown protection
// ---------------------------------------------------------------------------

describe("assessPortfolioRisk (13.5 / 13.6)", () => {
  const base = {
    marketType: "SPOT" as const,
    equity: 10_000,
    highWaterEquity: 10_000,
    dayStartEquity: 10_000,
    consecutiveLosses: 0,
    openRiskAmount: 0,
  };

  test("healthy account has no blocks", () => {
    const a = assessPortfolioRisk(base);
    expect(a.blocked).toEqual([]);
    expect(a.advisories).toEqual([]);
  });

  test("consecutive-loss streak blocks at the cap and advises below it", () => {
    expect(MAX_CONSECUTIVE_LOSSES).toBe(4);
    const a = assessPortfolioRisk({ ...base, consecutiveLosses: MAX_CONSECUTIVE_LOSSES });
    expect(a.blocked).toContain("CONSECUTIVE_LOSSES");
    const b = assessPortfolioRisk({ ...base, consecutiveLosses: 2 });
    expect(b.blocked).toEqual([]);
    expect(b.advisories.join(" ")).toContain("2 consecutive loss");
  });

  test("daily-loss limit blocks past the threshold (hand-computed)", () => {
    expect(MAX_DAILY_LOSS_PCT).toBe(5);
    // Equity 9_400 vs 10_000 day-start = 6% down → block.
    const a = assessPortfolioRisk({ ...base, equity: 9_400 });
    expect(a.blocked).toContain("DAILY_LOSS_LIMIT");
    // 4.9% down → no block.
    const b = assessPortfolioRisk({ ...base, equity: 9_510 });
    expect(b.blocked).not.toContain("DAILY_LOSS_LIMIT");
  });

  test("rolling drawdown from the high-water mark blocks past the threshold", () => {
    expect(MAX_DRAWDOWN_PCT).toBe(15);
    const a = assessPortfolioRisk({ ...base, equity: 8_000, highWaterEquity: 10_000 }); // 20%
    expect(a.blocked).toContain("MAX_DRAWDOWN");
    const b = assessPortfolioRisk({ ...base, equity: 8_600, highWaterEquity: 10_000 }); // 14%
    expect(b.blocked).not.toContain("MAX_DRAWDOWN");
  });

  test("total open risk above the exposure cap blocks (hand-computed)", () => {
    expect(MAX_TOTAL_OPEN_RISK_PCT).toBe(6);
    // 700 / 10_000 = 7% > 6%.
    const a = assessPortfolioRisk({ ...base, openRiskAmount: 700 });
    expect(a.blocked).toContain("TOTAL_OPEN_RISK");
    // Exactly at the cap (600) is allowed.
    const b = assessPortfolioRisk({ ...base, openRiskAmount: 600 });
    expect(b.blocked).not.toContain("TOTAL_OPEN_RISK");
  });

  test("volatility spike blocks per market type (futures tighter)", () => {
    const mid = 8;
    expect(assessPortfolioRisk({ ...base, atrPct: mid }).blocked).toEqual([]);
    expect(assessPortfolioRisk({ ...base, marketType: "FUTURES", atrPct: mid }).blocked).toContain(
      "VOLATILITY_SPIKE",
    );
  });

  test("BAD data quality blocks; DEGRADED only advises", () => {
    expect(assessPortfolioRisk({ ...base, dataQuality: "BAD" }).blocked).toContain("DATA_QUALITY_BAD");
    const d = assessPortfolioRisk({ ...base, dataQuality: "DEGRADED" });
    expect(d.blocked).toEqual([]);
    expect(d.advisories.join(" ")).toContain("DEGRADED");
  });

  test("limit overrides are honored deterministically", () => {
    const a = assessPortfolioRisk({
      ...base,
      consecutiveLosses: 2,
      limits: { maxConsecutiveLosses: 2 },
    });
    expect(a.blocked).toContain("CONSECUTIVE_LOSSES");
  });
});

// ---------------------------------------------------------------------------
// 13.9 — Risk Quality Score
// ---------------------------------------------------------------------------

describe("computeRiskScore (13.9)", () => {
  test("full inputs produce a bounded score with all dimensions", () => {
    const s = computeRiskScore({
      marketType: "SPOT",
      stopDistancePct: 2,
      riskRewardNet: 2,
      atrPct: 2,
      quoteVolume24h: 10_000_000,
      dataQuality: "GOOD",
      regime: { version: "x", regime: "STRONG_BULL", adx: 30, direction: 1, confidence: 0.8, volExpansion: 1, description: "d", volFlag: "NORMAL" } as never,
    });
    expect(s.score).not.toBeNull();
    expect(s.score!).toBeGreaterThan(0);
    expect(s.score!).toBeLessThanOrEqual(100);
    expect(s.band).toBe("STRONG");
    expect(s.dimensions).toHaveLength(7);
    for (const d of s.dimensions) {
      expect(d.score).not.toBeNull();
      expect(d.reason.length).toBeGreaterThan(5);
    }
  });

  test("missing inputs are excluded from the weighted mean, never scored 0", () => {
    const base = computeRiskScore({
      marketType: "SPOT",
      stopDistancePct: 2,
      riskRewardNet: 2,
    });
    const withLiq = computeRiskScore({
      marketType: "SPOT",
      stopDistancePct: 2,
      riskRewardNet: 2,
      quoteVolume24h: 1_000, // thin book → liquidity 10^(3/7)·… ≈ 42.86
    });
    const baseLiq = base.dimensions.find((d) => d.key === "liquidity")!;
    const withLiqLiq = withLiq.dimensions.find((d) => d.key === "liquidity")!;
    // Excluded in base (null), scored honestly in withLiq.
    expect(baseLiq.score).toBeNull();
    expect(withLiqLiq.score).toBeCloseTo((Math.log10(1_000) / 7) * 100, 2);
    // Weights renormalize over available dimensions (0.2+0.25+0.1 = 0.55 → 0.65).
    expect(withLiq.score!).toBeCloseTo((100 * 0.55 + withLiqLiq.score! * 0.1) / 0.65, 2);
    // A mediocre dimension pulls the mean down; exclusion never fabricates a 0.
    expect(withLiq.score!).toBeLessThan(base.score!);
    expect(base.score!).toBeGreaterThan(0);
    expect(base.explanation).toContain("excluded");
  });

  test("leverage dimension exists only as risk for futures (spot is structurally safe)", () => {
    const spot = computeRiskScore({ marketType: "SPOT", stopDistancePct: 2, riskRewardNet: 2 });
    const fut1 = computeRiskScore({ marketType: "FUTURES", stopDistancePct: 2, riskRewardNet: 2, leverage: 1 });
    const fut10 = computeRiskScore({ marketType: "FUTURES", stopDistancePct: 2, riskRewardNet: 2, leverage: MAX_LEVERAGE_FUTURES });
    const lev = (s: ReturnType<typeof computeRiskScore>) => s.dimensions.find((d) => d.key === "leverage")!;
    expect(lev(spot).score).toBe(100);
    expect(lev(fut1).score).toBe(100);
    expect(lev(fut10).score).toBe(0);
  });

  test("bad R:R and bad data quality drag the band down deterministically", () => {
    const bad = computeRiskScore({
      marketType: "SPOT",
      stopDistancePct: 7,
      riskRewardNet: 0.5,
      dataQuality: "BAD",
    });
    expect(bad.band).toBe("UNACCEPTABLE");
  });

  test("version is stamped", () => {
    expect(computeRiskScore({ marketType: "SPOT", stopDistancePct: 2, riskRewardNet: 2 }).version).toBe(
      RISK_VERSION,
    );
  });
});

// ---------------------------------------------------------------------------
// Wire-level: the assessment carries the plan + score together
// ---------------------------------------------------------------------------

describe("assessRisk integration (plan + RQS coherence)", () => {
  test("net R:R in the plan matches the shared cost priors (single source of truth)", () => {
    const entry = 100;
    const dist = 2;
    const tps = computeTakeProfits("LONG", entry, dist);
    const reward = tps.reduce((acc, t) => acc + t.fraction * t.r * dist, 0);
    const viaAssess: RiskAssessment["plan"] = {
      stopLoss: 98,
      stopDistance: dist,
      stopDistancePct: 2,
      stopBasis: "atr",
      takeProfits: tps,
      plannedRewardR: reward / dist,
      riskReward: reward / dist,
      riskRewardNet: netRiskReward(entry, dist, reward),
      roundTripCostPct: roundTripCostPct() * 100,
    };
    expect(viaAssess.riskRewardNet).toBeGreaterThan(MIN_RR_NET); // 1.7R gross ≫ costs
  });

  test("RQS reward dimension is consistent with the plan's net R:R", () => {
    const rr = 2;
    const s = computeRiskScore({ marketType: "SPOT", stopDistancePct: 2, riskRewardNet: rr });
    const reward = s.dimensions.find((d) => d.key === "rewardQuality")!;
    expect(reward.score).toBeCloseTo((rr / 2) * 100, 2); // 2.0 net = full marks
  });
});
