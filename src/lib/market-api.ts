export type MarketType = "SPOT" | "FUTURES";

export interface MarketScope {
  symbol: string;
  exchange: string;
  marketType: MarketType;
}

export interface MarketQuote extends MarketScope {
  key: string;
  sourceExchange?: string;
  available: boolean;
  price?: number;
  changePct24h?: number;
  quoteVolume24h?: number;
  observedAt?: number;
}

export interface MarketCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface QuoteResponse extends Omit<MarketQuote, "key"> {
  error?: string;
}
interface CandlesResponse {
  available: boolean;
  error?: string;
  candles?: MarketCandle[];
}

export function getMarketApiBaseUrl(): string | null {
  const configured = import.meta.env.VITE_SIGNALDESK_API_URL?.trim();
  return configured ? configured.replace(/\/+$/, "") : null;
}

function marketUrl(
  baseUrl: string,
  endpoint: "quote" | "candles",
  scope: MarketScope,
  timeframe?: string,
): string {
  const params = new URLSearchParams({
    exchange: scope.exchange,
    symbol: scope.symbol,
    marketType: scope.marketType,
  });
  if (timeframe) params.set("timeframe", timeframe);
  return `${baseUrl}/api/v1/market/${endpoint}?${params.toString()}`;
}

export async function fetchMarketQuote(
  baseUrl: string,
  scope: MarketScope,
): Promise<MarketQuote> {
  const response = await fetch(marketUrl(baseUrl, "quote", scope));
  const body = (await response.json()) as QuoteResponse;

  if (!response.ok && response.status !== 503) {
    throw new Error(body.error ?? `Market API returned HTTP ${response.status}`);
  }

  return {
    ...body,
    key: `${scope.symbol}|${scope.exchange}|${scope.marketType}`,
    symbol: scope.symbol,
    exchange: scope.exchange,
    marketType: scope.marketType,
    available: response.ok && body.available,
  };
}

export async function fetchMarketCandles(
  baseUrl: string,
  scope: MarketScope,
  timeframe: string,
): Promise<MarketCandle[]> {
  const response = await fetch(marketUrl(baseUrl, "candles", scope, timeframe));
  const body = (await response.json()) as CandlesResponse;
  if (!response.ok || !body.available || !Array.isArray(body.candles)) {
    throw new Error(body.error ?? `Market API returned HTTP ${response.status}`);
  }

  return body.candles;
}
