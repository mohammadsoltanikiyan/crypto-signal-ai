// Phase 3 unit tests — feature engine: normalization, metadata integrity,
// point-in-time safety, and redundancy math. Expectations are hand-computed.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  computeFeatures,
  correlation,
  FEATURE_LOOKBACK_NEEDED,
  FEATURE_NAMES,
  FEATURE_REGISTRY,
  redundancyReport,
  type FeatureName,
} from "./features";
import { adx, bollinger, mfi, stochK, type Candle } from "./indicators";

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

/** Zigzag series around 100 with ±2 swings — real structure, real flow. */
function zigzag(n: number): Candle[] {
  const out: Candle[] = [];
  let i = 0;
  let px = 100;
  while (out.length < n) {
    for (let k = 0; k < 6 && out.length < n; k++) {
      const close = px + 0.5;
      out.push(mk(i++, px, close, 1000 + (k % 3) * 200));
      px = close;
    }
    for (let k = 0; k < 6 && out.length < n; k++) {
      const close = px - 0.5;
      out.push(mk(i++, px, close, 1200 - (k % 3) * 200));
      px = close;
    }
  }
  return out;
}

/** Constant 100 price, constant volume — every directional feature must be 0/neutral. */
function flat(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => mk(i, 100, 100, 1000));
}

/** Strictly rising 0.5/candle series. */
function rising(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => mk(i, 100 + i * 0.5, 100.5 + i * 0.5, 1000 + i));
}

/** Accelerating (convex) uptrend — MACD histogram > 0 requires curvature. */
function accelerating(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const close = 100 + 0.02 * i * i;
    const open = i === 0 ? 100 : 100 + 0.02 * (i - 1) * (i - 1);
    return mk(i, open, close, 1000 + i);
  });
}

describe("feature metadata registry integrity (spec §9/§10)", () => {
  test("every registered feature is computed by the vector (no orphans)", () => {
    const fs = computeFeatures(zigzag(80));
    expect(fs).not.toBeNull();
    if (!fs) return;
    for (const name of FEATURE_NAMES) {
      expect(name in fs.values).toBe(true);
    }
  });

  test("registry entries are complete and self-consistent", () => {
    for (const f of FEATURE_REGISTRY) {
      expect(f.definition.length).toBeGreaterThan(5);
      expect(f.purpose.length).toBeGreaterThan(5);
      expect(f.normalization.length).toBeGreaterThan(3);
      expect(f.lookback > 0).toBe(true);
      expect(["bullish", "bearish", "magnitude", "neutral"]).toContain(f.expectedDirection);
      expect(["SPOT", "FUTURES"].some((m) => f.marketTypes.includes(m as "SPOT" | "FUTURES"))).toBe(true);
    }
  });

  test("feature names are unique", () => {
    expect(new Set(FEATURE_NAMES).size).toBe(FEATURE_NAMES.length);
  });

  test("trend-strength features are marked magnitude (not directional)", () => {
    const adxMeta = FEATURE_REGISTRY.find((f) => f.name === "adx14");
    expect(adxMeta?.expectedDirection).toBe("magnitude");
  });
});

