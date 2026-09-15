// FUTURES signal engine — LONG / SHORT / NEUTRAL vocabulary (spec §7).
// Incorporates derivatives features (funding, open interest, positioning,
// basis) wherever the exchange provides them. Missing derivatives data flows
// through as UNAVAILABLE and is EXCLUDED from scoring with a stated reason —
// never converted to 0 (spec §7).
//
// Pure module — unit-testable, deterministic.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import { atr } from "./indicators";
import type { FeatureSet } from "./features";
import {
  scoreTrend,
  scoreMomentum,
  scoreVolatility,
  scoreVolume,
  scoreStructure,
  scoreFunding,
  scoreOpenInterest,
  scorePositioning,
  type BaseFeatures,
  type CategoryScore,
  type DerivativesFeatures,
} from "./categories";
import {
  effectiveWeight,
  ML_HARD_BLOCK_PROB,
  ML_WARN_PROB,
  FUTURES_WEIGHT_VERSION,
  STRATEGY_VERSION,
  type Category,
} from "./weightConfig";
import { adaptiveMultiplier, winProbability, type AdaptiveWeights } from "./adaptive";
import { fundingPercentile, type Deriv } from "./derivatives";
import { assessRegime, unknownRegime, type RegimeAssessment } from "./regime";
import { assessRisk, type RiskAssessment } from "./risk";

export type { GateState } from "./spotEngine";

export interface FuturesScanInput {
  symbol: string;
  exchange: string;
  timeframe: string;
  candles: Candle[]; // oldest → newest, closed bars only (futures series)
  price: number; // futures mark/last price
  quoteVolume24h: number;
  spotPrice: Deriv<number>; // for basis; UNAVAILABLE on futures-only venues
  derivatives: {
    fundingRatePct: Deriv<number>; // per-interval %
    fundingHistory: Deriv<{ time: number; fundingRate: number }[]>; // for percentile
    oiChangePct: Deriv<number>;
    takerImbalance: Deriv<number>;
  };
  weights: AdaptiveWeights;
  /** Requested leverage for the risk engine's liquidation guard (default 1). */
  leverage?: number;
  /** Phase 3 feature vector — supplies the recorded featureVersion (spec §44). */
  features?: FeatureSet;
  /** Phase 8: wall-clock for adaptive-weight time decay. Defaults to Date.now(). */
  now?: number;
}

