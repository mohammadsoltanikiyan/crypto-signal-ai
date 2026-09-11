// Feature engine (spec §9, §10, §12) — one normalized, metadata-documented
// feature vector per scan. Every feature states its category, normalization,
// expected direction, and leakage risk. Indicators are computed ONCE here and
// consumed by the engines, so live scoring and future ML training share the
// exact same feature definition (spec §47).
//
// Normalization rules (spec §12): raw indicator values are never mixed.
// Price-dependent quantities are expressed as percentages of price; bounded
// oscillators keep their natural range; volumes are ratios to a trailing mean;
// OBV flow is scaled by traded volume so the value is comparable across assets.
//
// Pure module — deterministic, unit-testable, point-in-time safe: every
// feature uses only data at or before the last candle of the input series.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import {
  adx,
  atr,
  bollinger,
  donchian,
  ema,
  macd,
  marketStructure,
  mfi,
  obv,
  realizedVolPct,
  roc,
  rsi,
  stochK,
  volumeRatio,
  vwap,
} from "./indicators";

/** Bump when the feature definitions change; recorded on every signal (spec §44). */
export const FEATURE_VERSION = "features-3.0.0";

/** Min candles needed by the greediest feature (BB(20)/OBV slope windows + buffer). */
export const FEATURE_LOOKBACK_NEEDED = 51;

export type FeatureCategory =
  | "TREND"
  | "MOMENTUM"
  | "VOLATILITY"
  | "VOLUME"
  | "STRUCTURE"
  | "LIQUIDITY";

export interface FeatureMetadata {
  name: string;
  category: FeatureCategory;
  /** Human-readable mathematical definition. */
  definition: string;
  lookback: number;
  /** What information this feature is expected to add (spec §9). */
  purpose: string;
  /** Sign convention: what a higher value means. */
  expectedDirection: "bullish" | "bearish" | "magnitude" | "neutral";
  /** How the raw value is normalized before mixing (spec §12). */
  normalization: string;
  /** "none" when the feature cannot peek ahead by construction. */
  leakageRisk: string;
  marketTypes: ("SPOT" | "FUTURES")[];
}

