import { fetchWithTimeout } from "./http";
import { Hono } from "hono";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  fetchFundingRatePct,
  fetchKlinesHistory,
  fetchTicker,
  isUsableTicker,
  LIVE_TICKER_CACHE_TTL_MS,
  timeUnitFor,
  type ExchangeName,
  type Timeframe,
} from "../src/lib/exchanges";
import { TF_MS } from "../src/engine/dataQuality";
import {
  PAPER_FEES_PCT,
  PAPER_MAX_HOLDING_BARS,
  PAPER_SLIPPAGE_PCT,
  PAPER_VERSION,
  manualExitFill,
  planPaperEntry,
  entryGuards,
  fundingPaidQuote,
  settlePaperPosition,
  type PaperPositionSpec,
} from "../src/engine/portfolio";
import { netReturnPctOf } from "../src/engine/labeling";
import { STRATEGY_VERSION } from "../src/engine/weightConfig";
import {
  MAX_LEVERAGE_FUTURES,
  RISK_PER_TRADE_PCT,
  RISK_VERSION,
  assessPortfolioRisk,
  planPosition,
} from "../src/engine/risk";
import {
  CORR_VERSION,
  assessConcentrationEntry,
  concentrationReport,
  MAX_BASE_CONCENTRATION_PCT,
  MAX_GROUP_CONCENTRATION_PCT,
  MAX_EFFECTIVE_OPEN_RISK_PCT,
  fingerprintOf,
} from "../src/engine/correlation";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";

const app = new Hono();
type MarketType = "SPOT" | "FUTURES";
type Side = "LONG" | "SHORT";

