// Master Phase 17 (🖥️ Frontend & Trading Terminal) unit tests — the pure
// derivation layer: WHY/WHY-NOT reasoning, signal ranking, chart scaling.
// All expectations hand-computed from the documented rules.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  chartScale,
  SIGNAL_SORT_OPTIONS,
  signalWhy,
  sortWatchlistBySignals,
  type ChartCandle,
  type SignalWhyInput,
} from "./terminal";

const base: SignalWhyInput = {
  side: "LONG",
  gate: "PASS",
  score: 60,
  probability: 62,
  categoryScores: [
    { category: "TREND", score: 55 },
    { category: "MOMENTUM", score: 40 },
    { category: "VOLUME", score: -10 },
  ],
  emaStack: "BULL",
  rsi: 58,
  atrPct: 3,
  regime: "STRONG_BULL",
  riskVerdict: "APPROVED",
  riskRewardNet: 2,
};

describe("M17 · signalWhy — LONG", () => {
  const w = signalWhy(base);

  test("headline states the direction and consensus", () => {
    expect(w.headline).toContain("LONG");
    expect(w.headline).toContain("bullish");
  });

  test("supports lists bullish categories, EMA stack, RSI, regime, costs", () => {
    expect(w.supports).toContain("Bullish categories: trend +55, momentum +40");
    expect(w.supports).toContain("EMA stack bullish (9>21>50)");
    expect(w.supports).toContain("RSI 58 — bullish momentum");
    expect(w.supports.some((s) => s.includes("Regime agrees: strong bull"))).toBe(true);
    expect(w.supports.some((s) => s.includes("ATR 3.00% — volatility within normal bounds"))).toBe(true);
    expect(w.supports.some((s) => s.includes("Net R:R 2.00 after costs") && s.includes("clears the 1.2 floor"))).toBe(true);
  });

  test("contradicts lists the negative category (evidence is shown, not hidden)", () => {
    expect(w.contradicts).toContain("Bearish categories still negative: volume/flow -10");
  });

  test("gate reason explains the PASS band and admits the heuristic is not ML", () => {
    expect(w.gateReason).toContain("62%");
    expect(w.gateReason).toContain("no validated model");
  });
});

describe("M17 · signalWhy — SHORT / NEUTRAL / honest conflict", () => {
  test("SHORT supports bearish evidence and flags bullish residue", () => {
    const w = signalWhy({
      ...base,
      side: "SHORT",
      gate: "WARN",
      probability: 44,
      categoryScores: [
        { category: "TREND", score: -50 },
        { category: "MOMENTUM", score: -35 },
      ],
      emaStack: "BEAR",
      rsi: 38,
      regime: "BEAR_DOWN",
      mlModelVersion: "logistic-v7",
    });
    expect(w.supports).toContain("Bearish categories: trend -50, momentum -35");
    expect(w.supports).toContain("EMA stack bearish (9<21<50)");
    expect(w.supports).toContain("RSI 38 — bearish momentum");
    expect(w.contradicts.some((s) => s.includes("Bullish categories still positive"))).toBe(false);
    expect(w.contradicts.some((s) => s.includes("Regime disagrees"))).toBe(false);
    expect(w.gateReason).toContain("35–50%");
    expect(w.gateReason).toContain("ML-gated by logistic-v7");
  });

  test("NEUTRAL explains why NO trade is suggested", () => {
    const w = signalWhy({
      ...base,
      side: "NEUTRAL",
      gate: "BLOCK",
      probability: 20,
      categoryScores: [{ category: "TREND", score: 5 }],
      rsi: 50,
      atrPct: 3, // normal volatility is NOT listed as support for a no-trade
      riskRewardNet: null, // no plan → no R:R line
      regime: null, // no regime → no regime line
    });
    expect(w.headline).toContain("NO TRADE");
    expect(w.supports).toEqual([
      "No directional consensus — the engine deliberately suggests NO trade",
    ]);
    expect(w.gateReason).toContain("no directional consensus");
    expect(w.contradicts.some((s) => s.includes("Bullish pressure present"))).toBe(true);
    expect(w.contradicts.some((s) => s.includes("RSI 50 — neutral"))).toBe(true);
  });

  test("directional regime with no consensus is disclosed honestly", () => {
    const w = signalWhy({ ...base, side: "NEUTRAL", gate: "BLOCK", categoryScores: [{ category: "TREND", score: 0 }], regime: "STRONG_BULL", riskRewardNet: null });
    expect(w.contradicts.some((s) => s.includes("Regime strong bull — directional regime, but no consensus"))).toBe(true);
  });

  test("overbought RSI on a LONG is flagged as an extended entry", () => {
    const w = signalWhy({ ...base, rsi: 72 });
    expect(w.contradicts.some((s) => s.includes("RSI 72 — overbought") && s.includes("extended move"))).toBe(true);
  });

  test("REJECTED risk and a sub-floor R:R surface as contradictions", () => {
    const w = signalWhy({
      ...base,
      riskVerdict: "REJECTED",
      riskRejects: ["LIQ_BEFORE_STOP"],
      riskRewardNet: 0.8,
    });
    expect(w.contradicts.some((s) => s.includes("REJECTED") && s.includes("LIQ_BEFORE_STOP"))).toBe(true);
    expect(w.contradicts.some((s) => s.includes("0.80") && s.includes("below the 1.2 floor"))).toBe(true);
  });

  test("abnormal ATR is a contradiction", () => {
    const w = signalWhy({ ...base, atrPct: 9.5 });
    expect(w.contradicts.some((s) => s.includes("ATR 9.50% — abnormal volatility"))).toBe(true);
  });

  test("MIXED EMA stack is disclosed as incomplete confirmation", () => {
    const w = signalWhy({ ...base, emaStack: "MIXED" });
    expect(w.contradicts).toContain("EMA stack mixed — trend confirmation incomplete");
  });
});

