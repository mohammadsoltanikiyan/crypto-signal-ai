// Adaptive weighting — pure helpers shared by both market engines.
//
// Phase 8 (bounded adaptive-weight upgrade, spec §22 + debt T5) — v2 rules:
//  1. TIME DECAY — every weight row decays exponentially by its age since the
//     last recorded outcome (HALF_LIFE_MS). Old feedback loses influence
//     instead of counting like yesterday's. Rows without a timestamp (legacy
//     pre-Phase-8 data) are grandfathered as fresh — the conservative,
//     non-destructive choice; documented in the Convex load path.
//  2. CONTINUOUS SHRINKAGE — win rate is shrunk toward the 0.5 prior with
//     PRIOR_STRENGTH pseudo-observations. This replaces the old hard
//     MIN_SAMPLE cliff (0 samples → 1.0x, 5 samples → full multiplier): now
//     the multiplier moves continuously from exactly 1.0 at n = 0 and needs
//     real evidence to reach the bounds.
//  3. BOUNDED — the multiplier stays inside [MULTIPLIER_FLOOR, MULTIPLIER_CEIL]
//     by construction and clamp; no runaway weights.
//  4. Outcomes only ever update after they are known (callers must only record
//     finished trades — enforced in the Convex layer).
//
// The decay is applied per ROW (last-update age), which approximates
// per-sample decay: a row that keeps receiving feedback stays fresh, and a
// row the user stopped grading fades. Per-sample decay is future work for
// when feedback volume justifies storing an outcome history.
//
// Pure module: no Convex, DOM, or environment imports. Unit-testable.
// Versioned: ADAPTIVE_WEIGHTS_VERSION changes whenever this math changes.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { categoriesFor, type Category, type MarketType } from "./weightConfig";

/** Keyed `${symbol}|${category}` — same layout as the v1 adaptive_weights.json. */
export type WeightKey = string;

/**
 * One adaptive-weight cell. `lastUpdatedAtMs` (Phase 8) is the timestamp of
 * the most recent outcome folded into the row; absent on legacy rows, which
 * are treated as fresh (no decay) rather than fabricated with an old date.
 */
export interface WinLossStat {
  win: number;
  loss: number;
  lastUpdatedAtMs?: number;
}
export type AdaptiveWeights = Record<WeightKey, WinLossStat>;

export const ADAPTIVE_WEIGHTS_VERSION = "adaptive-2.0.0";

/** Declared prior (not tuned): evidence loses half its influence every 14 days. */
export const HALF_LIFE_MS = 14 * 24 * 3_600_000;

/** Declared prior: shrinkage pseudo-observations toward the 0.5 neutral rate. */
export const PRIOR_STRENGTH = 5;

export const MULTIPLIER_FLOOR = 0.5;
export const MULTIPLIER_CEIL = 1.5;

/**
 * Exponential decay factor for a row last updated at `lastUpdatedAtMs`.
 * Missing timestamp (legacy row) → 1 (grandfathered fresh, see module docs).
 */
export function decayFactor(lastUpdatedAtMs: number | undefined, nowMs: number): number {
  if (lastUpdatedAtMs === undefined) return 1;
  const age = Math.max(0, nowMs - lastUpdatedAtMs);
  return Math.pow(0.5, age / HALF_LIFE_MS);
}

/**
 * Evidence-weighted, shrunk win rate for one row: historical outcomes are
 * decayed by age, then the rate is shrunk toward 0.5 with PRIOR_STRENGTH
 * pseudo-observations. n = 0 → exactly 0.5 (neutral), no sample-count cliff.
 */
export function shrunkWinRate(s: WinLossStat | undefined, nowMs: number): number {
  if (!s) return 0.5;
  const d = decayFactor(s.lastUpdatedAtMs, nowMs);
  const effWin = s.win * d;
  const effLoss = s.loss * d;
  return (effWin + 0.5 * PRIOR_STRENGTH) / (effWin + effLoss + PRIOR_STRENGTH);
}

/**
 * Bounded adaptive multiplier for a category (0.5x–1.5x): 1.0 exactly with no
 * evidence, continuous and monotone in decayed evidence afterwards. Same
 * rate→multiplier mapping as v1 (0.5 + rate) but on the shrunk rate, so the
 * bounds are only approached — never granted — without real evidence.
 */
export function adaptiveMultiplier(
  weights: AdaptiveWeights,
  symbol: string,
  category: Category,
  nowMs: number = Date.now(),
): number {
  const rate = shrunkWinRate(weights[`${symbol}|${category}`], nowMs);
  return Math.max(MULTIPLIER_FLOOR, Math.min(MULTIPLIER_CEIL, 0.5 + rate));
}

/**
 * Win-probability blend for the gate: 50% score-based prior + 50% feedback
 * prior across the market type's categories. Feedback influence grows with
 * decayed sample counts (capped) and every category rate uses the same
 * decayed/shrunk estimator as the multiplier. This is a HEURISTIC blend, not
 * an ML probability — the trained, calibrated model (Phase 6/7) replaces it
 * whenever a model exists for the scope.
 */
export function winProbability(
  weights: AdaptiveWeights,
  marketType: MarketType,
  symbol: string,
  scoreMagnitude: number, // 0..100
  nowMs: number = Date.now(),
): number {
  const cats = categoriesFor(marketType);
  let wSum = 0;
  let wTotal = 0;
  for (const cat of cats) {
    const s = weights[`${symbol}|${cat}`];
    const d = decayFactor(s?.lastUpdatedAtMs, nowMs);
    const effN = (s ? s.win + s.loss : 0) * d;
    const prior = shrunkWinRate(s, nowMs);
    const w = 1 + Math.min(effN, 50) / 10;
    wSum += prior * w;
    wTotal += w;
  }
  const adaptive = (wSum / wTotal) * 100;
  const base = Math.max(0, Math.min(100, scoreMagnitude));
  return Math.max(0, Math.min(100, 0.5 * base + 0.5 * adaptive));
}