describe("normalization (spec §12) — hand-computed values", () => {
  test("flat market: directional features are neutral", () => {
    const fs = computeFeatures(flat(80));
    expect(fs).not.toBeNull();
    if (!fs) return;
    const v = fs.values;
    expect(v.emaStackSpreadPct).toBeCloseTo(0, 6);
    expect(v.emaSlopePct).toBeCloseTo(0, 6);
    expect(v.macdHistPct).toBeCloseTo(0, 6);
    expect(v.roc10Pct).toBeCloseTo(0, 6);
    expect(v.rsi14).toBeCloseTo(50, 6);
    expect(v.mfi14).toBeCloseTo(50, 6);
    expect(v.stochK14).toBeCloseTo(50, 6);
    expect(v.obvFlow10).toBeCloseTo(0, 6);
    expect(v.vwapDistPct).toBeCloseTo(0, 6);
    expect(v.structureBias).toBe(0);
    expect(v.breakoutFlag).toBe(0);
    expect(v.volumeRatio30).toBeCloseTo(1, 6);
  });

  test("rising market: directional features are positive", () => {
    const fs = computeFeatures(rising(80));
    expect(fs).not.toBeNull();
    if (!fs) return;
    const v = fs.values;
    expect(v.emaStackSpreadPct).toBeGreaterThan(0);
    expect(v.emaSlopePct).toBeGreaterThan(0);
    // macdHistPct is deliberately NOT asserted positive here: a LINEAR ramp
    // has a constant MACD line → histogram ≈ 0 by construction. The
    // accelerating-market test below covers the positive case on a convex series.
    expect(v.rsi14).toBeGreaterThan(70); // strict uptrend
    expect(v.obvFlow10).toBeGreaterThan(0.9); // every bar up → net flow ≈ +1
    expect(v.vwapDistPct).toBeGreaterThan(0);
    // In this fixture close[i] equals high[i−1] EXACTLY (0.5 step, 0.5 wick)
    // → the close touches the prior high but does not break it → flag 0.
    // (The explicit breakout construction in the point-in-time block covers 1.)
    expect(v.breakoutFlag).toBe(0);
    expect(v.rangePosPct).toBe(100); // close sits at the top of the prior range
  });

  test("accelerating market: MACD histogram is positive (curvature, not slope)", () => {
    const fs = computeFeatures(accelerating(80));
    if (!fs) throw new Error("no features");
    // A linear ramp has a CONSTANT MACD line → histogram ≈ 0. Acceleration
    // is what produces a positive histogram — verified on a convex series.
    expect(fs.values.macdHistPct).toBeGreaterThan(0.01);
    expect(fs.values.emaSlopePct).toBeGreaterThan(0);
  });

  test("atrPct is a percentage of price, not an absolute ATR", () => {
    // Range ±0.5 around close → TR ≈ 1.0 → ATR(14) ≈ 1.0 on price 150 → ≈0.67%
    const cs = rising(80).map((c) => ({ ...c, high: c.close + 0.5, low: c.close - 0.5 }));
    const fs = computeFeatures(cs);
    expect(fs).not.toBeNull();
    if (!fs) return;
    expect(fs.values.atrPct).toBeGreaterThan(0.3);
    expect(fs.values.atrPct).toBeLessThan(1.2);
  });

  test("obvFlow10 is bounded in [−1, 1] and scales with volume", () => {
    const fs = computeFeatures(rising(80));
    if (!fs) throw new Error("no features");
    expect(Math.abs(fs.values.obvFlow10)).toBeLessThanOrEqual(1);
    // 10 consecutive up bars: OBV rises by exactly the 10-bar volume → flow = 1
    expect(fs.values.obvFlow10).toBeCloseTo(1, 6);
  });
});

describe("point-in-time safety (no look-ahead)", () => {
  test("rangePosPct window is EXACTLY the prior 20 bars (trailing, current bar excluded)", () => {
    // Real look-ahead guard for an endpoint-based pure function: pin the
    // window semantics by hand. If the implementation ever centered the
    // window or included the current bar, this hand computation diverges.
    const cs = rising(80);
    const fs = computeFeatures(cs);
    if (!fs) throw new Error("no features");
    const prior = cs.slice(59, 79); // the 20 bars before the last (0..78 tail)
    const hi = Math.max(...prior.map((c) => c.high));
    const lo = Math.min(...prior.map((c) => c.low));
    const price = cs[79].close;
    const expected = ((price - lo) / (hi - lo) - 0.5) * 200;
    expect(fs.values.rangePosPct).toBeCloseTo(expected, 9);
  });

  test("breakoutFlag uses the prior window only (excluding the current bar)", () => {
    // Construct: 60 flat bars at 100, then a bar closing at 101.
    const cs: Candle[] = [];
    for (let i = 0; i < 60; i++) cs.push(mk(i, 100, 100, 1000));
    cs.push(mk(60, 100, 101, 1000));
    const fs = computeFeatures(cs);
    if (!fs) throw new Error("no features");
    expect(fs.values.breakoutFlag).toBe(1);
    // Same construction with the breakout bar REMOVED → flag 0. If the flag
    // depended on the current bar being included in the range, removing it
    // would not change the comparison basis.
    const fsNo = computeFeatures(cs.slice(0, 60));
    if (!fsNo) throw new Error("no features");
    expect(fsNo.values.breakoutFlag).toBe(0);
  });

  test("FEATURE_LOOKBACK_NEEDED covers the greediest feature", () => {
    const maxLookback = Math.max(...FEATURE_REGISTRY.map((f) => f.lookback));
    expect(FEATURE_LOOKBACK_NEEDED).toBeGreaterThanOrEqual(maxLookback);
    expect(computeFeatures(rising(FEATURE_LOOKBACK_NEEDED - 1))).toBeNull();
    expect(computeFeatures(rising(FEATURE_LOOKBACK_NEEDED))).not.toBeNull();
  });
});

