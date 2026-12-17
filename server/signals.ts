import { fetchWithTimeout } from "./http";
import { Hono } from "hono";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  ML_HARD_BLOCK_PROB,
  ML_WARN_PROB,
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
import { applyMlGateToResult } from "../src/engine/ml/gate";
import type { StoredModelArtifact } from "../src/engine/ml/logistic";
import { validationStatusOf } from "../src/engine/ml/pipeline";
import { planAdaptation, type AdaptiveWeights } from "../src/engine/adaptive";
import { categoriesFor, type Category } from "../src/engine/weightConfig";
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

async function loadAdaptiveWeights(
  session: AuthenticatedSession,
  userId: string,
  exchange: string,
  marketType: MarketType,
): Promise<AdaptiveWeights> {
  const query = new URLSearchParams({
    select: "symbol,category,wins,losses,last_updated_at",
    user_id: `eq.${userId}`,
    exchange: `eq.${exchange}`,
    market_type: `eq.${marketType}`,
  });
  const response = await dbRequest(session, `adaptive_weights?${query}`);
  if (!response.ok) throw new Error("SIGNAL_STORAGE_UNAVAILABLE");
  const rows = (await response.json()) as Array<{
    symbol: string;
    category: string;
    wins: number;
    losses: number;
    last_updated_at: number | null;
  }>;
  const weights: AdaptiveWeights = {};
  for (const row of rows) {
    weights[`${row.symbol}|${row.category}`] = {
      win: row.wins,
      loss: row.losses,
      ...(row.last_updated_at == null ? {} : { lastUpdatedAtMs: row.last_updated_at }),
    };
  }
  return weights;
}

type ModelRow = {
  model_version: string;
  algorithm: string;
  feature_version: string;
  selected_features: string[] | null;
  standardizer: { mean: number[]; std: number[] } | null;
  model_weights: number[] | null;
  model_bias: number | null;
  calibration: { status: string; a: number | null; b: number | null } | null;
  validation_status: "NOT_VALIDATED" | "ADVISORY" | "VALIDATED" | null;
  validation_rows: number;
  metrics: { rocAuc?: number | null } | null;
  walk_forward: { status: string } | null;
};

