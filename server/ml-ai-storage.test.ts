import { afterEach, describe, expect, test } from "bun:test";
import {
  loadGroundedSignalContext,
  persistGroundedAiAnalysis,
  persistMlResearchCandidate,
} from "./ml-ai-storage";
import type { AuthenticatedSession } from "./auth";
import type { IsolatedMlCandidate } from "../src/engine/ml/research";
import type { GroundedSignalContext, GroundedAiAnalysis } from "./ai-analysis";

const originalFetch = globalThis.fetch;
const session: AuthenticatedSession = {
  user: { id: "123e4567-e89b-42d3-a456-426614174000", email: "owner@example.test", name: "Test Owner" },
  database: { url: "https://db.example.test", serviceKey: "service-key" },
};

afterEach(() => { globalThis.fetch = originalFetch; });

const candidate = {
  status: "RESEARCH_ONLY",
  promotionEligible: false,
  scope: { exchange: "binance", sourceExchange: "binance", symbol: "BTC/USDT", timeframe: "1h", marketType: "SPOT", barMs: 3600000 },
  versions: { pipeline: "p1", model: "m1", feature: "f1", labeling: "l1", walkForward: "wf1" },
  candleAudit: { count: 220, firstTime: 1, lastTime: 2, duplicateTimestamps: 0, outOfOrderTimestamps: 0, gaps: 0, malformedBars: 0, closedBarsOnly: true },
  training: {
    candidates: 100, datasetRows: 80, trainRows: 50, validationRows: 20, purgedRows: 10,
    validationStatus: "NOT_VALIDATED", metrics: {}, classBalance: {}, selectedFeatures: ["rsi"],
    threshold: 0.5, walkForward: null,
  },
  artifact: { algorithm: "logistic", featureNames: ["rsi"], weights: [0.1], bias: 0, standardizer: {}, calibration: null },
  restrictions: { persisted: false, promoted: false, usedBySignalScoring: false, liveTradingAuthority: false },
} as unknown as IsolatedMlCandidate;

const context: GroundedSignalContext = {
  signalId: "123e4567-e89b-42d3-a456-426614174001",
  symbol: "BTC/USDT", preferredExchange: "binance", sourceExchange: "binance",
  timeframe: "1h", marketType: "SPOT", side: "LONG", score: 50, probability: 60,
  observedAt: 1_700_000_000_000, price: 42000, priceChangePct24h: 1,
  indicators: { rsi: 55, macdHistogram: 1, atrPct: 1, emaStack: "BULL" },
  regime: "TRENDING", risk: { verdict: "APPROVED", stopLoss: 41000, takeProfit: 44000, riskRewardNet: 2 },
  reasons: ["trend"], categoryScores: [{ category: "TREND", score: 10 }],
  dataQuality: { ok: true, issues: [] },
};
const analysis: GroundedAiAnalysis = {
  summary: "Grounded summary.",
  supportingEvidence: [{ field: "side", interpretation: "The stored direction is positive." }],
  counterEvidence: [], risks: [], dataQualityCaveats: [], invalidationConditions: [],
  uncertainty: "Snapshot only.",
};

