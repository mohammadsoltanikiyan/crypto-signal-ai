// Phase 8 unit tests — bounded adaptive-weight upgrade: time decay, continuous
// shrinkage, versioning. Expectations are HAND-COMPUTED, not implementation
// snapshots (project Rule 2/3).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  adaptiveMultiplier,
  decayFactor,
  shrunkWinRate,
  winProbability,
  HALF_LIFE_MS,
  PRIOR_STRENGTH,
  ADAPTIVE_WEIGHTS_VERSION,
  type AdaptiveWeights,
} from "./adaptive";
import { SPOT_CATEGORIES, STRATEGY_VERSION, SPOT_WEIGHT_VERSION } from "./weightConfig";

const NOW = 1_700_000_000_000; // fixed wall-clock for determinism

describe("phase 8 — decayFactor", () => {
  test("no timestamp (legacy row) → no decay (grandfathered fresh)", () => {
    expect(decayFactor(undefined, NOW)).toBe(1);
  });

  test("fresh row → factor 1", () => {
    expect(decayFactor(NOW, NOW)).toBe(1);
  });

  test("age = half-life → exactly 0.5; two half-lives → 0.25", () => {
    expect(decayFactor(NOW - HALF_LIFE_MS, NOW)).toBeCloseTo(0.5, 12);
    expect(decayFactor(NOW - 2 * HALF_LIFE_MS, NOW)).toBeCloseTo(0.25, 12);
  });

  test("clock skew in the future is clamped to factor 1, never amplifies", () => {
    expect(decayFactor(NOW + 86_400_000, NOW)).toBe(1);
  });
});

describe("phase 8 — shrunkWinRate", () => {
  test("no data → exactly the 0.5 prior", () => {
    expect(shrunkWinRate(undefined, NOW)).toBe(0.5);
  });

  test("3/3 wins (below the old MIN_SAMPLE cliff) → shrunk toward 0.5, above it, bounded by (3+2.5)/(3+5)", () => {
    const rate = shrunkWinRate({ win: 3, loss: 0 }, NOW);
    expect(rate).toBeCloseTo((3 + 0.5 * PRIOR_STRENGTH) / (3 + PRIOR_STRENGTH), 12);
    expect(rate).toBeGreaterThan(0.5);
    expect(rate).toBeLessThan(1);
  });

  test("decay pulls a perfect record back toward the prior", () => {
    const fresh = shrunkWinRate({ win: 10, loss: 0 }, NOW);
    const stale = shrunkWinRate({ win: 10, loss: 0, lastUpdatedAtMs: NOW - 2 * HALF_LIFE_MS }, NOW);
    expect(stale).toBeLessThan(fresh);
    expect(stale).toBeGreaterThan(0.5);
  });

  test("decay is symmetric: 0/10 losses recover upward with age", () => {
    const fresh = shrunkWinRate({ win: 0, loss: 10 }, NOW);
    const stale = shrunkWinRate({ win: 0, loss: 10, lastUpdatedAtMs: NOW - 2 * HALF_LIFE_MS }, NOW);
    expect(stale).toBeGreaterThan(fresh);
    expect(stale).toBeLessThan(0.5);
  });
});

