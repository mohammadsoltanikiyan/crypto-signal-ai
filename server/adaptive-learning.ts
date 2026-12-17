import { Hono } from "hono";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";

async function dbRequest(
  session: AuthenticatedSession,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${session.database.url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: session.database.serviceKey,
      Authorization: `Bearer ${session.database.serviceKey}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

async function dbRpc<T>(
  session: AuthenticatedSession,
  name: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await dbRequest(session, `rpc/${name}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("ADAPTIVE_STORAGE_UNAVAILABLE");
  return await response.json() as T;
}

async function sessionFor(cookie: string | undefined) {
  return resolveAuthSession(cookie);
}

export const adaptiveLearningRoutes = new Hono();

adaptiveLearningRoutes.get("/status", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await sessionFor(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "enabled,updated_at",
      limit: "1",
    });
    const settingsResponse = await dbRequest(session, `adaptive_learning_settings?${query}`);
    if (!settingsResponse.ok) return c.json({ error: "Adaptive status is unavailable." }, 503);
    const settings = await settingsResponse.json() as Array<{ enabled: boolean; updated_at: number }>;
    const enabled = settings[0]?.enabled === true;

    const eventQuery = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "processing_status",
      limit: "1000",
    });
    const eventsResponse = await dbRequest(session, `adaptive_feedback_events?${eventQuery}`);
    if (!eventsResponse.ok) return c.json({ error: "Adaptive event status is unavailable." }, 503);
    const events = await eventsResponse.json() as Array<{ processing_status: string }>;
    return c.json({
      enabled,
      updatedAt: settings[0]?.updated_at ?? null,
      events: {
        pending: events.filter((item) => item.processing_status === "PENDING").length,
        processed: events.filter((item) => item.processing_status === "PROCESSED").length,
        neutral: events.filter((item) => item.processing_status === "NEUTRAL").length,
        ineligible: events.filter((item) => item.processing_status === "INELIGIBLE").length,
      },
      activation: enabled ? "USER_ENABLED" : "DISABLED_BY_DEFAULT",
    });
  } catch {
    return c.json({ error: "Could not load adaptive status." }, 503);
  }
});

adaptiveLearningRoutes.post("/settings", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await sessionFor(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: { enabled?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid request body." }, 400); }
  if (typeof body.enabled !== "boolean") {
    return c.json({ error: "enabled must be a boolean." }, 400);
  }

  try {
    const result = await dbRpc<{ error?: string; enabled?: boolean; processing?: unknown }>(
      session,
      "signaldesk_set_adaptive_learning_enabled",
      { p_user_id: session.user.id, p_enabled: body.enabled },
    );
    if (result.error) return c.json({ error: "Could not update adaptive settings." }, 400);
    return c.json({
      enabled: result.enabled === true,
      processing: result.processing ?? null,
      note: body.enabled
        ? "Adaptive learning enabled for this account; only verified closed paper positions can contribute."
        : "Adaptive learning disabled; future scoring uses neutral adaptive weights.",
    });
  } catch {
    return c.json({ error: "Could not update adaptive settings." }, 503);
  }
});

adaptiveLearningRoutes.post("/process", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await sessionFor(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: { limit?: unknown } = {};
  try { body = await c.req.json(); } catch { /* empty body is allowed */ }
  const limit = body.limit === undefined ? 50 : body.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return c.json({ error: "limit must be an integer from 1 to 100." }, 400);
  }

  try {
    const result = await dbRpc<{ error?: string; processed?: number; neutral?: number; ineligible?: number }>(
      session,
      "signaldesk_process_adaptive_feedback",
      { p_user_id: session.user.id, p_limit: limit },
    );
    if (result.error === "ADAPTIVE_DISABLED") {
      return c.json({ error: "Adaptive learning is disabled for this account." }, 409);
    }
    if (result.error) return c.json({ error: "Could not process adaptive feedback." }, 400);
    return c.json({ ok: true, ...result });
  } catch {
    return c.json({ error: "Could not process adaptive feedback." }, 503);
  }
});
