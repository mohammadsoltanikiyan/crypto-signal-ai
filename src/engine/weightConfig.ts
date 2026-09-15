// Market-mode abstraction — Spot and Futures are separate trading environments
// with their own feature categories, weight configurations, and side vocabulary.
// Pure module: no Convex, DOM, or environment imports. Unit-testable.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export const MARKET_TYPES = ["SPOT", "FUTURES"] as const;
export type MarketType = (typeof MARKET_TYPES)[number];

// Side vocabularies are market-specific (spec §6/§7). Spot supports EXIT
// because spot positions are long-only holdings; futures is directionally
// symmetric around LONG/SHORT.
export const SPOT_SIDES = ["LONG", "HOLD", "EXIT", "NEUTRAL"] as const;
export const FUTURES_SIDES = ["LONG", "SHORT", "NEUTRAL"] as const;
export type SpotSide = (typeof SPOT_SIDES)[number];
export type FuturesSide = (typeof FUTURES_SIDES)[number];
export type SignalSide = SpotSide | FuturesSide;

// Category sets per market type (spec §8). Futures adds derivatives categories
// that are meaningless for spot.
export const SPOT_CATEGORIES = [
  "TREND",
  "MOMENTUM",
  "VOLATILITY",
  "VOLUME",
  "STRUCTURE",
  "LIQUIDITY",
] as const;
export const FUTURES_CATEGORIES = [
  "TREND",
  "MOMENTUM",
  "VOLATILITY",
  "VOLUME",
  "STRUCTURE",
  "FUNDING",
  "OPEN_INTEREST",
  "POSITIONING",
] as const;
export type SpotCategory = (typeof SPOT_CATEGORIES)[number];
export type FuturesCategory = (typeof FUTURES_CATEGORIES)[number];
export type Category = SpotCategory | FuturesCategory;

export function categoriesFor(marketType: MarketType): readonly Category[] {
  return marketType === "SPOT" ? SPOT_CATEGORIES : FUTURES_CATEGORIES;
}

// Base weight configuration. These are ENGINEERING PRIORS, not validated
// optima — adaptive feedback refines them at runtime (bounded, sampled).
// Spec §8: "Do not assume the example weights above are optimal". Phase 8
// bumps to 3.0.0: the adaptive layer gained time decay + continuous shrinkage
// (adaptive-2.0.0), so signals record which weight semantics produced them.
// Empirical validation happens in Phase 5+ (backtesting), not before.
//
// ---- SCORING ARCHITECTURE & KNOWN DOUBLE-COUNTING DISCLOSURE (Pre-Phase-20 F) ----
// Final architecture: 6 spot / 8 futures category scores (each clamped to
// ±100) → weighted mean by the priors below × bounded adaptive multipliers
// (0.5–1.5×) → blended score (±100) → side/gate. Known conceptual overlap,
// disclosed rather than hidden:
//   • MOMENTUM combines RSI(14), MACD histogram, and ROC(10) — three measures
//     of the same underlying price-change behavior; within the category they
//     correlate, so MOMENTUM is effectively ~1.5–2× a single indicator. It is
//     bounded by the ±100 category clamp and the 0.9 weight, so the overlap
//     cannot exceed the category's total budget.
//   • TREND includes EMA21 slope, which is itself a momentum measure — a
//     genuine TREND↔MOMENTUM overlap. It is accepted deliberately: trend
//     persistence and momentum are correlated by construction in trending
//     markets, and both categories are bounded as above.
// `redundancyReport` (features.ts) exists to measure feature correlation
// empirically; no validated empirical reweighting exists yet, so the priors
// stand and this disclosure is the honest state. Changing weights silently
// would violate the no-silent-assumption-change rule.
export interface WeightConfig {
  version: string;
  marketType: MarketType;
  weights: Partial<Record<Category, number>>; // base prior weights, >= 0
}

export const STRATEGY_VERSION = "3.1.0"; // Master Phase 14: gated adaptive multipliers
export const SPOT_WEIGHT_VERSION = "spot-3.1.0";
export const FUTURES_WEIGHT_VERSION = "futures-3.1.0";

export const SPOT_WEIGHT_CONFIG: WeightConfig = {
  version: SPOT_WEIGHT_VERSION,
  marketType: "SPOT",
  weights: {
    TREND: 1.0,
    MOMENTUM: 0.9,
    VOLATILITY: 0.7,
    VOLUME: 0.8,
    STRUCTURE: 0.8,
    LIQUIDITY: 0.6,
  },
};

export const FUTURES_WEIGHT_CONFIG: WeightConfig = {
  version: FUTURES_WEIGHT_VERSION,
  marketType: "FUTURES",
  weights: {
    TREND: 1.0,
    MOMENTUM: 0.9,
    VOLATILITY: 0.7,
    VOLUME: 0.7,
    STRUCTURE: 0.8,
    FUNDING: 0.6,
    OPEN_INTEREST: 0.7,
    POSITIONING: 0.5,
  },
};

export function weightConfigFor(marketType: MarketType): WeightConfig {
  return marketType === "SPOT" ? SPOT_WEIGHT_CONFIG : FUTURES_WEIGHT_CONFIG;
}

export function weightVersionFor(marketType: MarketType): string {
  return weightConfigFor(marketType).version;
}

/**
 * Effective weight for a category = base prior × adaptive multiplier
 * (adaptive multiplier is supplied by the caller from win/loss feedback;
 * missing category or missing multiplier falls back to the base prior).
 */
export function effectiveWeight(
  marketType: MarketType,
  category: Category,
  adaptiveMultiplier: number | undefined,
): number {
  const base = weightConfigFor(marketType).weights[category];
  if (base === undefined) return 0; // category not part of this market's model
  if (adaptiveMultiplier === undefined || !Number.isFinite(adaptiveMultiplier)) return base;
  return base * Math.max(0.5, Math.min(1.5, adaptiveMultiplier));
}

/** Gate thresholds (same semantics as v1: hard block / warn on win probability). */
export const ML_HARD_BLOCK_PROB = 35;
export const ML_WARN_PROB = 50;
