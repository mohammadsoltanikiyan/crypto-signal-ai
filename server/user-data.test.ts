import { afterEach, describe, expect, test } from "bun:test";
import { app } from "./app";

const userId = "8a6c7d80-1111-4111-8111-111111111111";
const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  AUTH_OTP_SECRET: "test-otp-secret-32-characters-minimum-value",
  AUTH_SESSION_SECRET: "test-session-secret-32-characters-minimum-value",
  FREEBUFF_EMAIL_API_KEY: "test-email-delivery-key",
  GROQ_API_KEY: "",
  GROQ_MODEL: "",
};
const savedEnv = Object.fromEntries(
  [...Object.keys(env), "NODE_ENV"].map((key) => [key, process.env[key]]),
);
const originalFetch = globalThis.fetch;

function configureEnv() {
  Object.entries(env).forEach(([key, value]) => { process.env[key] = value; });
  process.env.NODE_ENV = "test";
}

function mockSessionThen(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.includes("/rest/v1/auth_sessions?")) {
      return Response.json([{
        user: { id: userId, email: "trader@example.com", name: null },
      }]);
    }
    return handler(url, init);
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("user-scoped watchlist API", () => {
  test("requires a verified session before reading private data", async () => {
    configureEnv();
    const response = await app.request("/api/v1/user/watchlist");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required." });
  });

  test("returns only the authenticated user's watchlist", async () => {
    configureEnv();
    let watchlistUrl = "";
    mockSessionThen((url) => {
      watchlistUrl = url;
      return Response.json([{
        id: "8a6c7d80-2222-4222-8222-222222222222",
        symbol: "BTC/USDT",
        exchange: "mexc",
        timeframe: "1h",
        market_type: "SPOT",
        created_at: 1760000000000,
      }]);
    });

    const response = await app.request("/api/v1/user/watchlist", {
      headers: { Cookie: "signaldesk_session=valid-session" },
    });
    expect(response.status).toBe(200);
    expect(watchlistUrl).toContain(`user_id=eq.${userId}`);
    expect(await response.json()).toMatchObject({
      items: [{ symbol: "BTC/USDT", exchange: "mexc" }],
    });
  });

  test("lists signals with a bounded page size and user filter", async () => {
    configureEnv();
    let signalsUrl = "";
    mockSessionThen((url) => {
      signalsUrl = url;
      return Response.json([{ id: "signal-1", symbol: "BTC/USDT" }]);
    });

    const response = await app.request("/api/v1/user/signals?limit=9999", {
      headers: { Cookie: "signaldesk_session=valid-session" },
    });
    expect(response.status).toBe(200);
    expect(signalsUrl).toContain(`user_id=eq.${userId}`);
    expect(signalsUrl).toContain("limit=500");
    expect(await response.json()).toMatchObject({ items: [{ symbol: "BTC/USDT" }] });
  });

  test("creates a paper account through the user-scoped atomic RPC", async () => {
    configureEnv();
    let payload: Record<string, unknown> | null = null;
    mockSessionThen((url, init) => {
      if (url.includes("/rpc/signaldesk_reset_paper_account")) {
        payload = JSON.parse(String(init?.body));
        return Response.json({
          account: { id: "8a6c7d80-4444-4444-8444-444444444444", market_type: "FUTURES" },
          reset: false,
        });
      }
      throw new Error("Unexpected database request");
    });
    const response = await app.request("/api/v1/user/paper/account", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ marketType: "FUTURES", startingEquity: 2500, leverageCap: 5 }),
    });
    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      p_user_id: userId,
      p_market_type: "FUTURES",
      p_starting_equity: 2500,
      p_leverage_cap: 5,
    });
    expect(await response.json()).toMatchObject({ reset: false, account: { market_type: "FUTURES" } });
  });

  test("blocks paper account reset while open positions exist", async () => {
    configureEnv();
    mockSessionThen((url) => {
      if (url.includes("/rpc/signaldesk_reset_paper_account")) {
        return Response.json({ error: "OPEN_POSITIONS" });
      }
      throw new Error("Unexpected database request");
    });
    const response = await app.request("/api/v1/user/paper/account", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ marketType: "SPOT", startingEquity: 1000 }),
    });
    expect(response.status).toBe(409);
  });

  test("rejects invalid paper account settings before database access", async () => {
    configureEnv();
    let called = false;
    mockSessionThen((url) => {
      called = true;
      return Response.json({});
    });
    const response = await app.request("/api/v1/user/paper/account", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ marketType: "SPOT", startingEquity: 1 }),
    });
    expect(response.status).toBe(400);
    expect(called).toBe(false);
  });

  test("loads paper positions only through the authenticated user's account", async () => {
    configureEnv();
    let positionsUrl = "";
    mockSessionThen((url) => {
      if (url.includes("/paper_accounts?")) {
        return Response.json([{ id: "8a6c7d80-3333-4333-8333-333333333333" }]);
      }
      if (url.includes("/paper_positions?")) {
        positionsUrl = url;
        return Response.json([{ id: "position-1", status: "OPEN" }]);
      }
      throw new Error("Unexpected database request");
    });

    const response = await app.request("/api/v1/user/paper/positions?marketType=SPOT", {
      headers: { Cookie: "signaldesk_session=valid-session" },
    });
    expect(response.status).toBe(200);
    expect(positionsUrl).toContain(`user_id=eq.${userId}`);
    expect(positionsUrl).toContain("account_id=eq.8a6c7d80-3333-4333-8333-333333333333");
    expect(await response.json()).toMatchObject({ open: [{ id: "position-1" }], closed: [] });
  });

  test("rejects malformed symbols before any watchlist write", async () => {
    configureEnv();
    let writeAttempted = false;
    mockSessionThen((url, init) => {
      if (init?.method === "POST") writeAttempted = true;
      return Response.json([]);
    });

    const response = await app.request("/api/v1/user/watchlist", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        symbol: "BTCUSDT",
        exchange: "mexc",
        timeframe: "1h",
      }),
    });
    expect(response.status).toBe(400);
    expect(writeAttempted).toBe(false);
  });

  test("creates a watchlist row with the authenticated user ID", async () => {
    configureEnv();
    let insertedBody: Record<string, unknown> | null = null;
    let recordedEvent: Record<string, unknown> | null = null;
    mockSessionThen((url, init) => {
      if (url.includes("/rpc/signaldesk_record_system_event")) {
        recordedEvent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ id: "8a6c7d80-4444-4444-8444-444444444444" });
      }
      if (url.includes("/rpc/signaldesk_add_watchlist")) {
        insertedBody = JSON.parse(String(init?.body));
        return Response.json({
          item: {
            id: "8a6c7d80-2222-4222-8222-222222222222",
            symbol: "BTC/USDT",
            exchange: "mexc",
            timeframe: "15m",
            market_type: "SPOT",
          },
          duplicate: false,
        });
      }
      return Response.json([]);
    });

    const response = await app.request("/api/v1/user/watchlist", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        symbol: "btc/usdt",
        exchange: "MEXC",
        timeframe: "15m",
      }),
    });
    expect(response.status).toBe(201);
    expect(recordedEvent).toMatchObject({ p_user_id: userId, p_kind: "watchlist_write", p_ok: true });
    expect(insertedBody).toMatchObject({
      p_user_id: userId,
      p_symbol: "BTC/USDT",
      p_exchange: "mexc",
      p_market_type: "SPOT",
    });
  });

  test("returns an existing row idempotently for a duplicate watchlist add", async () => {
    configureEnv();
    mockSessionThen((url) => {
      if (url.includes("/rpc/signaldesk_add_watchlist")) {
        return Response.json({
          item: { id: "8a6c7d80-2222-4222-8222-222222222222", symbol: "BTC/USDT" },
          duplicate: true,
        });
      }
      throw new Error("Unexpected database request");
    });

    const response = await app.request("/api/v1/user/watchlist", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "mexc", timeframe: "1h" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ duplicate: true });
  });

  test("enforces the 40-item watchlist limit returned by the database transaction", async () => {
    configureEnv();
    mockSessionThen((url) => {
      if (url.includes("/rpc/signaldesk_add_watchlist")) {
        return Response.json({ error: "WATCHLIST_LIMIT" });
      }
      throw new Error("Unexpected database request");
    });

    const response = await app.request("/api/v1/user/watchlist", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "mexc", timeframe: "1h" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Watchlist is full (40 pairs maximum).",
    });
  });

  test("paper position opening requires an authenticated user", async () => {
    configureEnv();
    const response = await app.request("/api/v1/user/paper/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exchange: "binance", symbol: "BTC/USDT", timeframe: "1h",
        marketType: "SPOT", side: "LONG",
        idempotencyKey: "d0000000-0000-4000-8000-000000000001",
      }),
    });
    expect(response.status).toBe(401);
  });

  test("paper position opening rejects unsupported market scope before database access", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/user/paper/open", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        exchange: "unknown", symbol: "BTC/USDT", timeframe: "1h",
        marketType: "SPOT", side: "LONG",
        idempotencyKey: "d0000000-0000-4000-8000-000000000001",
      }),
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("paper position opening requires an idempotency key", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/user/paper/open", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        exchange: "binance", symbol: "BTC/USDT", timeframe: "1h",
        marketType: "SPOT", side: "LONG",
      }),
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("paper position close rejects malformed IDs", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/user/paper/not-a-uuid/close", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session" },
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("paper settlement requires an authenticated user", async () => {
    configureEnv();
    const response = await app.request("/api/v1/user/paper/settle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ marketType: "SPOT" }),
    });
    expect(response.status).toBe(401);
  });

  test("paper settlement validates market type before database access", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/user/paper/settle", {
      method: "POST",
      headers: {
        Cookie: "signaldesk_session=valid-session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ marketType: "MARGIN" }),
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("paper statistics require an authenticated user", async () => {
    configureEnv();
    const response = await app.request("/api/v1/user/paper/stats?marketType=SPOT");
    expect(response.status).toBe(401);
  });

  test("paper summary validates market type before querying storage", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/user/paper/summary?marketType=INVALID", {
      headers: { Cookie: "signaldesk_session=valid-session" },
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("paper fills cannot be read through another user's position ID", async () => {
    configureEnv();
    let positionQuery = "";
    mockSessionThen((url) => {
      positionQuery = url;
      return Response.json([]);
    });
    const response = await app.request(
      "/api/v1/user/paper/8a6c7d80-2222-4222-8222-222222222222/fills",
      { headers: { Cookie: "signaldesk_session=valid-session" } },
    );
    expect(response.status).toBe(404);
    expect(positionQuery).toContain(`user_id=eq.${userId}`);
    expect(positionQuery).toContain("id=eq.8a6c7d80-2222-4222-8222-222222222222");
  });

  test("signal feedback requires an authenticated user", async () => {
    configureEnv();
    const response = await app.request(
      "/api/v1/signals/8a6c7d80-2222-4222-8222-222222222222/feedback",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ outcome: "win" }) },
    );
    expect(response.status).toBe(401);
  });

  test("signal feedback validates the outcome before reading signal data", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request(
      "/api/v1/signals/8a6c7d80-2222-4222-8222-222222222222/feedback",
      {
        method: "POST",
        headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
        body: JSON.stringify({ outcome: "maybe" }),
      },
    );
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("signal feedback plans category updates and commits them atomically", async () => {
    configureEnv();
    let rpcPayload: Record<string, unknown> | null = null;
    const signalId = "8a6c7d80-2222-4222-8222-222222222222";
    mockSessionThen((url, init) => {
      if (url.includes("/rest/v1/signals?")) {
        expect(url).toContain(`user_id=eq.${userId}`);
        return Response.json([{
          id: signalId, symbol: "SOL/USDT", exchange: "binance",
          market_type: "SPOT", side: "LONG", feedback: null,
          category_scores: [
            { category: "TREND", score: 25 },
            { category: "MOMENTUM", score: -15 },
          ],
        }]);
      }
      if (url.includes("/rest/v1/adaptive_weights?")) return Response.json([]);
      if (url.includes("/rpc/signaldesk_apply_signal_feedback")) {
        rpcPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ duplicate: false, updated: 2 });
      }
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request(`/api/v1/signals/${signalId}/feedback`, {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
      body: JSON.stringify({ outcome: "win" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, duplicate: false, updated: 2 });
    expect(rpcPayload).toMatchObject({
      p_user_id: userId,
      p_signal_id: signalId,
      p_outcome: "win",
    });
    const updates = (rpcPayload as unknown as { p_updates: Array<Record<string, unknown>> }).p_updates;
    expect(updates).toHaveLength(2);
    expect(updates).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "TREND", wins: 1, losses: 0, expected_exists: false }),
      expect.objectContaining({ category: "MOMENTUM", wins: 0, losses: 1, expected_exists: false }),
    ]));
  });

  test("signal feedback cannot be applied to another user's signal", async () => {
    configureEnv();
    mockSessionThen((url) => {
      if (url.includes("/rest/v1/signals?")) return Response.json([]);
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request(
      "/api/v1/signals/8a6c7d80-2222-4222-8222-222222222222/feedback",
      {
        method: "POST",
        headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
        body: JSON.stringify({ outcome: "loss" }),
      },
    );
    expect(response.status).toBe(404);
  });

  test("AI analysis requires an authenticated user", async () => {
    configureEnv();
    const response = await app.request("/api/v1/signals/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(401);
  });

  test("AI analysis validates scope before reserving quota", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/signals/analyze", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTCUSDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("AI analysis uses a deterministic fallback and saves it when Groq is not configured", async () => {
    configureEnv();
    let savedPayload: Record<string, unknown> | null = null;
    mockSessionThen((url, init) => {
      if (url.includes("/rpc/signaldesk_reserve_action")) return Response.json(true);
      if (url.includes("/rest/v1/signals?")) {
        expect(url).toContain(`user_id=eq.${userId}`);
        return Response.json([{
          id: "8a6c7d80-2222-4222-8222-222222222222",
          symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", market_type: "SPOT",
          side: "LONG", score: 35, gate: "PASS", probability: 64,
          price: 60000, price_change_pct_24h: 1.2, rsi: 58, macd_hist: 0.4,
          atr_pct: 1.5, ema_stack: "BULL",
          category_scores: [{ category: "TREND", score: 40 }, { category: "MOMENTUM", score: 25 }],
          unavailable: [], reasons: ["Trend confirmation"],
        }]);
      }
      if (url.includes("/rpc/signaldesk_save_ai_analysis")) {
        savedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ analysis: { id: "8a6c7d80-3333-4333-8333-333333333333" } });
      }
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/signals/analyze", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as { model: string; summary: string };
    expect(result.model).toBe("rule-based");
    expect(result.summary).toContain("LONG bias on BTC/USDT");
    expect(result.summary).toContain("Trend: EMA stack BULL");
    expect(savedPayload).toMatchObject({
      p_user_id: userId,
      p_symbol: "BTC/USDT",
      p_exchange: "binance",
      p_market_type: "SPOT",
      p_model: "rule-based",
    });
  });

  test("AI analysis requires a prior scoped signal and records the failed event", async () => {
    configureEnv();
    let failureEvent: Record<string, unknown> | null = null;
    mockSessionThen((url, init) => {
      if (url.includes("/rpc/signaldesk_reserve_action")) return Response.json(true);
      if (url.includes("/rest/v1/signals?")) return Response.json([]);
      if (url.includes("/rpc/signaldesk_record_system_event")) {
        failureEvent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ id: "8a6c7d80-3333-4333-8333-333333333333" });
      }
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/signals/analyze", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(409);
    expect(failureEvent).toMatchObject({ p_user_id: userId, p_kind: "ai_analysis", p_ok: false });
  });


  test("ML training requires an authenticated user", async () => {
    configureEnv();
    const response = await app.request("/api/v1/ml/train", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(401);
  });

  test("ML training validates scope before reserving quota", async () => {
    configureEnv();
    let databaseAccessed = false;
    mockSessionThen((url) => {
      databaseAccessed = true;
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/ml/train", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTCUSDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(400);
    expect(databaseAccessed).toBe(false);
  });

  test("ML training rejects insufficient exchange history and records a failure event", async () => {
    configureEnv();
    let failureEvent: Record<string, unknown> | null = null;
    mockSessionThen((url, init) => {
      if (url.includes("/rpc/signaldesk_reserve_action")) return Response.json(true);
      if (url.startsWith("https://api.binance.com/")) return Response.json([]);
      if (url.includes("/rpc/signaldesk_record_system_event")) {
        failureEvent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ id: "8a6c7d80-3333-4333-8333-333333333333" });
      }
      throw new Error("Unexpected request: " + url);
    });
    const response = await app.request("/api/v1/ml/train", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=valid-session", "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT" }),
    });
    expect(response.status).toBe(422);
    expect(failureEvent).toMatchObject({ p_user_id: userId, p_kind: "train_model", p_ok: false });
  });


  test("system event summary is user-scoped and uses the shared 24h summarizer", async () => {
    configureEnv();
    const now = Date.now();
    mockSessionThen((url) => {
      expect(url).toContain(`user_id=eq.${userId}`);
      return Response.json([
        { kind: "scan_all", ok: true, duration_ms: 100, scope: "scope-a", detail: null, created_at: now - 1000 },
        { kind: "scan_all", ok: false, duration_ms: 200, scope: "scope-a", detail: "one failed", created_at: now - 2000 },
      ]);
    });
    const response = await app.request("/api/v1/user/events/summary", {
      headers: { Cookie: "signaldesk_session=valid-session" },
    });
    expect(response.status).toBe(200);
    const result = await response.json() as { version: string; summaries: Array<Record<string, unknown>> };
    expect(result.version).toBe("obs-1.0.0");
    expect(result.summaries).toEqual([
      expect.objectContaining({
        kind: "scan_all", count: 2, errorCount: 1, errorRate: 0.5,
        avgMs: 150, p95Ms: 200, lastOk: true,
      }),
    ]);
  });

  test("scopes deletion to the current user", async () => {
    configureEnv();
    let deleteUrl = "";
    let deletePayload: Record<string, unknown> | null = null;
    mockSessionThen((url, init) => {
      if (url.includes("/rpc/signaldesk_remove_watchlist")) {
        deleteUrl = url;
        deletePayload = JSON.parse(String(init?.body));
      }
      return Response.json(false);
    });

    const response = await app.request(
      "/api/v1/user/watchlist/8a6c7d80-2222-4222-8222-222222222222",
      {
        method: "DELETE",
        headers: { Cookie: "signaldesk_session=valid-session" },
      },
    );
    expect(response.status).toBe(404);
    expect(deleteUrl).toContain("/rpc/signaldesk_remove_watchlist");
    expect(deletePayload).toMatchObject({
      p_user_id: userId,
      p_item_id: "8a6c7d80-2222-4222-8222-222222222222",
    });
  });
});
