// Demo market data — deterministic synthetic candles per pair, run through the
// project's REAL pure engine (features, scoring, regime, risk, paper sizing).
// No network, no backend, no exchange keys. Everything is seeded and repeatable.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "@/engine/indicators";
import { ema } from "@/engine/indicators";
import { computeFeatures, type FeatureSet } from "@/engine/features";
import { runSpotScan, type SpotEngineResult } from "@/engine/spotEngine";
import { runFuturesScan, type FuturesEngineResult } from "@/engine/futuresEngine";
import { planPosition, type PositionPlan } from "@/engine/risk";
import type { RiskAssessment } from "@/engine/risk";
import { planPaperEntry } from "@/engine/portfolio";
import { adaptiveMultiplierInfo, shrunkWinRate, type AdaptiveWeights, type WinLossStat } from "@/engine/adaptive";
import { available, unavailable, type Deriv } from "@/engine/derivatives";
import type { Category } from "@/engine/weightConfig";

export type MarketType = "SPOT" | "FUTURES";
export type Side = SpotEngineResult["side"] | FuturesEngineResult["side"];

export interface DemoSpec {
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType: MarketType;
  base: number;
  drift: number;
  vol: number;
  adv: number;
  seed: number;
}

export const DEMO_SPECS: DemoSpec[] = [
  { symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT", base: 96_400, drift: 0.0016, vol: 0.0058, adv: 2.4e9, seed: 11 },
  { symbol: "ETH/USDT", exchange: "binance", timeframe: "4h", marketType: "SPOT", base: 3_280, drift: -0.0017, vol: 0.008, adv: 1.1e9, seed: 23 },
  { symbol: "SOL/USDT", exchange: "bybit", timeframe: "1h", marketType: "SPOT", base: 192, drift: 0.0002, vol: 0.011, adv: 3.6e8, seed: 37 },
  { symbol: "BNB/USDT", exchange: "binance", timeframe: "1h", marketType: "SPOT", base: 648, drift: 0.0021, vol: 0.0065, adv: 2.1e8, seed: 41 },
  { symbol: "LINK/USDT", exchange: "kucoin", timeframe: "15m", marketType: "SPOT", base: 22.4, drift: -0.0009, vol: 0.009, adv: 9.4e7, seed: 53 },
  { symbol: "BTC/USDT", exchange: "binance", timeframe: "1h", marketType: "FUTURES", base: 96_620, drift: 0.0018, vol: 0.0062, adv: 3.9e9, seed: 67 },
  { symbol: "ETH/USDT", exchange: "bybit", timeframe: "4h", marketType: "FUTURES", base: 3_268, drift: -0.0019, vol: 0.0085, adv: 1.8e9, seed: 71 },
  { symbol: "XRP/USDT", exchange: "okx", timeframe: "1h", marketType: "FUTURES", base: 2.31, drift: -0.0013, vol: 0.0095, adv: 4.2e8, seed: 83 },
  { symbol: "DOGE/USDT", exchange: "mexc", timeframe: "15m", marketType: "FUTURES", base: 0.318, drift: 0.0001, vol: 0.013, adv: 7.8e7, seed: 97 },
];

const BAR_MS = 15 * 60 * 1000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function barsFor(timeframe: string): number {
  return timeframe === "15m" ? 260 : timeframe === "1h" ? 220 : timeframe === "4h" ? 200 : 180;
}

/** Deterministic OHLCV series with drift, noise and a slow regime wave. */
export function generateCandles(spec: DemoSpec, seedOffset = 0): Candle[] {
  const rand = mulberry32(spec.seed + seedOffset * 7919);
  const n = barsFor(spec.timeframe);
  const candles: Candle[] = [];
  let close = spec.base;
  const now = Date.UTC(2026, 11, 13, 12, 0, 0);
  for (let i = 0; i < n; i++) {
    const wave = Math.sin((i / n) * Math.PI * 4) * spec.vol * 0.35;
    const shock = rand() < 0.03 ? (rand() - 0.5) * spec.vol * 6 : 0;
    const ret = spec.drift + wave + (rand() - 0.5) * spec.vol * 2 + shock;
    const open = close;
    close = Math.max(open * (1 + ret), open * 0.85);
    const wick = spec.vol * (0.25 + rand() * 0.6);
    const high = Math.max(open, close) * (1 + wick * rand());
    const low = Math.min(open, close) * (1 - wick * rand());
    const volume = (spec.adv / 24 / spec.base) * (0.55 + rand() * 0.9) * (1 + Math.abs(ret) * 40);
    candles.push({
      time: now - (n - 1 - i) * BAR_MS,
      open: round(open),
      high: round(high),
      low: round(low),
      close: round(close),
      volume: Math.round(volume),
    });
  }
  return candles;
}

function round(x: number): number {
  if (x >= 1000) return Math.round(x * 100) / 100;
  if (x >= 1) return Math.round(x * 10000) / 10000;
  return Math.round(x * 1e6) / 1e6;
}

/** Sample win/loss feedback — drives adaptive multipliers and the heuristic gate. */
export interface AdaptiveCell {
  symbol: string;
  category: Category;
  stat: WinLossStat;
}

const FEEDBACK: { symbol: string; category: Category; win: number; loss: number; ageDays: number }[] = [
  { symbol: "BTC/USDT", category: "TREND", win: 18, loss: 7, ageDays: 1 },
  { symbol: "BTC/USDT", category: "MOMENTUM", win: 11, loss: 9, ageDays: 2 },
  { symbol: "BTC/USDT", category: "VOLUME", win: 9, loss: 4, ageDays: 4 },
  { symbol: "BTC/USDT", category: "VOLATILITY", win: 4, loss: 9, ageDays: 3 },
  { symbol: "ETH/USDT", category: "TREND", win: 5, loss: 13, ageDays: 2 },
  { symbol: "ETH/USDT", category: "MOMENTUM", win: 7, loss: 11, ageDays: 6 },
  { symbol: "SOL/USDT", category: "VOLUME", win: 8, loss: 6, ageDays: 5 },
  { symbol: "SOL/USDT", category: "STRUCTURE", win: 3, loss: 8, ageDays: 9 },
  { symbol: "XRP/USDT", category: "TREND", win: 12, loss: 5, ageDays: 2 },
  { symbol: "XRP/USDT", category: "POSITIONING", win: 6, loss: 9, ageDays: 7 },
  { symbol: "DOGE/USDT", category: "FUNDING", win: 2, loss: 7, ageDays: 12 },
];

export function buildFeedback(now: number): { cells: AdaptiveCell[]; weights: AdaptiveWeights } {
  const cells: AdaptiveCell[] = FEEDBACK.map((f) => ({
    symbol: f.symbol,
    category: f.category,
    stat: {
      win: f.win,
      loss: f.loss,
      lastUpdatedAtMs: now - f.ageDays * 24 * 3_600_000,
    },
  }));
  const weights: AdaptiveWeights = {};
  for (const c of cells) weights[`${c.symbol}|${c.category}`] = c.stat;
  return { cells, weights };
}

function emaStackOf(candles: Candle[]): "BULL" | "BEAR" | "MIXED" {
  const closes = candles.map((c) => c.close);
  const last = (values: number[]): number | undefined => values[values.length - 1];
  const e9 = last(ema(closes, 9));
  const e21 = last(ema(closes, 21));
  const e50 = last(ema(closes, 50));
  if (e9 == null || e21 == null || e50 == null) return "MIXED";
  if (e9 > e21 && e21 > e50) return "BULL";
  if (e9 < e21 && e21 < e50) return "BEAR";
  return "MIXED";
}

export interface DemoSignalRow {
  key: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType: MarketType;
  price: number;
  changePct24h: number;
  score: number;
  probability: number;
  side: Side;
  gate: "PASS" | "WARN" | "BLOCK";
  categories: { category: string; score: number; reasons: string[] }[];
  reasons: string[];
  regime: string;
  regimeDescription: string;
  atrPct: number;
  rsi: number;
  emaStack: "BULL" | "BEAR" | "MIXED";
  basisPct: number | null;
  unavailable: string[];
  risk: RiskAssessment;
  position: PositionPlan | null;
  features: FeatureSet;
  candles: Candle[];
  history: { score: number; probability: number }[];
  createdAt: number;
  version: string;
}

function derivativesFor(spec: DemoSpec, price: number, spot: number, seedOffset: number): {
  spotPrice: Deriv<number>;
  fundingRatePct: Deriv<number>;
  fundingHistory: Deriv<{ time: number; fundingRate: number }[]>;
  oiChangePct: Deriv<number>;
  takerImbalance: Deriv<number>;
} {
  const rand = mulberry32(spec.seed + 501 + seedOffset * 31);
  const hot = spec.drift > 0;
  const rate = (hot ? 0.00022 : -0.00018) + (rand() - 0.5) * 0.00008;
  const history = Array.from({ length: 90 }, (_, i) => ({
    time: Date.UTC(2026, 11, 13, 12, 0, 0) - (90 - i) * 8 * 3_600_000,
    fundingRate: rate + (rand() - 0.5) * 0.0004,
  }));
  if (spec.exchange === "mexc" || spec.exchange === "kucoin") {
    return {
      spotPrice: available(spot),
      fundingRatePct: unavailable("derivatives feed not exposed by this venue"),
      fundingHistory: unavailable("funding history unavailable on this venue"),
      oiChangePct: unavailable("open interest unavailable on this venue"),
      takerImbalance: unavailable("taker flow unavailable on this venue"),
    };
  }
  return {
    spotPrice: available(spot),
    fundingRatePct: available(rate),
    fundingHistory: available(history),
    oiChangePct: available(hot ? 2.4 : -1.8),
    takerImbalance: available(hot ? 0.12 : -0.09),
  };
}

export interface DemoData {
  rows: DemoSignalRow[];
  feedback: AdaptiveCell[];
  now: number;
}

export function buildDemoData(seedOffset = 0): DemoData {
  const now = Date.UTC(2026, 11, 13, 12, 0, 0);
  const { cells, weights } = buildFeedback(now);
  const rows: DemoSignalRow[] = [];

  for (const spec of DEMO_SPECS) {
    const candles = generateCandles(spec, seedOffset);
    const features = computeFeatures(candles);
    if (!features) continue;
    const price = candles[candles.length - 1].close;
    const lookback = spec.timeframe === "15m" ? 96 : spec.timeframe === "1h" ? 24 : 6;
    const prev = candles[Math.max(0, candles.length - 1 - lookback)].close;
    const changePct24h = ((price - prev) / prev) * 100;

    let score = 0;
    let probability = 0;
    let side: Side;
    let gate: "PASS" | "WARN" | "BLOCK";
    let categories: { category: string; score: number; reasons: string[] }[];
    let reasons: string[];
    let regime: string;
    let regimeDescription: string;
    let atrPct: number;
    let basisPct: number | null = null;
    let unavailable: string[] = [];
    let risk: RiskAssessment;
    let version: string;

    if (spec.marketType === "SPOT") {
      const r = runSpotScan({
        symbol: spec.symbol,
        exchange: spec.exchange,
        timeframe: spec.timeframe,
        candles,
        price,
        quoteVolume24h: spec.adv,
        weights,
        features,
        now,
      });
      score = r.score;
      probability = r.probability;
      side = r.side;
      gate = r.gate;
      categories = r.categories;
      reasons = r.reasons;
      regime = r.regime.regime;
      regimeDescription = r.regime.description;
      atrPct = r.atrPct;
      risk = r.risk;
      version = r.strategyVersion;
    } else {
      const d = derivativesFor(spec, price, price * 0.998, seedOffset);
      const r = runFuturesScan({
        symbol: spec.symbol,
        exchange: spec.exchange,
        timeframe: spec.timeframe,
        candles,
        price,
        quoteVolume24h: spec.adv,
        spotPrice: d.spotPrice,
        derivatives: {
          fundingRatePct: d.fundingRatePct,
          fundingHistory: d.fundingHistory,
          oiChangePct: d.oiChangePct,
          takerImbalance: d.takerImbalance,
        },
        weights,
        leverage: 3,
        features,
        now,
      });
      score = r.score;
      probability = r.probability;
      side = r.side;
      gate = r.gate;
      categories = r.categories;
      reasons = r.reasons;
      regime = r.regime.regime;
      regimeDescription = r.regime.description;
      atrPct = r.atrPct;
      basisPct = r.basisPct;
      unavailable = r.unavailable;
      risk = r.risk;
      version = r.strategyVersion;
    }

    const position =
      (side === "LONG" || side === "SHORT") && risk.plan && risk.plan.stopLoss != null
        ? planPosition({
            marketType: spec.marketType,
            side,
            entry: price,
            stop: risk.plan.stopLoss,
            equity: 10_000,
            leverage: spec.marketType === "FUTURES" ? 3 : 1,
          })
        : null;

    // Real score history: re-run the scan on growing slices of the same series.
    const history: { score: number; probability: number }[] = [];
    for (const back of [48, 36, 24, 12, 0]) {
      const slice = candles.slice(0, candles.length - back);
      const f = computeFeatures(slice);
      if (!f) continue;
      let s = 0;
      let p = 0;
      if (spec.marketType === "SPOT") {
        const h = runSpotScan({
          symbol: spec.symbol,
          exchange: spec.exchange,
          timeframe: spec.timeframe,
          candles: slice,
          price: slice[slice.length - 1].close,
          quoteVolume24h: spec.adv,
          weights,
          features: f,
          now,
        });
        s = h.score;
        p = h.probability;
      } else {
        const d = derivativesFor(spec, slice[slice.length - 1].close, slice[slice.length - 1].close * 0.998, seedOffset);
        const h = runFuturesScan({
          symbol: spec.symbol,
          exchange: spec.exchange,
          timeframe: spec.timeframe,
          candles: slice,
          price: slice[slice.length - 1].close,
          quoteVolume24h: spec.adv,
          spotPrice: d.spotPrice,
          derivatives: {
            fundingRatePct: d.fundingRatePct,
            fundingHistory: d.fundingHistory,
            oiChangePct: d.oiChangePct,
            takerImbalance: d.takerImbalance,
          },
          weights,
          leverage: 3,
          features: f,
          now,
        });
        s = h.score;
        p = h.probability;
      }
      history.push({ score: s, probability: p });
    }

    rows.push({
      key: `${spec.symbol}|${spec.exchange}|${spec.timeframe}|${spec.marketType}`,
      symbol: spec.symbol,
      exchange: spec.exchange,
      timeframe: spec.timeframe,
      marketType: spec.marketType,
      price,
      changePct24h,
      score,
      probability,
      side,
      gate,
      categories,
      reasons,
      regime,
      regimeDescription,
      atrPct,
      rsi: features.values.rsi14,
      emaStack: emaStackOf(candles),
      basisPct,
      unavailable,
      risk,
      position,
      features,
      candles,
      history,
      createdAt: now,
      version,
    });
  }

  return { rows, feedback: cells, now };
}

// ---------------------------------------------------------------------------
// Paper portfolio derived from the demo signals
// ---------------------------------------------------------------------------

export interface DemoPaperPosition {
  id: string;
  symbol: string;
  marketType: MarketType;
  side: "LONG" | "SHORT";
  fill: number;
  mark: number;
  qty: number;
  notional: number;
  margin: number;
  leverage: number;
  sl: number;
  tp: number;
  pnlQuote: number;
  pnlPct: number;
  slippagePct: number;
  note: string | null;
}

export const DEMO_STARTING_EQUITY = 10_000;

export function buildPaperPositions(rows: DemoSignalRow[]): DemoPaperPosition[] {
  const out: DemoPaperPosition[] = [];
  for (const row of rows) {
    if (!row.position?.ok || !row.risk.plan) continue;
    const side = row.side;
    if (side !== "LONG" && side !== "SHORT") continue;
    const entry = planPaperEntry({
      side,
      price: row.price,
      stopLoss: row.risk.plan.stopLoss,
      takeProfit: row.risk.takeProfit,
      marketType: row.marketType,
      leverage: row.marketType === "FUTURES" ? 3 : 1,
      equity: DEMO_STARTING_EQUITY,
      notionalOverride: row.position.notional,
      advQuote24h: undefined,
    });
    const mark = row.price;
    const dir = row.side === "LONG" ? 1 : -1;
    const gross = (mark - entry.fill) * entry.qty * dir;
    out.push({
      id: row.key,
      symbol: row.symbol,
      marketType: row.marketType,
      side,
      fill: entry.fill,
      mark,
      qty: entry.qty,
      notional: entry.notional,
      margin: entry.marginReq,
      leverage: entry.leverage,
      sl: entry.sl,
      tp: entry.tp,
      pnlQuote: gross,
      pnlPct: entry.notional > 0 ? (gross / entry.notional) * 100 : 0,
      slippagePct: entry.slippagePct,
      note: entry.slippageNote,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// System ledger (sample rows in the shape of the observability ledger)
// ---------------------------------------------------------------------------

export interface DemoEvent {
  kind: string;
  outcome: "OK" | "ERROR";
  latencyMs: number;
  cost: number;
  agoSec: number;
  detail: string;
}

export const DEMO_EVENTS: DemoEvent[] = [
  { kind: "scan_all", outcome: "OK", latencyMs: 1_840, cost: 9, agoSec: 42, detail: "9 pairs · 2 exchanges cached" },
  { kind: "scan_one", outcome: "OK", latencyMs: 268, cost: 1, agoSec: 64, detail: "BTC/USDT binance 1h SPOT" },
  { kind: "scan_one", outcome: "OK", latencyMs: 312, cost: 1, agoSec: 95, detail: "XRP/USDT okx 1h FUTURES" },
  { kind: "ai_analysis", outcome: "OK", latencyMs: 2_120, cost: 3, agoSec: 132, detail: "narrative brief · rule-based fallback" },
  { kind: "train_model", outcome: "OK", latencyMs: 8_940, cost: 12, agoSec: 310, detail: "logistic meta-label · 3 folds" },
  { kind: "paper_open", outcome: "OK", latencyMs: 140, cost: 1, agoSec: 420, detail: "ETH/USDT SHORT · risk-sized" },
  { kind: "paper_settle", outcome: "OK", latencyMs: 220, cost: 1, agoSec: 610, detail: "no exits triggered" },
  { kind: "scan_one", outcome: "ERROR", latencyMs: 1_920, cost: 1, agoSec: 780, detail: "DOGE/USDT mexc 15m FUTURES · venue timeout" },
  { kind: "paper_close", outcome: "OK", latencyMs: 168, cost: 1, agoSec: 1_140, detail: "SOL/USDT LONG · +1.7R" },
  { kind: "scan_one", outcome: "OK", latencyMs: 244, cost: 1, agoSec: 1_500, detail: "BNB/USDT binance 1h SPOT" },
];

/** Aggregated per-kind rows for the SYSTEM tab. */
export function aggregateEvents(events: DemoEvent[]): {
  kind: string;
  runs: number;
  errors: number;
  avgMs: number;
  p95Ms: number;
  cost: number;
  last: string;
}[] {
  const groups = new Map<string, DemoEvent[]>();
  for (const e of events) {
    const list = groups.get(e.kind);
    if (list) list.push(e);
    else groups.set(e.kind, [e]);
  }
  return [...groups.entries()].map(([kind, list]) => {
    const lat = list.map((e) => e.latencyMs).sort((a, b) => a - b);
    const p95 = lat[Math.min(lat.length - 1, Math.ceil(lat.length * 0.95) - 1)] ?? 0;
    return {
      kind,
      runs: list.length,
      errors: list.filter((e) => e.outcome === "ERROR").length,
      avgMs: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length),
      p95Ms: p95,
      cost: list.reduce((a, e) => a + e.cost, 0),
      last: list[0].outcome,
    };
  });
}

/** Adaptive row view for the ADAPTIVE tab. */
export interface DemoAdaptiveRow {
  key: string;
  symbol: string;
  category: Category;
  wins: number;
  losses: number;
  rate: number;
  multiplier: number;
  z: number;
  significant: boolean;
  stale: boolean;
}

export function buildAdaptiveRows(cells: AdaptiveCell[], now: number): DemoAdaptiveRow[] {
  return cells
    .map((c) => {
      const info = adaptiveMultiplierInfo({ [`${c.symbol}|${c.category}`]: c.stat }, c.symbol, c.category, now);
      return {
        key: `${c.symbol}|${c.category}`,
        symbol: c.symbol,
        category: c.category,
        wins: c.stat.win,
        losses: c.stat.loss,
        rate: shrunkWinRate(c.stat, now),
        multiplier: info.multiplier,
        z: info.z,
        significant: info.significant,
        stale: now - (c.stat.lastUpdatedAtMs ?? now) > 14 * 24 * 3_600_000,
      };
    })
    .sort((a, b) => Math.abs(b.multiplier - 1) - Math.abs(a.multiplier - 1));
}
