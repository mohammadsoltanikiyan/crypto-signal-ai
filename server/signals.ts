import { fetchWithTimeout } from "./http";
import { Hono } from "hono";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  fetchSpotData,
  fetchFuturesData,
  isUsableTicker,
  timeUnitFor,
  type ExchangeName,
  type Timeframe,
} from "../src/lib/exchanges";
import { runSpotScan } from "../src/engine/spotEngine";
import { runFuturesScan } from "../src/engine/futuresEngine";
import { computeFeatures, FEATURE_NAMES } from "../src/engine/features";
import { checkCandleQuality } from "../src/engine/dataQuality";
import { rsi, macd, ema } from "../src/engine/indicators";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";
import { reserveUserAction } from "./rate-limit";

const routes = new Hono();
const MARKET_TYPES = ["SPOT", "FUTURES"] as const;
type MarketType = (typeof MARKET_TYPES)[number];

type WatchlistRow = {
  id: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  market_type: MarketType | null;
};

async function dbRequest(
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

async function dbRpc<T>(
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
  if (!response.ok) throw new Error("DATABASE_RPC_FAILED");
  return (await response.json()) as T;
}

function emaStack(closes: number[]): "BULL" | "BEAR" | "MIXED" {
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = closes.length >= 50 ? ema(closes, 50) : [];
  const fast = e9.at(-1);
  const mid = e21.at(-1);
  const slow = e50.at(-1);
  if (fast === undefined || mid === undefined) return "MIXED";
  if (fast > mid && (slow === undefined || mid > slow)) return "BULL";
  if (fast < mid && (slow === undefined || mid < slow)) return "BEAR";
  return "MIXED";
}

async function persistSignal(
  session: AuthenticatedSession,
  userId: string,
  item: WatchlistRow,
  sourceExchange: ExchangeName,
  ticker: { price: number; changePct24h: number },
  candles: Array<{ open: number; high: number; low: number; close: number; volume: number }>,
  result: Awaited<ReturnType<typeof runSpotScan>> | Awaited<ReturnType<typeof runFuturesScan>>,
  dq: ReturnType<typeof checkCandleQuality>,
) {
  const closes = candles.map((candle) => candle.close);
  const risk = result.risk;
  const riskPlan = risk.plan;
  const riskScore = risk.riskScore;
  const payload = {
    user_id: userId,
    symbol: item.symbol,
    exchange: item.exchange,
    source_exchange: sourceExchange,
    timeframe: item.timeframe,
    market_type: item.market_type ?? "SPOT",
    side: result.side,
    score: result.score,
    price: ticker.price,
    price_change_pct_24h: ticker.changePct24h,
    rsi: Math.round(rsi(closes, 14) * 10) / 10,
    macd_hist: Math.round(macd(closes).histogram * 1000) / 1000,
    atr_pct: result.atrPct,
    ema_stack: emaStack(closes),
    probability: result.probability,
    gate: result.gate,
    reasons: result.reasons,
    category_scores: result.categories.map((category) => ({
      category: category.category,
      score: category.score,
    })),
    strategy_version: result.strategyVersion,
    weight_version: result.weightVersion,
    feature_version: result.featureVersion,
    data_quality: JSON.stringify(dq),
    regime: result.regime.regime,
    risk_verdict: risk.verdict,
    risk_rejects: risk.rejects,
    risk_version: risk.version,
    ...(riskScore?.score == null ? {} : { risk_score: riskScore.score }),
    ...(riskScore?.band == null ? {} : { risk_band: riskScore.band }),
    ...(riskPlan ? {
      risk_reward_net: riskPlan.riskRewardNet,
      stop_basis: riskPlan.stopBasis,
    } : {}),
    ...(risk.stopLoss == null ? {} : { stop_loss: risk.stopLoss }),
    ...(risk.takeProfit == null ? {} : { take_profit: risk.takeProfit }),
    ...(result.marketType === "FUTURES" ? {
      unavailable: result.unavailable,
      ...(result.basisPct == null ? {} : { basis_pct: result.basisPct }),
      ...(risk.liquidationDistancePct == null ? {} : { liquidation_distance_pct: risk.liquidationDistancePct }),
    } : {}),
    ...("mlModelVersion" in result && typeof result.mlModelVersion === "string"
      ? { ml_model_version: result.mlModelVersion }
      : {}),
    created_at: Date.now(),
  };
  const response = await dbRequest(session, "signals", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("SIGNAL_STORAGE_UNAVAILABLE");
  const inserted = (await response.json()) as Array<{ id?: string }>;
  const insertedId = inserted[0]?.id;

  // Keep the same bounded 40-row history per full scope as the Convex writer.
  const query = new URLSearchParams({
    select: "id",
    user_id: `eq.${userId}`,
    symbol: `eq.${item.symbol}`,
    exchange: `eq.${item.exchange}`,
    timeframe: `eq.${item.timeframe}`,
    market_type: `eq.${item.market_type ?? "SPOT"}`,
    order: "created_at.asc",
  });
  const historyResponse = await dbRequest(session, `signals?${query}`);
  if (historyResponse.ok) {
    const history = (await historyResponse.json()) as Array<{ id: string }>;
    const excess = history.length - 40;
    for (const old of history.slice(0, Math.max(0, excess))) {
      await dbRequest(session, `signals?id=eq.${old.id}&user_id=eq.${userId}`, {
        method: "DELETE",
      });
    }
  }

  return { ...payload, id: insertedId, source_exchange: sourceExchange };
}

async function executeScan(
  session: AuthenticatedSession,
  item: WatchlistRow,
) {
  const marketType = item.market_type ?? "SPOT";
  if (!EXCHANGES.includes(item.exchange as ExchangeName)) {
    throw new Error("Unsupported exchange in watchlist item.");
  }
  if (!TIMEFRAMES.includes(item.timeframe as Timeframe)) {
    throw new Error("Unsupported timeframe in watchlist item.");
  }
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    throw new Error("Unsupported market type in watchlist item.");
  }
  if (marketType === "FUTURES" && !FUTURES_EXCHANGES.includes(item.exchange as never)) {
    throw new Error("Futures market data is not supported for this exchange.");
  }
  const preferred = item.exchange as ExchangeName;
  const candidates = marketType === "FUTURES" ? FUTURES_EXCHANGES : EXCHANGES;
  const ordered = [preferred, ...candidates.filter((exchange) => exchange !== preferred)]
    .filter((exchange) => candidates.includes(exchange as never)) as ExchangeName[];
  // Adaptive weighting and ML inference remain disabled until their clean-start
  // implementations pass independent validation and owner approval.
  const weights = {};
  let selected: {
    exchange: ExchangeName;
    data: Awaited<ReturnType<typeof fetchSpotData>> | Awaited<ReturnType<typeof fetchFuturesData>>;
  } | null = null;
  const attempts: string[] = [];

  for (const exchange of ordered) {
    try {
      const data = marketType === "FUTURES"
        ? await fetchFuturesData(exchange, item.symbol, item.timeframe as Timeframe)
        : await fetchSpotData(exchange, item.symbol, item.timeframe as Timeframe);
      if (!data || !isUsableTicker(data.ticker)) {
        attempts.push(`${exchange}: no usable ${marketType.toLowerCase()} snapshot`);
        continue;
      }
      selected = { exchange, data };
      break;
    } catch (error) {
      attempts.push(`${exchange}: ${error instanceof Error ? error.message : "market data error"}`);
    }
  }
  if (!selected?.data) {
    throw new Error(`No valid ${marketType.toLowerCase()} data. Attempts: ${attempts.join("; ")}`);
  }

  const { data } = selected;
  const dq = checkCandleQuality(
    data.klines,
    item.timeframe,
    timeUnitFor(selected.exchange),
    Date.now(),
  );
  if (!dq.ok) {
    const errors = dq.issues.filter((issue) => issue.severity === "error")
      .map((issue) => issue.message).join("; ");
    throw new Error(`DATA_QUALITY_REJECTED: ${errors}`);
  }
  const features = computeFeatures(data.klines);
  const common = {
    symbol: item.symbol,
    exchange: selected.exchange,
    timeframe: item.timeframe,
    candles: data.klines,
    price: data.ticker.price,
    quoteVolume24h: data.ticker.quoteVolume24h,
    weights,
    features: features ?? undefined,
  };
  let result;
  if (marketType === "FUTURES") {
    const futuresData = data as Awaited<ReturnType<typeof fetchFuturesData>>;
    if (!futuresData) throw new Error("Futures market data is unavailable.");
    result = runFuturesScan({
      ...common,
      spotPrice: futuresData.derivatives.spotPrice,
      derivatives: {
        fundingRatePct: futuresData.derivatives.fundingRatePct,
        fundingHistory: futuresData.derivatives.fundingHistory,
        oiChangePct: futuresData.derivatives.oiChangePct,
        takerImbalance: futuresData.derivatives.takerImbalance,
      },
    });
  } else {
    result = runSpotScan(common);
  }

  if (selected.exchange !== preferred) {
    result = {
      ...result,
      reasons: [...result.reasons, `Market data failover: source=${selected.exchange}, preferred=${preferred}`],
    };
  }
  const stored = await persistSignal(
    session,
    session.user.id,
    item,
    selected.exchange,
    data.ticker,
    data.klines,
    result,
    dq,
  );
  return { signal: stored, result, dataQuality: dq };
}

routes.post("/scan-all", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  try {
    const query = new URLSearchParams({
      select: "id,symbol,exchange,timeframe,market_type",
      user_id: `eq.${session.user.id}`,
      order: "created_at.asc",
      limit: "40",
    });
    const response = await dbRequest(session, `watchlist?${query}`);
    if (!response.ok) return c.json({ error: "Could not load your watchlist." }, 503);
    const items = (await response.json()) as WatchlistRow[];
    if (items.length === 0) return c.json({ error: "Your watchlist is empty." }, 409);

    const allowed = await reserveUserAction(session, "scan_all");
    if (!allowed) return c.json({ error: "Bulk scan limit reached. Try again later." }, 429);

    const results: Array<{
      symbol: string;
      exchange: string;
      timeframe: string;
      marketType: MarketType;
      ok: boolean;
      signalId?: string;
      error?: string;
    }> = [];

    for (const item of items) {
      const marketType = item.market_type ?? "SPOT";
      try {
        const output = await executeScan(session, item);
        results.push({
          symbol: item.symbol,
          exchange: item.exchange,
          timeframe: item.timeframe,
          marketType,
          ok: true,
          signalId: typeof output.signal.id === "string" ? output.signal.id : undefined,
        });
      } catch {
        results.push({
          symbol: item.symbol,
          exchange: item.exchange,
          timeframe: item.timeframe,
          marketType,
          ok: false,
          error: "This pair could not be scanned. Check market-data availability and try again.",
        });
      }
    }

    const failed = results.filter((result) => !result.ok).length;
    return c.json({
      total: results.length,
      succeeded: results.length - failed,
      failed,
      results,
    }, 200);
  } catch (error) {
    if (error instanceof Error && error.message === "ACTION_RATE_LIMIT_UNAVAILABLE") {
      return c.json({ error: "Scan service is temporarily unavailable." }, 503);
    }
    console.error("[signaldesk-scan-all]", error);
    return c.json({ error: "Bulk signal scan failed." }, 503);
  }
});

