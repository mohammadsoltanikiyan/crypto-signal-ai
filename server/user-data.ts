import { fetchWithTimeout } from "./http";
import { Hono } from "hono";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  type ExchangeName,
  type Timeframe,
} from "../src/lib/exchanges";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";
import { OBS_VERSION, summarizeEvents, type EventRec } from "../src/engine/observability";
import { paperTradingRoutes } from "./paper-trading";

const app = new Hono();

async function databaseRequest(
  session: AuthenticatedSession,
  path: string,
  init?: RequestInit,
) {
  return fetchWithTimeout(`${session.database.url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: session.database.serviceKey,
      Authorization: `Bearer ${session.database.serviceKey}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
}

async function databaseRpc<T>(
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
  if (!response.ok) throw new Error("USER_DATA_STORAGE_UNAVAILABLE");
  return (await response.json()) as T;
}

function validSymbol(symbol: string) {
  return /^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol);
}

app.get("/watchlist", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  try {
    const response = await databaseRequest(
      session,
      `watchlist?user_id=eq.${session.user.id}&select=id,symbol,exchange,timeframe,market_type,created_at&order=created_at.desc`,
    );
    if (!response.ok) return c.json({ error: "Could not load your watchlist." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load your watchlist." }, 503);
  }
});

app.post("/watchlist", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: {
    symbol?: unknown;
    exchange?: unknown;
    timeframe?: unknown;
    marketType?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body." }, 400);
  }

  const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  const exchange = typeof body.exchange === "string" ? body.exchange.trim().toLowerCase() : "";
  const timeframe = typeof body.timeframe === "string" ? body.timeframe.trim() : "";
  const marketType = typeof body.marketType === "string" ? body.marketType.trim().toUpperCase() : "SPOT";

  if (!validSymbol(symbol)) return c.json({ error: "Invalid market symbol." }, 400);
  if (!EXCHANGES.includes(exchange as ExchangeName)) return c.json({ error: "Unsupported exchange." }, 400);
  if (!TIMEFRAMES.includes(timeframe as Timeframe)) return c.json({ error: "Unsupported timeframe." }, 400);
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  }
  if (
    marketType === "FUTURES" &&
    !FUTURES_EXCHANGES.includes(exchange as (typeof FUTURES_EXCHANGES)[number])
  ) {
    return c.json({ error: "Futures are not supported on the selected exchange." }, 400);
  }

  try {
    const result = await databaseRpc<{
      item?: unknown;
      duplicate?: boolean;
      error?: string;
    }>(session, "signaldesk_add_watchlist", {
      p_user_id: session.user.id,
      p_symbol: symbol,
      p_exchange: exchange,
      p_timeframe: timeframe,
      p_market_type: marketType,
      p_created_at: Date.now(),
    });
    if (result.error === "WATCHLIST_LIMIT") {
      return c.json({ error: "Watchlist is full (40 pairs maximum)." }, 409);
    }
    if (result.error === "INVALID_INPUT" || !result.item) {
      return c.json({ error: "Invalid watchlist item." }, 400);
    }
    return c.json(
      { item: result.item, duplicate: result.duplicate ?? false },
      result.duplicate ? 200 : 201,
    );
  } catch {
    return c.json({ error: "Could not update your watchlist." }, 503);
  }
});

app.delete("/watchlist/:id", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  const id = c.req.param("id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return c.json({ error: "Invalid watchlist item ID." }, 400);
  }

  try {
    const removed = await databaseRpc<boolean>(session, "signaldesk_remove_watchlist", {
      p_user_id: session.user.id,
      p_item_id: id,
    });
    if (!removed) return c.json({ error: "Watchlist item not found." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ error: "Could not remove the watchlist item." }, 503);
  }
});

app.get("/signals", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const requested = Number(c.req.query("limit") ?? 50);
  const limit = Number.isFinite(requested) ? Math.max(1, Math.min(500, Math.floor(requested))) : 50;
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "*",
      order: "created_at.desc",
      limit: String(limit),
    });
    const response = await databaseRequest(session, `signals?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load signal history." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load signal history." }, 503);
  }
});

app.get("/signal-history", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const requested = Number(c.req.query("limit") ?? 400);
  const limit = Number.isFinite(requested) ? Math.max(1, Math.min(500, Math.floor(requested))) : 400;
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "symbol,exchange,timeframe,market_type,created_at,score,probability",
      order: "created_at.desc",
      limit: String(limit),
    });
    const response = await databaseRequest(session, `signals?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load signal history." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load signal history." }, 503);
  }
});

app.get("/adaptive-weights", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "symbol,exchange,market_type,category,wins,losses,last_updated_at",
      order: "symbol.asc",
    });
    const response = await databaseRequest(session, `adaptive_weights?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load adaptive weights." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load adaptive weights." }, 503);
  }
});

app.get("/analyses", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "symbol,exchange,timeframe,market_type,summary,model,created_at",
      order: "created_at.desc",
      limit: "100",
    });
    const response = await databaseRequest(session, `ai_analyses?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load AI analyses." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load AI analyses." }, 503);
  }
});

