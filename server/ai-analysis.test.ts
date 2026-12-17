import { afterEach, describe, expect, test } from "bun:test";
import {
  buildGroundedAiPrompt,
  generateGroundedAiAnalysis,
  parseGroundedAiAnalysis,
  validateGroundedSignalContext,
  type GroundedSignalContext,
} from "./ai-analysis";

const context: GroundedSignalContext = {
  signalId: "123e4567-e89b-42d3-a456-426614174000",
  symbol: "BTC/USDT",
  preferredExchange: "binance",
  sourceExchange: "bybit",
  timeframe: "1h",
  marketType: "SPOT",
  side: "LONG",
  score: 72,
  probability: 64,
  observedAt: 1_700_000_000_000,
  price: 42000,
  priceChangePct24h: 1.2,
  indicators: { rsi: 58, macdHistogram: 12.5, atrPct: 1.4, emaStack: "BULL" },
  regime: "TRENDING",
  risk: { verdict: "APPROVED", stopLoss: 41000, takeProfit: 45000, riskRewardNet: 2 },
  reasons: ["EMA alignment", "Positive momentum"],
  categoryScores: [{ category: "TREND", score: 18 }],
  dataQuality: { ok: true, issues: [] },
};

const good = JSON.stringify({
  summary: "The stored signal has bullish trend evidence, with venue provenance caveat.",
  supportingEvidence: [{ field: "emaStack", interpretation: "This supports positive directional alignment." }],
  counterEvidence: [{ field: "atrPct", interpretation: "This indicates non-zero volatility exposure." }],
  risks: [{ field: "sourceExchange", interpretation: "The actual source venue differs from the preferred venue." }],
  dataQualityCaveats: ["Venue differs from preference."],
  invalidationConditions: ["Reassess if trend evidence reverses."],
  uncertainty: "This is a snapshot, not a forecast.",
});

describe("grounded AI analysis", () => {
  afterEach(() => {
    // Restore only the fetch implementation used by tests that stub it.
    globalThis.fetch = originalFetch;
  });
  const originalFetch = globalThis.fetch;

  test("prompt contains persisted facts and explicitly discloses source venue", () => {
    const prompt = buildGroundedAiPrompt(context);
    expect(prompt).toContain('"sourceExchange":"bybit"');
    expect(prompt).toContain("Never invent prices");
    expect(prompt).toContain("preferredExchange differs from sourceExchange");
  });

  test("rejects invalid probabilities and malformed context", () => {
    expect(() => validateGroundedSignalContext({ ...context, probability: 101 })).toThrow("INVALID_GROUNDED_SIGNAL_CONTEXT");
  });

  test("accepts only structured evidence with allowlisted fact references", () => {
    expect(parseGroundedAiAnalysis(good).supportingEvidence[0]?.field).toBe("emaStack");
    const bad = JSON.stringify({ ...JSON.parse(good), risks: [{ field: "futurePrice", interpretation: "Price will rise." }] });
    expect(() => parseGroundedAiAnalysis(bad)).toThrow("INVALID_AI_ANALYSIS_SCHEMA");
  });

  test("AI provider remains closed unless both independent gates are approved", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    await expect(generateGroundedAiAnalysis(context, {
      AI_ANALYSIS_ENABLED: "true",
      AI_ANALYSIS_OWNER_APPROVED: "false",
      GROQ_API_KEY: "x".repeat(32),
    })).rejects.toThrow("AI_ANALYSIS_DISABLED");
    expect(called).toBe(false);
  });

  test("research evaluation has independent approval gates from production AI activation", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response(JSON.stringify({ choices: [{ message: { content: good } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(generateGroundedAiAnalysis(context, {
      AI_ANALYSIS_ENABLED: "false",
      AI_ANALYSIS_OWNER_APPROVED: "false",
      AI_RESEARCH_EVAL_ENABLED: "true",
      AI_RESEARCH_EVAL_OWNER_APPROVED: "false",
      GROQ_API_KEY: "x".repeat(32),
    }, "research")).rejects.toThrow("AI_RESEARCH_EVAL_DISABLED");
    expect(called).toBe(false);

    const previous = parseGroundedAiAnalysis(good);
    const result = await generateGroundedAiAnalysis(context, {
      AI_ANALYSIS_ENABLED: "false",
      AI_ANALYSIS_OWNER_APPROVED: "false",
      AI_RESEARCH_EVAL_ENABLED: "true",
      AI_RESEARCH_EVAL_OWNER_APPROVED: "true",
      GROQ_API_KEY: "x".repeat(32),
    }, "research", previous);
    expect(result.qualityAudit.stabilityVsPrevious).toBe(1);
  });

  test("validates provider JSON and enforces bounded outbound timeout", async () => {
    let captured: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured = init;
      return new Response(JSON.stringify({
        choices: [{ message: { content: good } }],
        usage: { prompt_tokens: 1200, completion_tokens: 300 },
      }), { status: 200 });
    }) as typeof fetch;
    const result = await generateGroundedAiAnalysis(context, {
      AI_ANALYSIS_ENABLED: "true",
      AI_ANALYSIS_OWNER_APPROVED: "true",
      GROQ_API_KEY: "x".repeat(32),
      GROQ_MODEL: "llama-3.3-70b-versatile",
    });
    expect(result.provider).toBe("groq");
    expect(result.analysis.summary).toContain("bullish");
    expect(result.inputTokens).toBe(1200);
    expect(result.outputTokens).toBe(300);
    expect(result.qualityAudit.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.qualityAudit.evidenceCount).toBeGreaterThan(0);
    expect(captured?.signal).toBeInstanceOf(AbortSignal);
  });
});