async function applyUserModel(
  session: AuthenticatedSession,
  userId: string,
  item: WatchlistRow,
  result: Awaited<ReturnType<typeof runSpotScan>> | Awaited<ReturnType<typeof runFuturesScan>>,
  features: ReturnType<typeof computeFeatures>,
) {
  if (!features) return result;
  const query = new URLSearchParams({
    select: "model_version,algorithm,feature_version,selected_features,standardizer,model_weights,model_bias,calibration,validation_status,validation_rows,metrics,walk_forward",
    user_id: `eq.${userId}`,
    symbol: `eq.${item.symbol}`,
    exchange: `eq.${item.exchange}`,
    timeframe: `eq.${item.timeframe}`,
    market_type: `eq.${item.market_type ?? "SPOT"}`,
    order: "trained_at.desc",
    limit: "1",
  });
  const response = await dbRequest(session, `ml_models?${query}`);
  if (!response.ok) throw new Error("SIGNAL_STORAGE_UNAVAILABLE");
  const rows = (await response.json()) as ModelRow[];
  const model = rows[0];
  if (!model?.selected_features?.length || !model.standardizer || !model.model_weights) return result;

  const validationStatus = model.validation_status ?? validationStatusOf(
    { status: "NOT_JUSTIFIED", reason: "LEGACY_ARTIFACT_NO_STATUS_FIELD" },
    model.validation_rows ?? 0,
    model.metrics?.rocAuc ?? null,
  );
  const artifact: StoredModelArtifact = {
    modelVersion: model.model_version,
    featureVersion: model.feature_version,
    algorithm: model.algorithm,
    selectedFeatures: model.selected_features,
    standardizer: model.standardizer,
    weights: model.model_weights,
    bias: model.model_bias ?? 0,
    calibration: model.calibration ?? null,
  };
  const values: Record<string, number> = {};
  for (const name of FEATURE_NAMES) values[name] = features.values[name];
  return applyMlGateToResult(result, artifact, values, {
    hardBlockPct: ML_HARD_BLOCK_PROB,
    warnPct: ML_WARN_PROB,
    validationStatus,
  });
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
  weightsOverride?: AdaptiveWeights,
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
  const weights = weightsOverride ?? await loadAdaptiveWeights(
    session, session.user.id, item.exchange, marketType,
  );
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
  result = await applyUserModel(session, session.user.id, item, result, features);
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

    // Keep the Convex scanAll behavior: sequential scans protect public
    // exchange rate limits, while each exchange/market group shares one
    // immutable adaptive-weight snapshot for the duration of this run.
    const weightsByGroup = new Map<string, AdaptiveWeights>();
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
      const key = `${item.exchange}|${marketType}`;
      try {
        let weights = weightsByGroup.get(key);
        if (!weights) {
          weights = await loadAdaptiveWeights(
            session, session.user.id, item.exchange, marketType,
          );
          weightsByGroup.set(key, weights);
        }
        const output = await executeScan(session, item, weights);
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



routes.post("/analyze", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: Record<string, unknown>;
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid request body." }, 400); }
  const exchange = typeof body.exchange === "string" ? body.exchange.trim().toLowerCase() : "";
  const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  const timeframe = typeof body.timeframe === "string" ? body.timeframe : "";
  const marketType = typeof body.marketType === "string" ? body.marketType.toUpperCase() : "";
  if (!EXCHANGES.includes(exchange as ExchangeName)) return c.json({ error: "Unsupported exchange." }, 400);
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) return c.json({ error: "Invalid symbol." }, 400);
  if (!TIMEFRAMES.includes(timeframe as Timeframe)) return c.json({ error: "Unsupported timeframe." }, 400);
  if (marketType !== "SPOT" && marketType !== "FUTURES") return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  if (marketType === "FUTURES" && !FUTURES_EXCHANGES.includes(exchange as (typeof FUTURES_EXCHANGES)[number])) {
    return c.json({ error: "Futures are not supported by this exchange." }, 400);
  }

  const startedAt = Date.now();
  const scope = `${exchange} ${symbol} ${timeframe} ${marketType}`;
  const recordFailure = async (detail: string) => {
    try {
      await dbRpc(session!, "signaldesk_record_system_event", {
        p_user_id: session!.user.id,
        p_kind: "ai_analysis",
        p_ok: false,
        p_duration_ms: Math.max(0, Date.now() - startedAt),
        p_scope: scope,
        p_detail: detail.slice(0, 300),
        p_created_at: Date.now(),
      });
    } catch { /* observability must never mask the original failure */ }
  };

  try {
    const allowed = await reserveUserAction(session, "ai_analysis");
    if (!allowed) {
      await recordFailure("AI analysis rate limit reached");
      return c.json({ error: "AI analysis rate limit reached." }, 429);
    }
    const signalQuery = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      symbol: `eq.${symbol}`,
      exchange: `eq.${exchange}`,
      timeframe: `eq.${timeframe}`,
      market_type: `eq.${marketType}`,
      select: "id,symbol,exchange,timeframe,market_type,side,score,gate,probability,price,price_change_pct_24h,rsi,macd_hist,atr_pct,ema_stack,category_scores,unavailable,reasons",
      order: "created_at.desc",
      limit: "1",
    });
    const signalResponse = await dbRequest(session, `signals?${signalQuery}`);
    if (!signalResponse.ok) throw new Error("Could not load latest signal.");
    const rows = await signalResponse.json() as Array<{
      id: string; symbol: string; exchange: string; timeframe: string; market_type: MarketType;
      side: string; score: number; gate: string; probability: number; price: number;
      price_change_pct_24h: number; rsi: number; macd_hist: number; atr_pct: number;
      ema_stack: string; category_scores: Array<{ category: string; score: number }>;
      unavailable?: string[] | null; reasons: string[];
    }>;
    const signal = rows[0];
    if (!signal) {
      await recordFailure("Scan this market scope before requesting AI analysis.");
      return c.json({ error: `Scan ${symbol} first, then run the AI analysis.` }, 409);
    }

    const context = [
      `Symbol: ${symbol} (${exchange}, ${marketType}, ${timeframe})`,
      `Side: ${signal.side} | Score: ${signal.score} | Gate: ${signal.gate} | Win probability: ${signal.probability}%`,
      `Price: ${signal.price} | 24h change: ${signal.price_change_pct_24h}%`,
      `RSI: ${signal.rsi} | MACD hist: ${signal.macd_hist} | ATR: ${signal.atr_pct}% | EMA stack: ${signal.ema_stack}`,
      `Category scores: ${(signal.category_scores ?? []).map(item => `${item.category} ${item.score}`).join(", ")}`,
      ...(marketType === "FUTURES" && signal.unavailable?.length
        ? [`Derivatives data excluded: ${signal.unavailable.join("; ")}`]
        : []),
      `Reasons: ${(signal.reasons ?? []).join("; ")}`,
    ].join("\n");

    const apiKey = process.env.GROQ_API_KEY;
    const model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
    let summary: string;
    let usedModel: string;
    if (apiKey) {
      const response = await fetchWithTimeout("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          max_tokens: 600,
          messages: [
            {
              role: "system",
              content: "You are a crypto trading signal analyst. Given a quantitative scan of a market, write a concise trading-desk note (max 180 words). Structure: verdict line, then 3-5 bullet points covering trend, momentum, volatility/volume risk, the ML gate, and (for futures) derivatives positioning. Use plain text with dashes for bullets. Be direct and quantitative; no disclaimers.",
            },
            { role: "user", content: context },
          ],
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        const detail = `Groq API error ${response.status}: ${(await response.text()).slice(0, 180)}`;
        await recordFailure(detail);
        return c.json({ error: detail }, 502);
      }
      const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      const content = data.choices?.[0]?.message?.content?.trim();
      if (!content) {
        await recordFailure("Groq returned an empty response.");
        return c.json({ error: "Groq returned an empty response." }, 502);
      }
      summary = content;
      usedModel = model;
    } else {
      const lines: string[] = [];
      lines.push(`${signal.side} bias on ${symbol} ${marketType} ${timeframe} — score ${signal.score}, gate ${signal.gate} at ${signal.probability}% win probability.`);
      const trend = signal.category_scores?.find(item => item.category === "TREND");
      if (trend) lines.push(`- Trend: EMA stack ${signal.ema_stack} (score ${trend.score}).`);
      const momentum = signal.category_scores?.find(item => item.category === "MOMENTUM");
      if (momentum) lines.push(`- Momentum: RSI ${signal.rsi}, MACD hist ${signal.macd_hist} (score ${momentum.score}).`);
      lines.push(`- Volatility: ATR ${signal.atr_pct}% of price; 24h move ${signal.price_change_pct_24h}%.`);
      if (marketType === "FUTURES") {
        const funding = signal.category_scores?.find(item => item.category === "FUNDING");
        const oi = signal.category_scores?.find(item => item.category === "OPEN_INTEREST");
        if (funding) lines.push(`- Funding: score ${funding.score}.`);
        if (oi) lines.push(`- Open interest: score ${oi.score}.`);
        if (signal.unavailable?.length) lines.push(`- Data excluded: ${signal.unavailable.join("; ")}.`);
      }
      lines.push(
        signal.gate === "PASS"
          ? `- Gate passed — setup meets the ${ML_WARN_PROB}% confidence threshold.`
          : signal.gate === "WARN"
            ? `- Gate warning — confidence below ${ML_WARN_PROB}%; reduce size or wait.`
            : `- Gate blocked — confidence under ${ML_HARD_BLOCK_PROB}%; stand aside.`,
      );
      summary = lines.join("\n");
      usedModel = "rule-based";
    }

    const saved = await dbRpc<{ error?: string; analysis?: Record<string, unknown> }>(
      session, "signaldesk_save_ai_analysis",
      {
        p_user_id: session.user.id,
        p_symbol: symbol,
        p_exchange: exchange,
        p_timeframe: timeframe,
        p_market_type: marketType,
        p_summary: summary,
        p_model: usedModel,
        p_created_at: Date.now(),
        p_duration_ms: Math.max(0, Date.now() - startedAt),
      },
    );
    if (saved.error) throw new Error(saved.error);
    return c.json({ summary, model: usedModel, analysis: saved.analysis });
  } catch (error) {
    const message = error instanceof Error ? error.message : "AI analysis failed.";
    await recordFailure(message);
    return c.json({ error: "AI analysis failed. Please try again." }, 502);
  }
});