describe("new indicator primitives (feature-library foundations)", () => {
  test("adx: strict trend has high ADX and correct DI direction; flat has low ADX", () => {
    const up = rising(80);
    const a = adx(up.map((c) => c.high), up.map((c) => c.low), up.map((c) => c.close), 14);
    expect(a.adx).toBeGreaterThan(40);
    expect(a.diPlus).toBeGreaterThan(a.diMinus);
    const fl = flat(80);
    const f = adx(fl.map((c) => c.high), fl.map((c) => c.low), fl.map((c) => c.close), 14);
    expect(f.adx).toBeLessThan(20);
  });

  test("stochK: close AT the range top → 100, bottom → 0, mid → 50", () => {
    // Explicit fixture: 13 flat candles (high 101 / low 99), then a final
    // candle at the top / bottom / exact midpoint (102) of the 99–110 window.
    const base: Candle[] = Array.from({ length: 14 }, (_, i) => mk(i, 100, 100, 1000));
    const top = [...base.slice(0, 13), { ...mk(13, 100, 110, 1000), high: 110, low: 99 }];
    expect(stochK(top, 14)).toBeCloseTo(100, 9);
    const bottom = [...base.slice(0, 13), { ...mk(13, 100, 99, 1000), high: 101, low: 99 }];
    expect(stochK(bottom, 14)).toBeCloseTo(0, 9);
    const mid = [...base.slice(0, 13), { ...mk(13, 100, 102, 1000), high: 105, low: 99 }];
    expect(stochK(mid, 14)).toBeCloseTo(50, 9);
  });

  test("mfi: all-up flow → 100, flat → 50", () => {
    const up = rising(20);
    expect(mfi(up, 14)).toBe(100);
    expect(mfi(flat(20), 14)).toBeCloseTo(50, 6);
  });

  test("bollinger: width is (upper−lower)/mid×100 and position z is in σ units", () => {
    const cs = rising(30).map((c) => c.close);
    const bb = bollinger(cs, 20, 2);
    expect(bb).not.toBeNull();
    if (!bb) return;
    const mid = cs.slice(-20).reduce((a, b) => a + b, 0) / 20;
    expect(bb.mid).toBeCloseTo(mid, 9);
    expect(bb.widthPct).toBeCloseTo(((bb.upper - bb.lower) / mid) * 100, 9);
    const last = cs[cs.length - 1];
    const sd = Math.sqrt(cs.slice(-20).reduce((a, b) => a + (b - mid) ** 2, 0) / 20);
    expect((last - mid) / (2 * sd)).toBeCloseTo((last - bb.mid) / (bb.upper - bb.mid), 9);
  });
});