async function dbRequest(session: AuthenticatedSession, path: string, init?: RequestInit) {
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

async function dbRpc<T>(session: AuthenticatedSession, name: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetchWithTimeout(`${session.database.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: session.database.serviceKey,
      Authorization: `Bearer ${session.database.serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("DATABASE_UNAVAILABLE");
  return (await response.json()) as T;
}

async function requireSession(cookie: string | undefined) {
  return resolveAuthSession(cookie);
}

function parseScope(body: Record<string, unknown>) {
  const exchange = typeof body.exchange === "string" ? body.exchange.trim().toLowerCase() : "";
  const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  const timeframe = typeof body.timeframe === "string" ? body.timeframe : "";
  const marketType = typeof body.marketType === "string" ? body.marketType.toUpperCase() : "";
  const side = typeof body.side === "string" ? body.side.toUpperCase() : "";
  if (!EXCHANGES.includes(exchange as ExchangeName)) return { error: "Unsupported exchange." } as const;
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) return { error: "Invalid symbol." } as const;
  if (!TIMEFRAMES.includes(timeframe as Timeframe)) return { error: "Unsupported timeframe." } as const;
  if (marketType !== "SPOT" && marketType !== "FUTURES") return { error: "marketType must be SPOT or FUTURES." } as const;
  if (marketType === "FUTURES" && !FUTURES_EXCHANGES.includes(exchange as (typeof FUTURES_EXCHANGES)[number])) {
    return { error: "Futures are not supported by this exchange." } as const;
  }
  if (side !== "LONG" && side !== "SHORT") return { error: "side must be LONG or SHORT." } as const;
  return { exchange: exchange as ExchangeName, symbol, timeframe: timeframe as Timeframe, marketType: marketType as MarketType, side: side as Side } as const;
}

async function reserveAction(session: AuthenticatedSession, kind: "scan_one" | "scan_all") {
  return dbRpc<boolean>(session, "signaldesk_reserve_action", {
    p_user_id: session.user.id,
    p_kind: kind,
    p_now_ms: Date.now(),
  });
}


function requestedMarketType(value: string | undefined): MarketType | null {
  const marketType = (value ?? "SPOT").toUpperCase();
  return marketType === "SPOT" || marketType === "FUTURES" ? marketType : null;
}

app.get("/stats", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await requireSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const marketType = requestedMarketType(c.req.query("marketType"));
  if (!marketType) return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  try {
    const aq = new URLSearchParams({ user_id: `eq.${session.user.id}`, market_type: `eq.${marketType}`, select: "*", limit: "1" });
    const ar = await dbRequest(session, `paper_accounts?${aq}`);
    if (!ar.ok) return c.json({ error: "Could not load paper account." }, 503);
    const accounts = await ar.json() as Array<Record<string, unknown>>;
    const account = accounts[0];
    if (!account) return c.json({ stats: null });
    const pq = new URLSearchParams({ user_id: `eq.${session.user.id}`, account_id: `eq.${account.id}`, select: "status,pnl_quote,unrealized_pnl_quote,margin_req,fees_quote,funding_paid" });
    const pr = await dbRequest(session, `paper_positions?${pq}`);
    if (!pr.ok) return c.json({ error: "Could not load paper history." }, 503);
    const rows = await pr.json() as Array<Record<string, unknown>>;
    const open = rows.filter(row => row.status === "OPEN");
    const closed = rows.filter(row => row.status === "CLOSED");
    const wins = closed.filter(row => Number(row.pnl_quote ?? 0) > 0);
    const losses = closed.filter(row => Number(row.pnl_quote ?? 0) <= 0);
    const grossWinQuote = wins.reduce((sum,row) => sum + Number(row.pnl_quote ?? 0),0);
    const grossLossQuote = -losses.reduce((sum,row) => sum + Number(row.pnl_quote ?? 0),0);
    return c.json({ stats: {
      startingEquity: Number(account.starting_equity),
      cashQuote: Number(account.cash_quote),
      openCount: open.length,
      openUnrealizedQuote: open.reduce((sum,row) => sum + Number(row.unrealized_pnl_quote ?? 0),0),
      openMargin: open.reduce((sum,row) => sum + Number(row.margin_req ?? 0),0),
      closedCount: closed.length,
      winCount: wins.length,
      lossCount: losses.length,
      winRate: closed.length ? wins.length / closed.length : null,
      grossWinQuote, grossLossQuote,
      profitFactor: grossLossQuote > 0 ? grossWinQuote / grossLossQuote : null,
      totalFeesQuote: closed.reduce((sum,row) => sum + Number(row.fees_quote ?? 0),0),
      totalFundingQuote: closed.reduce((sum,row) => sum + Number(row.funding_paid ?? 0),0),
      realizedPnlQuote: closed.reduce((sum,row) => sum + Number(row.pnl_quote ?? 0),0),
    }});
  } catch {
    return c.json({ error: "Could not calculate paper statistics." }, 503);
  }
});

app.get("/summary", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await requireSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const marketType = requestedMarketType(c.req.query("marketType"));
  if (!marketType) return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  try {
    const aq = new URLSearchParams({ user_id: `eq.${session.user.id}`, market_type: `eq.${marketType}`, select: "*", limit: "1" });
    const ar = await dbRequest(session, `paper_accounts?${aq}`);
    if (!ar.ok) return c.json({ error: "Could not load paper account." }, 503);
    const accounts = await ar.json() as Array<Record<string, unknown>>;
    const account = accounts[0];
    if (!account) return c.json({ summary: null });
    const pq = new URLSearchParams({ user_id: `eq.${session.user.id}`, account_id: `eq.${account.id}`, select: "status,symbol,side,entry_price,stop_loss,qty,notional,margin_req,unrealized_pnl_quote,pnl_quote" });
    const pr = await dbRequest(session, `paper_positions?${pq}`);
    if (!pr.ok) return c.json({ error: "Could not load paper positions." }, 503);
    const rows = await pr.json() as Array<Record<string, unknown>>;
    const open = rows.filter(row => row.status === "OPEN");
    const closed = rows.filter(row => row.status === "CLOSED");
    const equity = Number(account.cash_quote);
    const book = open.map(row => ({
      symbol: String(row.symbol), side: String(row.side) as Side,
      riskAmount: Math.abs(Number(row.entry_price) - Number(row.stop_loss)) * Number(row.qty),
    }));
    const report = concentrationReport(book, equity);
    return c.json({ summary: {
      equity,
      marginUsed: open.reduce((sum,row) => sum + Number(row.margin_req ?? 0),0),
      marginAvailable: Math.max(0,equity),
      leverageInUse: open.length
        ? open.reduce((sum,row) => sum + Number(row.notional ?? 0),0) /
          Math.max(1e-9,open.reduce((sum,row) => sum + Number(row.margin_req ?? 0),0))
        : 0,
      openCount: open.length,
      unrealizedPnlQuote: open.reduce((sum,row) => sum + Number(row.unrealized_pnl_quote ?? 0),0),
      realizedPnlQuote: closed.reduce((sum,row) => sum + Number(row.pnl_quote ?? 0),0),
      grossOpenRiskQuote: report.grossRiskQuote,
      grossOpenRiskPct: equity > 0 ? report.grossRiskQuote / equity * 100 : 0,
      effectiveOpenRiskQuote: report.effectiveRiskQuote,
      effectiveOpenRiskPct: equity > 0 ? report.effectiveRiskQuote / equity * 100 : 0,
      caps: {
        maxBasePct: MAX_BASE_CONCENTRATION_PCT,
        maxGroupPct: MAX_GROUP_CONCENTRATION_PCT,
        maxEffectivePct: MAX_EFFECTIVE_OPEN_RISK_PCT,
      },
      hhiBase: report.hhiBase,
      perBase: report.perBase.slice(0,8),
      perTheme: report.perTheme.slice(0,8),
      perQuote: report.perQuote.slice(0,8),
      corrVersion: CORR_VERSION,
    }});
  } catch {
    return c.json({ error: "Could not calculate paper portfolio summary." }, 503);
  }
});

