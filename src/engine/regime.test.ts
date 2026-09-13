// Phase 4 unit tests — regime detection and the risk engine.
// Expectations are hand-computed, not implementation snapshots.
// Updated for Master Phase 13 (risk engine v1.0.0): structure/ATR stops,
// TP ladder, plan analytics, RQS, and the liquidation-before-stop guard.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import { assessRegime, volatilityFlag, REGIME_VERSION, ATR_ELEVATED_VOL_PCT, ATR_EXTREME_VOL_PCT, ADX_RANGING, ADX_STRONG, type RegimeAssessment } from "./regime";
import {
  assessRisk,
  ATR_STOP_MULT,
  MIN_STOP_PCT,
  MAX_STOP_PCT,
  MIN_RR_NET,
  TP_R_MULTIPLES,
  TP_FRACTIONS,
  LIQ_PROXIMITY_GUARD_PCT,
  LIQ_BEFORE_STOP_MARGIN,
  MAX_LEVERAGE,
  MAX_ATR_PCT,
  MAX_ATR_PCT_FUTURES,
  MIN_REGIME_CONFIDENCE,
  RISK_VERSION,
} from "./risk";
import { computeFeatures, type FeatureSet } from "./features";
import type { Candle } from "./indicators";

const HOUR = 3_600_000;
const T0 = 1_700_000_000_000;

function mk(i: number, open: number, close: number, volume = 1000): Candle {
  return {
    time: T0 + i * HOUR,
    open,
    high: Math.max(open, close) + 0.5,
    low: Math.min(open, close) - 0.5,
    close,
    volume,
  };
}

/** Zero-mean sinusoid: RANGING-like (low ADX, balanced flow). */
function sineWave(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const px = 100 + 2 * Math.sin((i * Math.PI) / 6);
    const prev = i === 0 ? 100 : 100 + 2 * Math.sin(((i - 1) * Math.PI) / 6);
    return mk(i, prev, px, 1000);
  });
}

/** Linear strong uptrend: high ADX, positive direction consensus. */
function rising(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => mk(i, 100 + i * 0.5, 100.5 + i * 0.5, 1000 + i));
}

/** Linear strong downtrend: high ADX, negative direction consensus. */
function falling(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => mk(i, 200 - i * 0.5, 199.5 - i * 0.5, 1000 + i));
}

const featsOf = (cs: Candle[]): FeatureSet => {
  const f = computeFeatures(cs);
  if (!f) throw new Error("fixture too short");
  return f;
};


const regimeOf = (f: FeatureSet): RegimeAssessment => assessRegime(f);

describe("volatilityFlag (documented ATR% priors)", () => {
  test("thresholds are ordered and flags map correctly", () => {
    expect(ATR_ELEVATED_VOL_PCT).toBeLessThan(ATR_EXTREME_VOL_PCT);
    expect(volatilityFlag(0.5)).toBe("NORMAL");
    expect(volatilityFlag(ATR_ELEVATED_VOL_PCT)).toBe("ELEVATED");
    expect(volatilityFlag(ATR_EXTREME_VOL_PCT)).toBe("EXTREME");
    expect(volatilityFlag(99)).toBe("EXTREME");
  });
});

