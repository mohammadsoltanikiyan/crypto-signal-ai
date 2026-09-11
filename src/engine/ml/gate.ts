// ML probability gate — Phase 6 (spec §13 "ML/META MODEL → FINAL SIGNAL").
//
// The gate scores each candidate signal with the trained logistic model and
// keeps only signals whose P(net win) ≥ threshold (threshold selected on
// train data only — see logistic.ts). The comparison harness runs the SAME
// backtester on kept-only vs all signals so the gate's effect is measured,
// not asserted.
//
// A probability here is a TRAINED MODEL output evaluated on labeled
// triple-barrier outcomes (spec §14) — unlike the pre-Phase-6 heuristic.
// Calibration quality is measured by metrics.ts, never assumed.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { StrategySignal } from "../labeling";
import { FEATURE_NAMES, type FeatureSet } from "../features";
import { predictProbability, type LogisticModel } from "./logistic";

export const GATE_VERSION = "gate-1.0.0";

export interface GateDecision {
  signal: StrategySignal;
  probability: number;
  passes: boolean;
}

/** Score every signal. Features must be precomputed per signal index. */
export function gateSignals(
  signals: ReadonlyArray<StrategySignal>,
  featuresByIndex: ReadonlyMap<number, FeatureSet>,
  model: LogisticModel,
  threshold: number,
): GateDecision[] {
  const out: GateDecision[] = [];
  for (const signal of signals) {
    const f = featuresByIndex.get(signal.index);
    if (!f) continue; // no decision-time features → cannot score → drop
    const x = FEATURE_NAMES.map((name) => f.values[name]);
    const probability = predictProbability(model, x);
    out.push({ signal, probability, passes: probability >= threshold });
  }
  return out;
}

export interface GateComparison {
  gateVersion: string;
  modelVersion: string;
  threshold: number;
  totalCandidates: number;
  keptCandidates: number;
  ungated: { tradeCount: number; totalReturnPct: number; maxDrawdownPct: number; winRate: number; expectancyPct: number };
  gated: { tradeCount: number; totalReturnPct: number; maxDrawdownPct: number; winRate: number; expectancyPct: number };
}
