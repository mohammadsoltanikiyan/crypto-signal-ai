import { readFile } from "node:fs/promises";
import type { AuthenticatedSession } from "../server/auth";
import { loadGroundedSignalContext } from "../server/ml-ai-storage";
import {
  generateGroundedAiAnalysis,
  parseGroundedAiAnalysis,
  validateGroundedSignalContext,
  type GroundedSignalContext,
} from "../server/ai-analysis";

// Research-only provider evaluation. It does not expose an HTTP endpoint,
// optionally persist a research record, change production AI gates, or connect to scoring.
async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== "--persist");
  const persist = process.argv.includes("--persist");
  const inputPath = args[0];
  if (!inputPath) throw new Error("Usage: bun run ai:research-eval <signal-id|signal-context.json> [previous-analysis.json] [--persist]");
  const databaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const userId = process.env.RESEARCH_OWNER_USER_ID;
  let context: GroundedSignalContext;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(inputPath)) {
    if (!databaseUrl || !serviceKey || !userId) {
      throw new Error("Signal ID input requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and RESEARCH_OWNER_USER_ID.");
    }
    const session = {
      user: { id: userId, email: "", name: null },
      database: { url: databaseUrl, serviceKey },
    } as AuthenticatedSession;
    context = await loadGroundedSignalContext(session, inputPath);
  } else {
    context = validateGroundedSignalContext(
      JSON.parse(await readFile(inputPath, "utf8")) as GroundedSignalContext,
    );
  }
  if (persist && (!databaseUrl || !serviceKey || !userId)) {
    throw new Error("--persist requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and RESEARCH_OWNER_USER_ID.");
  }
  const previousPath = args[1];
  let previous = previousPath
    ? parseGroundedAiAnalysis(await readFile(previousPath, "utf8"))
    : undefined;
  if (persist && !previous) {
    const query = new URLSearchParams({
      select: "analysis",
      user_id: `eq.${userId}`,
      signal_id: `eq.${context.signalId}`,
      order: "created_at.desc",
      limit: "1",
    });
    const response = await fetch(`${databaseUrl}/rest/v1/ai_analysis_runs?${query}`, {
      headers: { apikey: serviceKey!, Authorization: `Bearer ${serviceKey!}` },
    });
    if (!response.ok) throw new Error("AI_RESEARCH_HISTORY_READ_FAILED");
    const rows = await response.json() as Array<{ analysis?: unknown }>;
    if (rows[0]?.analysis) previous = parseGroundedAiAnalysis(JSON.stringify(rows[0].analysis));
  }
  const result = await generateGroundedAiAnalysis(
    context,
    process.env,
    "research",
    previous,
  );
  let analysisRunId: string | null = null;
  if (persist) {
    const response = await fetch(`${databaseUrl}/rest/v1/rpc/signaldesk_record_grounded_ai_analysis`, {
      method: "POST",
      headers: {
        apikey: serviceKey!,
        Authorization: `Bearer ${serviceKey!}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_user_id: userId,
        p_signal_id: context.signalId,
        p_signal_snapshot: context,
        p_analysis: { ...result.analysis, qualityAudit: result.qualityAudit },
        p_provider: result.provider,
        p_model: result.model,
        p_prompt_version: result.promptVersion,
        p_duration_ms: result.latencyMs,
        p_created_at: Date.now(),
      }),
    });
    if (!response.ok) throw new Error("AI_RESEARCH_PERSIST_FAILED");
    const saved = await response.json() as { analysisRunId?: string; error?: string };
    if (saved.error || !saved.analysisRunId) throw new Error(saved.error ?? "AI_RESEARCH_PERSIST_FAILED");
    analysisRunId = saved.analysisRunId;
  }
  console.log(JSON.stringify({
    mode: "RESEARCH_ONLY",
    persistedAnalysisRunId: analysisRunId,
    provider: result.provider,
    model: result.model,
    promptVersion: result.promptVersion,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    qualityAudit: result.qualityAudit,
    analysis: result.analysis,
    productionAiActivation: "UNCHANGED",
    signalScoringIntegration: "UNCHANGED",
  }, null, 2));
}

main().catch(error => {
  console.error(`[ai-research-eval] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