describe("assessRegime (spec §21)", () => {
  test("strong uptrend → STRONG_BULL with positive direction", () => {
    const r = regimeOf(featsOf(rising(80)));
    expect(r.regime).toBe("STRONG_BULL");
    expect(r.direction).toBeGreaterThan(0);
    expect(r.confidence).toBeGreaterThan(0);
    expect(r.version).toBe(REGIME_VERSION);
  });

  test("strong downtrend → STRONG_BEAR with negative direction", () => {
    const r = regimeOf(featsOf(falling(80)));
    expect(r.regime).toBe("STRONG_BEAR");
    expect(r.direction).toBeLessThan(0);
  });

  test("zero-mean sinusoid → RANGING (low ADX) with zero directional confidence", () => {
    const r = regimeOf(featsOf(sineWave(80)));
    expect(r.regime).toBe("RANGING");
    expect(r.confidence).toBe(0);
  });

  test("RANGING triggers exactly at the ADX prior boundary", () => {
    // Force ADX below the prior with a synthetic feature set (boundary pin).
    const base = featsOf(rising(80));
    const boundary: FeatureSet = { ...base, values: { ...base.values, adx14: ADX_RANGING - 0.1 } };
    expect(assessRegime(boundary).regime).toBe("RANGING");
    const justAbove: FeatureSet = { ...base, values: { ...base.values, adx14: ADX_RANGING + 0.1, diSpread: 0.1, emaStackSpreadPct: 0.01, structureBias: 0 } };
    // Just above the boundary with tiny direction → WEAK, not RANGING.
    expect(["WEAK_BULL", "WEAK_BEAR"]).toContain(assessRegime(justAbove).regime);
  });

  test("STRONG qualification needs ADX ≥ ADX_STRONG or |direction| ≥ 0.5", () => {
    const base = featsOf(rising(80));
    // Moderate ADX but direction forced high → STRONG via direction.
    const dirStrong: FeatureSet = { ...base, values: { ...base.values, adx14: 25, diSpread: 60, emaStackSpreadPct: 0.9, structureBias: 1 } };
    expect(assessRegime(dirStrong).regime).toBe("STRONG_BULL");
    // High ADX but direction forced tiny → STRONG via ADX.
    const adxStrong: FeatureSet = { ...base, values: { ...base.values, adx14: ADX_STRONG, diSpread: 5, emaStackSpreadPct: 0.05, structureBias: 0 } };
    expect(assessRegime(adxStrong).regime).toBe("STRONG_BULL");
  });

  test("volExpansion is ATR% / realized-vol% (ratio semantics)", () => {
    const base = featsOf(rising(80));
    const f: FeatureSet = {
      ...base,
      values: { ...base.values, atrPct: 4, realizedVolPct: 2 },
    };
    expect(assessRegime(f).volExpansion).toBe(2);
  });

  test("description is human-readable and non-empty (explainability)", () => {
    const r = regimeOf(featsOf(rising(80)));
    expect(r.description.length).toBeGreaterThan(10);
  });
});