routes.post("/:signalId/feedback", async (c) => {
  let session: AuthenticatedSession | null;
  try {
    session = await resolveAuthSession(c.req.header("cookie"));
  } catch {
    return c.json({ error: "Authentication service is unavailable." }, 503);
  }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  const signalId = c.req.param("signalId");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(signalId)) {
    return c.json({ error: "Invalid signal ID." }, 400);
  }
  let body: { outcome?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid request body." }, 400); }
  if (body.outcome !== "win" && body.outcome !== "loss") {
    return c.json({ error: "outcome must be win or loss." }, 400);
  }

  try {
    const signalQuery = new URLSearchParams({
      id: `eq.${signalId}`,
      user_id: `eq.${session.user.id}`,
      select: "id,symbol,exchange,market_type,side,category_scores,feedback",
      limit: "1",
    });
    const signalResponse = await dbRequest(session, `signals?${signalQuery}`);
    if (!signalResponse.ok) return c.json({ error: "Could not load signal." }, 503);
    const signalRows = await signalResponse.json() as Array<{
      id: string;
      symbol: string;
      exchange: string;
      market_type: MarketType | null;
      side: string;
      category_scores: unknown;
      feedback: "win" | "loss" | null;
    }>;
    const signal = signalRows[0];
    if (!signal) return c.json({ error: "Signal not found." }, 404);
    if (signal.side === "NEUTRAL" || signal.side === "HOLD") {
      return c.json({ error: "Non-directional signals cannot receive feedback." }, 400);
    }
    if (signal.feedback) return c.json({ ok: true, duplicate: true, updated: 0 });

    const marketType = signal.market_type ?? "SPOT";
    const allowedCategories = categoriesFor(marketType);
    const rawScores = Array.isArray(signal.category_scores)
      ? signal.category_scores as Array<{ category?: unknown; score?: unknown }>
      : [];
    const now = Date.now();
    const updates: Array<Record<string, unknown>> = [];
    for (const score of rawScores) {
      if (typeof score.category !== "string" || !allowedCategories.includes(score.category as Category)) continue;
      if (typeof score.score !== "number" || !Number.isFinite(score.score) || score.score === 0) continue;
      const category = score.category as Category;
      const weightQuery = new URLSearchParams({
        user_id: `eq.${session.user.id}`,
        symbol: `eq.${signal.symbol}`,
        exchange: `eq.${signal.exchange}`,
        market_type: `eq.${marketType}`,
        category: `eq.${category}`,
        select: "wins,losses,last_updated_at",
        limit: "2",
      });
      const weightResponse = await dbRequest(session, `adaptive_weights?${weightQuery}`);
      if (!weightResponse.ok) return c.json({ error: "Could not load adaptive feedback state." }, 503);
      const rows = await weightResponse.json() as Array<{
        wins: number; losses: number; last_updated_at: number | null;
      }>;
      if (rows.length > 1) return c.json({ error: "Duplicate adaptive rows require reconciliation." }, 409);
      const current = rows[0];
      const positive = body.outcome === "win" ? score.score > 0 : score.score < 0;
      const planned = planAdaptation({
        symbol: signal.symbol,
        category,
        outcome: positive ? "win" : "loss",
        current: current ? {
          win: Number(current.wins),
          loss: Number(current.losses),
          lastUpdatedAtMs: current.last_updated_at == null ? undefined : Number(current.last_updated_at),
        } : undefined,
        nowMs: now,
      });
      updates.push({
        symbol: signal.symbol,
        exchange: signal.exchange,
        market_type: marketType,
        category,
        expected_exists: !!current,
        expected_wins: current ? Number(current.wins) : 0,
        expected_losses: current ? Number(current.losses) : 0,
        expected_last_updated_at: current?.last_updated_at ?? null,
        wins: planned.row.win,
        losses: planned.row.loss,
        last_updated_at: planned.row.lastUpdatedAtMs,
        scope: `${signal.exchange} ${signal.symbol} ${category} ${marketType}`,
        detail: planned.explanation.slice(0, 300),
      });
    }

    const result = await dbRpc<{ error?: string; duplicate?: boolean; updated?: number }>(
      session, "signaldesk_apply_signal_feedback",
      {
        p_user_id: session.user.id,
        p_signal_id: signalId,
        p_outcome: body.outcome,
        p_updates: updates,
        p_now_ms: now,
      },
    );
    if (result.error === "SIGNAL_NOT_FOUND") return c.json({ error: "Signal not found." }, 404);
    if (result.error === "NON_DIRECTIONAL_SIGNAL") return c.json({ error: "Non-directional signal." }, 400);
    if (result.error === "STALE_WEIGHTS") return c.json({ error: "Adaptive state changed concurrently; retry feedback." }, 409);
    if (result.error) return c.json({ error: result.error }, 400);
    return c.json({ ok: true, duplicate: result.duplicate ?? false, updated: result.updated ?? 0 });
  } catch {
    return c.json({ error: "Could not apply signal feedback." }, 503);
  }
});

export const signalRoutes = routes;
