import { fetchWithTimeout } from "./http";
import type { AuthenticatedSession } from "./auth";
import type { IsolatedMlCandidate } from "../src/engine/ml/research";
import type { AiQualityAudit } from "./ai-quality";
import {
  AI_ANALYSIS_PROMPT_VERSION,
  parseGroundedAiAnalysis,
  validateGroundedSignalContext,
  type GroundedAiAnalysis,
  type GroundedSignalContext,
} from "./ai-analysis";

async function callRpc<T>(
  session: AuthenticatedSession,
  name: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetchWithTimeout(`${session.database.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: session.database.serviceKey,
      Authorization: `Bearer ${session.database.serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("RESEARCH_STORAGE_UNAVAILABLE");
  return await response.json() as T;
}

export async function persistMlResearchCandidate(
  session: AuthenticatedSession,
  candidate: IsolatedMlCandidate,
): Promise<string> {
  if (candidate.status !== "RESEARCH_ONLY" || candidate.promotionEligible !== false ||
      candidate.scope.marketType !== "SPOT" || candidate.scope.exchange !== candidate.scope.sourceExchange ||
      candidate.candleAudit.gaps !== 0 ||
      candidate.restrictions.persisted !== false || candidate.restrictions.promoted !== false ||
      candidate.restrictions.usedBySignalScoring !== false || candidate.restrictions.liveTradingAuthority !== false) {
    throw new Error("RESEARCH_CANDIDATE_GATE_REJECTED");
  }
  const result = await callRpc<{ candidateId?: string; error?: string }>(
    session,
    "signaldesk_record_ml_research_candidate",
    {
      p_user_id: session.user.id,
      p_candidate: candidate,
      p_created_at: Date.now(),
    },
  );
  if (result.error || !result.candidateId) throw new Error(result.error ?? "RESEARCH_CANDIDATE_PERSIST_FAILED");
  return result.candidateId;
}

export async function persistGroundedAiAnalysis(
  session: AuthenticatedSession,
  context: GroundedSignalContext,
  analysis: GroundedAiAnalysis,
  metadata: { provider: "groq"; model: string; durationMs: number; qualityAudit?: AiQualityAudit },
): Promise<string> {
  const valid = validateGroundedSignalContext(context);
  const encodedAnalysis = JSON.stringify(analysis);
  if (!encodedAnalysis) throw new Error("INVALID_AI_ANALYSIS_SCHEMA");
  const validatedAnalysis = parseGroundedAiAnalysis(encodedAnalysis);
  if (!Number.isFinite(metadata.durationMs) || metadata.durationMs < 0 ||
      metadata.durationMs > 120_000 || !/^[a-zA-Z0-9._:-]{3,128}$/.test(metadata.model)) {
    throw new Error("INVALID_AI_ANALYSIS_METADATA");
  }
  if (metadata.qualityAudit && (
      !Number.isFinite(metadata.qualityAudit.latencyMs) || metadata.qualityAudit.latencyMs < 0 ||
      !Number.isFinite(metadata.qualityAudit.unsupportedClaimRate) ||
      metadata.qualityAudit.unsupportedClaimRate < 0 || metadata.qualityAudit.unsupportedClaimRate > 1 ||
      !Number.isInteger(metadata.qualityAudit.evidenceCount) || metadata.qualityAudit.evidenceCount < 0
    )) throw new Error("INVALID_AI_QUALITY_AUDIT");
  const result = await callRpc<{ analysisRunId?: string; error?: string }>(
    session,
    "signaldesk_record_grounded_ai_analysis",
    {
      p_user_id: session.user.id,
      p_signal_id: valid.signalId,
      p_signal_snapshot: valid,
      p_analysis: {
        ...validatedAnalysis,
        ...(metadata.qualityAudit ? { qualityAudit: metadata.qualityAudit } : {}),
      },
      p_provider: metadata.provider,
      p_model: metadata.model,
      p_prompt_version: AI_ANALYSIS_PROMPT_VERSION,
      p_duration_ms: metadata.durationMs,
      p_created_at: Date.now(),
    },
  );
  if (result.error || !result.analysisRunId) throw new Error(result.error ?? "AI_ANALYSIS_PERSIST_FAILED");
  return result.analysisRunId;
}

export async function loadGroundedSignalContext(
  session: AuthenticatedSession,
  signalId: string,
): Promise<GroundedSignalContext> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(signalId)) {
    throw new Error("INVALID_SIGNAL_ID");
  }
  const query = new URLSearchParams({
    select: "id,symbol,exchange,source_exchange,timeframe,market_type,side,score,probability,created_at,price,price_change_pct_24h,rsi,macd_hist,atr_pct,ema_stack,regime,risk_verdict,stop_loss,take_profit,risk_reward_net,reasons,category_scores,data_quality",
    id: `eq.${signalId}`,
    user_id: `eq.${session.user.id}`,
    limit: "1",
  });
  const response = await fetchWithTimeout(
    `${session.database.url}/rest/v1/signals?${query.toString()}`,
    {
      headers: {
        apikey: session.database.serviceKey,
        Authorization: `Bearer ${session.database.serviceKey}`,
      },
    },
  );
  if (!response.ok) throw new Error("SIGNAL_SNAPSHOT_UNAVAILABLE");
  const rows = await response.json() as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row || rows.length !== 1) throw new Error("SIGNAL_NOT_FOUND");

  let dataQuality: unknown;
  try {
    dataQuality = typeof row.data_quality === "string"
      ? JSON.parse(row.data_quality)
      : row.data_quality;
  } catch {
    throw new Error("SIGNAL_DATA_QUALITY_UNAVAILABLE");
  }
  if (!dataQuality || typeof dataQuality !== "object") {
    throw new Error("SIGNAL_DATA_QUALITY_UNAVAILABLE");
  }

  const context: GroundedSignalContext = {
    signalId: String(row.id),
    symbol: String(row.symbol),
    preferredExchange: String(row.exchange),
    sourceExchange: String(row.source_exchange ?? ""),
    timeframe: String(row.timeframe),
    marketType: row.market_type as "SPOT" | "FUTURES",
    side: row.side as GroundedSignalContext["side"],
    score: Number(row.score),
    probability: Number(row.probability),
    observedAt: Number(row.created_at),
    price: Number(row.price),
    priceChangePct24h: Number(row.price_change_pct_24h),
    indicators: {
      rsi: Number(row.rsi),
      macdHistogram: Number(row.macd_hist),
      atrPct: Number(row.atr_pct),
      emaStack: row.ema_stack as GroundedSignalContext["indicators"]["emaStack"],
    },
    regime: String(row.regime ?? ""),
    risk: {
      verdict: String(row.risk_verdict ?? ""),
      stopLoss: row.stop_loss == null ? null : Number(row.stop_loss),
      takeProfit: row.take_profit == null ? null : Number(row.take_profit),
      riskRewardNet: row.risk_reward_net == null ? null : Number(row.risk_reward_net),
    },
    reasons: row.reasons as string[],
    categoryScores: (row.category_scores as Array<{ category: string; score: number }>) ?? [],
    dataQuality: dataQuality as GroundedSignalContext["dataQuality"],
  };
  return validateGroundedSignalContext(context);
}
