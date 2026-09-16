// Phase 22 research library tests — labels, simulator, costs, sizing, PSI,
// promotion gates, mirror symmetry, no-lookahead. Mandate §H.
import { describe, expect, test } from "bun:test";
import {
  FROZEN_DIRECTION_LABELS,
  directionLabel,
  mirrorRow,
  simulateStrategy,
  strategyMetrics,
  psiNumeric,
  featureDriftEvents,
  classDriftEvent,
  promotionDecision,
  PROMOTION_CRITERIA_V1,
  PRE_REGISTERED_QUANTILES,
  classBalanceOk,
  buildDirectionRows,
  DIRECTION_WF_CONFIG,
  BASE_COSTS,
  type StrategyConfig,
} from "./phase22";
import type { Candle } from "../indicators";

const RT = 2 * (0.0004 + 0.0005);

function mkCandles(n: number, drift = 0.001): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = price * (1 + drift);
    out.push({ time: 1_700_000_000_000 + i * 3_600_000, open: o, high: Math.max(o, c) * 1.001, low: Math.min(o, c) * 0.999, close: c, volume: 10 });
    price = c;
  }
  return out;
}

describe("A1 frozen direction labels", () => {
  test("registry contains exactly the Phase 21 family, unchanged", () => {
    expect(FROZEN_DIRECTION_LABELS.map((l) => l.label_id)).toEqual([
      "dir-A-forward-N", "dir-B-sigma-N", "dir-E-sign",
    ]);
    for (const l of FROZEN_DIRECTION_LABELS) expect(l.parent_experiment).toContain("EXP-21-E");
  });

  test("A label threshold math is exact and net-of-costs", () => {
    const candles = mkCandles(30, 0.004); // +0.4%/bar up-drift
    // 1D horizon = 5 bars; gross = 1.004^5-1 ≈ 2.02% > 1.5×0.18% → y=1
    const lab = directionLabel(candles, 0, "dir-A-forward-N", RT);
    expect(lab).not.toBeNull();
    expect(lab!.y).toBe(1);
    // Horizon semantics identical to Phase 21 (§A1): entry = open of bar i+1,
    // exit = close of bar i+1+n (n=5 for 1D-series) — verified against the candles.
    expect(lab!.retDir).toBeCloseTo(candles[6]!.close / candles[1]!.open - 1 - RT, 10);
  });

  test("A label with down-drift yields y=0 and negative retDir", () => {
    const candles = mkCandles(30, -0.004);
    const lab = directionLabel(candles, 0, "dir-A-forward-N", RT);
    expect(lab!.y).toBe(0);
    expect(lab!.retDir).toBeLessThan(0);
  });

  test("E-sign has no threshold: drift above one-way costs is y=1", () => {
    // mkCandles: entry = open of bar 1 = 100; exit = close of bar 5 = 100*(1+d)^6.
    // Net > 0 needs (1+d)^6 - 1 > 0.0018 → d ≳ 0.0003.
    const candles = mkCandles(30, 0.001);
    const lab = directionLabel(candles, 0, "dir-E-sign", RT);
    expect(lab).not.toBeNull();
    expect(lab!.y).toBe(1);
    const flat = mkCandles(30, 0.0001); // below costs
    expect(directionLabel(flat, 0, "dir-E-sign", RT)!.y).toBe(0);
  });

  test("label is null inside the tail horizon (no lookahead past series end)", () => {
    const candles = mkCandles(10, 0.001);
    expect(directionLabel(candles, 8, "dir-A-forward-N", RT)).toBeNull(); // 1D n=5: needs 9+5
  });

  test("mirrorRow is the exact SHORT dual (net symmetric, y flipped by threshold)", () => {
    // LONG net +1% → SHORT net = −gross − 2×RT where gross = 1% + 2×RT
    const up = mirrorRow(1, 0.01, RT);
    expect(up.retDir).toBeCloseTo(-(0.01 + RT) - RT, 10);
    expect(up.y).toBe(0);
    // LONG net −1% → SHORT net = −(−1% + 2×RT) − ... = +1% − 2×RT > 0
    const down = mirrorRow(1, -0.01, RT);
    expect(down.y).toBe(1);
    expect(down.retDir).toBeCloseTo(0.01 - 2 * RT, 10);
  });
});