app.post("/paper/account", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: { marketType?: unknown; startingEquity?: unknown; leverageCap?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body." }, 400);
  }
  const marketType = typeof body.marketType === "string" ? body.marketType.toUpperCase() : "";
  const startingEquity = body.startingEquity;
  const leverageCap = body.leverageCap;
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  }
  if (
    typeof startingEquity !== "number" ||
    !Number.isFinite(startingEquity) ||
    startingEquity < 100 ||
    startingEquity > 10_000_000
  ) {
    return c.json({ error: "Starting equity must be between 100 and 10,000,000 quote units." }, 400);
  }
  if (
    leverageCap !== undefined &&
    (typeof leverageCap !== "number" || !Number.isFinite(leverageCap))
  ) {
    return c.json({ error: "Invalid leverage cap." }, 400);
  }

  try {
    const result = await databaseRpc<{
      account?: Record<string, unknown>;
      reset?: boolean;
      error?: string;
    }>(session, "signaldesk_reset_paper_account", {
      p_user_id: session.user.id,
      p_market_type: marketType,
      p_starting_equity: startingEquity,
      p_leverage_cap: leverageCap ?? 3,
    });
    if (result.error === "OPEN_POSITIONS") {
      return c.json({ error: "Close all open paper positions before resetting the account." }, 409);
    }
    if (result.error === "INVALID_INPUT" || !result.account) {
      return c.json({ error: "Invalid paper account settings." }, 400);
    }
    return c.json({ account: result.account, reset: result.reset ?? false }, result.reset ? 200 : 201);
  } catch {
    return c.json({ error: "Could not initialize the paper account." }, 503);
  }
});

app.get("/paper/account", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const marketType = (c.req.query("marketType") ?? "SPOT").toUpperCase();
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  }
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      market_type: `eq.${marketType}`,
      select: "*",
      limit: "1",
    });
    const response = await databaseRequest(session, `paper_accounts?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load the paper account." }, 503);
    const rows = (await response.json()) as unknown[];
    return c.json({ account: rows[0] ?? null });
  } catch {
    return c.json({ error: "Could not load the paper account." }, 503);
  }
});

app.get("/paper/positions", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const marketType = (c.req.query("marketType") ?? "SPOT").toUpperCase();
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  }
  try {
    const accountQuery = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      market_type: `eq.${marketType}`,
      select: "id",
      limit: "1",
    });
    const accountResponse = await databaseRequest(session, `paper_accounts?${accountQuery.toString()}`);
    if (!accountResponse.ok) return c.json({ error: "Could not load paper positions." }, 503);
    const accounts = (await accountResponse.json()) as Array<{ id: string }>;
    if (!accounts[0]) return c.json({ open: [], closed: [] });

    const positionsQuery = new URLSearchParams({
      account_id: `eq.${accounts[0].id}`,
      user_id: `eq.${session.user.id}`,
      select: "*",
      order: "entry_time.desc",
    });
    const positionsResponse = await databaseRequest(session, `paper_positions?${positionsQuery.toString()}`);
    if (!positionsResponse.ok) return c.json({ error: "Could not load paper positions." }, 503);
    const rows = (await positionsResponse.json()) as Array<Record<string, unknown>>;
    const open = rows.filter((row) => row.status === "OPEN");
    const closed = rows
      .filter((row) => row.status === "CLOSED")
      .sort((a, b) => Number(b.closed_at ?? 0) - Number(a.closed_at ?? 0))
      .slice(0, 50);
    return c.json({ open, closed });
  } catch {
    return c.json({ error: "Could not load paper positions." }, 503);
  }
});

app.get("/ml-models", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const requested = Number(c.req.query("limit") ?? 20);
  const limit = Number.isFinite(requested) ? Math.max(1, Math.min(100, Math.floor(requested))) : 20;
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "*",
      order: "trained_at.desc",
      limit: String(limit),
    });
    const response = await databaseRequest(session, `ml_models?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load ML model history." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load ML model history." }, 503);
  }
});


app.get("/events/summary", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await resolveAuthSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "kind,ok,duration_ms,scope,detail,created_at",
      order: "created_at.desc",
      limit: "500",
    });
    const response = await databaseRequest(session, `system_events?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not summarize system events." }, 503);
    const rows = await response.json() as Array<{
      kind: string; ok: boolean; duration_ms: number | null;
      scope: string | null; detail: string | null; created_at: number;
    }>;
    const events: EventRec[] = rows.map(row => ({
      kind: row.kind,
      ok: row.ok,
      ...(row.duration_ms == null ? {} : { durationMs: Number(row.duration_ms) }),
      ...(row.scope ? { scope: row.scope } : {}),
      ...(row.detail ? { detail: row.detail } : {}),
      createdAt: Number(row.created_at),
    }));
    return c.json({
      version: OBS_VERSION,
      windowMs: 24 * 3_600_000,
      summaries: summarizeEvents(events, Date.now()),
    });
  } catch {
    return c.json({ error: "Could not summarize system events." }, 503);
  }
});

app.get("/events", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const requested = Number(c.req.query("limit") ?? 100);
  const limit = Number.isFinite(requested) ? Math.max(1, Math.min(500, Math.floor(requested))) : 100;
  try {
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      select: "*",
      order: "created_at.desc",
      limit: String(limit),
    });
    const response = await databaseRequest(session, `system_events?${query.toString()}`);
    if (!response.ok) return c.json({ error: "Could not load system events." }, 503);
    return c.json({ items: await response.json() });
  } catch {
    return c.json({ error: "Could not load system events." }, 503);
  }
});

app.route("/paper", paperTradingRoutes);

export const userDataRoutes = app;
