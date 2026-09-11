// Market regime detection (spec §21) — classifies the current market state
// from the Phase 3 feature vector. The regime INFORMS the risk engine and is
// recorded on every signal; Phase 4 does NOT let it silently change indicator
// weights (that transition happens with regression tests in a later phase).
//
// Classification is deliberately simple and documented:
//   strength  : ADX(14) — < 20 RANGING, ≥ 32 strongly trending
//   direction : consensus of DI spread, EMA-stack spread, and structure bias
//   volatility: ATR% vs documented prior thresholds (engineering priors,
//               analogous to base weights — NOT empirically validated optima;
//               Phase 5+ backtesting owns that validation)
//
// Pure module — deterministic, unit-testable, no clock or environment reads.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { FeatureSet } from "./features";

export const REGIME_VERSION = "regime-1.0.0";

export const REGIMES = [
  "STRONG_BULL",
  "WEAK_BULL",
  "RANGING",
  "WEAK_BEAR",
  "STRONG_BEAR",
  "UNKNOWN", // when the feature vector is absent (pre-Phase-3 inputs)
] as const;
export type RegimeName = (typeof REGIMES)[number];

// --- Documented priors (tunable constants, not magic numbers) ---
/** Below this ADX the market is treated as range-bound. */
export const ADX_RANGING = 20;
/** At or above this ADX a directional market is called STRONG. */
export const ADX_STRONG = 32;
/** Direction-score magnitude that independently qualifies a trend as STRONG. */
const STRONG_DIRECTION = 0.5;
/** ATR% priors for the volatility flag (crypto, all timeframes — coarse). */
export const ATR_ELEVATED_VOL_PCT = 5;
export const ATR_EXTREME_VOL_PCT = 8;

export type VolatilityFlag = "NORMAL" | "ELEVATED" | "EXTREME";

export interface RegimeAssessment {
  regime: RegimeName;
  /** ADX(14) at the last bar. */
  adx: number;
  /** Directional consensus −1..+1 (bearish..bullish). */
  direction: number;
  /** 0..1 directional confidence; 0 for RANGING/UNKNOWN. */
  confidence: number;
  /** ATR% / realized-vol ratio — > 1 means ranges expanding vs the recent norm. */
  volExpansion: number;
  volatility: VolatilityFlag;
  atrPct: number;
  version: string;
  description: string;
}

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/**
 * Volatility flag from the normalized ATR% feature. Thresholds are documented
 * priors (see header) — the ATR%/realized-vol expansion ratio is reported
 * alongside so future phases can replace absolute priors with relative ones.
 */
export function volatilityFlag(atrPct: number): VolatilityFlag {
  if (atrPct >= ATR_EXTREME_VOL_PCT) return "EXTREME";
  if (atrPct >= ATR_ELEVATED_VOL_PCT) return "ELEVATED";
  return "NORMAL";
}

/**
 * Classify the market regime from the feature vector. Never throws; an
 * implausible feature (e.g. NaN-guarded zeros) degrades toward RANGING.
 */
export function assessRegime(f: FeatureSet): RegimeAssessment {
  const v = f.values;

  // Directional consensus — weights sum to 1, each term bounded −1..+1:
  //   DI spread ±25 is a meaningful directional pressure → tanh-normalized
  //   EMA9-vs-EMA50 stack spread of ±1% of price is a full-strength signal
  //   structure bias is categorical ±1 (confirmed swings only)
  const diTerm = Math.tanh(v.diSpread / 25);
  const emaTerm = clamp(v.emaStackSpreadPct / 1.0, -1, 1);
  const structTerm = clamp(v.structureBias, -1, 1);
  const direction = clamp(0.4 * diTerm + 0.4 * emaTerm + 0.2 * structTerm, -1, 1);

  const adx = v.adx14;
  const volExpansion = v.realizedVolPct > 0 ? v.atrPct / v.realizedVolPct : 1;
  const volatility = volatilityFlag(v.atrPct);

  let regime: RegimeName;
  let confidence: number;
  if (adx < ADX_RANGING) {
    regime = "RANGING";
    confidence = 0; // no directional confidence in a range
  } else if (direction >= 0) {
    const strong = adx >= ADX_STRONG || Math.abs(direction) >= STRONG_DIRECTION;
    regime = strong ? "STRONG_BULL" : "WEAK_BULL";
    confidence = Math.abs(direction);
  } else {
    const strong = adx >= ADX_STRONG || Math.abs(direction) >= STRONG_DIRECTION;
    regime = strong ? "STRONG_BEAR" : "WEAK_BEAR";
    confidence = Math.abs(direction);
  }

  const description =
    regime === "RANGING"
      ? `Range-bound market (ADX ${adx.toFixed(0)} < ${ADX_RANGING}); directional signals de-prioritized`
      : `${regime.replace("_", " ").toLowerCase()} (ADX ${adx.toFixed(0)}, directional consensus ${direction >= 0 ? "+" : ""}${(direction * 100).toFixed(0)}%)`;

  return {
    regime,
    adx: Math.round(adx * 10) / 10,
    direction: Math.round(direction * 1000) / 1000,
    confidence: Math.round(confidence * 1000) / 1000,
    volExpansion: Math.round(volExpansion * 100) / 100,
    volatility,
    atrPct: Math.round(v.atrPct * 100) / 100,
    version: REGIME_VERSION,
    description,
  };
}

/** Fallback for inputs without a feature vector (backward compatibility). */
export function unknownRegime(): RegimeAssessment {
  return {
    regime: "UNKNOWN",
    adx: 0,
    direction: 0,
    confidence: 0,
    volExpansion: 1,
    volatility: "NORMAL",
    atrPct: 0,
    version: REGIME_VERSION,
    description: "Regime unknown — no feature vector supplied",
  };
}
