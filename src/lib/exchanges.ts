// Market-data layer — public endpoints only, no API keys.
// SPOT and FUTURES are separate data pipelines with per-exchange capability
// matrices. A metric an exchange does not provide is returned as UNAVAILABLE
// with a reason — never as 0 (spec §7/§35).
//
// Futures endpoints used (documented, public):
//   Binance USDT-M:  https://fapi.binance.com — /fapi/v1/klines (col 9 = taker
//                    buy base volume), /fapi/v1/ticker/24hr,
//                    /fapi/v1/fundingRate, /futures/data/openInterestHist
//   Bybit v5 linear: /v5/market/kline|tickers|funding/history|open-interest
//                    (category=linear); taker volume not in public klines
//   OKX SWAP:        /api/v5/market/candles|ticker,
//                    /api/v5/public/funding-rate-history; per-instrument OI
//                    history not exposed publicly → UNAVAILABLE
//   MEXC / KuCoin:   futures not wired in this build → null (UNSUPPORTED)
//
// The pure scoring engines live in src/engine/ (unit-tested); this module only
// fetches, normalizes, and caches data.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "../engine/indicators";
import { TF_MS } from "../engine/dataQuality";
import { oiChangePct, takerImbalance, type Deriv, type FundingPoint, type OIPoint, type Unavailable } from "../engine/derivatives";
import type { MarketType } from "../engine/weightConfig";

export { ML_HARD_BLOCK_PROB, ML_WARN_PROB } from "../engine/weightConfig";

export const EXCHANGES = ["binance", "mexc", "bybit", "kucoin", "okx"] as const;
export type ExchangeName = (typeof EXCHANGES)[number];

// Exchanges with public futures data wired in this build.
export const FUTURES_EXCHANGES = ["binance", "bybit", "okx"] as const;

export function supportsFutures(exchange: string): boolean {
  return (FUTURES_EXCHANGES as readonly string[]).includes(exchange);
}