app.get("/:positionId/fills", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await requireSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const positionId = c.req.param("positionId");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(positionId)) {
    return c.json({ error: "Invalid position ID." }, 400);
  }
  try {
    const positionQuery = new URLSearchParams({
      id: `eq.${positionId}`, user_id: `eq.${session.user.id}`,
      select: "id", limit: "1",
    });
    const positionResponse = await dbRequest(session, `paper_positions?${positionQuery}`);
    if (!positionResponse.ok) return c.json({ error: "Could not load paper position." }, 503);
    const positions = await positionResponse.json() as unknown[];
    if (!positions[0]) return c.json({ error: "Paper position not found." }, 404);
    const fillsQuery = new URLSearchParams({
      position_id: `eq.${positionId}`, user_id: `eq.${session.user.id}`,
      select: "*", order: "created_at.asc",
    });
    const fillsResponse = await dbRequest(session, `paper_fills?${fillsQuery}`);
    if (!fillsResponse.ok) return c.json({ error: "Could not load paper fills." }, 503);
    return c.json({ fills: await fillsResponse.json() });
  } catch {
    return c.json({ error: "Could not load paper fills." }, 503);
  }
});

app.post("/open", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await requireSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: Record<string, unknown>;
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid request body." }, 400); }
  const scope = parseScope(body);
  if ("error" in scope) return c.json({ error: scope.error }, 400);
  const stopLoss = body.stopLoss;
  const takeProfit = body.takeProfit;
  const leverageInput = body.leverage;
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return c.json({ error: "A UUID idempotencyKey is required." }, 400);
  }
  if ((stopLoss !== undefined && (typeof stopLoss !== "number" || !Number.isFinite(stopLoss) || stopLoss <= 0)) ||
      (takeProfit !== undefined && (typeof takeProfit !== "number" || !Number.isFinite(takeProfit) || takeProfit <= 0)) ||
      (leverageInput !== undefined && (typeof leverageInput !== "number" || !Number.isFinite(leverageInput) || leverageInput < 1 || leverageInput > 20))) {
    return c.json({ error: "Invalid stop, target, or leverage." }, 400);
  }
  const signalId = typeof body.signalId === "string" ? body.signalId : undefined;
  if (signalId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(signalId)) {
    return c.json({ error: "Invalid origin signal ID." }, 400);
  }
  let signalMlModelVersion: string | null = null;

  try {
    const allowed = await reserveAction(session, "scan_all");
    if (!allowed) return c.json({ error: "Paper entry rate limit reached." }, 429);

    const ticker = await fetchTicker(scope.exchange, scope.symbol, scope.marketType, LIVE_TICKER_CACHE_TTL_MS, false);
    if (!isUsableTicker(ticker)) return c.json({ error: "No fresh valid quote from the requested exchange." }, 503);
    const price = ticker.price;

    const accountQuery = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      market_type: `eq.${scope.marketType}`,
      select: "*",
      limit: "1",
    });
    const accountResponse = await dbRequest(session, `paper_accounts?${accountQuery}`);
    if (!accountResponse.ok) return c.json({ error: "Could not load paper account." }, 503);
    const accounts = await accountResponse.json() as Array<Record<string, unknown>>;
    const account = accounts[0];
    if (!account) return c.json({ error: "Create a paper account first." }, 409);
    const accountId = String(account.id);
    const equity = Number(account.cash_quote);
    if (!(equity > 0) || !Number.isFinite(equity)) return c.json({ error: "Paper account has no available cash." }, 409);

    if (signalId) {
      const q = new URLSearchParams({
        id: `eq.${signalId}`, user_id: `eq.${session.user.id}`,
        symbol: `eq.${scope.symbol}`, exchange: `eq.${scope.exchange}`,
        timeframe: `eq.${scope.timeframe}`, market_type: `eq.${scope.marketType}`,
        side: `eq.${scope.side}`, select: "id,ml_model_version", limit: "1",
      });
      const signalResponse = await dbRequest(session, `signals?${q}`);
      if (!signalResponse.ok) return c.json({ error: "Could not validate origin signal." }, 503);
      const signalRows = await signalResponse.json() as Array<{ id: string; ml_model_version?: string | null }>;
      if (!signalRows[0]) return c.json({ error: "Origin signal not found or does not match this trade." }, 404);
      signalMlModelVersion = signalRows[0].ml_model_version ?? null;
    }

    const openQuery = new URLSearchParams({
      account_id: `eq.${accountId}`, user_id: `eq.${session.user.id}`,
      status: "eq.OPEN", select: "symbol,side,entry_price,stop_loss,qty,margin_req",
    });
    const openResponse = await dbRequest(session, `paper_positions?${openQuery}`);
    if (!openResponse.ok) return c.json({ error: "Could not load open positions." }, 503);
    const open = await openResponse.json() as Array<Record<string, unknown>>;

    const closedQuery = new URLSearchParams({
      account_id: `eq.${accountId}`, user_id: `eq.${session.user.id}`,
      status: "eq.CLOSED", select: "pnl_quote,closed_at", order: "closed_at.desc", limit: "100",
    });
    const closedResponse = await dbRequest(session, `paper_positions?${closedQuery}`);
    if (!closedResponse.ok) return c.json({ error: "Could not load paper risk history." }, 503);
    const closed = await closedResponse.json() as Array<{ pnl_quote?: number | null; closed_at?: number | null }>;

    const now = Date.now();
    const dayPnl = closed.filter(row => Number(row.closed_at ?? 0) >= now - 86_400_000)
      .reduce((sum, row) => sum + Number(row.pnl_quote ?? 0), 0);
    let running = Number(account.starting_equity);
    let highWaterEquity = running;
    for (const row of [...closed].reverse()) {
      running += Number(row.pnl_quote ?? 0);
      highWaterEquity = Math.max(highWaterEquity, running);
    }
    let consecutiveLosses = 0;
    for (const row of closed) {
      const pnl = Number(row.pnl_quote ?? 0);
      if (pnl > 0) break;
      consecutiveLosses++;
    }
    const openRiskAmount = open.reduce((sum, row) =>
      sum + Math.abs(Number(row.entry_price) - Number(row.stop_loss)) * Number(row.qty), 0);
    const portfolioRisk = assessPortfolioRisk({
      marketType: scope.marketType, equity,
      highWaterEquity, dayStartEquity: equity - dayPnl,
      consecutiveLosses, openRiskAmount,
    });
    if (portfolioRisk.blocked.length) {
      return c.json({ error: "Entry blocked by portfolio risk guard.", rejects: portfolioRisk.blocked }, 409);
    }

    const leverageCap = scope.marketType === "FUTURES"
      ? Math.max(1, Math.min(20, Number(account.leverage_cap ?? 3), MAX_LEVERAGE_FUTURES))
      : 1;
    const leverage = scope.marketType === "FUTURES"
      ? Math.min(leverageCap, Number(leverageInput ?? leverageCap))
      : 1;
    const stopRef = (stopLoss as number | undefined) ?? (scope.side === "LONG" ? price * 0.98 : price * 1.02);
    const sizing = planPosition({
      marketType: scope.marketType, side: scope.side, entry: price, stop: stopRef,
      equity, riskPerTradePct: RISK_PER_TRADE_PCT, leverage,
      maxNotional: leverage * equity * 0.95, minNotional: 1,
    });
    if (!sizing.ok) return c.json({ error: "Position sizing rejected.", rejects: sizing.rejects }, 409);

    const concentration = assessConcentrationEntry({
      book: open.map(row => ({
        symbol: String(row.symbol), side: row.side as Side,
        riskAmount: Math.abs(Number(row.entry_price) - Number(row.stop_loss)) * Number(row.qty),
      })),
      candidate: { symbol: scope.symbol, side: scope.side, riskAmount: sizing.riskAmount },
      equity,
    });
    if (concentration.blocked.length) {
      return c.json({ error: "Entry blocked by concentration guard.", rejects: concentration.blocked }, 409);
    }

    const adv = Number(ticker.quoteVolume24h) > 0 ? Number(ticker.quoteVolume24h) : undefined;
    let fundingPctPer8h = 0;
    let fundingNote: string | null = scope.marketType === "FUTURES" ? "Funding rate unavailable — accrual modeled at 0" : null;
    if (scope.marketType === "FUTURES") {
      const rate = await fetchFundingRatePct(scope.exchange, scope.symbol).catch(() => null);
      if (rate != null && Number.isFinite(rate)) { fundingPctPer8h = rate; fundingNote = null; }
    }

    const plan = planPaperEntry({
      side: scope.side, price, marketType: scope.marketType, equity,
      stopLoss: stopLoss as number | undefined, takeProfit: takeProfit as number | undefined,
      leverage, notionalOverride: sizing.notional, advQuote24h: adv,
    });
    const marginRejects = entryGuards(
      open.length, open.map(row => Number(row.margin_req)), equity, plan.marginReq,
    );
    if (marginRejects.length) return c.json({ error: "Entry rejected by paper portfolio guards.", rejects: marginRejects }, 409);
    if (plan.marginReq > equity) return c.json({ error: "Insufficient paper cash for margin." }, 409);

    const fp = fingerprintOf(scope.symbol);
    const createdAt = Date.now();
    const position = {
      user_id: session.user.id, account_id: accountId, symbol: scope.symbol,
      exchange: scope.exchange, timeframe: scope.timeframe, market_type: scope.marketType,
      signal_id: signalId ?? null, side: scope.side, status: "OPEN",
      entry_price: plan.fill, qty: plan.qty, notional: plan.notional,
      margin_req: plan.marginReq, leverage: plan.leverage,
      stop_loss: plan.sl, take_profit: plan.tp,
      max_holding_bars: PAPER_MAX_HOLDING_BARS, bar_ms: TF_MS[scope.timeframe] ?? 3_600_000,
      entry_time: createdAt, fees_pct: PAPER_FEES_PCT, slippage_pct: PAPER_SLIPPAGE_PCT,
      version: PAPER_VERSION, risk_version: RISK_VERSION,
      used_prior_levels: plan.usedPriorLevels,
      entry_slippage_pct: plan.slippagePct,
      entry_volume_ref_pct: adv ? plan.notional / adv : null,
      slippage_note: plan.slippageNote ?? fundingNote,
      funding_pct_per_8h: scope.marketType === "FUTURES" ? fundingPctPer8h : null,
      strategy_version: STRATEGY_VERSION, ml_model_version: signalMlModelVersion,
      base_asset: fp.base, quote_asset: fp.quote, corr_version: CORR_VERSION,
      idempotency_key: idempotencyKey,
    };
    const fill = {
      price, fill_price: plan.fill, notional_quote: plan.notional,
      fees_quote: PAPER_FEES_PCT * plan.notional, slippage_pct: plan.slippagePct,
      volume_ref_pct: adv ? plan.notional / adv : null, created_at: createdAt,
    };
    const result = await dbRpc<{ error?: string; duplicate?: boolean; position?: Record<string, unknown>; account?: Record<string, unknown> }>(
      session, "signaldesk_open_paper_position",
      { p_user_id: session.user.id, p_account_id: accountId, p_position: position, p_fill: fill },
    );
    if (result.error) {
      const status = result.error === "ACCOUNT_NOT_FOUND" ? 404 : result.error === "INSUFFICIENT_CASH" || result.error === "MAX_OPEN_POSITIONS" || result.error === "MARGIN_USE_CAP" ? 409 : 400;
      return c.json({ error: result.error }, status);
    }
    return c.json({
      position: result.position, account: result.account,
      duplicate: result.duplicate ?? false,
      execution: { sourceExchange: scope.exchange, rawPrice: price, fillPrice: plan.fill, slippagePct: plan.slippagePct, slippageNote: plan.slippageNote ?? fundingNote, usedPriorLevels: plan.usedPriorLevels },
    }, result.duplicate ? 200 : 201);
  } catch {
    return c.json({ error: "Could not open paper position." }, 503);
  }
});