describe("A3/A4/A7/A8 strategy simulator", () => {
  const atr = (n: number) => Array<number>(n).fill(0.01);

  function cfg(over: Partial<StrategyConfig> = {}): StrategyConfig {
    return {
      labelId: "dir-A-forward-N",
      entry: { kind: "NEXT_OPEN" },
      minPUp: 0.5,
      maxPUp: 0.5,
      exit: { kind: "FIXED_HORIZON", bars: 5 },
      sizing: { kind: "FIXED", fraction: 1 },
      costs: BASE_COSTS,
      allowShort: false,
      cooldownBars: 0,
      ...over,
    };
  }

  test("no trades when scores never cross the threshold", () => {
    const candles = mkCandles(50);
    const res = simulateStrategy(candles, Array<number | null>(50).fill(0.49), atr(50), cfg());
    expect(res.trades.length).toBe(0);
  });

  test("enters at NEXT bar open with slippage, exits after horizon at close", () => {
    const candles = mkCandles(60, 0.003);
    const scores = Array<number | null>(60).fill(null);
    for (let i = 10; i < 40; i++) scores[i] = 0.9;
    const res = simulateStrategy(candles, scores, atr(60), cfg({ minPUp: 0.6 }));
    expect(res.trades.length).toBeGreaterThan(0);
    const t = res.trades[0]!;
    expect(t.side).toBe("LONG");
    expect(t.entryIndex).toBe(11); // first score at 10 → entry at 11 open
    expect(t.exitIndex - t.entryIndex + 1).toBe(5); // loop [entryIdx, entryIdx+5)
    expect(t.entryFill).toBeCloseTo(candles[11]!.open * (1 + 0.0005), 8);
    expect(t.exitReason).toBe("HORIZON");
  });

  test("costs are itemized: gross − 2×fees − 2×slippage − funding = net", () => {
    const candles = mkCandles(60, 0.002);
    const scores = Array<number | null>(60).fill(null);
    for (let i = 10; i < 45; i++) scores[i] = 0.9;
    const res = simulateStrategy(candles, scores, atr(60), cfg({ exit: { kind: "FIXED_HORIZON", bars: 3 } }));
    for (const t of res.trades) {
      expect(t.feesPct).toBeCloseTo(0.0004 * 2 * 100, 10);
      expect(t.slippagePct).toBeCloseTo(0.0005 * 2 * 100, 10);
      expect(t.fundingPct).toBe(0);
      expect(t.netPct).toBeCloseTo(t.grossPct - t.feesPct - t.slippagePct, 10);
    }
  });

  test("FUTURES funding: LONG pays positive rate, SHORT receives it", () => {
    const candles = mkCandles(60, 0.002);
    const scores = Array<number | null>(60).fill(null);
    for (let i = 10; i < 45; i++) scores[i] = 0.9;
    const longRes = simulateStrategy(candles, scores, atr(60), cfg({ exit: { kind: "FIXED_HORIZON", bars: 2 }, costs: { ...BASE_COSTS, fundingPerBarPct: 0.0001 } }));
    expect(longRes.trades[0]!.fundingPct).toBeGreaterThan(0);
    // SHORT: scores below maxPUp
    const shortScores = Array<number | null>(60).fill(null);
    for (let i = 10; i < 45; i++) shortScores[i] = 0.1;
    const shortRes = simulateStrategy(candles, shortScores, atr(60), cfg({ allowShort: true, maxPUp: 0.5, exit: { kind: "FIXED_HORIZON", bars: 2 }, costs: { ...BASE_COSTS, fundingPerBarPct: 0.0001 } }));
    expect(shortRes.trades[0]!.side).toBe("SHORT");
    expect(shortRes.trades[0]!.fundingPct).toBeLessThan(0);
  });

  test("trailing-vol exit fires between bars and locks in the trail level", () => {
    // Sharp run-up then a crash bar: trail must exit on the crash at the trail stop
    const candles = mkCandles(40, 0.01);
    candles.push({ time: 0, open: candles[39]!.close, high: candles[39]!.close, low: candles[39]!.close * 0.9, close: candles[39]!.close * 0.9, volume: 10 });
    const scores = Array<number | null>(41).fill(null);
    for (let i = 10; i < 30; i++) scores[i] = 0.9;
    const res = simulateStrategy(candles, scores, atr(41), cfg({ exit: { kind: "TRAILING_VOL", mult: 1.2, maxBars: 30 } }));
    expect(res.trades.length).toBeGreaterThan(0);
    expect(res.trades.some((t) => t.exitReason === "TRAIL")).toBe(true);
  });

  test("cooldown prevents immediate re-entry on the same side", () => {
    const candles = mkCandles(60, 0.003);
    const scores = Array<number | null>(60).fill(0.9);
    const noCd = simulateStrategy(candles, scores, atr(60), cfg());
    const withCd = simulateStrategy(candles, scores, atr(60), cfg({ cooldownBars: 20 }));
    expect(withCd.trades.length).toBeLessThan(noCd.trades.length);
  });

  test("sizing: volatility target shrinks when ATR grows; risk-per-trade bounded", () => {
    const candles = mkCandles(60, 0.002);
    const scores = Array<number | null>(60).fill(0.9);
    const hiAtr = Array<number>(60).fill(0.05);
    const loAtr = Array<number>(60).fill(0.005);
    const a = simulateStrategy(candles, scores, hiAtr, cfg({ sizing: { kind: "VOLATILITY_TARGET", targetVolPct: 0.02, maxFraction: 1 } }));
    const b = simulateStrategy(candles, scores, loAtr, cfg({ sizing: { kind: "VOLATILITY_TARGET", targetVolPct: 0.02, maxFraction: 1 } }));
    expect(a.trades[0]!.fraction).toBeCloseTo(0.4, 6);
    expect(b.trades[0]!.fraction).toBe(1); // capped by maxFraction
    const r = simulateStrategy(candles, scores, hiAtr, cfg({ sizing: { kind: "RISK_PER_TRADE", riskPct: 0.01, stopAtrMult: 2, maxFraction: 1 } }));
    expect(r.trades[0]!.fraction).toBeCloseTo(0.1, 6);
  });
});