export const FEATURE_REGISTRY: FeatureMetadata[] = [
  {
    name: "emaStackSpreadPct",
    category: "TREND",
    definition: "(EMA9 − EMA50) / price × 100 at the last bar",
    lookback: 50,
    purpose: "Fast-vs-slow trend alignment in price-relative units",
    expectedDirection: "bullish",
    normalization: "percentage of price",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "emaSlopePct",
    category: "TREND",
    definition: "(EMA21[t] − EMA21[t−5]) / EMA21[t−5] × 100",
    lookback: 26,
    purpose: "Trend velocity over the last 5 bars",
    expectedDirection: "bullish",
    normalization: "percentage of the EMA level",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "adx14",
    category: "TREND",
    definition: "Wilder ADX(14) at the last bar",
    lookback: 29,
    purpose: "Trend strength (regime filter input); directionless by design",
    expectedDirection: "magnitude",
    normalization: "bounded 0..100 by construction",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "diSpread",
    category: "TREND",
    definition: "DI+ − DI− at the last bar",
    lookback: 29,
    purpose: "Directional pressure complement to ADX strength",
    expectedDirection: "bullish",
    normalization: "bounded −100..+100 by construction",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "rsi14",
    category: "MOMENTUM",
    definition: "Wilder RSI(14) at the last bar",
    lookback: 15,
    purpose: "Price momentum on a bounded scale",
    expectedDirection: "bullish",
    normalization: "bounded 0..100 by construction; scorers center at 50",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "macdHistPct",
    category: "MOMENTUM",
    definition: "MACD(12,26,9) histogram / price × 100",
    lookback: 35,
    purpose: "Momentum acceleration in price-relative units",
    expectedDirection: "bullish",
    normalization: "percentage of price",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "roc10Pct",
    category: "MOMENTUM",
    definition: "10-bar rate of change × 100",
    lookback: 11,
    purpose: "Raw medium-speed momentum, robust to oscillator flattening",
    expectedDirection: "bullish",
    normalization: "percentage (price-relative by construction)",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "stochK14",
    category: "MOMENTUM",
    definition: "Stochastic %K(14) at the last bar",
    lookback: 14,
    purpose: "Close position within the short-term range",
    expectedDirection: "bullish",
    normalization: "bounded 0..100 by construction",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "atrPct",
    category: "VOLATILITY",
    definition: "ATR(14) / price × 100",
    lookback: 15,
    purpose: "Absolute volatility as a fraction of price — position-sizing input",
    expectedDirection: "magnitude",
    normalization: "percentage of price",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "bbWidthPct",
    category: "VOLATILITY",
    definition: "(BB upper − lower) / mid × 100, BB(20, 2σ)",
    lookback: 20,
    purpose: "Range compression/expansion (squeeze detection)",
    expectedDirection: "magnitude",
    normalization: "percentage of the band mid",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "bbPosZ",
    category: "VOLATILITY",
    definition: "(close − BB mid) / (2σ) — z-score within the bands",
    lookback: 20,
    purpose: "Where price sits inside its recent volatility envelope",
    expectedDirection: "bullish",
    normalization: "z-score (σ units)",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "realizedVolPct",
    category: "VOLATILITY",
    definition: "stdev of 30 log returns × √30 × 100",
    lookback: 31,
    purpose: "Realized volatility independent of the ATR smoothing",
    expectedDirection: "magnitude",
    normalization: "percentage (per-period, sqrt-time scaled)",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "volumeRatio30",
    category: "VOLUME",
    definition: "last bar volume / mean of the prior 30 bars (last bar excluded)",
    lookback: 31,
    purpose: "Participation surge vs the recent norm",
    expectedDirection: "magnitude",
    normalization: "ratio to trailing mean (≈1 = normal)",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "mfi14",
    category: "VOLUME",
    definition: "Money Flow Index(14) at the last bar",
    lookback: 15,
    purpose: "Volume-weighted momentum — adds flow information to RSI",
    expectedDirection: "bullish",
    normalization: "bounded 0..100 by construction",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "obvFlow10",
    category: "VOLUME",
    definition: "(OBV[t] − OBV[t−10]) / Σ volume[t−9..t] — net directional flow",
    lookback: 11,
    purpose: "Accumulation/distribution scaled by traded volume (comparable across assets)",
    expectedDirection: "bullish",
    normalization: "fraction of traded volume, bounded −1..+1",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "vwapDistPct",
    category: "LIQUIDITY",
    definition: "(price − rolling VWAP30) / VWAP30 × 100",
    lookback: 30,
    purpose: "Distance from the volume-weighted consensus price",
    expectedDirection: "bullish",
    normalization: "percentage of VWAP",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "structureBias",
    category: "STRUCTURE",
    definition: "HH+HL → +1, LH+LL → −1, range/unknown → 0 (last 2 confirmed swings each side)",
    lookback: 51,
    purpose: "Market-structure regime from confirmed swing points",
    expectedDirection: "bullish",
    normalization: "categorical, bounded −1..+1",
    leakageRisk: "none (swingPoints only reports swings with fully closed right windows)",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "rangePosPct",
    category: "STRUCTURE",
    definition: "((close − Donchian20 low) / range − 0.5) × 200",
    lookback: 20,
    purpose: "Position within the 20-bar range; ±100 = at the edge",
    expectedDirection: "bullish",
    normalization: "bounded −100..+100 by construction",
    leakageRisk: "none",
    marketTypes: ["SPOT", "FUTURES"],
  },
  {
    name: "breakoutFlag",
    category: "STRUCTURE",
    definition: "+1 if close > prior 20-bar high, −1 if < prior low, else 0 (prior window excludes the last bar)",
    lookback: 21,
    purpose: "Range-breakout detection against point-in-time structure",
    expectedDirection: "bullish",
    normalization: "categorical {−1, 0, +1}",
    leakageRisk: "none (prior window excludes the current bar)",
    marketTypes: ["SPOT", "FUTURES"],
  },
] as const;

export type FeatureName = (typeof FEATURE_REGISTRY)[number]["name"];

export const FEATURE_NAMES: FeatureName[] = FEATURE_REGISTRY.map((f) => f.name);

export interface FeatureSet {
  timestamp: number; // open time of the last candle used (ms or s, as provided)
  featureVersion: string;
  candleCount: number;
  values: Record<FeatureName, number>;
}

function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

/**
 * Compute the full normalized feature vector from an ordered candle series
 * (oldest → newest). Returns null when the series is too short for the
 * feature definitions (callers surface that as a data-quality failure, never
 * as zeros).
 */
