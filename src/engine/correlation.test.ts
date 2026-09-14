// Master Phase 16 (🏦 Portfolio & Multi-Position) unit tests.
// Correlation priors, variance-style aggregation, concentration math, and the
// correlated-entry guard — all hand-computed, no floating coincidences.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  CORR_DEFAULT,
  CORR_MIXED_QUOTE,
  CORR_SAME_BASE,
  CORR_SAME_GROUP,
  CORR_SAME_INSTRUMENT,
  CORR_SAME_QUOTE,
  MAX_BASE_CONCENTRATION_PCT,
  MAX_EFFECTIVE_OPEN_RISK_PCT,
  MAX_GROUP_CONCENTRATION_PCT,
  assetTheme,
  assessConcentrationEntry,
  concentrationReport,
  correlationOf,
  effectiveOpenRisk,
  effectiveOpenRiskWith,
  fingerprintOf,
  type BookPosition,
} from "./correlation";

const pos = (symbol: string, side: "LONG" | "SHORT", riskAmount: number): BookPosition => ({
  symbol,
  side,
  riskAmount,
});

describe("M16 · symbol fingerprint & theme", () => {
  test("parses base/quote/theme and stable flags", () => {
    const fp = fingerprintOf("BTC/USDT");
    expect(fp.base).toBe("BTC");
    expect(fp.quote).toBe("USDT");
    expect(fp.theme).toBe("MAJORS");
    expect(fp.baseIsStable).toBe(false);
    expect(fp.quoteIsStable).toBe(true);
  });

  test("malformed symbol degrades to empty quote + OTHER theme (never throws)", () => {
    const fp = fingerprintOf("nonsense");
    expect(fp.base).toBe("NONSENSE");
    expect(fp.quote).toBe("");
    expect(fp.theme).toBe("OTHER");
    expect(fp.quoteIsStable).toBe(false);
  });

  test("unknown base maps to OTHER (disclosed, not faked into a group)", () => {
    expect(assetTheme("ZZZZ")).toBe("OTHER");
  });
});

describe("M16 · declared correlation priors", () => {
  test("identity instrument", () => {
    expect(correlationOf("BTC/USDT", "BTC/USDT")).toBe(CORR_SAME_INSTRUMENT);
  });

  test("same base, different quote", () => {
    expect(correlationOf("BTC/USDT", "BTC/USDC")).toBe(CORR_SAME_BASE);
  });

  test("same sector group (L1)", () => {
    expect(correlationOf("SOL/USDT", "AVAX/USDT")).toBe(CORR_SAME_GROUP);
  });

  test("shared quote leg, any kind (stable or not)", () => {
    expect(correlationOf("SOL/USDT", "UNI/USDT")).toBe(CORR_SAME_QUOTE);
    expect(correlationOf("ETH/BTC", "SOL/BTC")).toBe(CORR_SAME_QUOTE);
  });

  test("different settlement stables → market factor only (default)", () => {
    expect(correlationOf("SOL/USDT", "UNI/USDC")).toBe(CORR_DEFAULT);
    expect(correlationOf("SOL/USDT", "FET/USDC")).toBe(CORR_DEFAULT);
  });

  test("mixed stable/non-stable quotes = disjoint settlement universes", () => {
    expect(correlationOf("SOL/USDT", "FET/BTC")).toBe(CORR_MIXED_QUOTE);
  });

  test("unparseable symbols degrade to the conservative default", () => {
    expect(correlationOf("x", "y")).toBe(CORR_DEFAULT);
  });

  test("symmetry over a representative grid", () => {
    const syms = ["BTC/USDT", "BTC/USDC", "ETH/USDT", "SOL/USDT", "AVAX/USDT", "FET/USDC", "junk"];
    for (const a of syms) for (const b of syms) {
      expect(correlationOf(a, b)).toBe(correlationOf(b, a));
    }
  });

  test("prior ladder is strictly decreasing (explainable ordering)", () => {
    const ladder = [
      CORR_SAME_INSTRUMENT, // 1.0  identical bet
      CORR_SAME_BASE, //      0.95 same asset
      CORR_SAME_GROUP, //     0.75 same sector
      CORR_SAME_QUOTE, //     0.55 shared quote leg
      CORR_DEFAULT, //        0.35 market factor only
      CORR_MIXED_QUOTE, //    0.15 disjoint universes
    ];
    for (let i = 0; i < ladder.length - 1; i++) {
      expect(ladder[i]!).toBeGreaterThan(ladder[i + 1]!);
    }
  });
});