describe("A10 strategy metrics", () => {
  test("identity checks on a tiny deterministic trade set", () => {
    const res = {
      trades: [
        { side: "LONG", entryIndex: 1, exitIndex: 2, exitReason: "HORIZON", entryFill: 100, exitFill: 102, grossPct: 2.01, feesPct: 0.08, slippagePct: 0.1, fundingPct: 0, netPct: 1.83, fraction: 1, mfePct: 2.2, maePct: 0.1, confidence: 0.9 },
        { side: "LONG", entryIndex: 4, exitIndex: 5, exitReason: "HORIZON", entryFill: 100, exitFill: 99, grossPct: -0.9, feesPct: 0.08, slippagePct: 0.1, fundingPct: 0, netPct: -1.08, fraction: 1, mfePct: 0.3, maePct: 1.2, confidence: 0.9 },
      ] as never[],
      exposureBars: 4,
      barsConsidered: 10,
    };
    const m = strategyMetrics(res, 10);
    expect(m.trades).toBe(2);
    expect(m.winRate).toBe(0.5);
    expect(m.avgNetPct).toBeCloseTo((1.83 - 1.08) / 2, 10);
    expect(m.profitFactor).toBeCloseTo(1.83 / 1.08, 6);
    expect(m.netPctTotal).toBeCloseTo(0.75, 10);
    expect(m.breakEvenPerTradePct).toBeCloseTo(0.18, 10);
  });
});

describe("A5 confidence policies", () => {
  test("grid is the pre-registered set; class-balance gate rejects degenerate rates", () => {
    expect([...PRE_REGISTERED_QUANTILES]).toEqual([0.5, 0.55, 0.6, 0.65, 0.7, 0.75]);
    expect(classBalanceOk(0.5, 1000)).toBe(true);
    expect(classBalanceOk(0.05, 1000)).toBe(false); // degenerate class
    expect(classBalanceOk(0.5, 100)).toBe(false);   // too few rows
  });
});