routes.post("/scan/:watchlistId", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  const watchlistId = c.req.param("watchlistId");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(watchlistId)) {
    return c.json({ error: "Invalid watchlist item." }, 400);
  }

  try {
    const query = new URLSearchParams({
      select: "id,symbol,exchange,timeframe,market_type",
      id: `eq.${watchlistId}`,
      user_id: `eq.${session.user.id}`,
      limit: "1",
    });
    const response = await dbRequest(session, `watchlist?${query}`);
    if (!response.ok) return c.json({ error: "Could not load your watchlist item." }, 503);
    const rows = (await response.json()) as WatchlistRow[];
    const item = rows[0];
    if (!item) return c.json({ error: "Watchlist item not found." }, 404);

    const allowed = await reserveUserAction(session, "scan_one");
    if (!allowed) return c.json({ error: "Scan limit reached. Try again later." }, 429);
    const output = await executeScan(session, item);
    return c.json(output, 201);
  } catch (error) {
    if (error instanceof Error && error.message === "ACTION_RATE_LIMIT_UNAVAILABLE") {
      return c.json({ error: "Scan service is temporarily unavailable." }, 503);
    }
    if (error instanceof Error && error.message.startsWith("DATA_QUALITY_REJECTED:")) {
      return c.json({ error: error.message.replace("DATA_QUALITY_REJECTED: ", "") }, 422);
    }
    console.error("[signaldesk-scan]", error);
    return c.json({ error: "Signal scan failed. No signal was returned." }, 503);
  }
});




export const signalRoutes = routes;
