import { Hono, type Context } from "hono";
import { authRoutes } from "./auth";
import { userDataRoutes } from "./user-data";
import { signalRoutes } from "./signals";
import { mlRoutes } from "./ml";
import { adaptiveLearningRoutes } from "./adaptive-learning";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";
import { recordSystemEvent } from "./observability";
import { cors } from "hono/cors";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  fetchKlinesHistory,
  fetchTicker,
  isUsableTicker,
  LIVE_TICKER_CACHE_TTL_MS,
  timeUnitFor,
  type ExchangeName,
  type Timeframe,
} from "../src/lib/exchanges";

const app = new Hono();

const allowedOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";

// Register CORS before route handlers so auth cookies and preflight requests
// receive the required headers on every API path.
app.use("/api/v1/auth/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method === "POST") {
    const origin = c.req.header("origin");
    if (origin && origin !== allowedOrigin) {
      return c.json({ error: "Origin is not allowed." }, 403);
    }
  }
  await next();
});

app.use("/api/v1/signals/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method === "POST") {
    const origin = c.req.header("origin");
    if (origin && origin !== allowedOrigin) {
      return c.json({ error: "Origin is not allowed." }, 403);
    }
  }
  await next();
});

app.use("/api/v1/ml/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method === "POST") {
    const origin = c.req.header("origin");
    if (origin && origin !== allowedOrigin) {
      return c.json({ error: "Origin is not allowed." }, 403);
    }
  }
  await next();
});

app.use("/api/v1/adaptive/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method === "POST") {
    const origin = c.req.header("origin");
    if (origin && origin !== allowedOrigin) {
      return c.json({ error: "Origin is not allowed." }, 403);
    }
  }
  await next();
});

app.use("/api/v1/user/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method === "POST" || c.req.method === "DELETE") {
    const origin = c.req.header("origin");
    if (origin && origin !== allowedOrigin) {
      return c.json({ error: "Origin is not allowed." }, 403);
    }
  }
  await next();
});


function observableAction(path: string, method: string): string | null {
  if (method === "POST" && path === "/api/v1/signals/scan-all") return "scan_all";
  if (method === "POST" && /^\/api\/v1\/signals\/scan\/[^/]+$/.test(path)) return "scan_one";
  if (method === "POST" && path === "/api/v1/user/paper/account") return "paper_account";
  if (method === "POST" && path === "/api/v1/user/paper/open") return "paper_open";
  if (method === "POST" && /^\/api\/v1\/user\/paper\/[^/]+\/close$/.test(path)) return "paper_close";
  if (method === "POST" && path === "/api/v1/user/paper/settle") return "paper_settle";
  if ((method === "POST" || method === "DELETE") && path.startsWith("/api/v1/user/watchlist")) return "watchlist_write";
  return null;
}

app.use("/api/v1/*", async (c, next) => {
  const kind = observableAction(c.req.path, c.req.method);
  if (!kind) {
    await next();
    return;
  }
  let session: AuthenticatedSession | null = null;
  try { session = await resolveAuthSession(c.req.header("cookie")); }
  catch { /* the route will return its own auth/service error */ }
  const startedAt = Date.now();
  await next();
  if (!session || c.res.status >= 400) return;

  let ok = true;
  let detail = `HTTP ${c.res.status}`;
  try {
    const payload = await c.res.clone().json() as {
      results?: Array<{ ok?: boolean; outcome?: string }>;
    };
    if (Array.isArray(payload.results)) {
      const failures = payload.results.filter(item => item.ok === false || item.outcome === "SETTLEMENT_ERROR").length;
      const noData = payload.results.filter(item => item.outcome === "NO_DATA").length;
      ok = failures === 0;
      detail = `${payload.results.length} item(s); ${failures} failed; ${noData} no-data`;
    }
  } catch {
    // The status code is still a valid outcome if the response is not JSON.
  }
  await recordSystemEvent(session, {
    kind,
    ok,
    durationMs: Date.now() - startedAt,
    scope: c.req.path,
    detail,
  });
});

// These provisional endpoints are intentionally disabled until the learning,
// model-training, and AI-analysis systems are rebuilt and validated from zero.
const rebuildPending = (capability: string) => async (
  c: Context,
  _next: () => Promise<void>,
) => c.json({ error: `${capability} is being rebuilt and is not available yet.` }, 410);
app.use("/api/v1/ml/*", rebuildPending("ML training and model registry"));
app.use("/api/v1/signals/analyze", rebuildPending("AI signal analysis"));
app.use("/api/v1/signals/:signalId/feedback", rebuildPending("Adaptive signal feedback"));

