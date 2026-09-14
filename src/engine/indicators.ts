// Pure indicator math — NO Convex, DOM, or environment imports.
// Consumed by the signal engine, backtester, and future ML pipeline.
// Every function is deterministic and side-effect free so it is unit-testable
// and safe for leakage-audited, point-in-time use in labeling/backtesting.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ---------- Overlap / trend ----------

/** Standard EMA seeded with the SMA of the first `period` values. */
export function ema(values: number[], period: number): number[] {
  if (period <= 0 || values.length < period) return [];
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  const out = [prev];
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/** Simple moving average of the last `period` values, or null if unavailable. */
export function sma(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

// ---------- Momentum ----------

/**
 * Wilder RSI over the full series.
 * Flat series (no gains AND no losses) is neutral (50), not max-bullish.
 * All-up → 100, all-down → 0. Requires closes.length >= period + 1, else 50.
 */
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
  if (avgL === 0) return avgG === 0 ? 50 : 100;
  const rs = avgG / avgL;
  return 100 - 100 / (1 + rs);
}

export interface MacdResult {
  macd: number;
  signal: number;
  histogram: number;
}

/** MACD(12,26,9) at the last bar. Returns nulls/zeros when data is insufficient. */
export function macd(closes: number[], fast = 12, slow = 26, signalPeriod = 9): MacdResult {
  if (closes.length < slow + signalPeriod) return { macd: 0, signal: 0, histogram: 0 };
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  if (!f.length || !s.length) return { macd: 0, signal: 0, histogram: 0 };
  // Align the tails (EMA arrays start at their respective seeds).
  const n = Math.min(f.length, s.length);
  const fTail = f.slice(f.length - n);
  const sTail = s.slice(s.length - n);
  const macdLine = fTail.map((v, i) => v - sTail[i]);
  const sig = ema(macdLine, signalPeriod);
  const lastMacd = macdLine[macdLine.length - 1];
  if (!sig.length) return { macd: lastMacd, signal: 0, histogram: lastMacd };
  const lastSignal = sig[sig.length - 1];
  return { macd: lastMacd, signal: lastSignal, histogram: lastMacd - lastSignal };
}

/** Rate of change over `period` bars, in percent. */
export function roc(values: number[], period = 10): number {
  if (values.length < period + 1) return 0;
  const prev = values[values.length - 1 - period];
  if (prev === 0) return 0;
  return ((values[values.length - 1] - prev) / Math.abs(prev)) * 100;
}

// ---------- Volatility ----------

/** Wilder ATR over the full series. Returns 0 when data is insufficient. */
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
  let a = 0;
  for (let i = 0; i < period; i++) a += trs[i];
  a /= period;
  for (let i = period; i < trs.length; i++) {
    a = (a * (period - 1) + trs[i]) / period;
  }
  return a;
}

/** Standard deviation of `values` (population). */
export function stdev(values: number[]): number {
  const n = values.length;
  if (n === 0) return 0;
  const mean = values.reduce((x, y) => x + y, 0) / n;
  const sq = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0);
  return Math.sqrt(sq / n);
}