describe("B18 drift monitoring (PSI)", () => {
  test("identical distributions → PSI ≈ 0; extreme shift → FLAGGED", () => {
    const base = Array.from({ length: 2000 }, (_, i) => (i % 100) / 100);
    const same = Array.from({ length: 2000 }, (_, i) => (i % 100) / 100);
    expect(psiNumeric(base, same)).toBeLessThan(0.01);
    const shifted = Array.from({ length: 2000 }, () => 0.99);
    // 0.99 lands in the top decile of base → PSI across the remaining 9 cells is large
    const psi = psiNumeric(base, shifted);
    expect(psi).toBeGreaterThan(0.02);
    const events = featureDriftEvents(["f"], [[...base]], [[...shifted]]);
    expect(events[0]!.verdict).toBe("FLAGGED");
  });

  test("insufficient samples → no opinion (PSI 0, not fabricated)", () => {
    expect(psiNumeric([1, 2, 3], [1, 2, 3])).toBe(0);
  });

  test("class drift event reflects positive-rate change", () => {
    const ev = classDriftEvent(0.4, 0.4);
    expect(ev.verdict).toBe("OK");
    expect(ev.note).toContain("0.400");
    const ev2 = classDriftEvent(0.4, 0.9);
    expect(ev2.current).toBe(0.9);
  });
});

describe("§I/B15 promotion gates", () => {
  test("a model failing economics is blocked with explicit reasons", () => {
    const d = promotionDecision({
      pooledAuc: 0.534, netPctPerTrade: -0.15, netCi95: [-0.219, -0.101],
      positiveScopeShare: 0.3, maxDrawdownPct: -20,
      crossAssetConsistent: false, crossTimeframeConsistent: false, leakageAuditClean: true,
    }, PROMOTION_CRITERIA_V1);
    expect(d.promoted).toBe(false);
    expect(d.blockers).toContain("netPctPerTrade ≤ 0");
    expect(d.blockers).toContain("net CI upper bound ≤ 0");
    expect(d.blockers).toContain("cross-asset consistency failed");
  });

  test("CHAMPION=NONE is enforced — criteria cannot be waived", () => {
    const d = promotionDecision({
      pooledAuc: 0.56, netPctPerTrade: 0.05, netCi95: [0.01, 0.09],
      positiveScopeShare: 0.4, maxDrawdownPct: -10,
      crossAssetConsistent: true, crossTimeframeConsistent: true, leakageAuditClean: true,
    }, PROMOTION_CRITERIA_V1);
    expect(d.promoted).toBe(false);
    expect(d.blockers).toEqual(["positiveScopeShare < 0.5"]);
  });
});

describe("direction dataset rows", () => {
  test("all scopes build LONG-side training rows (side-symmetric model); SHORT is a decision", () => {
    const candles = mkCandles(120, 0.001);
    const spot = buildDirectionRows(candles, "dir-E-sign", RT, { scope: "s", tf: "1D", symbol: "X", marketType: "SPOT" });
    expect(spot.rows.every((r) => r.side === "LONG")).toBe(true);
    expect(spot.rows.length).toBeGreaterThan(0);
    // A SHORT row would duplicate features with a mirrored label — never built.
    const fut = buildDirectionRows(candles, "dir-E-sign", RT, { scope: "s", tf: "1D", symbol: "X", marketType: "FUTURES" });
    expect(fut.rows.every((r) => r.side === "LONG")).toBe(true);
    // Up-drift market: every LONG row's label is 1 (net return above costs)
    expect(spot.rows.every((r) => r.y === 1)).toBe(true);
  });

  test("frozen WF config uses direction embargo (14 > horizon 12)", () => {
    expect(DIRECTION_WF_CONFIG.embargoBars).toBe(14);
    expect(DIRECTION_WF_CONFIG.nFolds).toBe(3);
    expect(DIRECTION_WF_CONFIG.seed).toBe(42);
  });
});
