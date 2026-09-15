// Phase 10 — terminal derivation tests (pure, no React/Convex/network).
// Hand-computed expectations, not implementation snapshots.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import {
  TERMINAL_VERSION,
  scopeKeyOf,
  groupHistorySeries,
  scoreColorClass,
  probabilityColorClass,
  dataQualitySummary,
  signalAuditLines,
  type SignalAuditInput,
} from "./terminal";

describe("phase 10 — terminal", () => {
  test("versioned constants are honest priors", () => {
    expect(TERMINAL_VERSION).toBe("terminal-1.0.0");
  });

  test("scopeKeyOf: legacy rows (no marketType) default to SPOT", () => {
    expect(
      scopeKeyOf({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h" }),
    ).toBe("BTC/USDT|binance|1h|SPOT");
    expect(
      scopeKeyOf({
        symbol: "BTC/USDT",
        exchange: "binance",
        timeframe: "1h",
        marketType: "FUTURES",
      }),
    ).toBe("BTC/USDT|binance|1h|FUTURES");
    // Same instrument on different venues/timeframes never collide.
    expect(
      scopeKeyOf({ symbol: "BTC/USDT", exchange: "okx", timeframe: "1h" }),
    ).not.toBe(
      scopeKeyOf({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h" }),
    );
    expect(
      scopeKeyOf({ symbol: "BTC/USDT", exchange: "binance", timeframe: "4h" }),
    ).not.toBe(
      scopeKeyOf({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h" }),
    );
  });

  test("groupHistorySeries: sorted ascending per scope; input order irrelevant", () => {
    const rows = [
      { createdAt: 300, v: "c" },
      { createdAt: 100, v: "a" },
      { createdAt: 200, v: "b" },
    ];
    const groups = groupHistorySeries(rows, () => "K");
    const series = groups.get("K");
    expect(series).toEqual([
      { createdAt: 100, v: "a" },
      { createdAt: 200, v: "b" },
      { createdAt: 300, v: "c" },
    ]);
  });

  test("groupHistorySeries: multiple scopes stay isolated; rows map 1:1", () => {
    const rows = [
      { createdAt: 1, k: "A" },
      { createdAt: 2, k: "B" },
      { createdAt: 3, k: "A" },
      { createdAt: 4, k: "A" },
    ];
    const groups = groupHistorySeries(rows, (r) => r.k);
    expect(groups.get("A")!.map((r) => r.createdAt)).toEqual([1, 3, 4]);
    expect(groups.get("B")!.map((r) => r.createdAt)).toEqual([2]);
    const total = [...groups.values()].reduce((n, l) => n + l.length, 0);
    expect(total).toBe(rows.length);
  });

  test("groupHistorySeries: stable for equal timestamps (ties preserved)", () => {
    const rows = [
      { createdAt: 10, tag: "first" },
      { createdAt: 10, tag: "second" },
    ];
    const groups = groupHistorySeries(rows, () => "K");
    expect(groups.get("K")!.map((r) => r.tag)).toEqual(["first", "second"]);
  });

  test("groupHistorySeries: empty input → empty map", () => {
    expect(groupHistorySeries([], () => "K").size).toBe(0);
  });

  test("scoreColorClass: ±25 verdict bands match the engine thresholds", () => {
    expect(scoreColorClass(25)).toBe("text-gate-pass");
    expect(scoreColorClass(24.9)).toBe("text-muted-foreground");
    expect(scoreColorClass(-25)).toBe("text-gate-block");
    expect(scoreColorClass(-24.9)).toBe("text-muted-foreground");
    expect(scoreColorClass(0)).toBe("text-muted-foreground");
    expect(scoreColorClass(100)).toBe("text-gate-pass");
    expect(scoreColorClass(-100)).toBe("text-gate-block");
  });

  test("probabilityColorClass: gate bands PASS ≥ 50 / WARN 35–50 / BLOCK < 35", () => {
    expect(probabilityColorClass(50)).toBe("text-gate-pass");
    expect(probabilityColorClass(49.9)).toBe("text-gate-warn");
    expect(probabilityColorClass(35)).toBe("text-gate-warn");
    expect(probabilityColorClass(34.9)).toBe("text-gate-block");
    expect(probabilityColorClass(0)).toBe("text-gate-block");
  });

  test("dataQualitySummary: well-formed report renders the one-line summary", () => {
    const json = JSON.stringify({
      ok: true,
      quality: "DEGRADED",
      candleCount: 150,
      issues: [{}, {}],
      maxGap: 2,
      staleBars: 1,
    });
    expect(dataQualitySummary(json)).toBe(
      "DQ DEGRADED · 150 candles · 2 issues · stale 1 bars · max gap 2",
    );
  });

  test("dataQualitySummary: malformed JSON → null, never a crash", () => {
    expect(dataQualitySummary("{not json")).toBeNull();
  });

  test("dataQualitySummary: null/undefined/empty → null (absence stated as absence)", () => {
    expect(dataQualitySummary(null)).toBeNull();
    expect(dataQualitySummary(undefined)).toBeNull();
    expect(dataQualitySummary("")).toBeNull();
  });

  test("dataQualitySummary: wrong shape (quality missing / not a string) → null", () => {
    expect(dataQualitySummary(JSON.stringify({ nope: 1 }))).toBeNull();
    expect(dataQualitySummary(JSON.stringify({ quality: 42 }))).toBeNull();
    expect(dataQualitySummary(JSON.stringify([1, 2, 3]))).toBeNull();
  });

  test("dataQualitySummary: missing numeric fields degrade to defaults, not NaN", () => {
    const s = dataQualitySummary(JSON.stringify({ quality: "GOOD" }));
    expect(s).toBe("DQ GOOD · ? candles · 0 issues · stale 0 bars · max gap 0");
  });

  test("signalAuditLines: full modern signal → complete audit chain", () => {
    const input: SignalAuditInput = {
      strategyVersion: "3.0.0",
      weightVersion: "futures-weights-3.0.0",
      featureVersion: "features-3.0.0",
      regime: "STRONG_BULL",
      riskVerdict: "APPROVED",
      riskRejects: [],
      liquidationDistancePct: 3.0,
      unavailable: ["FUNDING: okx spot has no funding"],
      dataQuality: JSON.stringify({ quality: "GOOD", candleCount: 150, issues: [], maxGap: 0, staleBars: 0 }),
      mlModelVersion: "logreg-l2-1.0.0+abc",
    };
    expect(signalAuditLines(input)).toEqual([
      "versions 3.0.0 · futures-weights-3.0.0 · features-3.0.0",
      "regime STRONG BULL",
      "risk APPROVED",
      "liquidation estimate 3.0% (~1/leverage, approximate — true venue distance is shorter)",
      "DQ GOOD · 150 candles · 0 issues · stale 0 bars · max gap 0",
      "data excluded: FUNDING: okx spot has no funding",
      "ML-gated by logreg-l2-1.0.0+abc",
    ]);
  });

  test("signalAuditLines: rejects are listed when present", () => {
    expect(
      signalAuditLines({ riskVerdict: "REJECTED", riskRejects: ["ATR_CAP", "LOW_CONFIDENCE"] }),
    ).toEqual(["risk REJECTED — rejects: ATR_CAP, LOW_CONFIDENCE"]);
  });

  test("signalAuditLines: legacy signal (no optional fields) → empty list, nothing fabricated", () => {
    expect(signalAuditLines({})).toEqual([]);
    expect(signalAuditLines({ strategyVersion: null, regime: null })).toEqual([]);
  });
});