export const TIMEFRAMES = ["15m", "1h", "4h", "1d"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/**
 * Kline open-time unit per exchange (data-quality layer needs this to compute
 * staleness and gaps in the right units): every wired venue stamps
 * milliseconds except KuCoin, which stamps seconds.
 */
export function timeUnitFor(exchange: ExchangeName): "ms" | "s" {
  return exchange === "kucoin" ? "s" : "ms";
}

// =========================
// CONFIG
// =========================
export const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes
export const STALE_TTL_MS = CACHE_TTL_MS * 3;

// =========================
// CACHING (2 min) + PER-EXCHANGE RATE LIMITING
// =========================
const cacheStore = new Map<string, { ts: number; value: unknown }>();

export async function cachedFetch<T>(
  key: string,
  factory: () => Promise<T>,
  ttlMs: number = CACHE_TTL_MS,
  allowStale: boolean = true,
): Promise<T | null> {
  const now = Date.now();
  const hit = cacheStore.get(key);
  if (hit && now - hit.ts < ttlMs) return hit.value as T;
  let value: T | null = null;
  try {
    value = await factory();
  } catch {
    return allowStale && hit ? (hit.value as T) : null; // live quotes can opt out of stale data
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

// P14-1 (baseline §9): promise-gate FIFO semaphore replacing the busy-wait
// poll ("while active >= max: sleep 40ms"). Waiters park on a resolver queue
// and are woken exactly once when a slot frees — no polling CPU waste.
// Concurrency/interval semantics are IDENTICAL to the old limiter.
const limiterWaiters: Record<string, (() => void)[]> = {};

async function acquireSlot(exchange: ExchangeName): Promise<void> {
  const state = (limiterState[exchange] ??= { last: 0, active: 0 });
  const max = MAX_CONCURRENT[exchange] ?? 4;
  if (state.active < max) {
    state.active++;
    return;
  }
  // Park until releaseSlot hands this waiter the slot directly (ownership
  // transfer — the woken waiter must NOT increment again, or two callers
  // could both claim the same slot).
  await new Promise<void>((resolve) => {
    (limiterWaiters[exchange] ??= []).push(resolve);
  });
}

function releaseSlot(exchange: ExchangeName): void {
  const state = limiterState[exchange];
  if (!state) return;
  const next = limiterWaiters[exchange]?.shift();
  if (next) {
    next(); // transfer slot ownership directly; active count unchanged
  } else {
    state.active--;
  }
}

export async function fetchJson(url: string, exchange: ExchangeName): Promise<unknown | null> {
  const state = (limiterState[exchange] ??= { last: 0, active: 0 });
  await acquireSlot(exchange);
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
    releaseSlot(exchange);
  }
}

// =========================
// CANDLE TYPE (shared with the pure engine)
// =========================
export type Kline = Candle;

/** Kline with optional taker-buy volume (populated for Binance futures klines). */
export interface KlineWithTaker extends Kline {
  takerBuyVolume?: number;
}

// =========================
// KLINES — spot + futures
// =========================
const KLINE_LIMIT = 150;

const TF_AS_IS: Record<Timeframe, string> = { "15m": "15m", "1h": "1h", "4h": "4h", "1d": "1d" };
// MEXC v3 spot klines use minute-based tokens: "60m", not "1h" (verified
// against their public API; "1h" returns an empty array silently).
const MEXC_INTERVAL: Record<Timeframe, string> = { "15m": "15m", "1h": "60m", "4h": "4h", "1d": "1d" };
const BYBIT_INTERVAL: Record<Timeframe, string> = { "15m": "15", "1h": "60", "4h": "240", "1d": "D" };
const BYBIT_OI_INTERVAL: Record<Timeframe, string> = { "15m": "15min", "1h": "1h", "4h": "4h", "1d": "1d" };
const KUCOIN_GRANULARITY: Record<Timeframe, string> = { "15m": "15", "1h": "60", "4h": "240", "1d": "1440" };
const OKX_BAR: Record<Timeframe, string> = { "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1D" };

/** Exported for Pre-Phase-20 R failure-injection tests (malformed responses). */
export type KlineLayout = "binance" | "bybit" | "kucoin" | "okx";

/** Exported for Pre-Phase-20 R failure-injection tests (malformed responses). */
export function parseKlinesGeneric(raw: unknown, layout: KlineLayout): KlineWithTaker[] {
  const out: KlineWithTaker[] = [];
  const push = (o: number, h: number, l: number, c: number, v: number, t: number, tb?: number) => {
    if ([o, h, l, c].every((x) => Number.isFinite(x))) {
      out.push({
        time: t, open: o, high: h, low: l, close: c, volume: v,
        ...(tb !== undefined && Number.isFinite(tb) ? { takerBuyVolume: tb } : {}),
      });
    }
  };
  // Pre-Phase-20 R: a malformed venue response (valid JSON, wrong shape) must
  // degrade to an empty list — the caller's ≥40-candle floor then yields null
  // and the scan reports NO_DATA — never a thrown TypeError mid-scan.
  if (layout === "binance") {
    if (!Array.isArray(raw)) return out;
    for (const row of raw as unknown[][]) {
      // Binance layout: [openTime, open, high, low, close, volume, ..., takerBuyBase, ...]
      push(Number(row?.[1]), Number(row?.[2]), Number(row?.[3]), Number(row?.[4]), Number(row?.[5]), Number(row?.[0]), Number(row?.[9]));
    }
  } else if (layout === "bybit") {
    const list = (raw as { result?: { list?: string[][] } } | null)?.result?.list;
    if (!Array.isArray(list)) return out;
    for (const row of list) {
      push(Number(row?.[1]), Number(row?.[2]), Number(row?.[3]), Number(row?.[4]), Number(row?.[5]), Number(row?.[0]));
    }
    out.reverse();
  } else if (layout === "kucoin") {
    const data = (raw as { data?: string[][] } | null)?.data;
    if (!Array.isArray(data)) return out;
    for (const row of data) {
      push(Number(row?.[3]), Number(row?.[4]), Number(row?.[5]), Number(row?.[2]), Number(row?.[6]), Number(row?.[0]));
    }
    out.reverse();
  } else {
    const data = (raw as { data?: string[][] } | null)?.data;
    if (!Array.isArray(data)) return out;
    for (const row of data) {
      push(Number(row?.[1]), Number(row?.[2]), Number(row?.[3]), Number(row?.[4]), Number(row?.[5]), Number(row?.[0]));
    }
    out.reverse();
  }
  return out;
}

async function fetchKlines(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
  marketType: MarketType,
  limit: number = KLINE_LIMIT, // training/history callers may pass more; scans keep 150
): Promise<KlineWithTaker[] | null> {
  const base = symbol.replace("/", "").toUpperCase();
  const pair = symbol.replace("/", "-").toUpperCase();
  const kind = marketType === "SPOT" ? "s" : "f";
  // Limit is part of the cache key so a 1000-bar history fetch can never be
  // served as a 150-bar scan fetch (and vice versa).
  return cachedFetch(`k:${kind}:${exchange}:${symbol}:${timeframe}:${limit}`, async () => {
    let url: string;
    let layout: KlineLayout;
    if (exchange === "binance" && marketType === "SPOT") {
      url = `https://api.binance.com/api/v3/klines?symbol=${base}&interval=${TF_AS_IS[timeframe]}&limit=${limit}`;
      layout = "binance";
    } else if (exchange === "binance") {
      url = `https://fapi.binance.com/fapi/v1/klines?symbol=${base}&interval=${TF_AS_IS[timeframe]}&limit=${limit}`;
      layout = "binance";
    } else if (exchange === "mexc") {
      if (marketType === "FUTURES") return null; // unsupported (capability matrix)
      url = `https://api.mexc.com/api/v3/klines?symbol=${base}&interval=${MEXC_INTERVAL[timeframe]}&limit=${limit}`;
      layout = "binance"; // MEXC uses the Binance-style row layout
    } else if (exchange === "bybit") {
      const category = marketType === "SPOT" ? "spot" : "linear";
      url = `https://api.bybit.com/v5/market/kline?category=${category}&symbol=${base}&interval=${BYBIT_INTERVAL[timeframe]}&limit=${limit}`;
      layout = "bybit";
    } else if (exchange === "kucoin") {
      if (marketType === "FUTURES") return null; // unsupported (capability matrix)
      url = `https://api.kucoin.com/api/v1/market/candles?type=${KUCOIN_GRANULARITY[timeframe]}&symbol=${pair}`;
      layout = "kucoin";
    } else {
      const instId = marketType === "SPOT" ? pair : `${pair}-SWAP`;
      url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${OKX_BAR[timeframe]}&limit=${limit}`;
      layout = "okx";
    }
    const raw = await fetchJson(url, exchange);
    if (!raw) return null;
    const parsed = parseKlinesGeneric(raw, layout);
    // ---- Closed-candle policy + integrity normalization (Pre-Phase-20 B) ----
    // This is the single chokepoint every kline consumer flows through (scan,
    // chart, settle, manual close, ML scripts), so the policy is applied
    // exactly once (see normalizeClosedCandles):
    //   dedupe → sort oldest → newest → drop still-forming bars. A forming bar
    //   can only be re-classified closed after the cache TTL, which errs
    //   conservative (fewer bars, never provisional data). DQ independently
    //   re-derives the closure verdict per report.
    const unit = timeUnitFor(exchange) === "s" ? 1000 : 1;
    const interval = unit * (TF_MS[timeframe] ?? 0);
    const normalized = normalizeClosedCandles(parsed, interval, Date.now());
    return normalized.length >= 40 ? normalized : null;
  });
}

/**
 * Pre-Phase-20 B/R: the closed-candle policy as a pure function (unit-tested).
 * `intervalMs` is the bar interval ALREADY normalized to the same time unit as
 * the candle stamps (ms venue → ms; KuCoin seconds venue → seconds × 1000).
 * Unknown interval (≤ 0) keeps every candle — DQ flags the unknown timeframe.
 */
export function normalizeClosedCandles<
  C extends { time: number },
>(candles: C[], intervalMs: number, nowMs: number): C[] {
  const byOpen = new Map<number, C>();
  for (const c of candles) byOpen.set(c.time, c); // dedupe: last row wins
  return [...byOpen.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([t]) => intervalMs <= 0 || nowMs >= t + intervalMs) // drop forming
    .map(([, c]) => c);
}

// =========================
// TICKERS — spot + futures
// =========================
export interface Ticker {
  price: number;
  changePct24h: number; // 0 only when the venue genuinely lacks the field (documented per venue)
  quoteVolume24h: number; // 0 when the venue does not expose it
}

export const LIVE_TICKER_CACHE_TTL_MS = 5_000;

/** Reject malformed exchange snapshots instead of displaying NaN/Infinity/zero prices. */
export function isUsableTicker(ticker: Ticker | null | undefined): ticker is Ticker {
  return !!ticker &&
    Number.isFinite(ticker.price) && ticker.price > 0 &&
    Number.isFinite(ticker.changePct24h) &&
    Number.isFinite(ticker.quoteVolume24h) && ticker.quoteVolume24h >= 0;
}

export async function fetchTicker(
  exchange: ExchangeName,
  symbol: string,
  marketType: MarketType,
  cacheTtlMs: number = CACHE_TTL_MS,
  allowStale: boolean = true,
): Promise<Ticker | null> {
  const base = symbol.replace("/", "").toUpperCase();
  const pair = symbol.replace("/", "-").toUpperCase();
  const kind = marketType === "SPOT" ? "s" : "f";
  return cachedFetch(`t:${kind}:${exchange}:${symbol}`, async () => {
    if (marketType === "FUTURES") {
      if (exchange === "binance") {
        const raw = await fetchJson(`https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${base}`, exchange);
        if (!raw) return null;
        const o = raw as Record<string, string>;
        return { price: Number(o.lastPrice), changePct24h: Number(o.priceChangePercent), quoteVolume24h: Number(o.quoteVolume) };
      }
      if (exchange === "bybit") {
        const raw = await fetchJson(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${base}`, exchange);
        const t = (raw as { result?: { list?: Record<string, string>[] } }).result?.list?.[0];
        if (!t) return null;
        return { price: Number(t.lastPrice), changePct24h: Number(t.price24hPcnt) * 100, quoteVolume24h: Number(t.turnover24h) };
      }
      if (exchange === "okx") {
        const raw = await fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${pair}-SWAP`, exchange);
        const d = (raw as { data?: Record<string, string>[] }).data?.[0];
        if (!d) return null;
        // OKX swap ticker has no 24h change — derive from daily SWAP candles
        // (yesterday's close → current price), same approach as OKX spot.
        let changePct = 0;
        const daily = await fetchKlines(exchange, symbol, "1d", "FUTURES");
        if (daily && daily.length >= 2) {
          const prevClose = daily[daily.length - 2].close;
          const lastPx = Number(d.last) || daily[daily.length - 1].close;
          if (prevClose > 0 && Number.isFinite(lastPx)) {
            changePct = ((lastPx - prevClose) / prevClose) * 100;
          }
        }
        const quoteVol = Number(d.volCcyQuote24h ?? 0) || Number(d.volCcy24h) * Number(d.last);
        return { price: Number(d.last), changePct24h: changePct, quoteVolume24h: quoteVol };
      }
      return null; // unsupported futures venue
    }

    // ---- SPOT tickers ----
    if (exchange === "binance") {
      const raw = await fetchJson(`https://api.binance.com/api/v3/ticker/24hr?symbol=${base}`, exchange);
      if (!raw) return null;
      const o = raw as Record<string, string>;
      return { price: Number(o.lastPrice), changePct24h: Number(o.priceChangePercent), quoteVolume24h: Number(o.quoteVolume) };
    }
    if (exchange === "mexc") {
      const raw = await fetchJson(`https://api.mexc.com/api/v3/ticker/24hr?symbol=${base}`, exchange);
      if (!raw) return null;
      const o = raw as Record<string, string>;
      return { price: Number(o.lastPrice), changePct24h: Number(o.priceChangePercent), quoteVolume24h: Number(o.quoteVolume) };
    }
    if (exchange === "bybit") {
      const raw = await fetchJson(`https://api.bybit.com/v5/market/tickers?category=spot&symbol=${base}`, exchange);
      const t = (raw as { result?: { list?: Record<string, string>[] } }).result?.list?.[0];
      if (!t) return null;
      return { price: Number(t.lastPrice), changePct24h: Number(t.price24hPcnt) * 100, quoteVolume24h: Number(t.turnover24h) };
    }
    if (exchange === "kucoin") {
      const raw = await fetchJson(`https://api.kucoin.com/api/v1/market/stats?symbol=${pair}`, exchange);
      const d = (raw as { data?: Record<string, string> }).data;
      if (!d) return null;
      return { price: Number(d.last), changePct24h: Number(d.changeRate) * 100, quoteVolume24h: Number(d.volValue) };
    }
    const raw = await fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${pair}`, exchange);
    const d = (raw as { data?: Record<string, string>[] }).data?.[0];
    if (!d) return null;
    // OKX's ticker endpoint has no 24h change field — derive it from daily
    // candles (yesterday's close → current price, a calendar-day approximation).
    let changePct = 0;
    const daily = await fetchKlines(exchange, symbol, "1d", "SPOT");
    if (daily && daily.length >= 2) {
      const prevClose = daily[daily.length - 2].close;
      const lastPx = Number(d.last) || daily[daily.length - 1].close;
      if (prevClose > 0 && Number.isFinite(lastPx)) {
        changePct = ((lastPx - prevClose) / prevClose) * 100;
      }
    }
    return { price: Number(d.last), changePct24h: changePct, quoteVolume24h: Number(d.volCcy24h) * Number(d.last) };
  }, cacheTtlMs, allowStale);
}

// =========================
// FUTURES DERIVATIVES (per-exchange capability matrix)
// =========================
export interface FuturesDerivatives {
  fundingRatePct: Deriv<number>; // latest per-interval funding rate, %
  fundingHistory: Deriv<FundingPoint[]>;
  oiChangePct: Deriv<number>; // % change over recent OI history
  takerImbalance: Deriv<number>; // -1..+1
  spotPrice: Deriv<number>; // for basis
}

const UNAVAIL = (reason: string): Unavailable => ({ status: "UNAVAILABLE", reason });

function fundingFromPoints(pts: FundingPoint[]): { history: Deriv<FundingPoint[]>; latestPct: Deriv<number> } {
  if (pts.length === 0) {
    const u = UNAVAIL("funding endpoint unavailable") as Deriv<FundingPoint[]>;
    return { history: u, latestPct: UNAVAIL("funding unavailable") as Deriv<number> };
  }
  const last = pts[pts.length - 1].fundingRate;
  return {
    history: { status: "AVAILABLE", value: pts },
    latestPct: { status: "AVAILABLE", value: last * 100 },
  };
}

function spotPriceFrom(raw: unknown, pick: (o: Record<string, string>) => string | undefined): Deriv<number> {
  const px = Number(pick((raw ?? {}) as Record<string, string>));
  if (Number.isFinite(px) && px > 0) return { status: "AVAILABLE", value: px };
  return UNAVAIL("spot price unavailable for basis") as Deriv<number>;
}

async function fetchBinanceDerivatives(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
  fKlines: KlineWithTaker[] | null,
): Promise<FuturesDerivatives> {
  const base = symbol.replace("/", "").toUpperCase();
  const [fundingRaw, oiRaw, spotRaw] = await Promise.all([
    cachedFetch(`fd:${exchange}:${symbol}`, () =>
      fetchJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${base}&limit=100`, exchange),
    ),
    cachedFetch(`oi:${exchange}:${symbol}:${timeframe}`, () =>
      fetchJson(
        `https://fapi.binance.com/futures/data/openInterestHist?symbol=${base}&period=${TF_AS_IS[timeframe]}&limit=30`,
        exchange,
      ),
    ),
    cachedFetch(`t:s:${exchange}:${symbol}`, () =>
      fetchJson(`https://api.binance.com/api/v3/ticker/price?symbol=${base}`, exchange),
    ),
  ]);

  let fundingHistory: Deriv<FundingPoint[]> = UNAVAIL("funding endpoint unavailable") as Deriv<FundingPoint[]>;
  let fundingRatePct: Deriv<number> = UNAVAIL("funding unavailable") as Deriv<number>;
  if (Array.isArray(fundingRaw)) {
    const pts = (fundingRaw as Record<string, string>[])
      .map((r) => ({ time: Number(r.fundingTime), fundingRate: Number(r.fundingRate) }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.fundingRate));
    ({ history: fundingHistory, latestPct: fundingRatePct } = fundingFromPoints(pts));
  }

  let oiChange: Deriv<number> = UNAVAIL("open interest endpoint unavailable") as Deriv<number>;
  if (Array.isArray(oiRaw)) {
    const pts: OIPoint[] = (oiRaw as Record<string, string>[])
      .map((r) => ({ time: Number(r.timestamp), openInterest: Number(r.sumOpenInterest) }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.openInterest));
    oiChange = oiChangePct(pts, 6); // Binance OI hist is oldest→newest
  }

  // Taker flow from futures klines (col 9 parsed into takerBuyVolume).
  const taker: Deriv<number> =
    fKlines && fKlines.length > 0 && fKlines.every((k) => k.takerBuyVolume !== undefined)
      ? takerImbalance(
          fKlines.slice(-30).map((k) => k.takerBuyVolume!),
          fKlines.slice(-30).map((k) => k.volume - (k.takerBuyVolume ?? 0)),
          30,
        )
      : UNAVAIL("futures candles unavailable for taker flow") as Deriv<number>;

  const spotPrice = spotPriceFrom(spotRaw, (o) => o.price);
  return { fundingRatePct, fundingHistory, oiChangePct: oiChange, takerImbalance: taker, spotPrice };
}