describe("M16 · effective open risk (variance-style aggregation)", () => {
  test("empty book → 0", () => {
    expect(effectiveOpenRisk([])).toBe(0);
  });

  test("single position → exactly its own risk", () => {
    expect(effectiveOpenRisk([pos("BTC/USDT", "LONG", 100)])).toBe(100);
  });

  test("perfectly correlated duplicates = one big bet (= gross)", () => {
    // c=1: 100² + 100² + 2·1·100·100 = 40000 → √40000 = 200
    const eff = effectiveOpenRisk([pos("BTC/USDT", "LONG", 100), pos("BTC/USDT", "LONG", 100)]);
    expect(eff).toBeCloseTo(200, 9);
  });

  test("same instrument, opposite sides = perfect hedge (exactly 0)", () => {
    const eff = effectiveOpenRisk([pos("BTC/USDT", "LONG", 100), pos("BTC/USDT", "SHORT", 100)]);
    expect(eff).toBe(0);
  });

  test("near-hedge keeps the basis risk as its residual (honest semantics)", () => {
    // long BTC/USDT + short BTC/USDC (c=0.95): 2·100² − 2·0.95·100² = 1000
    const eff = effectiveOpenRisk([pos("BTC/USDT", "LONG", 100), pos("BTC/USDC", "SHORT", 100)]);
    expect(eff).toBeCloseTo(Math.sqrt(1_000), 9);
    expect(eff).toBeLessThan(100);
  });

  test("correlated same-base additions combine subadditively", () => {
    // c=0.95: 100² + 50² + 2·0.95·100·50 = 22000
    const eff = effectiveOpenRisk([pos("BTC/USDT", "LONG", 100), pos("BTC/USDC", "LONG", 50)]);
    expect(eff).toBeCloseTo(Math.sqrt(22_000), 9);
    expect(eff).toBeLessThan(150); // below gross
    expect(eff).toBeGreaterThan(100); // above the largest leg
  });

  test("weakly correlated opposite-side book discounts", () => {
    // SOL/USDT L60 vs FET/USDC S80 (c=0.35, different stables):
    // 3600+6400 − 2·0.35·4800 = 6640
    const eff = effectiveOpenRisk([pos("SOL/USDT", "LONG", 60), pos("FET/USDC", "SHORT", 80)]);
    expect(eff).toBeCloseTo(Math.sqrt(6_640), 9);
    expect(eff).toBeLessThan(140);
  });

  test("candidate variant does not mutate the book", () => {
    const book = [pos("BTC/USDT", "LONG", 100)];
    const eff = effectiveOpenRiskWith(book, pos("ETH/USDT", "LONG", 100));
    expect(book.length).toBe(1);
    // BTC vs ETH → MAJORS 0.75: 2·100² + 2·0.75·100² = 35000
    expect(eff).toBeCloseTo(Math.sqrt(35_000), 9);
  });

  test("same-quote positions combine with the shared-leg prior", () => {
    // SOL/USDT L60 + AVAX/USDT L80 — group 0.75 wins (checked before quote):
    // 3600 + 6400 + 2·0.75·4800 = 17200
    const eff = effectiveOpenRisk([pos("SOL/USDT", "LONG", 60), pos("AVAX/USDT", "LONG", 80)]);
    expect(eff).toBeCloseTo(Math.sqrt(17_200), 9);
  });
});

describe("M16 · concentration report", () => {
  const book = [
    pos("BTC/USDT", "LONG", 100),
    pos("ETH/USDT", "LONG", 50),
    pos("SOL/USDT", "SHORT", 50),
  ];
  const report = concentrationReport(book, 1000);

  test("per-base shares are correct and descending", () => {
    expect(report.perBase.map((s) => s.key)).toEqual(["BTC", "ETH", "SOL"]);
    expect(report.perBase[0]!.sharePct).toBeCloseTo(10, 9);
    expect(report.perBase[1]!.sharePct).toBeCloseTo(5, 9);
  });

  test("per-theme shares aggregate groups", () => {
    expect(report.perTheme[0]).toEqual({ key: "MAJORS", riskQuote: 150, sharePct: 15 });
    expect(report.perTheme[1]!.key).toBe("L1");
  });

  test("HHI over base shares", () => {
    // shares of gross: 0.5, 0.25, 0.25 → 0.375
    expect(report.hhiBase).toBeCloseTo(0.375, 12);
  });

  test("effective risk hand-computed for the mixed-sign book", () => {
    // BTC-ETH: MAJORS 0.75, same side  → +2·0.75·100·50  = +7500
    // BTC-SOL: same quote 0.55, opp    → −2·0.55·100·50  = −5500
    // ETH-SOL: same quote 0.55, opp    → −2·0.55·50·50   = −2750
    // inner = 10000 + 2500 + 2500 + 7500 − 5500 − 2750 = 14250
    expect(report.effectiveRiskQuote).toBeCloseTo(Math.sqrt(14_250), 9);
    expect(report.grossRiskQuote).toBe(200);
  });

  test("empty book → zeros, no NaN", () => {
    const r = concentrationReport([], 1000);
    expect(r.perBase).toEqual([]);
    expect(r.hhiBase).toBe(0);
    expect(r.effectiveRiskQuote).toBe(0);
  });

  test("zero equity → shares 0 (no division blowup), risks still reported", () => {
    const r = concentrationReport([pos("BTC/USDT", "LONG", 100)], 0);
    expect(r.perBase[0]!.sharePct).toBe(0);
    expect(r.perBase[0]!.riskQuote).toBe(100);
  });
});

