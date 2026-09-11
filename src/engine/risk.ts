// Risk engine v0 (spec §23) — decides whether a signal is tradeable AT ALL
// and, if so, computes the size/stop/target context. Spot and Futures have
// different risk models. The engine can and must be able to say
// DO_NOT_TRADE even when the signal score is high (spec §23).
//
// Design notes:
// - Structure-first inputs: level-based guards (stop distance, liquidation
//   proximity) run on levels available in Phase 2-3; ratio-based guards
//   (volatility, concentration, portfolio correlation) activate in Phase 9
//   when the portfolio layer exists.
// - All constants are documented engineering priors, versioned — empirically
//   validated only via Phase 5+ backtesting.
//
// Pure module — deterministic, unit-testable, no environment reads.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { FeatureSet } from "./features";
import type { RegimeAssessment } from "./regime";

export const RISK_VERSION = "risk-0.1.0";

// --- Documented priors (spec §8 discipline: explicit, versioned, tunable) ---
/** Stop-loss distance as a % of price (both market types). */
export const SL_PCT = 2;
/** Take-profit as an R-multiple of the stop distance. */
export const TP_R = 1.5;
/**
 * Futures: liquidation-proximity guard as a % of price (distance = 100/lev %).
 * 3% → rejections start above ~33x leverage. The requested-leverage clamp
 * below spans the full retail range (1..125x) so the guard is reachable.
 */
export const LIQ_PROXIMITY_GUARD_PCT = 3;
/** Hard clamp on the requested leverage accepted by the risk engine. */
export const MAX_LEVERAGE = 125;
/** Volatility cap: ATR% above this blocks new entries in either market. */
export const MAX_ATR_PCT = 10;
/** Futures: extreme-volatility ATR% guard (tighter than spot). */
export const MAX_ATR_PCT_FUTURES = 6;
/** Minimum directional confidence the regime must supply for an entry. */
export const MIN_REGIME_CONFIDENCE = 0.25;

export type RiskVerdict = "APPROVED" | "REJECTED";

export interface SpotRiskInput {
  marketType: "SPOT";
  price: number;
  features?: FeatureSet;
  regime?: RegimeAssessment;
}

export interface FuturesRiskInput {
  marketType: "FUTURES";
  price: number;
  /** Requested leverage (1..20). Liquidation distance shrinks as 100/lev %. */
  leverage: number;
  features?: FeatureSet;
  regime?: RegimeAssessment;
}

export type RiskInput = SpotRiskInput | FuturesRiskInput;

export interface RiskAssessment {
  version: string;
  marketType: "SPOT" | "FUTURES";
  verdict: RiskVerdict;
  /** Machine-readable guard codes — empty when APPROVED. */
  rejects: string[];
  /** Human-readable reasons (always present; explainability, spec §13). */
  reasons: string[];
  /** Planned stop/tp (absolute prices). null when rejected or indeterminate. */
  stopLoss: number | null;
  takeProfit: number | null;
  /** R:R implied by SL_PCT/TP_R priors (both market types). */
  riskReward: number;
  /** Futures only: liquidation distance % and guard status. */
  liquidationDistancePct: number | null;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * Evaluate a trade proposal. `side` is the engine's directional verdict
 * (LONG/SHORT trade; HOLD/EXIT/NEUTRAL are never "approved" as entries).
 */
export function assessRisk(
  input: RiskInput,
  side: "LONG" | "SHORT" | "HOLD" | "EXIT" | "NEUTRAL",
): RiskAssessment {
  const rejects: string[] = [];
  const reasons: string[] = [];

  const directional = side === "LONG" || side === "SHORT";
  const price = input.price;

  // --- Volatility guard (both market types) ---
  const atrPct = input.features?.values.atrPct;
  const maxAtr = input.marketType === "FUTURES" ? MAX_ATR_PCT_FUTURES : MAX_ATR_PCT;
  if (atrPct !== undefined && atrPct > maxAtr) {
    rejects.push("VOLATILITY_TOO_HIGH");
    reasons.push(`ATR ${atrPct.toFixed(1)}% exceeds the ${maxAtr}% entry cap (${input.marketType})`);
  } else if (atrPct !== undefined) {
    reasons.push(`Volatility ATR ${atrPct.toFixed(1)}% within the ${maxAtr}% cap`);
  }

  // --- Regime confidence guard (both market types) ---
  if (input.regime && input.regime.regime !== "UNKNOWN") {
    if (input.regime.regime === "RANGING") {
      reasons.push("Regime RANGING: directional entries de-prioritized (advisory)");
    } else if (input.regime.confidence < MIN_REGIME_CONFIDENCE) {
      rejects.push("REGIME_CONFIDENCE_TOO_LOW");
      reasons.push(
        `Regime confidence ${input.regime.confidence.toFixed(2)} below the ${MIN_REGIME_CONFIDENCE} minimum`,
      );
    } else {
      reasons.push(`Regime ${input.regime.regime} with confidence ${input.regime.confidence.toFixed(2)}`);
    }
  }

  // --- Stop / target (level math identical for both; vocabulary differs) ---
  let stopLoss: number | null = null;
  let takeProfit: number | null = null;
  if (directional && Number.isFinite(price) && price > 0) {
    stopLoss = r2(side === "LONG" ? price * (1 - SL_PCT / 100) : price * (1 + SL_PCT / 100));
    takeProfit = r2(side === "LONG" ? price * (1 + (SL_PCT / 100) * TP_R) : price * (1 - (SL_PCT / 100) * TP_R));
    reasons.push(
      `SL ${SL_PCT}% / TP ${TP_R}R → stop ${stopLoss}, target ${takeProfit} (R:R 1:${TP_R})`,
    );
  }

  // --- Futures-only: leverage-scaled liquidation proximity ---
  let liquidationDistancePct: number | null = null;
  if (input.marketType === "FUTURES") {
    const lev = Math.max(1, Math.min(MAX_LEVERAGE, input.leverage || 1));
    liquidationDistancePct = 100 / lev;
    if (directional && liquidationDistancePct <= LIQ_PROXIMITY_GUARD_PCT) {
      rejects.push("LIQUIDATION_PROXIMITY");
      reasons.push(
        `Liquidation distance ${liquidationDistancePct.toFixed(2)}% of price at ${lev}x leverage — below the ${LIQ_PROXIMITY_GUARD_PCT}% guard`,
      );
    } else if (directional) {
      reasons.push(`Liquidation distance ${liquidationDistancePct.toFixed(2)}% at ${lev}x (guard ${LIQ_PROXIMITY_GUARD_PCT}%)`);
    }
  }

  const verdict: RiskVerdict = directional && rejects.length === 0 ? "APPROVED" : "REJECTED";
  if (!directional) {
    reasons.push(`Side ${side} is not an entry — risk approval not applicable`);
  }

  return {
    version: RISK_VERSION,
    marketType: input.marketType,
    verdict,
    rejects,
    reasons,
    stopLoss,
    takeProfit,
    riskReward: TP_R,
    liquidationDistancePct,
  };
}