describe("ML and AI append-only storage clients", () => {
  test("loads AI context from a persisted signal scoped to the authenticated user", async () => {
    let requestedUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return Response.json([{
        id: context.signalId,
        symbol: context.symbol,
        exchange: context.preferredExchange,
        source_exchange: context.sourceExchange,
        timeframe: context.timeframe,
        market_type: context.marketType,
        side: context.side,
        score: context.score,
        probability: context.probability,
        created_at: context.observedAt,
        price: context.price,
        price_change_pct_24h: context.priceChangePct24h,
        rsi: context.indicators.rsi,
        macd_hist: context.indicators.macdHistogram,
        atr_pct: context.indicators.atrPct,
        ema_stack: context.indicators.emaStack,
        regime: context.regime,
        risk_verdict: context.risk.verdict,
        stop_loss: context.risk.stopLoss,
        take_profit: context.risk.takeProfit,
        risk_reward_net: context.risk.riskRewardNet,
        reasons: context.reasons,
        category_scores: context.categoryScores,
        data_quality: JSON.stringify(context.dataQuality),
      }]);
    }) as typeof fetch;
    const loaded = await loadGroundedSignalContext(session, context.signalId);
    expect(loaded).toEqual(context);
    expect(requestedUrl).toContain(`user_id=eq.${session.user.id}`);
    expect(requestedUrl).toContain(`id=eq.${context.signalId}`);
  });

  test("refuses AI analysis when persisted source venue provenance is missing", async () => {
    globalThis.fetch = (async () => Response.json([{
      id: context.signalId, symbol: context.symbol, exchange: context.preferredExchange,
      source_exchange: null, timeframe: context.timeframe, market_type: context.marketType,
      side: context.side, score: context.score, probability: context.probability,
      created_at: context.observedAt, price: context.price,
      price_change_pct_24h: context.priceChangePct24h, rsi: context.indicators.rsi,
      macd_hist: context.indicators.macdHistogram, atr_pct: context.indicators.atrPct,
      ema_stack: context.indicators.emaStack, regime: context.regime,
      risk_verdict: context.risk.verdict, stop_loss: context.risk.stopLoss,
      take_profit: context.risk.takeProfit, risk_reward_net: context.risk.riskRewardNet,
      reasons: context.reasons, category_scores: context.categoryScores,
      data_quality: JSON.stringify(context.dataQuality),
    }])) as unknown as typeof fetch;
    await expect(loadGroundedSignalContext(session, context.signalId)).rejects.toThrow("INVALID_GROUNDED_SIGNAL_CONTEXT");
  });

  test("stores only a research-only candidate using the authenticated user scope", async () => {
    let requestBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ candidateId: "candidate-uuid" });
    }) as typeof fetch;
    await expect(persistMlResearchCandidate(session, candidate)).resolves.toBe("candidate-uuid");
    expect(requestBody?.p_user_id).toBe(session.user.id);
    expect(requestBody?.p_candidate).toEqual(candidate);
  });

  test("refuses a candidate with missing candle intervals before database access", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return Response.json({ candidateId: "unexpected" });
    }) as unknown as typeof fetch;
    const gapped = {
      ...candidate,
      candleAudit: { ...candidate.candleAudit, gaps: 1 },
    } as unknown as IsolatedMlCandidate;
    await expect(persistMlResearchCandidate(session, gapped)).rejects.toThrow("RESEARCH_CANDIDATE_GATE_REJECTED");
    expect(called).toBe(false);
  });

  test("refuses a candidate marked promoted before database access", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return Response.json({ candidateId: "unexpected" });
    }) as unknown as typeof fetch;
    const promoted = {
      ...candidate,
      restrictions: { ...candidate.restrictions, promoted: true },
    } as unknown as IsolatedMlCandidate;
    await expect(persistMlResearchCandidate(session, promoted)).rejects.toThrow("RESEARCH_CANDIDATE_GATE_REJECTED");
    expect(called).toBe(false);
  });

  test("rejects malformed evidence before persisting AI analysis", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return Response.json({ analysisRunId: "unexpected" });
    }) as unknown as typeof fetch;
    await expect(persistGroundedAiAnalysis(session, context, {
      ...analysis, risks: [{ field: "futurePrice", interpretation: "Unverified." }],
    }, { provider: "groq", model: "llama-3.3-70b-versatile", durationMs: 12 })).rejects.toThrow("INVALID_AI_ANALYSIS_SCHEMA");
    expect(called).toBe(false);
  });

  test("stores grounded AI output with the authenticated signal scope", async () => {
    let requestBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ analysisRunId: "analysis-uuid" });
    }) as typeof fetch;
    await expect(persistGroundedAiAnalysis(session, context, analysis, {
      provider: "groq", model: "llama-3.3-70b-versatile", durationMs: 12,
    })).resolves.toBe("analysis-uuid");
    expect(requestBody?.p_user_id).toBe(session.user.id);
    expect(requestBody?.p_signal_id).toBe(context.signalId);
    expect(requestBody?.p_prompt_version).toBe("grounded-signal-analysis-v1");
  });

  test("rejects malformed analysis metadata without storage access", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return Response.json({ analysisRunId: "unexpected" });
    }) as unknown as typeof fetch;
    await expect(persistGroundedAiAnalysis(session, context, analysis, {
      provider: "groq", model: "x", durationMs: -1,
    })).rejects.toThrow("INVALID_AI_ANALYSIS_METADATA");
    expect(called).toBe(false);
  });
});
