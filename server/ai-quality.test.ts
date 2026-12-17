import { describe, expect, test } from "bun:test";
import { auditGroundedAiOutput } from "./ai-quality";
import type { GroundedAiAnalysis, GroundedSignalContext } from "./ai-analysis";

const context: GroundedSignalContext = {
  signalId: "123e4567-e89b-42d3-a456-426614174001", symbol: "BTC/USDT",
  preferredExchange: "binance", sourceExchange: "binance", timeframe: "1h",
  marketType: "SPOT", side: "LONG", score: 50, probability: 60,
  observedAt: 1_700_000_000_000, price: 42000, priceChangePct24h: 1,
  indicators: { rsi: 55, macdHistogram: 1, atrPct: 1, emaStack: "BULL" },
  regime: "TRENDING", risk: { verdict: "APPROVED", stopLoss: 41000, takeProfit: 44000, riskRewardNet: 2 },
  reasons: ["trend"], categoryScores: [{ category: "TREND", score: 10 }],
  dataQuality: { ok: true, issues: [] },
};
const analysis: GroundedAiAnalysis = {
  summary: "LONG signal with RSI 55 and category score 10; projected target 999999.",
  supportingEvidence: [{ field: "indicators.rsi", interpretation: "RSI is 55." }],
  counterEvidence: [], risks: [{ field: "risk.verdict", interpretation: "Risk is APPROVED." }],
  dataQualityCaveats: [], invalidationConditions: [], uncertainty: "Snapshot only.",
};

describe("AI quality audit", () => {
  test("measures unsupported numeric claims, field references, latency, cost and stability", () => {
    const audit = auditGroundedAiOutput({
      context, analysis, latencyMs: 125, inputTokens: 1000, outputTokens: 500,
      inputUsdPerMillionTokens: 0.5, outputUsdPerMillionTokens: 1,
      previous: analysis,
    });
    expect(audit.invalidReferences).toBe(1);
    expect(audit.unsupportedNumericClaims).toBe(1);
    expect(audit.estimatedCostUsd).toBeCloseTo(0.001);
    expect(audit.latencyMs).toBe(125);
    expect(audit.stabilityVsPrevious).toBe(1);
  });

  test("rejects invalid latency", () => {
    expect(() => auditGroundedAiOutput({ context, analysis, latencyMs: -1 }))
      .toThrow("INVALID_AI_AUDIT_LATENCY");
  });
});