app.route("/api/v1/auth", authRoutes);
app.route("/api/v1/user", userDataRoutes);
app.route("/api/v1/signals", signalRoutes);
app.route("/api/v1/ml", mlRoutes);
app.route("/api/v1/adaptive", adaptiveLearningRoutes);
app.use(
  "*",
  cors({
    origin: allowedOrigin,
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type"],
    credentials: true,
    maxAge: 600,
  }),
);

app.get("/health", (c) =>
  c.json({
    status: "ok",
    service: "signaldesk-api",
    timestamp: new Date().toISOString(),
  }),
);

function parseMarketQuery(c: {
  req: { query: (key: string) => string | undefined };
}) {
  const exchange = c.req.query("exchange") ?? "binance";
  const symbol = (c.req.query("symbol") ?? "BTC/USDT").trim().toUpperCase();
  const marketType = (c.req.query("marketType") ?? "SPOT").toUpperCase();
  const timeframe = (c.req.query("timeframe") ?? "1h") as Timeframe;

  if (!EXCHANGES.includes(exchange as ExchangeName)) {
    return { error: "Unsupported exchange." } as const;
  }
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) {
    return { error: "Invalid symbol. Use BASE/QUOTE, for example BTC/USDT." } as const;
  }
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    return { error: "marketType must be SPOT or FUTURES." } as const;
  }
  if (
    marketType === "FUTURES" &&
    !FUTURES_EXCHANGES.includes(exchange as (typeof FUTURES_EXCHANGES)[number])
  ) {
    return { error: `Futures market data is not supported for ${exchange}.` } as const;
  }

  return {
    exchange: exchange as ExchangeName,
    symbol,
    marketType: marketType as "SPOT" | "FUTURES",
    timeframe,
  } as const;
}

app.get("/api/v1/market/quote", async (c) => {
  const parsed = parseMarketQuery(c);
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);

  const ticker = await fetchTicker(
    parsed.exchange,
    parsed.symbol,
    parsed.marketType,
    LIVE_TICKER_CACHE_TTL_MS,
    false,
  );

  if (!isUsableTicker(ticker)) {
    return c.json(
      {
        available: false,
        exchange: parsed.exchange,
        symbol: parsed.symbol,
        marketType: parsed.marketType,
        error: "No valid fresh quote was returned by the requested exchange.",
      },
      503,
    );
  }

  return c.json({
    available: true,
    exchange: parsed.exchange,
    sourceExchange: parsed.exchange,
    symbol: parsed.symbol,
    marketType: parsed.marketType,
    price: ticker.price,
    changePct24h: ticker.changePct24h,
    quoteVolume24h: ticker.quoteVolume24h,
    observedAt: Date.now(),
  });
});

app.get("/api/v1/market/candles", async (c) => {
  const parsed = parseMarketQuery(c);
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);

  const requestedTimeframe = c.req.query("timeframe") ?? "1h";
  if (!TIMEFRAMES.includes(requestedTimeframe as Timeframe)) {
    return c.json(
      { error: "Unsupported timeframe. Use 15m, 1h, 4h, or 1d." },
      400,
    );
  }

  const candles = await fetchKlinesHistory(
    parsed.exchange,
    parsed.symbol,
    requestedTimeframe as Timeframe,
    parsed.marketType,
    180,
  );

  if (!candles?.length) {
    return c.json(
      {
        available: false,
        exchange: parsed.exchange,
        symbol: parsed.symbol,
        marketType: parsed.marketType,
        timeframe: requestedTimeframe,
        error: "No candles were returned by the requested exchange.",
      },
      503,
    );
  }

  const normalized = candles.map((candle) => ({
    time:
      timeUnitFor(parsed.exchange) === "s"
        ? candle.time * 1000
        : candle.time,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  }));

  return c.json({
    available: true,
    exchange: parsed.exchange,
    sourceExchange: parsed.exchange,
    symbol: parsed.symbol,
    marketType: parsed.marketType,
    timeframe: requestedTimeframe,
    observedAt: Date.now(),
    candles: normalized,
  });
});

app.notFound((c) => c.json({ error: "Not found." }, 404));

app.onError((error, c) => {
  console.error("[signaldesk-api]", error);
  return c.json({ error: "Internal server error." }, 500);
});

export { app };