app.post("/:positionId/close", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await requireSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);
  const positionId = c.req.param("positionId");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(positionId)) {
    return c.json({ error: "Invalid position ID." }, 400);
  }

  try {
    const allowed = await reserveAction(session, "scan_one");
    if (!allowed) return c.json({ error: "Paper close rate limit reached." }, 429);
    const query = new URLSearchParams({
      id: `eq.${positionId}`, user_id: `eq.${session.user.id}`,
      status: "eq.OPEN", select: "*", limit: "1",
    });
    const response = await dbRequest(session, `paper_positions?${query}`);
    if (!response.ok) return c.json({ error: "Could not load paper position." }, 503);
    const rows = await response.json() as Array<Record<string, unknown>>;
    const pos = rows[0];
    if (!pos) return c.json({ error: "Open paper position not found." }, 404);

    const exchange = String(pos.exchange) as ExchangeName;
    const marketType = String(pos.market_type) as MarketType;
    const ticker = await fetchTicker(exchange, String(pos.symbol), marketType, LIVE_TICKER_CACHE_TTL_MS, false);
    if (!isUsableTicker(ticker)) return c.json({ error: "No fresh quote from the position's exchange; close was not executed." }, 503);
    const rawPrice = ticker.price;
    const side = String(pos.side) as Side;
    const qty = Number(pos.qty);
    const notional = Number(pos.notional);
    const entryPrice = Number(pos.entry_price);
    const feesPct = Number(pos.fees_pct);
    const slippagePct = Number(pos.slippage_pct);
    const fill = manualExitFill(side, rawPrice, slippagePct);
    const exitNotional = qty * fill;
    const feesQuote = feesPct * (notional + exitNotional);
    const exitFeeQuote = feesPct * exitNotional;
    const grossQuote = side === "LONG" ? (fill - entryPrice) * qty : (entryPrice - fill) * qty;
    const grossReturnPct = side === "LONG" ? fill / entryPrice - 1 : 1 - fill / entryPrice;
    const heldMs = Math.max(0, Date.now() - Number(pos.entry_time));
    const fundingPaid = fundingPaidQuote({
      side, notionalQuote: notional,
      fundingPctPerInterval: ((Number(pos.funding_pct_per_8h ?? 0) * heldMs) / (8 * 3_600_000)),
      periods: 1,
    });
    const pnlQuote = grossQuote - feesQuote - fundingPaid;
    const result = await dbRpc<{ error?: string; pnl_quote?: number; position?: Record<string, unknown>; account?: Record<string, unknown> }>(
      session, "signaldesk_close_paper_position",
      {
        p_user_id: session.user.id, p_position_id: positionId,
        p_exit: {
          price: rawPrice, exit_price: fill, notional_quote: exitNotional,
          exit_fee_quote: exitFeeQuote, fees_quote: feesQuote,
          exit_slippage_pct: slippagePct,
          volume_ref_pct: pos.entry_volume_ref_pct != null && notional > 0
            ? exitNotional / (notional / Number(pos.entry_volume_ref_pct))
            : null,
          funding_paid: fundingPaid, pnl_quote: pnlQuote,
          gross_return_pct: grossReturnPct,
          net_return_pct: netReturnPctOf({
            grossReturn: grossReturnPct, feeReturn: 2 * feesPct,
            fundingReturn: notional > 0 ? fundingPaid / notional : 0,
          }),
          exit_time: Date.now(),
        },
      },
    );
    if (result.error) {
      const status = result.error === "POSITION_NOT_FOUND" ? 404 : result.error === "POSITION_ALREADY_CLOSED" ? 409 : 400;
      return c.json({ error: result.error }, status);
    }
    return c.json({
      position: result.position, account: result.account, pnlQuote,
      execution: { sourceExchange: exchange, rawPrice, fillPrice: fill, slippagePct },
    });
  } catch {
    return c.json({ error: "Could not close paper position." }, 503);
  }
});


