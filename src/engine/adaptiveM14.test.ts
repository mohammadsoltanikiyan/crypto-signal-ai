// Master Phase 14 (🔄 Adaptive Learning) unit tests — spec 14.1–14.5.
// Focus: anti-overfitting guarantees (14.2) as executable properties, and the
// explainable adaptation record (14.5). Hand-computed expectations.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  adaptiveMultiplier,
  adaptiveMultiplierInfo,
  planAdaptation,
  rampFactor,
  significanceZ,
  isCoolingDown,
  isSignificant,
  MAX_STEP_CHANGE,
  MIN_Z,
  RAMP_N,
  COOLDOWN_MS,
  ADAPTIVE_WEIGHTS_VERSION,
  type AdaptiveWeights,
} from "./adaptive";

const NOW = 1_700_000_000_000;

describe("M14 — significance machinery (14.2)", () => {
  test("rampFactor is 0 at zero evidence and approaches 1", () => {
    expect(rampFactor(0)).toBe(0);
    expect(rampFactor(RAMP_N)).toBeCloseTo(0.5, 12);
    expect(rampFactor(10_000)).toBeGreaterThan(0.99);
  });

  test("z-score is hand-computable and grows with evidence", () => {
    // 10 wins: rate (10+2.5)/15 = 0.8333, SE 0.5/√15 → z = 0.33333/0.12910 = 2.5820.
    const z10 = significanceZ({ win: 10, loss: 0 }, NOW);
    expect(z10).toBeCloseTo(((10 + 2.5) / 15 - 0.5) / (0.5 / Math.sqrt(15)), 12);
    expect(Math.abs(z10)).toBeGreaterThan(MIN_Z);
    // 4 wins: z = 0.22222/(0.5/3) = 1.3333 — below the gate.
    expect(significanceZ({ win: 4, loss: 0 }, NOW)).toBeCloseTo(1.3333333333, 10);
    expect(isSignificant({ win: 4, loss: 0 }, NOW)).toBe(false);
    expect(isSignificant({ win: 10, loss: 0 }, NOW)).toBe(true);
  });

  test("no data → z 0, not significant", () => {
    expect(significanceZ(undefined, NOW)).toBe(0);
    expect(isSignificant(undefined, NOW)).toBe(false);
  });

  test("isCoolingDown windows exactly on COOLDOWN_MS", () => {
    expect(isCoolingDown({ win: 1, loss: 0, lastUpdatedAtMs: NOW - COOLDOWN_MS + 1 }, NOW)).toBe(true);
    expect(isCoolingDown({ win: 1, loss: 0, lastUpdatedAtMs: NOW - COOLDOWN_MS }, NOW)).toBe(false);
    expect(isCoolingDown(undefined, NOW)).toBe(false);
    // Legacy rows without timestamps never cool down (grandfathered fresh).
    expect(isCoolingDown({ win: 1, loss: 0 }, NOW)).toBe(false);
  });
});

describe("M14 — anti-overfitting properties (14.2)", () => {
  test("monotonicity: multiplier moves smoothly from 1 toward the bounds", () => {
    let prev = 1;
    for (let n = 1; n <= 60; n++) {
      const m = adaptiveMultiplier({ "BTC/USDT|TREND": { win: n, loss: 0 } }, "BTC/USDT", "TREND", NOW);
      expect(m).toBeGreaterThanOrEqual(prev);
      expect(m).toBeGreaterThan(1);
      expect(m).toBeLessThanOrEqual(1.5);
      prev = m;
    }
  });

  test("STEP-SCAN: no single outcome can move the multiplier more than MAX_STEP_CHANGE", () => {
    // For every evidence state n = 0..100 (both directions), adding ONE more
    // outcome must never shift the multiplier by more than the bound.
    for (let n = 0; n <= 100; n++) {
      const cur: AdaptiveWeights = { "BTC/USDT|TREND": { win: n, loss: 0 } };
      const next: AdaptiveWeights = { "BTC/USDT|TREND": { win: n + 1, loss: 0 } };
      const before = adaptiveMultiplier(cur, "BTC/USDT", "TREND", NOW);
      const after = adaptiveMultiplier(next, "BTC/USDT", "TREND", NOW);
      expect(after - before).toBeLessThanOrEqual(MAX_STEP_CHANGE + 1e-12);

      const curL: AdaptiveWeights = { "BTC/USDT|TREND": { win: 0, loss: n } };
      const nextL: AdaptiveWeights = { "BTC/USDT|TREND": { win: 0, loss: n + 1 } };
      const beforeL = adaptiveMultiplier(curL, "BTC/USDT", "TREND", NOW);
      const afterL = adaptiveMultiplier(nextL, "BTC/USDT", "TREND", NOW);
      expect(beforeL - afterL).toBeLessThanOrEqual(MAX_STEP_CHANGE + 1e-12);
    }
  });

  test("sub-threshold evidence produces small adjustments, never full-strength moves", () => {
    // All z < 1.96 states must stay well inside the bounds.
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const m = adaptiveMultiplier({ "BTC/USDT|TREND": { win: n, loss: 0 } }, "BTC/USDT", "TREND", NOW);
      expect(m).toBeGreaterThan(1);
      expect(m).toBeLessThan(1.15); // far from the 1.5 ceiling
    }
  });

  test("decay pulls adaptation back toward neutral as evidence ages (bounded memory)", () => {
    const fresh = adaptiveMultiplier({ "BTC/USDT|TREND": { win: 50, loss: 0 } }, "BTC/USDT", "TREND", NOW);
    const stale = adaptiveMultiplier(
      { "BTC/USDT|TREND": { win: 50, loss: 0, lastUpdatedAtMs: NOW - 10 * 14 * 24 * 3_600_000 } },
      "BTC/USDT",
      "TREND",
      NOW,
    );
    expect(stale).toBeLessThan(fresh);
    expect(stale).toBeGreaterThan(1); // but never below 1 while the rate stays > 0.5
  });

  test("cooldown flag is surfaced through the info view", () => {
    const info = adaptiveMultiplierInfo(
      { "BTC/USDT|TREND": { win: 5, loss: 0, lastUpdatedAtMs: NOW - 1_000 } },
      "BTC/USDT",
      "TREND",
      NOW,
    );
    expect(info.coolingDown).toBe(true);
  });
});

