// Baseline strategies — Phase 5 (spec §41).
//
// Every baseline emits the SAME StrategySignal shape and is run through the
// SAME backtester as the main engine, so comparisons are apples-to-apples
// (same fills, fees, slippage, barriers). A sophisticated strategy that
// cannot beat these after costs, out of sample, is not better — and we
// report that honestly.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { ema, rsi, type Candle } from "./indicators";
import type { StrategySignal } from "./labeling";

/** Buy & hold: one LONG at bar 0 (fills at bar 1 open). Pair with wide barriers. */
export function buyAndHoldSignals(candles: Candle[]): StrategySignal[] {
  return candles.length >= 2 ? [{ index: 0, side: "LONG" }] : [];
}

/**
 * Classic EMA crossover. LONG when fast crosses above slow, SHORT on the
 * reverse cross. `ema()` returns values seeded at candle index period-1, so
 * both series are aligned explicitly by index.
 */
export function emaCrossSignals(
  candles: Candle[],
  fast = 12,
  slow = 26,
): StrategySignal[] {
  const closes = candles.map((c) => c.close);
  if (closes.length < slow + 1) return [];
  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  const at = (series: number[], period: number, i: number) => series[i - (period - 1)];
  const out: StrategySignal[] = [];
  for (let i = slow; i < closes.length; i++) {
    const f0 = at(ef, fast, i);
    const s0 = at(es, slow, i);
    const f1 = at(ef, fast, i - 1);
    const s1 = at(es, slow, i - 1);
    if (f0 === undefined || s0 === undefined || f1 === undefined || s1 === undefined) continue;
    if (f1 <= s1 && f0 > s0) out.push({ index: i, side: "LONG" });
    else if (f1 >= s1 && f0 < s0) out.push({ index: i, side: "SHORT" });
  }
  return out;
}

/**
 * RSI cross baseline: LONG when RSI crosses up through `oversold`, SHORT when
 * it crosses down through `overbought`. Reuses the engine's exact Wilder RSI
 * per bar (O(n²) via slicing — fine for baseline datasets of hundreds of bars,
 * and guarantees identical math to the live engine).
 */
export function rsiSignals(
  candles: Candle[],
  period = 14,
  oversold = 30,
  overbought = 70,
): StrategySignal[] {
  const closes = candles.map((c) => c.close);
  if (closes.length < period + 2) return [];
  const out: StrategySignal[] = [];
  let prev = rsi(closes.slice(0, period + 1), period);
  for (let i = period + 1; i < closes.length; i++) {
    const cur = rsi(closes.slice(0, i + 1), period);
    if (prev < oversold && cur >= oversold) out.push({ index: i, side: "LONG" });
    else if (prev > overbought && cur <= overbought) out.push({ index: i, side: "SHORT" });
    prev = cur;
  }
  return out;
}

/**
 * Deterministic seeded random baseline (mulberry32) — the sanity floor any
 * real strategy must clear. Same seed ⇒ identical signals, always.
 */
export function randomSignals(
  candles: Candle[],
  seed: number,
  entryProb = 0.05,
): StrategySignal[] {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: StrategySignal[] = [];
  for (let i = 0; i < candles.length - 1; i++) {
    if (rng() < entryProb) out.push({ index: i, side: rng() < 0.5 ? "LONG" : "SHORT" });
  }
  return out;
}