describe("assessRisk — spot (spec §23 / Master Phase 13)", () => {
  test("LONG with healthy regime is APPROVED with hand-computed SL/TP plan", () => {
    const cs = rising(80);
    const f = featsOf(cs);
    const price = 139.5; // cs[79].close = 100 + 79*0.5 + 0.5
    const risk = assessRisk({ marketType: "SPOT", price, features: f, regime: assessRegime(f) }, "LONG");
    expect(risk.verdict).toBe("APPROVED");
    expect(risk.rejects).toHaveLength(0);
    // Stop distance = ATR_STOP_MULT × ATR from the feature vector (the swing
    // lows recede monotonically and no candles are passed, so the ATR anchor
    // applies with no structure widening).
    const dist = (f.values.atrPct / 100) * price * ATR_STOP_MULT;
    expect(risk.stopLoss).toBeCloseTo(price - dist, 2);
    expect(risk.takeProfit).toBeCloseTo(price + dist, 2); // backward-compat field = TP1
    expect(risk.riskReward).toBeCloseTo(1.7, 5); // 0.5·1R + 0.3·2R + 0.2·3R
    expect(risk.liquidationDistancePct).toBeNull(); // spot has no liquidation
    // Master Phase 13 plan analytics
    expect(risk.plan).not.toBeNull();
    expect(risk.plan!.stopBasis).toBe("atr");
    expect(risk.plan!.stopDistance).toBeCloseTo(dist, 3); // plan distances are r4-rounded
    expect(risk.plan!.stopDistancePct).toBeCloseTo((dist / price) * 100, 2);
    expect(risk.plan!.takeProfits.map((t) => t.r)).toEqual([...TP_R_MULTIPLES]);
    expect(risk.plan!.takeProfits.map((t) => t.fraction)).toEqual([...TP_FRACTIONS]);
    expect(risk.plan!.takeProfits[0].price).toBeCloseTo(price + 1 * dist, 2);
    expect(risk.plan!.takeProfits[1].price).toBeCloseTo(price + 2 * dist, 2);
    expect(risk.plan!.takeProfits[2].price).toBeCloseTo(price + 3 * dist, 2);
    expect(risk.plan!.riskRewardNet).toBeGreaterThan(MIN_RR_NET);
    expect(risk.plan!.stopDistancePct).toBeGreaterThanOrEqual(MIN_STOP_PCT);
    expect(risk.plan!.stopDistancePct).toBeLessThanOrEqual(MAX_STOP_PCT);
  });

  test("RQS is attached to entries with explainable dimensions (13.9)", () => {
    const f = featsOf(rising(80));
    const risk = assessRisk({ marketType: "SPOT", price: 139.5, features: f, regime: assessRegime(f) }, "LONG");
    expect(risk.riskScore).not.toBeNull();
    expect(risk.riskScore!.score).not.toBeNull();
    expect(risk.riskScore!.band).toBeDefined();
    const keys = risk.riskScore!.dimensions.map((d) => d.key);
    for (const k of [
      "stopQuality",
      "rewardQuality",
      "volatility",
      "liquidity",
      "leverage",
      "dataQuality",
      "regimeSuitability",
    ]) {
      expect(keys).toContain(k);
    }
    // Unavailable inputs are excluded from the weighted mean, never scored as 0.
    const bare = assessRisk({ marketType: "SPOT", price: 100 }, "LONG");
    const vol = bare.riskScore!.dimensions.find((d) => d.key === "volatility")!;
    expect(vol.score).toBeNull();
    expect(bare.riskScore!.explanation).toContain("excluded");
    // Non-directional candidates carry no plan and no RQS.
    const hold = assessRisk({ marketType: "SPOT", price: 100 }, "HOLD");
    expect(hold.plan).toBeNull();
    expect(hold.riskScore).toBeNull();
  });

  test("SHORT SL/TP are mirrored above/below price", () => {
    const cs = falling(80);
    const f = featsOf(cs);
    const price = 160.5; // 200 − 79*0.5 − 0.5
    const risk = assessRisk({ marketType: "SPOT", price, features: f, regime: assessRegime(f) }, "SHORT");
    // Stop distance from the feature ATR, mirrored above the entry.
    const dist = (f.values.atrPct / 100) * price * ATR_STOP_MULT;
    expect(risk.stopLoss).toBeCloseTo(price + dist, 2);
    expect(risk.takeProfit).toBeCloseTo(price - dist, 2);
    expect(risk.plan!.stopBasis).toBe("atr");
    expect(risk.plan!.stopDistance).toBeCloseTo(dist, 3); // plan distances are r4-rounded
    expect(risk.plan!.takeProfits[2].price).toBeCloseTo(price - 3 * dist, 2);
  });

  test("non-directional sides are never APPROVED", () => {
    for (const side of ["HOLD", "EXIT", "NEUTRAL"] as const) {
      const risk = assessRisk({ marketType: "SPOT", price: 100 }, side);
      expect(risk.verdict).toBe("REJECTED");
      expect(risk.stopLoss).toBeNull();
    }
  });

  test("extreme volatility blocks the entry", () => {
    const f = featsOf(rising(80));
    const highVol: FeatureSet = { ...f, values: { ...f.values, atrPct: MAX_ATR_PCT + 0.1 } };
    const risk = assessRisk({ marketType: "SPOT", price: 100, features: highVol, regime: assessRegime(f) }, "LONG");
    expect(risk.rejects).toContain("VOLATILITY_TOO_HIGH");
    expect(risk.verdict).toBe("REJECTED");
  });

  test("missing feature vector degrades gracefully (no crash, no false reject)", () => {
    const risk = assessRisk({ marketType: "SPOT", price: 100 }, "LONG");
    expect(risk.verdict).toBe("APPROVED");
    expect(risk.stopLoss).not.toBeNull();
  });

  test("RANGING regime is advisory, not a hard reject", () => {
    const f = featsOf(sineWave(80));
    const risk = assessRisk({ marketType: "SPOT", price: 100, features: f, regime: assessRegime(f) }, "LONG");
    expect(risk.rejects).not.toContain("REGIME_CONFIDENCE_TOO_LOW");
  });

  test("low-confidence regime rejects the entry", () => {
    const f = featsOf(rising(80));
    const lowConf: FeatureSet = { ...f, values: { ...f.values, adx14: ADX_RANGING + 1, diSpread: 2, emaStackSpreadPct: 0.02, structureBias: 0 } };
    const regime = assessRegime(lowConf);
    expect(regime.confidence).toBeLessThan(MIN_REGIME_CONFIDENCE);
    const risk = assessRisk({ marketType: "SPOT", price: 100, features: lowConf, regime }, "LONG");
    expect(risk.rejects).toContain("REGIME_CONFIDENCE_TOO_LOW");
    expect(risk.verdict).toBe("REJECTED");
  });

  test("every guard has a human-readable reason (explainability)", () => {
    const risk = assessRisk({ marketType: "SPOT", price: 100 }, "LONG");
    expect(risk.reasons.length).toBeGreaterThan(0);
    for (const r of risk.reasons) expect(r.length).toBeGreaterThan(5);
  });
});

