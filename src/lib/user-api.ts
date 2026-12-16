import { getMarketApiBaseUrl, type MarketType } from "@/lib/market-api";

export interface WatchlistItem {
  id: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  market_type: MarketType;
  created_at: number;
}

export interface SignalRecord {
  id: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  market_type: MarketType;
  side: "LONG" | "SHORT" | "NEUTRAL" | "HOLD" | "EXIT";
  score: number;
  price: number;
  probability: number;
  gate: "PASS" | "WARN" | "BLOCK";
  risk_verdict?: "APPROVED" | "REJECTED" | null;
  feedback?: "win" | "loss" | null;
  stop_loss?: number | null;
  take_profit?: number | null;
  reasons?: unknown;
  created_at: number;
}

export interface EventKindSummary {
  kind: string; count: number; errorCount: number; errorRate: number;
  avgMs: number | null; p95Ms: number | null; lastAt: number | null; lastOk: boolean | null;
}

export interface MLModelRecord {
  id: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  market_type: MarketType;
  model_version: string;
  trained_at: number;
  validation_status?: "NOT_VALIDATED" | "ADVISORY" | "VALIDATED" | null;
  metrics: Record<string, number>;
}

export interface PaperAccount {
  id: string;
  market_type: MarketType;
  cash_quote: number;
  starting_equity: number;
  leverage_cap: number;
}

export interface PaperPosition {
  id: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  market_type: MarketType;
  side: "LONG" | "SHORT";
  status: "OPEN" | "CLOSED";
  entry_price: number;
  qty: number;
  notional: number;
  margin_req: number;
  leverage: number;
  stop_loss: number;
  take_profit: number;
  mark_price?: number | null;
  unrealized_pnl_quote?: number | null;
  pnl_quote?: number | null;
  outcome?: string | null;
  entry_time: number;
  closed_at?: number | null;
  fees_quote?: number | null;
  funding_paid?: number | null;
}

export interface PaperStats {
  startingEquity: number;
  cashQuote: number;
  openCount: number;
  openUnrealizedQuote: number;
  openMargin: number;
  closedCount: number;
  winCount: number;
  lossCount: number;
  winRate: number | null;
  grossWinQuote: number;
  grossLossQuote: number;
  profitFactor: number | null;
  totalFeesQuote: number;
  totalFundingQuote: number;
  realizedPnlQuote: number;
}

export interface PaperSummary {
  equity: number;
  marginUsed: number;
  marginAvailable: number;
  leverageInUse: number;
  openCount: number;
  unrealizedPnlQuote: number;
  realizedPnlQuote: number;
  grossOpenRiskQuote: number;
  effectiveOpenRiskQuote: number;
  grossOpenRiskPct: number;
  effectiveOpenRiskPct: number;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getMarketApiBaseUrl();
  if (!base) throw new Error("Independent API is not configured.");
  const response = await fetch(`${base}/api/v1/${path.replace(/^\/+/, "")}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) throw new Error(body.error ?? `API request failed (HTTP ${response.status}).`);
  return body;
}

export async function getWatchlist() {
  return (await request<{ items: WatchlistItem[] }>("user/watchlist")).items;
}
export async function addWatchlistItem(input: {
  symbol: string; exchange: string; timeframe: string; marketType: MarketType;
}) {
  return request<{ item: WatchlistItem; duplicate: boolean }>("user/watchlist", {
    method: "POST", body: JSON.stringify(input),
  });
}
export async function removeWatchlistItem(id: string) {
  return request<{ ok: boolean }>(`user/watchlist/${encodeURIComponent(id)}`, { method: "DELETE" });
}
export async function getModels(limit = 20) {
  return (await request<{ items: MLModelRecord[] }>(`user/ml-models?limit=${limit}`)).items;
}
export async function trainModel(input: {
  symbol: string; exchange: string; timeframe: string; marketType: MarketType;
}) {
  return request<{ modelId: string; pipelineVersion: string; split: { train: number; validation: number; purged: number }; metrics: Record<string, number>; validationStatus: string }>("ml/train", {
    method: "POST", body: JSON.stringify(input),
  });
}
export async function getSignals(limit = 40) {
  return (await request<{ items: SignalRecord[] }>(`user/signals?limit=${limit}`)).items;
}
export async function scanAll() {
  return request<{ results: Array<{ symbol: string; ok: boolean; error?: string }> }>("signals/scan-all", {
    method: "POST", body: "{}",
  });
}
export async function scanOne(id: string) {
  return request<Record<string, unknown>>(`signals/scan/${encodeURIComponent(id)}`, {
    method: "POST", body: "{}",
  });
}
export async function getPaperAccount(marketType: MarketType) {
  return (await request<{ account: PaperAccount | null }>(`user/paper/account?marketType=${marketType}`)).account;
}
export async function createPaperAccount(input: {
  marketType: MarketType; startingEquity: number; leverageCap: number;
}) {
  return request<{ account: PaperAccount; reset: boolean }>("user/paper/account", {
    method: "POST", body: JSON.stringify(input),
  });
}
export async function getPaperPositions(marketType: MarketType) {
  return request<{ open: PaperPosition[]; closed: PaperPosition[] }>(
    `user/paper/positions?marketType=${marketType}`,
  );
}
export async function getPaperStats(marketType: MarketType) {
  return (await request<{ stats: PaperStats | null }>(`user/paper/stats?marketType=${marketType}`)).stats;
}
export async function getPaperSummary(marketType: MarketType) {
  return (await request<{ summary: PaperSummary | null }>(`user/paper/summary?marketType=${marketType}`)).summary;
}
export async function openPaperPosition(input: {
  symbol: string; exchange: string; timeframe: string; marketType: MarketType;
  side: "LONG" | "SHORT"; stopLoss?: number | null; takeProfit?: number | null;
  leverage?: number; signalId?: string; idempotencyKey: string;
}) {
  return request<{ position: PaperPosition; duplicate: boolean }>("user/paper/open", {
    method: "POST", body: JSON.stringify(input),
  });
}
export async function closePaperPosition(positionId: string) {
  return request<{ position: PaperPosition; pnlQuote: number }>(
    `user/paper/${encodeURIComponent(positionId)}/close`,
    { method: "POST", body: "{}" },
  );
}
export async function settlePaperPositions(marketType: MarketType) {
  return request<{ processed: number; results: Array<{ positionId: string; symbol: string; outcome: string; pnlQuote: number | null }> }>(
    "user/paper/settle", { method: "POST", body: JSON.stringify({ marketType }) },
  );
}
export async function getPaperFills(positionId: string) {
  return (await request<{ fills: Array<Record<string, unknown>> }>(
    `user/paper/${encodeURIComponent(positionId)}/fills`,
  )).fills;
}

export async function submitSignalFeedback(signalId: string, outcome: "win" | "loss") {
  return request<{ ok: boolean; duplicate: boolean; updated: number }>(
    `signals/${encodeURIComponent(signalId)}/feedback`,
    { method: "POST", body: JSON.stringify({ outcome }) },
  );
}

export async function analyzeSignal(input: {
  symbol: string; exchange: string; timeframe: string; marketType: MarketType;
}) {
  return request<{ summary: string; model: string }>("signals/analyze", {
    method: "POST", body: JSON.stringify(input),
  });
}

export async function getEventSummary() {
  return request<{ version: string; windowMs: number; summaries: EventKindSummary[] }>("user/events/summary");
}
