// SPOT signal engine — LONG / HOLD / EXIT / NEUTRAL vocabulary (spec §6).
// Spot analysis emphasizes trend, momentum, volume, volatility, liquidity,
// accumulation/distribution (OBV), and market structure. Derivatives-specific
// features (funding, OI, liquidations) are never used here (spec §6).
//
// Pure module — unit-testable, deterministic.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import { atr, vwap } from "./indicators";
import type { FeatureSet } from "./features";
import {
  scoreTrend,
  scoreMomentum,
  scoreVolatility,
  scoreVolume,
  scoreStructure,
  scoreLiquidity,
  type BaseFeatures,
  type CategoryScore,
} from "./categories";
import {
  effectiveWeight,
  ML_HARD_BLOCK_PROB,
  ML_WARN_PROB,
  SPOT_WEIGHT_VERSION,
  STRATEGY_VERSION,
  type Category,
} from "./weightConfig";
import { adaptiveMultiplier, winProbability, type AdaptiveWeights } from "./adaptive";
import { assessRegime, unknownRegime, type RegimeAssessment } from "./regime";
import { assessRisk, type RiskAssessment } from "./risk";

export type GateState = "PASS" | "WARN" | "BLOCK";

export interface SpotScanInput {
  symbol: string;
  exchange: string;
  timeframe: string;
  candles: Candle[]; // oldest → newest, closed bars only
  price: number;
  quoteVolume24h: number;
  weights: AdaptiveWeights;
  /** Phase 3 feature vector — supplies the recorded featureVersion (spec §44). */
  features?: FeatureSet;
  /** Phase 8: wall-clock for adaptive-weight time decay. Defaults to Date.now(). */
  now?: number;
}

export interface SpotEngineResult {
  marketType: "SPOT";
  side: "LONG" | "HOLD" | "EXIT" | "NEUTRAL";
  score: number; // -100..+100 adaptive-weighted
  probability: number; // heuristic win-probability gate 0..100 (NOT an ML prob)
  gate: GateState;
  categories: CategoryScore[];
  reasons: string[];
  strategyVersion: string;
  weightVersion: string;
  featureVersion: string;
  regime: RegimeAssessment;
  risk: RiskAssessment;
  atrPct: number;
  vwap: number | null;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

export function runSpotScan(input: SpotScanInput): SpotEngineResult {
  const now = input.now ?? Date.now();
  const features: BaseFeatures = {
    candles: input.candles,
    quoteVolume24h: input.quoteVolume24h,
    price: input.price,
  };

  const categories: CategoryScore[] = [
    scoreTrend(features),
    scoreMomentum(features),
    scoreVolatility(features),
    scoreVolume(features),
    scoreStructure(features),
    scoreLiquidity(features),
  ];

  // --- ADAPTIVE WEIGHTED SCORE (spot category set only) ---
  let wSum = 0;
  let wTotal = 0;
  for (const cs of categories) {
    const w = effectiveWeight("SPOT", cs.category as Category, adaptiveMultiplier(input.weights, input.symbol, cs.category as Category, now));
    wSum += cs.score * w;
    wTotal += w;
  }
  const score = wTotal > 0 ? wSum / wTotal : 0;

  // --- SIDE DECISION (spot vocabulary) ---
  const reasons: string[] = categories.flatMap((c) => c.reasons);
  let side: SpotEngineResult["side"];
  if (score >= 25) {
    side = "LONG";
    reasons.push("Spot verdict LONG: weighted score ≥ +25");
  } else if (score <= -40) {
    side = "EXIT";
    reasons.push("Spot verdict EXIT: weighted score ≤ −40 (deteriorating conditions)");
  } else if (score <= -25) {
    side = "EXIT";
    reasons.push("Spot verdict EXIT: weighted score ≤ −25");
  } else {
    side = "HOLD";
    reasons.push("Spot verdict HOLD: no strong directional edge");
  }

  // --- GATE ---
  // HOLD is the spot "no trade" verdict → BLOCK; LONG/EXIT are actionable and
  // pass through the probability gate.
  const probability = winProbability(input.weights, "SPOT", input.symbol, Math.abs(score), now);
  const gate: GateState =
    side === "HOLD"
      ? "BLOCK"
      : probability < ML_HARD_BLOCK_PROB
        ? "BLOCK"
        : probability < ML_WARN_PROB
          ? "WARN"
          : "PASS";
  if (gate === "BLOCK" && side !== "HOLD") {
    reasons.push(`Gate BLOCK: confidence ${probability.toFixed(0)}% below ${ML_HARD_BLOCK_PROB}% — heuristic blend, NOT a validated probability`);
  } else if (gate === "BLOCK" && side === "HOLD") {
    reasons.push("Gate BLOCK: HOLD verdict — no tradeable edge");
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
      marketType: "SPOT",
      price: input.price,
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
  // Spec §23: the risk engine can veto an ENTRY (LONG) even when the score is
  // high. EXIT closes an existing position and is never blocked by entry risk.
  const finalGate: GateState =
    side === "LONG" && risk.verdict === "REJECTED" ? "BLOCK" : gate;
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

  return {
    marketType: "SPOT",
    side,
    score: r1(score),
    probability: r1(probability),
    categories,
    reasons,
    strategyVersion: STRATEGY_VERSION,
    weightVersion: SPOT_WEIGHT_VERSION,
    featureVersion: input.features?.featureVersion ?? "features-2.x", // pre-Phase-3 fallback label
    regime,
    risk,
    gate: finalGate,
    atrPct: Math.round(atrPct * 100) / 100,
    vwap: vwap(input.candles, 30),
  };
}