async function fetchBybitDerivatives(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
): Promise<FuturesDerivatives> {
  const base = symbol.replace("/", "").toUpperCase();
  const [fundingRaw, oiRaw, spotRaw] = await Promise.all([
    cachedFetch(`fd:${exchange}:${symbol}`, () =>
      fetchJson(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${base}&limit=100`, exchange),
    ),
    cachedFetch(`oi:${exchange}:${symbol}:${timeframe}`, () =>
      fetchJson(
        `https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${base}&intervalTime=${BYBIT_OI_INTERVAL[timeframe]}&limit=30`,
        exchange,
      ),
    ),
    cachedFetch(`t:s:${exchange}:${symbol}`, () =>
      fetchJson(`https://api.bybit.com/v5/market/tickers?category=spot&symbol=${base}`, exchange),
    ),
  ]);

  let fundingHistory: Deriv<FundingPoint[]> = UNAVAIL("funding endpoint unavailable") as Deriv<FundingPoint[]>;
  let fundingRatePct: Deriv<number> = UNAVAIL("funding unavailable") as Deriv<number>;
  const list = (fundingRaw as { result?: { list?: Record<string, string>[] } })?.result?.list;
  if (Array.isArray(list)) {
    // Bybit returns newest-first; normalize to oldest→newest.
    const pts = list
      .map((r) => ({ time: Number(r.fundingRecordTimestamp), fundingRate: Number(r.fundingRate) }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.fundingRate))
      .reverse();
    ({ history: fundingHistory, latestPct: fundingRatePct } = fundingFromPoints(pts));
  }

  let oiChange: Deriv<number> = UNAVAIL("open interest endpoint unavailable") as Deriv<number>;
  const oiList = (oiRaw as { result?: { list?: Record<string, string>[] } })?.result?.list;
  if (Array.isArray(oiList)) {
    const pts: OIPoint[] = oiList
      .map((r) => ({ time: Number(r.timestamp), openInterest: Number(r.openInterest) }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.openInterest))
      .reverse(); // newest-first → oldest→newest for the helper
    oiChange = oiChangePct(pts, 6);
  }

  const st = (spotRaw as { result?: { list?: Record<string, string>[] } })?.result?.list?.[0];
  const spotPrice = spotPriceFrom(st ?? {}, (o) => o.lastPrice);
  return {
    fundingRatePct,
    fundingHistory,
    oiChangePct: oiChange,
    takerImbalance: UNAVAIL("Bybit public klines do not include taker volume") as Deriv<number>,
    spotPrice,
  };
}

const OKX_OI_NOTE = "OKX does not expose per-instrument OI history on public endpoints";

async function fetchOkxDerivatives(
  exchange: ExchangeName,
  symbol: string,
): Promise<FuturesDerivatives> {
  const pair = symbol.replace("/", "-").toUpperCase();
  const [fundingRaw, spotRaw] = await Promise.all([
    cachedFetch(`fd:${exchange}:${symbol}`, () =>
      fetchJson(`https://www.okx.com/api/v5/public/funding-rate-history?instId=${pair}-SWAP&limit=100`, exchange),
    ),
    cachedFetch(`t:s:${exchange}:${symbol}`, () =>
      fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${pair}`, exchange),
    ),
  ]);

  let fundingHistory: Deriv<FundingPoint[]> = UNAVAIL("funding endpoint unavailable") as Deriv<FundingPoint[]>;
  let fundingRatePct: Deriv<number> = UNAVAIL("funding unavailable") as Deriv<number>;
  const data = (fundingRaw as { data?: Record<string, string>[] })?.data;
  if (Array.isArray(data)) {
    // OKX returns newest-first; normalize to oldest→newest.
    const pts = data
      .map((r) => ({ time: Number(r.fundingTime), fundingRate: Number(r.fundingRate) }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.fundingRate))
      .reverse();
    ({ history: fundingHistory, latestPct: fundingRatePct } = fundingFromPoints(pts));
  }

  const sd = (spotRaw as { data?: Record<string, string>[] })?.data?.[0];
  const spotPrice = spotPriceFrom(sd ?? {}, (o) => o.last);
  return {
    fundingRatePct,
    fundingHistory,
    oiChangePct: UNAVAIL(OKX_OI_NOTE) as Deriv<number>,
    takerImbalance: UNAVAIL("OKX public candles do not include taker volume") as Deriv<number>,
    spotPrice,
  };
}

// =========================
// PUBLIC DATA FETCHERS
// =========================
/**
 * Master Phase 15: fetch just the current funding rate for a futures symbol —
 * a FRACTION per ≈8h interval (0.0001 = 0.01%), reusing the same cached
 * funding-history endpoints the derivatives layer uses (same cache keys, so
 * this never adds requests after a scan). Returns null when the venue does
 * not expose funding; the caller must degrade to 0 with a disclosure, never
 * invent a rate. SPOT instruments have no funding — callers pass spot by.
 */
export async function fetchFundingRatePct(
  exchange: ExchangeName,
  symbol: string,
): Promise<number | null> {
  const base = symbol.replace("/", "").toUpperCase();
  const pair = symbol.replace("/", "-").toUpperCase();
  const cached = await cachedFetch(`fd:${exchange}:${symbol}`, () => {
    if (exchange === "binance") {
      return fetchJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${base}&limit=1`, exchange);
    }
    if (exchange === "bybit") {
      return fetchJson(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${base}&limit=1`, exchange);
    }
    if (exchange === "okx") {
      return fetchJson(`https://www.okx.com/api/v5/public/funding-rate-history?instId=${pair}-SWAP&limit=1`, exchange);
    }
    return Promise.resolve(null);
  });
  if (!cached) return null;
  if (exchange === "bybit") {
    const r = (cached as { result?: { list?: Record<string, string>[] } })?.result?.list?.[0];
    const v = Number(r?.fundingRate);
    return Number.isFinite(v) ? v : null;
  }
  if (exchange === "okx") {
    const r = (cached as { data?: Record<string, string>[] })?.data?.[0];
    const v = Number(r?.fundingRate);
    return Number.isFinite(v) ? v : null;
  }
  if (Array.isArray(cached) && cached.length > 0) {
    const v = Number((cached[0] as Record<string, string>).fundingRate);
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

/**
 * Extended kline history for the ML pipeline / backtests. Scans keep their
 * 150-bar default (unchanged behavior); training explicitly requests more.
 * Per-exchange maximums: binance/mexc/bybit 1000, okx 300, kucoin server-side
 * (no limit param). Returns null when the exchange cannot serve the request.
 */
export async function fetchKlinesHistory(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
  marketType: MarketType,
  limit: number,
): Promise<KlineWithTaker[] | null> {
  return fetchKlines(exchange, symbol, timeframe, marketType, limit);
}

/** Advance a Binance historical-kline cursor by exactly one bar. */
export function nextHistoricalKlineCursor(lastOpenTime: number, intervalMs: number): number {
  if (!Number.isSafeInteger(lastOpenTime) || lastOpenTime <= 0 ||
      !Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new Error("INVALID_HISTORICAL_KLINE_CURSOR");
  }
  return lastOpenTime + intervalMs;
}

/** Inclusive start timestamp for exactly targetCount aligned candles ending at endTime. */
export function historicalKlineStartTime(endTime: number, intervalMs: number, targetCount: number): number {
  if (!Number.isSafeInteger(endTime) || endTime <= 0 ||
      !Number.isSafeInteger(intervalMs) || intervalMs <= 0 ||
      !Number.isSafeInteger(targetCount) || targetCount < 1) {
    throw new Error("INVALID_HISTORICAL_KLINE_RANGE");
  }
  return Math.floor((endTime - (targetCount - 1) * intervalMs) / intervalMs) * intervalMs;
}

/**
 * Fetch a large, closed Binance SPOT history using bounded 1,000-row pages.
 * This is intentionally separate from fetchKlines so live scans retain their
 * small, cached request path. Each symbol is fetched independently; callers
 * must not concatenate symbols into one time series.
 *
 * The target is capped at two million bars PER SYMBOL to bound memory and API
 * usage. A short page ends pagination; callers must inspect the returned count
 * and run the research candle audit before training.
 */
export async function fetchBinanceSpotKlinesPaged(
  symbol: string,
  timeframe: Timeframe,
  targetCount: number,
  asOf = Date.now(),
): Promise<KlineWithTaker[] | null> {
  if (!/^[A-Z0-9]{2,20}\/USDT$/.test(symbol) ||
      !TIMEFRAMES.includes(timeframe) ||
      !Number.isSafeInteger(targetCount) || targetCount < 200 || targetCount > 2_000_000 ||
      !Number.isFinite(asOf) || asOf <= 0) {
    throw new Error("INVALID_PAGED_RESEARCH_REQUEST");
  }
  const intervalMs = TF_MS[timeframe];
  const endTime = Math.floor(asOf / intervalMs) * intervalMs - 1;
  // Over-fetch one page so historical holes do not leave the requested tail short.
  // The result is sliced back to the latest targetCount CLOSED observations below.
  const fetchWindowCount = targetCount + 1_000;
  let cursor = historicalKlineStartTime(endTime, intervalMs, fetchWindowCount);
  const collected: KlineWithTaker[] = [];

  while (cursor <= endTime) {
    const query = `symbol=${symbol.replace("/", "")}&interval=${TF_AS_IS[timeframe]}&startTime=${cursor}&endTime=${endTime}&limit=1000`;
    // Binance's api.binance.com can return regional 403/451 responses from
    // hosted CI runners. The official market-data-only hostname is the
    // preferred source for historical public klines; retain the primary host
    // as a fallback for environments where the mirror is unavailable.
    const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
    let raw: unknown = null;
    let lastFailure = "no response";
    for (const host of hosts) {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          // Keep historical collection deliberately gentle on public API limits.
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 250));
          const response = await fetch(`${host}/api/v3/klines?${query}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(20_000),
          });
          if (response.ok) {
            const payload: unknown = await response.json();
            if (Array.isArray(payload)) {
              raw = payload;
              break;
            }
            lastFailure = `${host} returned a non-array JSON payload`;
            break;
          }
          lastFailure = `${host} HTTP ${response.status}`;
          if (response.status === 429 || response.status === 418 || response.status >= 500) {
            const retryAfter = Number(response.headers.get("retry-after"));
            const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 30_000)
              : Math.min(1_000 * 2 ** attempt, 8_000);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }
          // 403/451 are host/region restrictions; try the alternate official host.
          break;
        } catch (error) {
          lastFailure = error instanceof Error ? error.message : String(error);
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, Math.min(1_000 * 2 ** attempt, 8_000)));
        }
      }
      if (Array.isArray(raw)) break;
    }
    if (!Array.isArray(raw)) {
      throw new Error(`HISTORICAL_PAGE_FAILED:${symbol}:${cursor}:${lastFailure}`);
    }
    const page = parseKlinesGeneric(raw, "binance")
      .filter((candle) => candle.time >= cursor && candle.time <= endTime)
      .sort((a, b) => a.time - b.time);
    if (page.length === 0) break;

    collected.push(...page);
    const next = nextHistoricalKlineCursor(page[page.length - 1]!.time, intervalMs);
    if (next <= cursor) throw new Error("HISTORICAL_PAGINATION_STALLED");
    cursor = next;
  }

  const closed = normalizeClosedCandles(collected, intervalMs, asOf);
  return closed.length ? closed.slice(-targetCount) : null;
}

export interface SpotData {
  klines: KlineWithTaker[];
  ticker: Ticker;
}
export async function fetchSpotData(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
): Promise<SpotData | null> {
  const [klines, ticker] = await Promise.all([
    fetchKlines(exchange, symbol, timeframe, "SPOT"),
    fetchTicker(exchange, symbol, "SPOT"),
  ]);
  if (!klines || !ticker || !Number.isFinite(ticker.price) || ticker.price <= 0) return null;
  return { klines, ticker };
}

export interface FuturesData {
  klines: KlineWithTaker[];
  ticker: Ticker;
  derivatives: FuturesDerivatives;
}

export async function fetchFuturesData(
  exchange: ExchangeName,
  symbol: string,
  timeframe: Timeframe,
): Promise<FuturesData | null> {
  if (!supportsFutures(exchange)) return null;
  const [klines, ticker] = await Promise.all([
    fetchKlines(exchange, symbol, timeframe, "FUTURES"),
    fetchTicker(exchange, symbol, "FUTURES"),
  ]);
  if (!klines || !ticker || !Number.isFinite(ticker.price) || ticker.price <= 0) return null;

  let derivatives: FuturesDerivatives;
  if (exchange === "binance") {
    derivatives = await fetchBinanceDerivatives(exchange, symbol, timeframe, klines);
  } else if (exchange === "bybit") {
    derivatives = await fetchBybitDerivatives(exchange, symbol, timeframe);
  } else {
    derivatives = await fetchOkxDerivatives(exchange, symbol);
  }
  return { klines, ticker, derivatives };
}