describe("M17 · sortWatchlistBySignals", () => {
  const items = ["a", "b", "c", "d"];
  const signals: Record<string, { score: number; riskScore?: number | null; riskRewardNet?: number | null } | undefined> = {
    a: { score: 40, riskScore: 80, riskRewardNet: 2.5 },
    b: { score: -65, riskScore: null, riskRewardNet: 1.0 },
    c: { score: 65, riskScore: 55, riskRewardNet: 3.0 },
    d: undefined,
  };

  test("SCORE sorts by magnitude; missing signals go last; ties keep input order", () => {
    const out = sortWatchlistBySignals(items, (i) => signals[i], "SCORE");
    expect(out).toEqual(["b", "c", "a", "d"]); // |65|,|65| (b before c: input order), |40|, missing
  });

  test("RQS sorts by risk quality; null RQS ranks below any score", () => {
    const out = sortWatchlistBySignals(items, (i) => signals[i], "RQS");
    expect(out).toEqual(["a", "c", "b", "d"]); // 80, 55, −1, missing
  });

  test("RR sorts by net reward-to-risk", () => {
    const out = sortWatchlistBySignals(items, (i) => signals[i], "RR");
    expect(out).toEqual(["c", "a", "b", "d"]); // 3.0, 2.5, 1.0, missing
  });

  test("NEWEST preserves the input (watchlist) order", () => {
    const out = sortWatchlistBySignals(items, (i) => signals[i], "NEWEST");
    expect(out).toEqual(items);
  });

  test("sort options expose human-readable labels", () => {
    expect(SIGNAL_SORT_OPTIONS.map((o) => o.key)).toEqual(["NEWEST", "SCORE", "RQS", "RR"]);
    expect(SIGNAL_SORT_OPTIONS.every((o) => o.label.length > 0)).toBe(true);
  });
});

describe("M17 · chartScale", () => {
  const candles: ChartCandle[] = [
    { time: 1, open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
    { time: 2, open: 100.5, high: 102, low: 100, close: 101.5, volume: 12 },
    { time: 3, open: 101.5, high: 101.8, low: 98, close: 98.5, volume: 8 },
  ];
  // Range: candles 98..102; overlay 101 (inside); level 99.5 (inside 98..102,
  // so it extends nothing); 500 far away and ignored so a distant TP cannot
  // squash the candles. min/max = 98/102, padded 5% of 4 → 97.8 / 102.2.
  const scale = chartScale(candles, [null, 101], [99.5, 500], 100, 50)!;

  test("range covers candles + near overlays/levels, pads 5%", () => {
    expect(scale.min).toBeCloseTo(97.8, 9);
    expect(scale.max).toBeCloseTo(102.2, 9);
  });

  test("y maps max→0 and min→height (top = high price)", () => {
    expect(scale.y(102.2)).toBeCloseTo(0, 9);
    expect(scale.y(97.8)).toBeCloseTo(50, 9);
    expect(scale.y(100)).toBeCloseTo(25, 9); // midpoint of 97.8..102.2
  });

  test("x centers bars in their band", () => {
    expect(scale.band).toBeCloseTo(100 / 3, 9);
    expect(scale.x(0)).toBeCloseTo(100 / 6, 9);
    expect(scale.x(2)).toBeCloseTo(100 / 3 + 100 / 3 + 100 / 6, 9);
  });

  test("degenerate inputs are null or safe — never NaN", () => {
    expect(chartScale([], [], [], 100, 50)).toBeNull();
    expect(chartScale(candles, [], [], 0, 50)).toBeNull();
    const flat = chartScale(
      [{ time: 1, open: 5, high: 5, low: 5, close: 5, volume: 1 }],
      [],
      [],
      100,
      50,
    )!;
    expect(Number.isFinite(flat.min)).toBe(true);
    expect(Number.isFinite(flat.y(5))).toBe(true);
  });

  test("far levels are excluded, boundary level included (≤ rule)", () => {
    // mid=100, span=4 → 103 sits exactly at span·0.75 → included: range 98..103,
    // pad 5% of 5 → min 97.75 / max 103.25. 104 is beyond the band → excluded:
    // plain candle range padded → 97.8 / 102.2.
    const s1 = chartScale(candles, [], [103], 100, 50)!;
    expect(s1.max).toBeCloseTo(103.25, 6);
    expect(s1.min).toBeCloseTo(97.75, 6);
    const s2 = chartScale(candles, [], [104], 100, 50)!;
    expect(s2.max).toBeCloseTo(102.2, 6);
    expect(s2.min).toBeCloseTo(97.8, 6);
  });
});