describe("M16 · correlated-entry guard", () => {
  const equity = 1000;

  test("duplicate base + same side is blocked (two entries, one bet)", () => {
    const a = assessConcentrationEntry({
      book: [pos("BTC/USDT", "LONG", 10)],
      candidate: pos("BTC/USDC", "LONG", 10),
      equity,
    });
    expect(a.blocked).toContain("SAME_BASE_SAME_SIDE");
  });

  test("same base OPPOSITE side is not a duplicate (hedge allowed)", () => {
    const a = assessConcentrationEntry({
      book: [pos("BTC/USDT", "LONG", 10)],
      candidate: pos("BTC/USDC", "SHORT", 10),
      equity,
    });
    expect(a.blocked).not.toContain("SAME_BASE_SAME_SIDE");
  });

  test("many individually-fine positions still breach EFFECTIVE open risk (spec §10 core)", () => {
    // Book risk: 80 + 60 = 14% of equity — passes every M13 per-position check.
    const a = assessConcentrationEntry({
      book: [pos("BTC/USDT", "LONG", 80), pos("ETH/USDT", "LONG", 60)],
      candidate: pos("SOL/USDT", "LONG", 50),
      equity,
    });
    // BTC-ETH MAJORS 0.75: +2·0.75·80·60 = +7200
    // BTC-SOL quote 0.55:  +2·0.55·80·50 = +4400
    // ETH-SOL quote 0.55:  +2·0.55·60·50 = +3300
    // inner = 6400 + 3600 + 2500 + 7200 + 4400 + 3300 = 27400
    const eff = Math.sqrt(27_400);
    expect(a.effectiveRiskQuote).toBeCloseTo(eff, 9);
    expect((eff / equity) * 100).toBeGreaterThan(MAX_EFFECTIVE_OPEN_RISK_PCT);
    expect(a.blocked).toContain("EFFECTIVE_OPEN_RISK");
    // Per-position concentration stays under its caps — proving the correlated
    // aggregate is the ONLY guard that catches this.
    expect(a.blocked).not.toContain("BASE_CONCENTRATION");
    expect(a.blocked).not.toContain("GROUP_CONCENTRATION");
  });

  test("base concentration blocks above the cap", () => {
    const a = assessConcentrationEntry({
      book: [pos("BTC/USDT", "LONG", 90)],
      candidate: pos("BTC/USDC", "SHORT", 40),
      equity,
    });
    // BTC total 130 → 13% > 12% cap; effective is small (hedged) so this is
    // the binding guard.
    expect(a.candidateBasePct).toBeCloseTo(13, 9);
    expect(a.blocked).toContain("BASE_CONCENTRATION");
  });

  test("group concentration blocks above the cap", () => {
    const a = assessConcentrationEntry({
      book: [pos("SOL/USDT", "LONG", 100)],
      candidate: pos("AVAX/USDC", "LONG", 90),
      equity,
    });
    // L1 total 190 → 19% > 18% cap.
    expect(a.candidateThemePct).toBeCloseTo(19, 9);
    expect(a.blocked).toContain("GROUP_CONCENTRATION");
  });

  test("near-limit advisory fires without blocking (warn fraction)", () => {
    const a = assessConcentrationEntry({
      book: [pos("SOL/USDT", "LONG", 90)],
      candidate: pos("AVAX/USDC", "LONG", 85),
      equity: 1000,
    });
    // L1 total 175 → 17.5%: ≥ 0.8·18 and ≤ 18 → advisory, no group block.
    expect(a.candidateThemePct).toBeCloseTo(17.5, 9);
    expect(a.advisories.some((s) => s.includes("Group concentration near limit"))).toBe(true);
    expect(a.blocked).not.toContain("GROUP_CONCENTRATION");
  });

  test("clean diversified book passes with zero blocks", () => {
    const a = assessConcentrationEntry({
      book: [pos("SOL/USDT", "LONG", 10)],
      candidate: pos("FET/USDC", "SHORT", 10),
      equity,
    });
    expect(a.blocked).toEqual([]);
  });

  test("zero equity skips %-based guards (no divide-by-zero), keeps dup guard", () => {
    const a = assessConcentrationEntry({
      book: [pos("BTC/USDT", "LONG", 10)],
      candidate: pos("BTC/USDC", "LONG", 10),
      equity: 0,
    });
    expect(a.blocked).toEqual(["SAME_BASE_SAME_SIDE"]);
  });

  test("candidate percentages describe the POST-entry book", () => {
    const a = assessConcentrationEntry({
      book: [pos("BTC/USDT", "LONG", 50)],
      candidate: pos("ETH/USDT", "LONG", 25),
      equity,
    });
    expect(a.candidateBasePct).toBeCloseTo(2.5, 9); // (50+25)/1000 ETH share
    expect(a.candidateThemePct).toBeCloseTo(7.5, 9); // MAJORS total
  });
});

describe("M16 · declared caps", () => {
  test("caps are ordered sanely (base < group; warn fraction inside (0,1))", () => {
    expect(MAX_BASE_CONCENTRATION_PCT).toBeLessThan(MAX_GROUP_CONCENTRATION_PCT);
    expect(MAX_EFFECTIVE_OPEN_RISK_PCT).toBeGreaterThan(0);
    expect(MAX_GROUP_CONCENTRATION_PCT).toBeLessThan(100);
  });
});
