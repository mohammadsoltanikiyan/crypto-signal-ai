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

describe("phase 8 / M14 — adaptiveMultiplier", () => {
  test("n = 0 → exactly 1.0 (no evidence → neutral)", () => {
    expect(adaptiveMultiplier({}, "BTC/USDT", "TREND", NOW)).toBe(1);
    expect(
      adaptiveMultiplier({ "BTC/USDT|TREND": { win: 0, loss: 0 } }, "BTC/USDT", "TREND", NOW),
    ).toBe(1);
  });

  test("14.2 continuous significance gate scales sub-threshold evidence (no cliff)", () => {
    // 4 wins: rate (4+2.5)/9 = 0.7222, z = 1.3333, gate 1.3333/1.96, ramp 4/12 →
    // 1 + (0.72222 + 0.5 − 1)·(4/12)·(1.33333/1.96) = 1.0330…
    const four = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 4, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    expect(four).toBeCloseTo(1 + (0.2222222222) * (4 / 12) * (1.3333333333 / 1.96), 10);
    // 6 wins: rate 8.5/11, z = offset/(0.5/√11), gate z/1.96, ramp 6/14 — derived
    // from the declared formula pieces (monotone above the 4-win case, no jump).
    const six = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 6, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    const rate6 = 8.5 / 11;
    const z6 = (rate6 - 0.5) / (0.5 / Math.sqrt(11));
    expect(six).toBeCloseTo(1 + (rate6 - 0.5) * (6 / 14) * (z6 / 1.96), 12);
    expect(six).toBeGreaterThan(four);
    expect(six).toBeGreaterThan(four);
  });

  test("14.2 above the gate: 10 fresh wins → shrunk 0.8333, full gate, ramp 10/18 → 1.1852", () => {
    const m = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 10, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    expect(m).toBeCloseTo(1 + (1 / 3) * (10 / 18), 12); // z 3.79 > 1.96 → gate = 1
  });

  test("multiplier is bounded in [0.5, 1.5] and the ramp keeps extreme evidence inside", () => {
    const allWin: AdaptiveWeights = { "BTC/USDT|TREND": { win: 100, loss: 0 } };
    const allLoss: AdaptiveWeights = { "BTC/USDT|TREND": { win: 0, loss: 100 } };
    // Hand-computed: rate (100+2.5)/105 = 0.97619, ramp 100/108 → 1 + 0.47619·0.925926 = 1.44092…
    expect(adaptiveMultiplier(allWin, "BTC/USDT", "TREND", NOW)).toBeCloseTo(1.4409171075837743, 12);
    expect(adaptiveMultiplier(allLoss, "BTC/USDT", "TREND", NOW)).toBeCloseTo(0.5590828924162257, 12);
  });

  test("a 6-month-old perfect record decays toward 1.0 (honest fading)", () => {
    const m = adaptiveMultiplier(
      { "BTC/USDT|TREND": { win: 10, loss: 0, lastUpdatedAtMs: NOW - 26 * 7 * 24 * 3_600_000 } },
      "BTC/USDT",
      "TREND",
      NOW,
    );
    // effN 0.0781, tiny shrunk offset, gate ≈ 0.208 → multiplier ≈ 1.0016.
    expect(m).toBeGreaterThan(1);
    expect(m).toBeLessThan(1.01);
  });

  test("a strong recent losing record damps the multiplier below 1", () => {
    const m = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 0, loss: 30 } }, "BTC/USDT", "TREND", NOW);
    // rate (2.5)/35 = 0.0714, z = −0.4286/(0.5/5.916) = −5.07 ⇒ significant; ramp 30/38.
    expect(m).toBeLessThan(1);
    expect(m).toBeCloseTo(1 + (0.5 + 2.5 / 35 - 1) * (30 / 38), 10);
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

describe("M14 — versioning", () => {
  test("adaptive layer and strategy/weight versions are bumped together", () => {
    expect(ADAPTIVE_WEIGHTS_VERSION).toBe("adaptive-3.0.0");
    expect(SPOT_WEIGHT_VERSION).toBe("spot-3.1.0");
    expect(STRATEGY_VERSION).toBe("3.1.0");
  });
});