export function computeFeatures(candles: Candle[]): FeatureSet | null {
  if (candles.length < FEATURE_LOOKBACK_NEEDED) return null;

  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const n = candles.length;
  const price = closes[n - 1];

  // ---- TREND ----
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = ema(closes, 50);
  const e9l = e9[e9.length - 1];
  const e21l = e21[e21.length - 1];
  const e50l = e50[e50.length - 1];
  const emaStackSpreadPct =
    e9l !== undefined && e50l !== undefined && price > 0
      ? finiteOr(((e9l - e50l) / price) * 100, 0)
      : 0;
  const e21Prev = e21[e21.length - 6]; // 5 bars back
  const emaSlopePct =
    e21l !== undefined && e21Prev !== undefined && e21Prev !== 0
      ? finiteOr(((e21l - e21Prev) / Math.abs(e21Prev)) * 100, 0)
      : 0;
  const { adx: adx14, diPlus, diMinus } = adx(highs, lows, closes, 14);

  // ---- MOMENTUM ----
  const rsi14 = rsi(closes, 14);
  const m = macd(closes);
  const macdHistPct = price > 0 ? finiteOr((m.histogram / price) * 100, 0) : 0;
  const roc10Pct = roc(closes, 10);
  const stochK14 = stochK(candles, 14);

  // ---- VOLATILITY ----
  const atrAbs = atr(highs, lows, closes, 14);
  const atrPct = price > 0 ? (atrAbs / price) * 100 : 0;
  const bb = bollinger(closes, 20, 2);
  const bbWidthPct = bb?.widthPct ?? 0;
  const bbPosZ =
    bb && bb.upper !== bb.mid ? finiteOr((price - bb.mid) / (bb.upper - bb.mid), 0) : 0;
  const rv = realizedVolPct(closes, 30);

  // ---- VOLUME / FLOW ----
  const volumes = candles.map((c) => c.volume);
  const vr = volumeRatio(volumes, 30);
  const mfi14 = mfi(candles, 14);
  const obvSeries = obv(closes, volumes);
  const obvLast = obvSeries[obvSeries.length - 1] ?? 0;
  const obvPrev = obvSeries[obvSeries.length - 11] ?? 0; // 10 bars back
  const flowWindow = volumes.slice(-10);
  const flowVol = flowWindow.reduce((a, b) => a + b, 0);
  const obvFlow10 = flowVol > 0 ? finiteOr((obvLast - obvPrev) / flowVol, 0) : 0;

  // ---- LIQUIDITY / STRUCTURE ----
  const vw = vwap(candles, 30);
  const vwapDistPct = vw && vw > 0 ? finiteOr(((price - vw) / vw) * 100, 0) : 0;
  const structure = marketStructure(candles, 3, 3);
  const structureBias = structure === "UP" ? 1 : structure === "DOWN" ? -1 : 0;
  const dc = donchian(candles.slice(0, -1), 20); // prior window excludes the current bar
  const rangePosPct =
    dc && dc.high > dc.low
      ? finiteOr(((price - dc.low) / (dc.high - dc.low) - 0.5) * 200, 0)
      : 0;
  const breakoutFlag = dc ? (price > dc.high ? 1 : price < dc.low ? -1 : 0) : 0;

  const values: Record<FeatureName, number> = {
    emaStackSpreadPct,
    emaSlopePct,
    adx14,
    diSpread: finiteOr(diPlus - diMinus, 0),
    rsi14,
    macdHistPct,
    roc10Pct,
    stochK14,
    atrPct,
    bbWidthPct,
    bbPosZ,
    realizedVolPct: rv,
    volumeRatio30: finiteOr(vr, 1),
    mfi14,
    obvFlow10,
    vwapDistPct,
    structureBias,
    rangePosPct,
    breakoutFlag,
  };

  // Guard: no NaN/Infinity may ever leave the feature engine.
  for (const k of Object.keys(values) as FeatureName[]) {
    if (!Number.isFinite(values[k])) values[k] = 0;
  }

  return {
    timestamp: candles[n - 1].time,
    featureVersion: FEATURE_VERSION,
    candleCount: n,
    values,
  };
}

// =========================
// REDUNDANCY ANALYSIS (spec §10)
// =========================

/** Pearson correlation of two equally-lengthed value series. */
export function correlation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    sa += a[i];
    sb += b[i];
  }
  const ma = sa / n;
  const mb = sb / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  if (va === 0 || vb === 0) return 0;
  return cov / Math.sqrt(va * vb);
}

export interface RedundantPair {
  a: FeatureName;
  b: FeatureName;
  r: number;
}

/**
 * Flag feature pairs whose absolute Pearson correlation over the given
 * feature-vector samples exceeds `threshold`. Used to audit the feature set
 * on collected samples (spec §10: do not let five indicators measuring the
 * same phenomenon dominate the score).
 */
export function redundancyReport(
  samples: Record<FeatureName, number>[],
  threshold = 0.95,
): RedundantPair[] {
  const out: RedundantPair[] = [];
  for (let i = 0; i < FEATURE_NAMES.length; i++) {
    for (let j = i + 1; j < FEATURE_NAMES.length; j++) {
      const a = FEATURE_NAMES[i];
      const b = FEATURE_NAMES[j];
      const r = correlation(
        samples.map((s) => s[a]),
        samples.map((s) => s[b]),
      );
      if (Math.abs(r) > threshold) out.push({ a, b, r: Math.round(r * 1000) / 1000 });
    }
  }
  return out;
}
