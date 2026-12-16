import { Hono } from "hono";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  type ExchangeName,
  type Timeframe,
} from "../src/convex/exchanges";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";

const app = new Hono();

async function databaseRequest(
  session: AuthenticatedSession,
  path: string,
  init?: RequestInit,
) {
  return fetch(`${session.database.url}/rest/v1/${path}`, {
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
  const response = await fetch(`${session.database.url}/rest/v1/rpc/${name}`, {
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

export const userDataRoutes = app;