/** Annualized realized volatility (sqrt-of-time scaled stdev of log returns). */
export function realizedVolPct(closes: number[], period = 30): number {
  if (closes.length < period + 1 || period < 2) return 0;
  const rets: number[] = [];
  for (let i = closes.length - period; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  return stdev(rets) * Math.sqrt(period) * 100;
}

// ---------- Volume / flow ----------

/**
 * On-Balance Volume over the full series.
 * Flat bars (no close change) carry the previous OBV forward.
 */
export function obv(closes: number[], volumes: number[]): number[] {
  const n = Math.min(closes.length, volumes.length);
  const out: number[] = [0];
  for (let i = 1; i < n; i++) {
    const prev = out[out.length - 1];
    if (closes[i] > closes[i - 1]) out.push(prev + volumes[i]);
    else if (closes[i] < closes[i - 1]) out.push(prev - volumes[i]);
    else out.push(prev);
  }
  return out;
}

/**
 * Rolling volume ratio: last bar's volume vs the mean of the prior
 * `lookback` bars (excluding the last bar itself — point-in-time safe).
 */
export function volumeRatio(volumes: number[], lookback = 30): number {
  const n = volumes.length;
  if (n < 2) return 1;
  const window = volumes.slice(Math.max(0, n - 1 - lookback), n - 1);
  if (!window.length) return 1;
  const avg = window.reduce((x, y) => x + y, 0) / window.length;
  return avg > 0 ? volumes[n - 1] / avg : 1;
}

/**
 * Rolling VWAP over the last `lookback` bars (session-less approximation).
 * Returns null when no bars or zero volume.
 */
export function vwap(candles: Candle[], lookback = 30): number | null {
  const window = candles.slice(-lookback);
  let pv = 0;
  let vol = 0;
  for (const c of window) {
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    vol += c.volume;
  }
  if (vol <= 0) return null;
  return pv / vol;
}

/**
 * Master Phase 17: rolling (anchored-to-session-start) VWAP series — the
 * cumulative VWAP from the first bar of `candles`, one value per bar, with
 * leading nulls until the first bar with positive volume. Standard session
 * semantics: once volume starts, VWAP is always defined (a zero-volume bar
 * holds the previous value rather than producing a hole).
 */
export function vwapSeries(candles: Candle[]): (number | null)[] {
  const out: (number | null)[] = [];
  let pv = 0;
  let vol = 0;
  let last: number | null = null;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    if (c.volume > 0) {
      pv += typical * c.volume;
      vol += c.volume;
      last = pv / vol;
    }
    out.push(last);
  }
  return out;
}

// ---------- Market structure ----------

export interface SwingPoint {
  index: number;
  price: number;
  kind: "high" | "low";
}

/**
 * Swing highs/lows with a symmetric `left`/`right` bar window.
 * Only points whose right window is fully closed are returned (the last
 * `right` bars can never confirm a swing) — this keeps the function safe
 * for point-in-time / no-look-ahead use.
 */
export function swingPoints(candles: Candle[], left = 3, right = 3): SwingPoint[] {
  const n = candles.length;
  const out: SwingPoint[] = [];
  for (let i = left; i < n - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) out.push({ index: i, price: candles[i].high, kind: "high" });
    else if (isLow) out.push({ index: i, price: candles[i].low, kind: "low" });
  }
  return out;
}

/**
 * Market-structure classification from confirmed swings:
 * HH+HL → uptrend, LH+LL → downtrend, mixed → range, unknown if too few points.
 */
export function marketStructure(
  candles: Candle[],
  left = 3,
  right = 3,
): "UP" | "DOWN" | "RANGE" | "UNKNOWN" {
  const swings = swingPoints(candles, left, right);
  if (swings.length < 4) return "UNKNOWN";
  const highs = swings.filter((s) => s.kind === "high").slice(-2);
  const lows = swings.filter((s) => s.kind === "low").slice(-2);
  if (highs.length < 2 || lows.length < 2) return "UNKNOWN";
  const hh = highs[1].price > highs[0].price;
  const hl = lows[1].price > lows[0].price;
  const lh = highs[1].price < highs[0].price;
  const ll = lows[1].price < lows[0].price;
  if (hh && hl) return "UP";
  if (lh && ll) return "DOWN";
  return "RANGE";
}

/** Highest high / lowest low over the last `lookback` bars (inclusive of the last). */
export function donchian(candles: Candle[], lookback = 20): { high: number; low: number } | null {
  if (candles.length === 0) return null;
  const window = candles.slice(-lookback);
  let hi = -Infinity;
  let lo = Infinity;
  for (const c of window) {
    if (c.high > hi) hi = c.high;
    if (c.low < lo) lo = c.low;
  }
  return { high: hi, low: lo };
}

// ---------- Phase 3 additions (feature-library primitives) ----------

export interface AdxResult {
  adx: number;
  diPlus: number;
  diMinus: number;
}

/**
 * Wilder ADX with DI+/DI- at the last bar.
 * Returns zeros when fewer than 2*period+1 candles are available (ADX needs
 * `period` DX values, each of which needs a full smoothing window).
 * Flat/indecision market → DI+ ≈ DI- → ADX low. Directionless by design:
 * ADX measures trend STRENGTH, never direction (see DI spread for that).
 */