describe("correlation and redundancy (spec §10)", () => {
  test("correlation: perfect positive, perfect negative, zero", () => {
    expect(correlation([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 9);
    expect(correlation([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 9);
    // Orthogonal deviation vectors: cov([±1.5,±0.5],[2,−2,−2,2]) = 0 exactly.
    expect(correlation([1, 2, 3, 4], [2, -2, -2, 2])).toBeCloseTo(0, 9);
    expect(correlation([5, 5, 5], [1, 2, 3])).toBe(0); // zero variance
  });

  test("redundancyReport flags only pairs above the threshold", () => {
    // Build synthetic samples where two features are perfectly correlated.
    const samples: Record<FeatureName, number>[] = [];
    for (let i = 0; i < 30; i++) {
      const x = i * 0.1;
      samples.push({
        emaStackSpreadPct: x,
        emaSlopePct: x * 2, // perfectly correlated with emaStackSpreadPct
        adx14: 50 - x, // perfectly anti-correlated
        diSpread: Math.sin(i), // uncorrelated with the ramp
        rsi14: 50 + x,
        macdHistPct: x * 0.5,
        roc10Pct: x * 3,
        stochK14: 50,
        atrPct: 1 + x * 0.01,
        bbWidthPct: 2 + x * 0.01,
        bbPosZ: Math.cos(i),
        realizedVolPct: 10 + x * 0.02,
        volumeRatio30: 1 + x * 0.001,
        mfi14: 50 + x * 0.5,
        obvFlow10: 0.5 + x * 0.001,
        vwapDistPct: x * 0.2,
        structureBias: 1,
        rangePosPct: 100 - x,
        breakoutFlag: 0,
      });
    }
    const pairs = redundancyReport(samples, 0.95);
    const hasEmaPair = pairs.some(
      (p) =>
        (p.a === "emaStackSpreadPct" && p.b === "emaSlopePct") ||
        (p.a === "emaSlopePct" && p.b === "emaStackSpreadPct"),
    );
    expect(hasEmaPair).toBe(true);
    for (const p of pairs) expect(Math.abs(p.r)).toBeGreaterThan(0.95);
  });

  test("redundancyReport with uncorrelated samples flags nothing", () => {
    const samples: Record<FeatureName, number>[] = Array.from({ length: 40 }, (_, i) => ({
      emaStackSpreadPct: Math.sin(i * 1.7),
      emaSlopePct: Math.cos(i * 0.9),
      adx14: Math.sin(i * 0.5 + 1),
      diSpread: Math.cos(i * 2.3),
      rsi14: Math.sin(i * 3.1),
      macdHistPct: Math.cos(i * 1.1),
      roc10Pct: Math.sin(i * 2.7),
      stochK14: Math.cos(i * 0.3),
      atrPct: Math.sin(i * 0.8),
      bbWidthPct: Math.cos(i * 1.9),
      bbPosZ: Math.sin(i * 1.3),
      realizedVolPct: Math.cos(i * 2.9),
      volumeRatio30: Math.sin(i * 0.6),
      mfi14: Math.cos(i * 3.7),
      obvFlow10: Math.sin(i * 1.5),
      vwapDistPct: Math.cos(i * 0.7),
      structureBias: Math.sin(i * 2.1),
      rangePosPct: Math.cos(i * 1.6),
      breakoutFlag: 0,
    }));
    const pairs = redundancyReport(samples, 0.95);
    expect(pairs).toHaveLength(0);
  });
});

describe("feature vector edge cases", () => {
  test("insufficient candles → null (never zeros)", () => {
    expect(computeFeatures(zigzag(39))).toBeNull();
    expect(computeFeatures([])).toBeNull();
  });

  test("every emitted value is finite", () => {
    const fs = computeFeatures(zigzag(120));
    if (!fs) throw new Error("no features");
    for (const name of FEATURE_NAMES) {
      expect(Number.isFinite(fs.values[name])).toBe(true);
    }
  });

  test("featureVersion and timestamp are recorded", () => {
    const cs = zigzag(80);
    const fs = computeFeatures(cs);
    if (!fs) throw new Error("no features");
    expect(fs.featureVersion).toMatch(/^features-/);
    expect(fs.timestamp).toBe(cs[cs.length - 1].time);
    expect(fs.candleCount).toBe(80);
  });
});