app.post("/settle", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await requireSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: { marketType?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid request body." }, 400); }
  const marketType = typeof body.marketType === "string" ? body.marketType.toUpperCase() : "";
  if (marketType !== "SPOT" && marketType !== "FUTURES") {
    return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  }

  try {
    const allowed = await reserveAction(session, "scan_all");
    if (!allowed) return c.json({ error: "Paper settlement rate limit reached." }, 429);
    const query = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      market_type: `eq.${marketType}`,
      status: "eq.OPEN",
      select: "*",
      order: "entry_time.asc",
    });
    const response = await dbRequest(session, `paper_positions?${query}`);
    if (!response.ok) return c.json({ error: "Could not load open paper positions." }, 503);
    const positions = await response.json() as Array<Record<string, unknown>>;
    const results: Array<Record<string, unknown>> = [];

    // Sequential exchange requests preserve the existing venue rate-limit discipline.
    for (const pos of positions) {
      const symbol = String(pos.symbol);
      const exchange = String(pos.exchange) as ExchangeName;
      try {
        const requested = Math.min(PAPER_MAX_HOLDING_BARS + 10, exchange === "okx" ? 300 : 1000);
        const raw = await fetchKlinesHistory(
          exchange, symbol, String(pos.timeframe) as Timeframe,
          String(pos.market_type) as MarketType, requested,
        );
        if (!raw?.length) {
          results.push({ positionId: pos.id, symbol, outcome: "NO_DATA", pnlQuote: null });
          continue;
        }
        const candles = timeUnitFor(exchange) === "s"
          ? raw.map(k => ({ ...k, time: k.time * 1000 }))
          : raw;
        const spec: PaperPositionSpec = {
          side: String(pos.side) as Side,
          entryPrice: Number(pos.entry_price),
          qty: Number(pos.qty),
          notional: Number(pos.notional),
          leverage: Number(pos.leverage),
          tp: Number(pos.take_profit),
          sl: Number(pos.stop_loss),
          maxHoldingBars: Number(pos.max_holding_bars),
          entryTime: Number(pos.entry_time),
          feesPct: Number(pos.fees_pct),
          slippagePct: Number(pos.slippage_pct),
          fundingPctPer8h: Number(pos.funding_pct_per_8h ?? 0),
          advQuote24h: pos.entry_volume_ref_pct != null && Number(pos.entry_volume_ref_pct) > 0
            ? Number(pos.notional) / Number(pos.entry_volume_ref_pct)
            : undefined,
          barMs: Number(pos.bar_ms),
        };
        const settled = settlePaperPosition(candles, spec);
        if (settled.outcome === "OPEN") {
          if (settled.lastPrice != null) {
            const marked = await dbRpc<{ error?: string }>(
              session, "signaldesk_mark_paper_position",
              {
                p_user_id: session.user.id,
                p_position_id: String(pos.id),
                p_mark: {
                  mark_price: settled.lastPrice,
                  unrealized_pnl_quote: settled.unrealizedPnlQuote,
                },
              },
            );
            results.push({
              positionId: pos.id, symbol,
              outcome: marked.error ?? "OPEN",
              pnlQuote: settled.unrealizedPnlQuote,
              markPrice: settled.lastPrice,
            });
          } else {
            results.push({ positionId: pos.id, symbol, outcome: "OPEN_NO_MARK", pnlQuote: null });
          }
          continue;
        }

        const exitPrice = settled.exitPrice!;
        const exitNotional = Number(pos.qty) * exitPrice;
        const feesPct = Number(pos.fees_pct);
        const exitFeeQuote = feesPct * exitNotional;
        const volumeRefPct = pos.entry_volume_ref_pct != null && Number(pos.entry_volume_ref_pct) > 0
          ? exitNotional / (Number(pos.notional) / Number(pos.entry_volume_ref_pct))
          : null;
        const applied = await dbRpc<{
          error?: string;
          position?: Record<string, unknown>;
          account?: Record<string, unknown>;
          pnl_quote?: number;
        }>(session, "signaldesk_settle_paper_position", {
          p_user_id: session.user.id,
          p_position_id: String(pos.id),
          p_settlement: {
            outcome: settled.outcome,
            raw_exit_price: settled.rawExitPrice,
            exit_price: exitPrice,
            notional_quote: exitNotional,
            exit_fee_quote: exitFeeQuote,
            fees_quote: settled.feesQuote,
            funding_paid: settled.fundingPaid,
            pnl_quote: settled.pnlQuote,
            gross_return_pct: settled.grossReturnPct,
            net_return_pct: settled.netReturnPct,
            mfe_pct: settled.mfePct,
            mae_pct: settled.maePct,
            bars_held: settled.barsHeld,
            exit_slippage_pct: settled.exitSlippagePct,
            volume_ref_pct: volumeRefPct,
            exit_time: settled.exitTime,
          },
        });
        results.push({
          positionId: pos.id, symbol,
          outcome: applied.error ?? settled.outcome,
          pnlQuote: applied.pnl_quote ?? settled.pnlQuote,
          position: applied.position,
        });
      } catch {
        results.push({ positionId: pos.id, symbol, outcome: "SETTLEMENT_ERROR", pnlQuote: null });
      }
    }
    return c.json({ marketType, processed: positions.length, results });
  } catch {
    return c.json({ error: "Could not settle paper positions." }, 503);
  }
});

export const paperTradingRoutes = app;