describe("M14 — planAdaptation: the explainable adaptation record (14.5)", () => {
  test("a WIN on thin evidence records the row, holds the effect, and explains why", () => {
    const rec = planAdaptation({
      symbol: "BTC/USDT",
      category: "TREND",
      outcome: "win",
      current: undefined,
      nowMs: NOW,
    });
    expect(rec.row).toEqual({ win: 1, loss: 0, lastUpdatedAtMs: NOW });
    expect(rec.before.multiplier).toBe(1); // empty before-row behaves like no data
    expect(rec.after.multiplier).toBeGreaterThan(1); // continuous gate nudges
    expect(rec.after.multiplier - rec.before.multiplier).toBeLessThanOrEqual(MAX_STEP_CHANGE);
    expect(rec.effective).toBe(true);
    expect(rec.explanation).toContain("WIN on BTC/USDT|TREND");
    expect(rec.explanation).toContain("1W/0L");
    expect(rec.expectedEffect).toContain("×1.");
  });

  test("the record explains what changed, why, and the expected effect (14.5 fields)", () => {
    const rec = planAdaptation({
      symbol: "ETH/USDT",
      category: "MOMENTUM",
      outcome: "loss",
      current: { win: 9, loss: 1, lastUpdatedAtMs: NOW - 3_600_000 },
      nowMs: NOW,
    });
    expect(rec.row).toEqual({ win: 9, loss: 2, lastUpdatedAtMs: NOW });
    expect(rec.before.multiplier).toBeGreaterThan(rec.after.multiplier); // a loss damps
    expect(rec.stepApplied).toBeCloseTo(rec.before.multiplier - rec.after.multiplier, 12);
    expect(rec.stepCapped).toBe(false);
    expect(rec.cooldownHold).toBe(false);
    expect(rec.explanation).toContain("LOSS on ETH/USDT|MOMENTUM");
    expect(rec.explanation).toContain("9W/2L");
    expect(rec.explanation).toContain("before");
    expect(rec.explanation).toContain("after");
    expect(rec.expectedEffect.toLowerCase()).toContain("momentum");
  });

  test("cooldown active → record flags the hold for the write path", () => {
    const rec = planAdaptation({
      symbol: "BTC/USDT",
      category: "VOLUME",
      outcome: "win",
      current: { win: 2, loss: 0, lastUpdatedAtMs: NOW - 5_000 },
      nowMs: NOW,
    });
    expect(rec.cooldownHold).toBe(true);
    expect(rec.explanation).toContain("COOLDOWN");
  });

  test("effective is false when the multiplier stays exactly neutral", () => {
    // No evidence at all and a null current row: after 1 win the continuous
    // gate produces a tiny non-neutral multiplier — so test the true-neutral
    // path with an empty market-type category set impossible here; instead
    // assert the boundary: multiplier exactly 1 ⇒ effective false.
    const rec = planAdaptation({
      symbol: "X",
      category: "TREND",
      outcome: "win",
      current: undefined,
      nowMs: NOW,
    });
    expect(rec.effective).toBe(Math.abs(rec.after.multiplier - 1) > 1e-9);
  });
});

describe("M14 — versioning", () => {
  test("adaptive layer version bumped for the new math", () => {
    expect(ADAPTIVE_WEIGHTS_VERSION).toBe("adaptive-3.0.0");
  });
});
