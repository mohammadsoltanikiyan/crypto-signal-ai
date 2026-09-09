export const EXCHANGES = ["binance", "mexc", "bybit", "kucoin", "okx"] as const;
export type ExchangeName = (typeof EXCHANGES)[number];

export const TIMEFRAMES = ["15m", "1h", "4h", "1d"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const CATEGORIES = [
  "TREND",
  "MOMENTUM",
  "VOLATILITY",
  "VOLUME",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LIST: Category[] = ["TREND", "MOMENTUM", "VOLATILITY", "VOLUME"];

// =========================
// CONFIG — same defaults as the bot
// =========================
export const ML_HARD_BLOCK_PROB = 35;
export const ML_WARN_PROB = 50;
export const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes
export const STALE_TTL_MS = CACHE_TTL_MS * 3;

// =========================
// INDICATOR MATH
// =========================
export function ema(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const out = [prev];
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function rsi(closes: number[], period = 14): number {
  if (closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let avgG = gains / period;
  let avgL = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
    avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
  }
  // Flat series (no gains AND no losses) is neutral, not max-bullish.
  if (avgL === 0) return avgG === 0 ? 50 : 100;
  const rs = avgG / avgL;
  return 100 - 100 / (1 + rs);
}

export function macd(closes: number[]): number {
  if (closes.length < 35) return 0;
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  if (!fast.length || !slow.length) return 0;
  const n = Math.min(fast.length, slow.length);
  const macdLine: number[] = [];
  for (let i = 0; i < n; i++) {
    macdLine.push(fast[fast.length - n + i] - slow[slow.length - n + i]);
  }
  const signal = ema(macdLine, 9);
  if (!signal.length) return 0;
  return macdLine[macdLine.length - 1] - signal[signal.length - 1]; // histogram
}

export function atr(highs: number[], lows: number[], closes: number[], period = 14): number {
  const n = Math.min(highs.length, lows.length, closes.length);
  if (n < period + 1) return 0;
  const trs: number[] = [];
  for (let i = 1; i < n; i++) {
    trs.push(
      Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - closes[i - 1]),
        Math.abs(lows[i] - closes[i - 1]),
      ),
    );
  }
  let a = trs.slice(0, period).reduce((x, y) => x + y, 0) / period;
  for (let i = period; i < trs.length; i++) {
    a = (a * (period - 1) + trs[i]) / period;
  }
  return a;
}

// =========================
// CACHING (2 min) + PER-EXCHANGE RATE LIMITING
// =========================
const cacheStore = new Map<string, { ts: number; value: unknown }>();

export async function cachedFetch<T>(key: string, factory: () => Promise<T>): Promise<T | null> {
  const now = Date.now();
  const hit = cacheStore.get(key);
  if (hit && now - hit.ts < CACHE_TTL_MS) return hit.value as T;
  let value: T | null = null;
  try {
    value = await factory();
  } catch {
    return hit ? (hit.value as T) : null; // on failure, fall back to stale cache
  }
  if (value !== null) {
    if (cacheStore.size > 500) {
      for (const [k, v] of cacheStore) {
        if (now - v.ts > STALE_TTL_MS) cacheStore.delete(k);
      }
    }
    cacheStore.set(key, { ts: now, value });
  }
  return value;
}

const limiterState: Record<string, { last: number; active: number }> = {};
const MAX_CONCURRENT: Record<string, number> = {
  binance: 6, mexc: 4, bybit: 4, kucoin: 4, okx: 4,
};
const MIN_INTERVAL_MS: Record<string, number> = {
  binance: 100, mexc: 150, bybit: 150, kucoin: 150, okx: 150,
};

export async function fetchJson(url: string, exchange: ExchangeName): Promise<unknown | null> {
  const state = (limiterState[exchange] ??= { last: 0, active: 0 });
  while (state.active >= (MAX_CONCURRENT[exchange] ?? 4)) {
    await new Promise((r) => setTimeout(r, 40));
  }
  state.active++;
  try {
    const now = Date.now();
    const wait = (MIN_INTERVAL_MS[exchange] ?? 150) - (now - state.last);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    state.last = Date.now();
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    state.active--;
  }
}

// =========================
// MARKET DATA — PUBLIC ENDPOINTS ONLY (no API keys)
// =========================
export interface Kline {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

async function fetchKlines(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
): Promise<Kline[] | null> {
  const base = symbol.replace("/", "").toUpperCase();
  const limit = 150;
  return cachedFetch(`k:${exchange}:${symbol}:${timeframe}`, async () => {
    let url: string;
    if (exchange === "binance") {
      url = `https://api.binance.com/api/v3/klines?symbol=${base}&interval=${timeframe}&limit=${limit}`;
    } else if (exchange === "mexc") {
      url = `https://api.mexc.com/api/v3/klines?symbol=${base}&interval=${timeframe}&limit=${limit}`;
    } else if (exchange === "bybit") {
      url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${base}&interval=${timeframe}&limit=${limit}`;
    } else if (exchange === "kucoin") {
      const gran: Record<Timeframe, string> = { "15m": "15", "1h": "60", "4h": "240", "1d": "1440" };
      const pair = symbol.replace("/", "-").toUpperCase();
      url = `https://api.kucoin.com/api/v1/market/candles?type=${gran[timeframe]}&symbol=${pair}`;
    } else {
      const instId = `${symbol.replace("/", "-").toUpperCase()}`;
      const bar: Record<Timeframe, string> = { "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1D" };
      url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${bar[timeframe]}&limit=${limit}`;
    }
    const raw = await fetchJson(url, exchange);
    if (!raw) return null;
    const out: Kline[] = [];
    const push = (o: number, h: number, l: number, c: number, v: number, t: number) => {
      if ([o, h, l, c].every((x) => Number.isFinite(x))) {
        out.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
      }
    };
    if (exchange === "binance" || exchange === "mexc") {
      for (const row of raw as unknown[][]) {
        push(Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5]), Number(row[0]));
      }
    } else if (exchange === "bybit") {
      const list = (raw as { result?: { list?: string[][] } }).result?.list ?? [];
      for (const row of list) {
        push(Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5]), Number(row[0]));
      }
      out.reverse();
    } else if (exchange === "kucoin") {
      const data = (raw as { data?: string[][] }).data ?? [];
      for (const row of data) {
        push(Number(row[3]), Number(row[4]), Number(row[5]), Number(row[2]), Number(row[6]), Number(row[0]));
      }
      out.reverse();
    } else {
      const data = (raw as { data?: string[][] }).data ?? [];
      for (const row of data) {
        push(Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5]), Number(row[0]));
      }
      out.reverse();
    }
    return out.length >= 40 ? out : null;
  });
}

export interface Ticker {
  price: number;
  changePct24h: number;
  quoteVolume24h: number;
}

async function fetchTicker(
  exchange: ExchangeName,
  symbol: string,
): Promise<Ticker | null> {
  const base = symbol.replace("/", "").toUpperCase();
  return cachedFetch(`t:${exchange}:${symbol}`, async () => {
    if (exchange === "binance") {
      const raw = await fetchJson(
        `https://api.binance.com/api/v3/ticker/24hr?symbol=${base}`,
        exchange,
      );
      if (!raw) return null;
      const o = raw as Record<string, string>;
      return {
        price: Number(o.lastPrice),
        changePct24h: Number(o.priceChangePercent),
        quoteVolume24h: Number(o.quoteVolume),
      };
    }
    if (exchange === "mexc") {
      const raw = await fetchJson(
        `https://api.mexc.com/api/v3/ticker/24hr?symbol=${base}`,
        exchange,
      );
      if (!raw) return null;
      const o = raw as Record<string, string>;
      return {
        price: Number(o.lastPrice),
        changePct24h: Number(o.priceChangePercent),
        quoteVolume24h: Number(o.quoteVolume),
      };
    }
    if (exchange === "bybit") {
      const raw = await fetchJson(
        `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${base}`,
        exchange,
      );
      const t = (raw as { result?: { list?: Record<string, string>[] } }).result?.list?.[0];
      if (!t) return null;
      return {
        price: Number(t.lastPrice),
        changePct24h: Number(t.price24hPcnt) * 100,
        quoteVolume24h: Number(t.turnover24h),
      };
    }
    if (exchange === "kucoin") {
      const raw = await fetchJson(
        `https://api.kucoin.com/api/v1/market/stats?symbol=${symbol.replace("/", "-").toUpperCase()}`,
        exchange,
      );
      const d = (raw as { data?: Record<string, string> }).data;
      if (!d) return null;
      return {
        price: Number(d.last),
        changePct24h: Number(d.changeRate) * 100,
        quoteVolume24h: Number(d.volValue),
      };
    }
    const raw = await fetchJson(
      `https://www.okx.com/api/v5/market/ticker?instId=${symbol.replace("/", "-").toUpperCase()}`,
      exchange,
    );
    const d = (raw as { data?: Record<string, string>[] }).data?.[0];
    if (!d) return null;
    // OKX's ticker endpoint has no 24h change field — derive it from daily
    // candles (yesterday's close → current price, a calendar-day approximation).
    // If candles are unavailable we fall back to 0 rather than blocking the scan.
    let changePct = 0;
    const daily = await fetchKlines(exchange, symbol, "1d");
    if (daily && daily.length >= 2) {
      const prevClose = daily[daily.length - 2].close;
      const lastPx = Number(d.last) || daily[daily.length - 1].close;
      if (prevClose > 0 && Number.isFinite(lastPx)) {
        changePct = ((lastPx - prevClose) / prevClose) * 100;
      }
    }
    return {
      price: Number(d.last),
      changePct24h: changePct,
      quoteVolume24h: Number(d.volCcy24h) * Number(d.last),
    };
  });
}

// =========================
// ADAPTIVE WEIGHTS (win/loss feedback per symbol+category)
// =========================
export type WeightKey = string; // `${symbol}|${category}`
export type AdaptiveWeights = Record<WeightKey, { win: number; loss: number }>;

export function categoryWeight(weights: AdaptiveWeights, key: WeightKey): number {
  const s = weights[key];
  const n = s ? s.win + s.loss : 0;
  if (n < 5) return 1;
  const rate = s.win / n;
  return Math.max(0.5, Math.min(1.5, 0.5 + rate));
}

export function winProbability(weights: AdaptiveWeights, symbol: string, score: number): number {
  let wSum = 0;
  let wTotal = 0;
  for (const cat of CATEGORY_LIST) {
    const key = `${symbol}|${cat}`;
    const s = weights[key];
    const n = s ? s.win + s.loss : 0;
    const prior = n >= 5 ? s.win / n : 0.5;
    const w = 1 + Math.min(n, 50) / 10;
    wSum += prior * w;
    wTotal += w;
  }
  const base = Math.max(0, Math.min(100, score));
  const adaptive = (wSum / wTotal) * 100;
  return Math.max(0, Math.min(100, 0.5 * base + 0.5 * adaptive));
}

// =========================
// SCAN ENGINE — weighted multi-category scoring + ML gate
// =========================
export interface ScanInput {
  exchange: ExchangeName;
  symbol: string;
  timeframe: Timeframe;
  klines: Kline[];
  ticker: Ticker;
  weights: AdaptiveWeights;
}

export interface ScanResult {
  side: "LONG" | "SHORT" | "NEUTRAL";
  score: number;
  price: number;
  priceChangePct24h: number;
  rsi: number;
  macdHist: number;
  atrPct: number;
  emaStack: "BULL" | "BEAR" | "MIXED";
  probability: number;
  gate: "PASS" | "WARN" | "BLOCK";
  reasons: string[];
  categoryScores: { category: string; score: number }[];
}

export function runScan(input: ScanInput): ScanResult {
  const { klines, ticker, symbol } = input;
  const closes = klines.map((k) => k.close);
  const highs = klines.map((k) => k.high);
  const lows = klines.map((k) => k.low);
  const volumes = klines.map((k) => k.volume);

  const lastClose = closes[closes.length - 1];
  const r = rsi(closes, 14);
  const m = macd(closes);
  const a = atr(highs, lows, closes, 14);
  const atrPct = lastClose > 0 ? (a / lastClose) * 100 : 0;
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = closes.length >= 50 ? ema(closes, 50) : [];
  const lastE9 = e9[e9.length - 1];
  const lastE21 = e21[e21.length - 1];
  const lastE50 = e50[e50.length - 1];
  const emaStack: "BULL" | "BEAR" | "MIXED" =
    lastE9 > lastE21 && (lastE50 === undefined || lastE21 > lastE50)
      ? "BULL"
      : lastE9 < lastE21 && (lastE50 === undefined || lastE21 < lastE50)
        ? "BEAR"
        : "MIXED";

  const reasons: string[] = [];
  const categoryScores: { category: Category; score: number }[] = [];

  // --- TREND ---
  let trend = 0;
  if (emaStack === "BULL") { trend += 45; reasons.push("EMA stack bullish (9>21>50)"); }
  else if (emaStack === "BEAR") { trend -= 45; reasons.push("EMA stack bearish (9<21<50)"); }
  else reasons.push("EMA stack mixed");
  if (lastE50 !== undefined) {
    if (lastClose > lastE50) { trend += 20; reasons.push("Price above EMA50"); }
    else { trend -= 20; reasons.push("Price below EMA50"); }
  }
  const slope = e21.length >= 6 ? ((lastE21 - e21[e21.length - 6]) / lastE21) * 100 : 0;
  trend += Math.max(-20, Math.min(20, slope * 40));
  if (Math.abs(slope) > 0.1) reasons.push(`EMA21 slope ${slope >= 0 ? "+" : ""}${slope.toFixed(2)}%`);
  categoryScores.push({ category: "TREND", score: Math.max(-100, Math.min(100, trend)) });

  // --- MOMENTUM ---
  let momentum = 0;
  if (r >= 55 && r <= 72) { momentum += 35; reasons.push(`RSI ${r.toFixed(0)} bullish momentum`); }
  else if (r <= 45 && r >= 28) { momentum -= 35; reasons.push(`RSI ${r.toFixed(0)} bearish momentum`); }
  else if (r > 72) { momentum -= 10; reasons.push(`RSI ${r.toFixed(0)} overbought — caution`); }
  else if (r < 28) { momentum += 10; reasons.push(`RSI ${r.toFixed(0)} oversold — bounce watch`); }
  const volSlope = volumes.slice(-6).reduce((x, y) => x + y, 0) / 6 / Math.max(1, volumes.slice(-30).reduce((x, y) => x + y, 0) / 30);
  if (m > 0) { momentum += 35; reasons.push("MACD histogram positive"); }
  else { momentum -= 35; reasons.push("MACD histogram negative"); }
  if (volSlope > 1.2) { momentum += 20; reasons.push("Volume expanding"); }
  else if (volSlope < 0.7) { momentum -= 10; reasons.push("Volume contracting"); }
  const c3 = closes.length >= 4 ? ((lastClose - closes[closes.length - 4]) / closes[closes.length - 4]) * 100 : 0;
  momentum += Math.max(-10, Math.min(10, c3 * 5));
  categoryScores.push({ category: "MOMENTUM", score: Math.max(-100, Math.min(100, momentum)) });

  // --- VOLATILITY (regime filter — penalizes extreme chop or extreme vol) ---
  let volatility = 0;
  if (atrPct < 0.3) { volatility -= 30; reasons.push(`ATR ${atrPct.toFixed(2)}% — dead zone`); }
  else if (atrPct <= 3.5) { volatility += 25; reasons.push(`ATR ${atrPct.toFixed(2)}% — healthy range`); }
  else if (atrPct <= 8) { volatility += 5; reasons.push(`ATR ${atrPct.toFixed(2)}% — elevated vol`); }
  else { volatility -= 35; reasons.push(`ATR ${atrPct.toFixed(2)}% — extreme vol, risk off`); }
  const range24 = highs.slice(-24).length ? Math.max(...highs.slice(-24)) - Math.min(...lows.slice(-24)) : 0;
  const rangePct = lastClose ? (range24 / lastClose) * 100 : 0;
  if (rangePct > 0.5 && rangePct < 12) volatility += 10;
  categoryScores.push({ category: "VOLATILITY", score: Math.max(-100, Math.min(100, volatility)) });

  // --- VOLUME ---
  let volume = 0;
  const avgVol = volumes.slice(-30).reduce((x, y) => x + y, 0) / Math.min(30, volumes.length);
  const lastVol = volumes[volumes.length - 1];
  const volRatio = avgVol ? lastVol / avgVol : 1;
  if (volRatio > 1.5) { volume += 30; reasons.push(`Volume ${volRatio.toFixed(1)}x average`); }
  else if (volRatio > 1.1) { volume += 15; reasons.push(`Volume ${volRatio.toFixed(1)}x average`); }
  else if (volRatio < 0.5) { volume -= 20; reasons.push(`Volume ${volRatio.toFixed(1)}x average — thin`); }
  if (ticker.quoteVolume24h > 10_000_000) { volume += 15; reasons.push("24h quote volume > $10M"); }
  else if (ticker.quoteVolume24h < 1_000_000) { volume -= 25; reasons.push("24h quote volume < $1M — illiquid"); }
  categoryScores.push({ category: "VOLUME", score: Math.max(-100, Math.min(100, volume)) });

  // --- ADAPTIVE WEIGHTED SCORE ---
  let wSum = 0;
  let wTotal = 0;
  for (const cs of categoryScores) {
    const w = categoryWeight(input.weights, `${symbol}|${cs.category}`);
    wSum += cs.score * w;
    wTotal += w;
  }
  const score = wTotal > 0 ? wSum / wTotal : 0;

  const side: ScanResult["side"] = score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL";
  const probability = winProbability(input.weights, symbol, Math.abs(score));
  const gate: ScanResult["gate"] =
    side === "NEUTRAL" ? "BLOCK" : probability < ML_HARD_BLOCK_PROB ? "BLOCK" : probability < ML_WARN_PROB ? "WARN" : "PASS";
  if (gate === "BLOCK" && side !== "NEUTRAL") {
    reasons.push(`ML gate BLOCK: win probability ${probability.toFixed(0)}% below ${ML_HARD_BLOCK_PROB}%`);
  } else if (gate === "WARN") {
    reasons.push(`ML gate WARN: win probability ${probability.toFixed(0)}% below ${ML_WARN_PROB}%`);
  } else if (gate === "PASS") {
    reasons.push(`ML gate PASS: win probability ${probability.toFixed(0)}%`);
  }

  return {
    side,
    score: Math.round(score * 10) / 10,
    price: ticker.price,
    priceChangePct24h: ticker.changePct24h,
    rsi: Math.round(r * 10) / 10,
    macdHist: Math.round(m * 1000) / 1000,
    atrPct: Math.round(atrPct * 100) / 100,
    emaStack,
    probability: Math.round(probability * 10) / 10,
    gate,
    reasons,
    categoryScores: categoryScores.map((c) => ({ category: c.category, score: Math.round(c.score * 10) / 10 })),
  };
}

export async function fetchMarketData(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
): Promise<{ klines: Kline[]; ticker: Ticker } | null> {
  const [klines, ticker] = await Promise.all([
    fetchKlines(exchange, symbol, timeframe),
    fetchTicker(exchange, symbol),
  ]);
  if (!klines || !ticker || !Number.isFinite(ticker.price) || ticker.price <= 0) return null;
  return { klines, ticker };
}
