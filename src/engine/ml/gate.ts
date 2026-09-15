// ML probability gate — Phase 6/7 (spec §13 "ML/META MODEL → FINAL SIGNAL").
//
// The gate scores each candidate signal with the trained model and keeps only
// signals whose calibrated P(net win) ≥ threshold (threshold selected on
// train data only — see logistic.ts).
//
// compareGated (Phase 7, spec §41/§19): runs the SAME backtester on the kept
// signals and on ALL candidate signals so the gate's effect is MEASURED, not
// asserted. Baselines (buy&hold, EMA cross, RSI, random) run through the same
// engine via baselines.ts. Never fabricates a comparison.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { StrategySignal } from "../labeling";
import type { BacktestConfig, BacktestResult } from "../backtest";
import { runBacktest } from "../backtest";
import { FEATURE_NAMES, type FeatureSet } from "../features";
import { predictProbability, scoreWithArtifact, type LogisticModel, type StoredModelArtifact } from "./logistic";

export type GateState = "PASS" | "WARN" | "BLOCK";

/** Pre-Phase-20 G/H: honest validation status carried by the gate line. */
export type GateValidationStatus = "NOT_VALIDATED" | "ADVISORY" | "VALIDATED";

/**
 * Live ML probability gate (spec §13: ML/META MODEL → FINAL SIGNAL).
 *
 * When a trained model artifact exists for the scope, its probability of a
 * net win REPLACES the heuristic blend in the gate decision. Thresholds are
 * the platform's existing env-tunable percentages (ML_WARN_PROB /
 * ML_HARD_BLOCK_PROB) — originally designed for exactly this input.
 *
 * Semantics (mirroring the engines' gate, spec §23 preserved):
 *  • Non-actionable verdicts (spot HOLD / futures NEUTRAL) are untouched —
 *    an ML probability describes a directional trade, and those sides are
 *    already BLOCKed by the engine.
 *  • A scoring failure degrades gracefully (spec §35): the heuristic result
 *    stands, the scan is not killed.
 *  • A risk-engine veto on the entry is UPHELD: the gate can never be raised
 *    above BLOCK for a vetoed signal, and the veto reason survives.
 *  • The engine's heuristic gate reasons are replaced by one ML line so the
 *    signal explains exactly which model produced the probability.
 */
export function applyMlGateToResult<
  R extends { side: string; probability: number; gate: GateState; reasons: string[] },
>(
  result: R,
  artifact: StoredModelArtifact,
  values: Record<string, number>,
  opts: { hardBlockPct: number; warnPct: number; validationStatus?: GateValidationStatus },
): R {
  if (result.side === "HOLD" || result.side === "NEUTRAL") return result;

  let pPct: number;
  try {
    pPct = scoreWithArtifact(artifact, values) * 100;
  } catch {
    return result; // graceful degradation — heuristic result stands
  }

  // The risk-veto line is preserved verbatim; everything else about the old
  // heuristic gate is replaced by the ML gate line.
  const hadRiskVeto = result.reasons.some((r) => r.startsWith("Gate BLOCK: risk engine veto"));
  const mlGate: GateState =
    pPct < opts.hardBlockPct ? "BLOCK" : pPct < opts.warnPct ? "WARN" : "PASS";
  const gate: GateState = hadRiskVeto ? "BLOCK" : mlGate;

  // Strip the engines' heuristic gate line(s) — both the legacy "win
  // probability" wording and the Pre-Phase-20 "confidence" wording — so the
  // ML gate line is the single gate explanation.
  const reasons = result.reasons.filter(
    (r) =>
      !r.startsWith("Gate PASS: win probability") &&
      !r.startsWith("Gate WARN: win probability") &&
      !r.startsWith("Gate BLOCK: win probability") &&
      !r.startsWith("Gate PASS: confidence") &&
      !r.startsWith("Gate WARN: confidence") &&
      !r.startsWith("Gate BLOCK: confidence"),
  );
  // Pre-Phase-20 G/H (mandate §28): a model that has not earned VALIDATED or
  // ADVISORY status must not present its score as a proven probability — the
  // line is explicitly labeled NOT VALIDATED and the raw score is NOT adopted
  // as `probability` (the heuristic value stands for display).
  const status: GateValidationStatus = opts.validationStatus ?? "NOT_VALIDATED";
  const notValidated = status === "NOT_VALIDATED";
  reasons.push(
    notValidated
      ? `Gate ${gate}: ML score ${pPct.toFixed(1)}% — NOT VALIDATED (model ${artifact.modelVersion}; heuristic fallback stands)`
      : `Gate ${gate}: ML model probability ${pPct.toFixed(1)}% (model ${artifact.modelVersion}, status ${status})` +
        (hadRiskVeto ? " — risk veto upheld" : ""),
  );
  // mlModelVersion rides on the result so the caller can persist exactly
  // which model produced the probability (spec §44/§47).
  return {
    ...result,
    probability: notValidated ? result.probability : Math.round(pPct * 10) / 10,
    gate,
    reasons,
    mlModelVersion: artifact.modelVersion,
  };
}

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

export interface GateSideSummary {
  tradeCount: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  winRate: number;
  expectancyPct: number;
  sharpe: number | null;
  profitFactor: number | null;
}

export interface GateComparison {
  gateVersion: string;
  modelVersion: string;
  threshold: number;
  totalCandidates: number;
  keptCandidates: number;
  ungated: GateSideSummary;
  gated: GateSideSummary;
}

function summarize(r: BacktestResult): GateSideSummary {
  return {
    tradeCount: r.metrics.tradeCount,
    totalReturnPct: r.metrics.totalReturnPct,
    maxDrawdownPct: r.metrics.maxDrawdownPct,
    winRate: r.metrics.winRate,
    expectancyPct: r.metrics.expectancyPct,
    sharpe: r.metrics.sharpe,
    profitFactor: r.metrics.profitFactor,
  };
}

/**
 * Gated vs ungated through the SAME backtester and config (spec §16/§41).
 * If the gate keeps nothing, the gated side honestly reports zero trades.
 */
export function compareGated(
  allSignals: ReadonlyArray<StrategySignal>,
  keptSignals: ReadonlyArray<StrategySignal>,
  candles: Parameters<typeof runBacktest>[0],
  cfg: BacktestConfig,
  modelVersion: string,
  threshold: number,
): GateComparison {
  return {
    gateVersion: GATE_VERSION,
    modelVersion,
    threshold,
    totalCandidates: allSignals.length,
    keptCandidates: keptSignals.length,
    ungated: summarize(runBacktest(candles, allSignals, cfg)),
    gated: summarize(runBacktest(candles, keptSignals, cfg)),
  };
}
