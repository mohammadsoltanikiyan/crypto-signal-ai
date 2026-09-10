// Adaptive weighting — pure helpers shared by both market engines.
// Rules (spec §22):
//  - minimum sample size before adaptation kicks in (tiny samples use the prior)
//  - bounded weight multipliers (no runaway weights)
//  - outcomes only ever update after they are known (callers must only record
//    finished trades — enforced in the Convex layer)
//
// Pure module: no Convex, DOM, or environment imports. Unit-testable.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { categoriesFor, type Category, type MarketType } from "./weightConfig";

/** Keyed `${symbol}|${category}` — same layout as the v1 adaptive_weights.json. */
export type WeightKey = string;
export type WinLossStat = { win: number; loss: number };
export type AdaptiveWeights = Record<WeightKey, WinLossStat>;

export const MIN_SAMPLE = 5;
export const MULTIPLIER_FLOOR = 0.5;
export const MULTIPLIER_CEIL = 1.5;

/**
 * Bounded adaptive multiplier for a category: 0.5x–1.5x based on historical
 * win rate, 1x until MIN_SAMPLE outcomes exist.
 */
export function adaptiveMultiplier(
  weights: AdaptiveWeights,
  symbol: string,
  category: Category,
): number {
  const s = weights[`${symbol}|${category}`];
  const n = s ? s.win + s.loss : 0;
  if (n < MIN_SAMPLE) return 1;
  const rate = s.win / n;
  return Math.max(MULTIPLIER_FLOOR, Math.min(MULTIPLIER_CEIL, 0.5 + rate));
}

/**
 * Win-probability blend for the gate: 50% score-based prior + 50% feedback
 * prior across the market type's categories. Feedback categories with more
 * samples carry more influence (capped). This is a HEURISTIC blend, not an
 * ML probability — Phase 6 replaces it with a trained, calibrated model.
 */
export function winProbability(
  weights: AdaptiveWeights,
  marketType: MarketType,
  symbol: string,
  scoreMagnitude: number, // 0..100
): number {
  const cats = categoriesFor(marketType);
  let wSum = 0;
  let wTotal = 0;
  for (const cat of cats) {
    const s = weights[`${symbol}|${cat}`];
    const n = s ? s.win + s.loss : 0;
    const prior = n >= MIN_SAMPLE ? s.win / n : 0.5;
    const w = 1 + Math.min(n, 50) / 10;
    wSum += prior * w;
    wTotal += w;
  }
  const adaptive = (wSum / wTotal) * 100;
  const base = Math.max(0, Math.min(100, scoreMagnitude));
  return Math.max(0, Math.min(100, 0.5 * base + 0.5 * adaptive));
}
