import { fetchWithTimeout } from "./http";
import type { AuthenticatedSession } from "./auth";
import type { IsolatedMlCandidate } from "../src/engine/ml/research";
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
  metadata: { provider: "groq"; model: string; durationMs: number },
): Promise<string> {
  const valid = validateGroundedSignalContext(context);
  const encodedAnalysis = JSON.stringify(analysis);
  if (!encodedAnalysis) throw new Error("INVALID_AI_ANALYSIS_SCHEMA");
  const validatedAnalysis = parseGroundedAiAnalysis(encodedAnalysis);
  if (!Number.isFinite(metadata.durationMs) || metadata.durationMs < 0 ||
      metadata.durationMs > 120_000 || !/^[a-zA-Z0-9._:-]{3,128}$/.test(metadata.model)) {
    throw new Error("INVALID_AI_ANALYSIS_METADATA");
  }
  const result = await callRpc<{ analysisRunId?: string; error?: string }>(
    session,
    "signaldesk_record_grounded_ai_analysis",
    {
      p_user_id: session.user.id,
      p_signal_id: valid.signalId,
      p_signal_snapshot: valid,
      p_analysis: validatedAnalysis,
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