export function adx(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): AdxResult {
  const n = Math.min(highs.length, lows.length, closes.length);
  if (n < 2 * period + 1) return { adx: 0, diPlus: 0, diMinus: 0 };

  const trs: number[] = [];
  const plusDMs: number[] = [];
  const minusDMs: number[] = [];
  for (let i = 1; i < n; i++) {
    const up = highs[i] - highs[i - 1];
    const down = lows[i - 1] - lows[i];
    plusDMs.push(up > down && up > 0 ? up : 0);
    minusDMs.push(down > up && down > 0 ? down : 0);
    trs.push(
      Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - closes[i - 1]),
        Math.abs(lows[i] - closes[i - 1]),
      ),
    );
  }

  const wilder = (arr: number[]): number[] => {
    const out: number[] = [];
    let s = 0;
    for (let i = 0; i < period; i++) s += arr[i];
    out.push(s);
    for (let i = period; i < arr.length; i++) {
      s = s - s / period + arr[i];
      out.push(s);
    }
    return out;
  };

  const smTR = wilder(trs);
  const smPlus = wilder(plusDMs);
  const smMinus = wilder(minusDMs);

  const dxs: number[] = [];
  for (let i = 0; i < smTR.length; i++) {
    const tr = smTR[i];
    const dp = tr > 0 ? (100 * smPlus[i]) / tr : 0;
    const dm = tr > 0 ? (100 * smMinus[i]) / tr : 0;
    const sum = dp + dm;
    dxs.push(sum > 0 ? (100 * Math.abs(dp - dm)) / sum : 0);
  }

  // Wilder-smooth the DX series over `period` (ADX).
  if (dxs.length < period) return { adx: 0, diPlus: 0, diMinus: 0 };
  let a = 0;
  for (let i = 0; i < period; i++) a += dxs[i];
  a /= period;
  for (let i = period; i < dxs.length; i++) {
    a = (a * (period - 1) + dxs[i]) / period;
  }

  const trLast = smTR[smTR.length - 1];
  const diPlus = trLast > 0 ? (100 * smPlus[smPlus.length - 1]) / trLast : 0;
  const diMinus = trLast > 0 ? (100 * smMinus[smMinus.length - 1]) / trLast : 0;
  return { adx: a, diPlus, diMinus };
}

/**
 * Stochastic %K(14) at the last bar: position of close within the 14-bar
 * high/low range, 0..100. Flat range → 50 (neutral, not max-bullish).
 */
export function stochK(candles: Candle[], period = 14): number {
  if (candles.length < period) return 50;
  const window = candles.slice(-period);
  let hh = -Infinity;
  let ll = Infinity;
  for (const c of window) {
    if (c.high > hh) hh = c.high;
    if (c.low < ll) ll = c.low;
  }
  if (hh <= ll) return 50;
  const close = window[window.length - 1].close;
  return ((close - ll) / (hh - ll)) * 100;
}

/**
 * Money Flow Index(14) at the last bar: volume-weighted RSI analogue, 0..100.
 * Zero net money flow (flat typical prices) → 50.
 */
export function mfi(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 50;
  let pos = 0;
  let neg = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const tpPrev = (candles[i - 1].high + candles[i - 1].low + candles[i - 1].close) / 3;
    const tp = (candles[i].high + candles[i].low + candles[i].close) / 3;
    const flow = tp * candles[i].volume;
    if (tp > tpPrev) pos += flow;
    else if (tp < tpPrev) neg += flow;
  }
  if (pos + neg === 0) return 50;
  return (100 * pos) / (pos + neg);
}

export interface BollingerBands {
  mid: number;
  upper: number;
  lower: number;
  widthPct: number; // (upper - lower) / mid * 100
}

/** Bollinger Bands (SMA + population stdev) at the last bar, or null when insufficient. */
export function bollinger(closes: number[], period = 20, mult = 2): BollingerBands | null {
  if (closes.length < period) return null;
  const window = closes.slice(-period);
  const mid = window.reduce((a, b) => a + b, 0) / period;
  const sd = stdev(window);
  const upper = mid + mult * sd;
  const lower = mid - mult * sd;
  return { mid, upper, lower, widthPct: mid !== 0 ? ((upper - lower) / mid) * 100 : 0 };
}