describe("assessRisk — futures", () => {
  test("1x leverage with healthy regime is APPROVED and reports liquidation distance 100%", () => {
    const f = featsOf(rising(80));
    const risk = assessRisk({ marketType: "FUTURES", price: 100, leverage: 1, features: f, regime: assessRegime(f) }, "LONG");
    expect(risk.verdict).toBe("APPROVED");
    expect(risk.liquidationDistancePct).toBe(100);
  });

  test("leverage at the guard boundary rejects exactly as designed", () => {
    const f = featsOf(rising(80));
    // lev = 100/3 = 33.33 → distance = 3% → at the guard → rejected
    const risk = assessRisk({ marketType: "FUTURES", price: 100, leverage: 100 / LIQ_PROXIMITY_GUARD_PCT, features: f, regime: assessRegime(f) }, "LONG");
    expect(risk.liquidationDistancePct).toBe(LIQ_PROXIMITY_GUARD_PCT);
    expect(risk.rejects).toContain("LIQUIDATION_PROXIMITY");
    // Lev just below the boundary → distance > guard → approved. Fixture ATR
    // = 1.0 at price 100 → stop distance 1.5%; liq 5% at 20x > 1.5 × 1.5%,
    // so the 13.8 liquidation-before-stop guard must NOT fire here.
    const ok = assessRisk({ marketType: "FUTURES", price: 100, leverage: 20, features: f, regime: assessRegime(f) }, "LONG");
    expect(ok.rejects).not.toContain("LIQUIDATION_PROXIMITY");
    expect(ok.rejects).not.toContain("LIQUIDATION_BEFORE_STOP");
    expect(ok.verdict).toBe("APPROVED");
  });

  test("leverage is clamped to [1, 125]", () => {
    const f = featsOf(rising(80));
    const over = assessRisk({ marketType: "FUTURES", price: 100, leverage: 500, features: f, regime: assessRegime(f) }, "LONG");
    expect(over.liquidationDistancePct).toBeCloseTo(100 / MAX_LEVERAGE, 6);
    const zero = assessRisk({ marketType: "FUTURES", price: 100, leverage: 0, features: f, regime: assessRegime(f) }, "SHORT");
    expect(zero.liquidationDistancePct).toBe(100); // clamped to 1x
  });

  test("futures volatility cap is tighter than spot", () => {
    expect(MAX_ATR_PCT_FUTURES).toBeLessThan(MAX_ATR_PCT);
    const f = featsOf(rising(80));
    const mid: FeatureSet = { ...f, values: { ...f.values, atrPct: (MAX_ATR_PCT + MAX_ATR_PCT_FUTURES) / 2 } };
    const spotRisk = assessRisk({ marketType: "SPOT", price: 100, features: mid }, "LONG");
    const futRisk = assessRisk({ marketType: "FUTURES", price: 100, leverage: 1, features: mid }, "LONG");
    expect(spotRisk.verdict).toBe("APPROVED");
    expect(futRisk.rejects).toContain("VOLATILITY_TOO_HIGH");
  });

  test("liquidation guard applies to SHORT entries too", () => {
    const f = featsOf(falling(80));
    const risk = assessRisk({ marketType: "FUTURES", price: 100, leverage: MAX_LEVERAGE, features: f, regime: assessRegime(f) }, "SHORT");
    expect(risk.rejects).toContain("LIQUIDATION_PROXIMITY");
  });

  test("liquidation-before-stop guard rejects wide stops at high leverage (13.8)", () => {
    const f = featsOf(rising(80));
    // atrPct 5 → atrAbs 5 at price 100 → ATR stop distance 7.5% (< 8% cap).
    const wide: FeatureSet = { ...f, values: { ...f.values, atrPct: 5 } };
    // 20x → liq distance 5% ≤ 1.5 × 7.5% → liquidation would precede the stop.
    const risk = assessRisk(
      { marketType: "FUTURES", price: 100, leverage: 20, features: wide, regime: assessRegime(f) },
      "LONG",
    );
    expect(risk.rejects).toContain("LIQUIDATION_BEFORE_STOP");
    expect(risk.plan!.stopDistancePct).toBeCloseTo(7.5, 2);
    expect(risk.verdict).toBe("REJECTED");
    // Same wide stop at 2x → liq 50% ≫ 1.5 × stop → no guard fires.
    const ok = assessRisk(
      { marketType: "FUTURES", price: 100, leverage: 2, features: wide, regime: assessRegime(f) },
      "LONG",
    );
    expect(ok.rejects).not.toContain("LIQUIDATION_BEFORE_STOP");
    expect(ok.verdict).toBe("APPROVED");
    // The guard margin constant is exactly what separates the two cases.
    expect(LIQ_BEFORE_STOP_MARGIN).toBe(1.5);
  });
});

describe("versioning (spec §44)", () => {
  test("risk assessment carries its version", () => {
    const risk = assessRisk({ marketType: "SPOT", price: 100 }, "LONG");
    expect(risk.version).toBe(RISK_VERSION);
    expect(RISK_VERSION).toMatch(/^risk-/);
  });
});