export interface FuturesEngineResult {
  marketType: "FUTURES";
  side: "LONG" | "SHORT" | "NEUTRAL";
  score: number; // -100..+100 adaptive-weighted
  probability: number; // heuristic gate 0..100 (NOT an ML prob)
  gate: "PASS" | "WARN" | "BLOCK";
  categories: CategoryScore[];
  reasons: string[];
  unavailable: string[]; // derivatives metrics excluded, with reasons
  strategyVersion: string;
  weightVersion: string;
  featureVersion: string;
  regime: RegimeAssessment;
  risk: RiskAssessment;
  atrPct: number;
  basisPct: number | null;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

export function runFuturesScan(input: FuturesScanInput): FuturesEngineResult {
  const now = input.now ?? Date.now();
  const features: BaseFeatures = {
    candles: input.candles,
    quoteVolume24h: input.quoteVolume24h,
    price: input.price,
  };
  const unavailable: string[] = [];

  const fundingHistory: Deriv<{ time: number; fundingRate: number }[]> =
    input.derivatives.fundingHistory.status === "AVAILABLE" &&
    input.derivatives.fundingHistory.value.length > 0
      ? { status: "AVAILABLE", value: input.derivatives.fundingHistory.value }
      : { status: "UNAVAILABLE", reason: "funding history empty" };

  const derivFeatures: DerivativesFeatures = {
    fundingRatePct: input.derivatives.fundingRatePct,
    fundingPercentile:
      fundingHistory.status === "AVAILABLE"
        ? fundingPercentile(fundingHistory.value)
        : fundingHistory,
    oiChangePct: input.derivatives.oiChangePct,
    takerImbalance: input.derivatives.takerImbalance,
  };

  // Core (price-derived) categories first — their consensus gives OI the
  // direction bias it needs to confirm or contradict (see scoreOpenInterest).
  const core: CategoryScore[] = [
    scoreTrend(features),
    scoreMomentum(features),
    scoreVolatility(features),
    scoreVolume(features),
    scoreStructure(features),
  ];
  const categories: CategoryScore[] = [
    ...core,
    scoreFunding(derivFeatures),
    scoreOpenInterest(derivFeatures, trendBias(core)),
    scorePositioning(derivFeatures),
  ];

  // Track excluded metrics honestly (spec §7/§35): anything UNAVAILABLE that
  // contributed 0 gets surfaced, not hidden.
  if (derivFeatures.fundingPercentile.status === "UNAVAILABLE") unavailable.push(`FUNDING: ${derivFeatures.fundingPercentile.reason}`);
  if (input.derivatives.oiChangePct.status === "UNAVAILABLE") unavailable.push(`OPEN_INTEREST: ${input.derivatives.oiChangePct.reason}`);
  if (input.derivatives.takerImbalance.status === "UNAVAILABLE") unavailable.push(`POSITIONING: ${input.derivatives.takerImbalance.reason}`);

  // --- ADAPTIVE WEIGHTED SCORE (futures category set only) ---
  let wSum = 0;
  let wTotal = 0;
  for (const cs of categories) {
    const w = effectiveWeight("FUTURES", cs.category as Category, adaptiveMultiplier(input.weights, input.symbol, cs.category as Category, now));
    wSum += cs.score * w;
    wTotal += w;
  }
  const score = wTotal > 0 ? wSum / wTotal : 0;

  // --- SIDE DECISION (futures vocabulary) ---
  const reasons: string[] = categories.flatMap((c) => c.reasons);
  let side: FuturesEngineResult["side"];
  if (score >= 25) {
    side = "LONG";
    reasons.push("Futures verdict LONG: weighted score ≥ +25");
  } else if (score <= -25) {
    side = "SHORT";
    reasons.push("Futures verdict SHORT: weighted score ≤ −25");
  } else {
    side = "NEUTRAL";
    reasons.push("Futures verdict NEUTRAL: no directional edge");
  }

  // --- GATE ---
  const probability = winProbability(input.weights, "FUTURES", input.symbol, Math.abs(score), now);
  const gate =
    side === "NEUTRAL"
      ? "BLOCK"
      : probability < ML_HARD_BLOCK_PROB
        ? "BLOCK"
        : probability < ML_WARN_PROB
          ? "WARN"
          : "PASS";
  if (gate === "BLOCK" && side !== "NEUTRAL") {
    reasons.push(`Gate BLOCK: confidence ${probability.toFixed(0)}% below ${ML_HARD_BLOCK_PROB}% — heuristic blend, NOT a validated probability`);
  } else if (gate === "WARN") {
    reasons.push(`Gate WARN: confidence ${probability.toFixed(0)}% below ${ML_WARN_PROB}% — heuristic blend, NOT a validated probability`);
  } else if (gate === "PASS") {
    reasons.push(`Gate PASS: confidence ${probability.toFixed(0)}% — heuristic blend, NOT a validated probability`);
  }

  // --- REGIME + RISK (Phase 4 / Master Phase 13) ---
  const regime = input.features ? assessRegime(input.features) : unknownRegime();
  // Master Phase 13: closed candles + 24h volume feed the structure-stop
  // anchor and the RQS liquidity dimension.
  const risk = assessRisk(
    {
      marketType: "FUTURES",
      price: input.price,
      leverage: input.leverage ?? 1,
      features: input.features,
      regime,
      candles: input.candles,
      quoteVolume24h: input.quoteVolume24h,
    },
    side,
  );
  reasons.push(`Regime ${regime.regime}: ${regime.description}`);
  reasons.push(
    risk.verdict === "REJECTED" ? `Risk REJECTED (${risk.rejects.join(", ")})` : `Risk ${risk.verdict}`,
  );
  // Full risk reasons flow into the signal — explainability (spec §13/§30).
  for (const rr of risk.reasons) reasons.push(rr);
  // Spec §23: risk veto applies to directional entries (LONG/SHORT); NEUTRAL
  // was already gated BLOCK above.
  const finalGate: "PASS" | "WARN" | "BLOCK" =
    (side === "LONG" || side === "SHORT") && risk.verdict === "REJECTED" ? "BLOCK" : gate;
  if (finalGate !== gate) {
    reasons.push("Gate BLOCK: risk engine veto on entry");
  }

  const atrAbs = atr(
    input.candles.map((c) => c.high),
    input.candles.map((c) => c.low),
    input.candles.map((c) => c.close),
    14,
  );
  const atrPct = input.price > 0 ? (atrAbs / input.price) * 100 : 0;

  let basis: number | null = null;
  if (input.spotPrice.status === "AVAILABLE" && input.spotPrice.value > 0) {
    basis = r1(((input.price - input.spotPrice.value) / input.spotPrice.value) * 100);
  } else {
    unavailable.push(`BASIS: ${input.spotPrice.status === "UNAVAILABLE" ? input.spotPrice.reason : "unavailable"}`);
  }

  return {
    marketType: "FUTURES",
    side,
    score: r1(score),
    probability: r1(probability),
    categories,
    reasons,
    unavailable,
    strategyVersion: STRATEGY_VERSION,
    weightVersion: FUTURES_WEIGHT_VERSION,
    featureVersion: input.features?.featureVersion ?? "features-2.x", // pre-Phase-3 fallback label
    regime,
    risk,
    gate: finalGate,
    atrPct: Math.round(atrPct * 100) / 100,
    basisPct: basis,
  };
}

// Direction bias (−1..+1) from the price-derived trend/momentum consensus —
// the context OI confirms or contradicts. Bounded so one extreme category
// cannot flip the derivative's direction on its own.
function trendBias(core: CategoryScore[]): number {
  const relevant = core.filter((c) => c.category === "TREND" || c.category === "MOMENTUM");
  if (relevant.length === 0) return 0;
  const avg = relevant.reduce((s, c) => s + c.score, 0) / relevant.length;
  return Math.max(-1, Math.min(1, avg / 100));
}