describe("phase 8 — adaptiveMultiplier", () => {
  test("n = 0 → exactly 1.0 (the old hard cliff is gone)", () => {
    expect(adaptiveMultiplier({}, "BTC/USDT", "TREND", NOW)).toBe(1);
    expect(
      adaptiveMultiplier({ "BTC/USDT|TREND": { win: 0, loss: 0 } }, "BTC/USDT", "TREND", NOW),
    ).toBe(1);
  });

  test("no discontinuity at the old MIN_SAMPLE boundary: n=4 vs n=6 gap is small and monotone", () => {
    const four = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 4, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    const six = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 6, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    // Hand-computed: (4+2.5)/9+0.5 = 1.2222… vs (6+2.5)/11+0.5 = 1.2727… → gap 0.0505.
    // The v1 cliff here was a jump of 0.22 (1.0 → 1.2222) at n=5.
    expect(Math.abs(four - six)).toBeLessThan(0.06);
    expect(four).toBeGreaterThan(1);
    expect(six).toBeGreaterThan(four);
  });

  test("hand-computed: 10 fresh wins → (10+2.5)/15 = 0.8(3) → multiplier 1.3(3)", () => {
    const m = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 10, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    expect(m).toBeCloseTo((10 + 0.5 * PRIOR_STRENGTH) / (10 + PRIOR_STRENGTH) + 0.5, 12);
  });

  test("multiplier is bounded in [0.5, 1.5] for extreme evidence", () => {
    const allWin: AdaptiveWeights = { "BTC/USDT|TREND": { win: 100, loss: 0 } };
    const allLoss: AdaptiveWeights = { "BTC/USDT|TREND": { win: 0, loss: 100 } };
    // Hand-computed: (100+2.5)/105 + 0.5 = 1.47619…, strictly inside the ceiling.
    expect(adaptiveMultiplier(allWin, "BTC/USDT", "TREND", NOW)).toBeCloseTo(102.5 / 105 + 0.5, 12);
    expect(adaptiveMultiplier(allLoss, "BTC/USDT", "TREND", NOW)).toBeCloseTo(2.5 / 105 + 0.5, 12);
  });

  test("a 6-month-old perfect record decays toward 1.0 but stays > 1 (monotone, honest)", () => {
    const m = adaptiveMultiplier(
      { "BTC/USDT|TREND": { win: 10, loss: 0, lastUpdatedAtMs: NOW - 26 * 7 * 24 * 3_600_000 } },
      "BTC/USDT",
      "TREND",
      NOW,
    );
    expect(m).toBeGreaterThan(1);
    expect(m).toBeLessThan(1.1);
  });
});

describe("phase 8 — winProbability", () => {
  test("stays within 0–100 for extreme inputs (regression)", () => {
    expect(winProbability({}, "SPOT", "BTC/USDT", 1000, NOW)).toBeLessThanOrEqual(100);
    expect(winProbability({}, "SPOT", "BTC/USDT", -50, NOW)).toBeGreaterThanOrEqual(0);
  });

  test("no feedback anywhere → pure score blend, unchanged from v1 semantics", () => {
    // adaptive = 50 → 0.5·base + 25
    expect(winProbability({}, "SPOT", "BTC/USDT", 60, NOW)).toBeCloseTo(55, 10);
  });

  test("decay reduces a feedback category's influence weight", () => {
    const fresh: AdaptiveWeights = { "BTC/USDT|TREND": { win: 20, loss: 0 } };
    const stale: AdaptiveWeights = {
      "BTC/USDT|TREND": { win: 20, loss: 0, lastUpdatedAtMs: NOW - 4 * HALF_LIFE_MS },
    };
    // Hand-computed: fresh TREND prior (20+2.5)/25 = 0.9, weight 3 → adaptive 65 → p 32.5.
    // Stale (4 half-lives): effWin 1.25, prior 3.75/6.25 = 0.6, weight 1.25 → adaptive 52 → p 26.
    const pFresh = winProbability(fresh, "SPOT", "BTC/USDT", 0, NOW);
    const pStale = winProbability(stale, "SPOT", "BTC/USDT", 0, NOW);
    expect(pStale).toBeLessThan(pFresh); // stale evidence pulls the blend toward neutral
    expect(pStale).toBeGreaterThan(25); // blend side still above neutral for a winning record
  });

  test("unknown categories are simply absent — no contamination (market-type scoping regression)", () => {
    // FUTURES-only category keys must not affect a SPOT probability.
    // With base 0 and no feedback: p = 0.5·0 + 0.5·50 = 25.
    const w: AdaptiveWeights = { "BTC/USDT|FUNDING": { win: 100, loss: 0 } };
    expect(winProbability(w, "SPOT", "BTC/USDT", 0, NOW)).toBeCloseTo(25, 10);
  });

  test("all SPOT categories present → feedback can move the blend off 50", () => {
    const w: AdaptiveWeights = {};
    for (const c of SPOT_CATEGORIES) w[`BTC/USDT|${c}`] = { win: 8, loss: 2 };
    // every prior = (8+2.5)/15 = 0.7 → adaptive 70, base 40 → 0.5·40 + 0.5·70 = 55
    expect(winProbability(w, "SPOT", "BTC/USDT", 40, NOW)).toBeCloseTo(55, 6);
  });
});

describe("phase 8 — versioning", () => {
  test("adaptive layer and strategy/weight versions are bumped together", () => {
    expect(ADAPTIVE_WEIGHTS_VERSION).toBe("adaptive-2.0.0");
    expect(SPOT_WEIGHT_VERSION).toBe("spot-3.0.0");
    expect(STRATEGY_VERSION).toBe("3.0.0");
  });
});
