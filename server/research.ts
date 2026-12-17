import { Hono } from "hono";
import { resolveAuthSession } from "./auth";
import { fetchWithTimeout } from "./http";

export const researchRoutes = new Hono();

async function listRows(session: NonNullable<Awaited<ReturnType<typeof resolveAuthSession>>>, table: string, select: string) {
  const query = new URLSearchParams({
    select, user_id: `eq.${session.user.id}`, order: "created_at.desc", limit: "50",
  });
  const response = await fetchWithTimeout(
    `${session.database.url}/rest/v1/${table}?${query.toString()}`,
    { headers: { apikey: session.database.serviceKey, Authorization: `Bearer ${session.database.serviceKey}` } },
  );
  if (!response.ok) throw new Error("RESEARCH_READ_UNAVAILABLE");
  return response.json() as Promise<Array<Record<string, unknown>>>;
}

researchRoutes.get("/candidates", async (c) => {
  let session;
  try { session = await resolveAuthSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  try {
    const rows = await listRows(session, "ml_research_candidates",
      "id,symbol,exchange,source_exchange,timeframe,model_version,pipeline_version,feature_version,validation_status,candle_count,dataset_rows,candidate,created_at");
    return c.json({ items: rows });
  } catch { return c.json({ error: "Research records are temporarily unavailable." }, 503); }
});

researchRoutes.get("/ai-runs", async (c) => {
  let session;
  try { session = await resolveAuthSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  try {
    const rows = await listRows(session, "ai_analysis_runs",
      "id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,provider,model,prompt_version,analysis,observed_at,duration_ms,created_at");
    return c.json({ items: rows });
  } catch { return c.json({ error: "AI research records are temporarily unavailable." }, 503); }
});
