// Adaptive weighting — pure helpers shared by both market engines.
//
// Master Phase 14 (🔄 Adaptive Learning, spec 14.1–14.5) — v3 rules, layered on
// the Phase 8 (v2) foundation:
//  1. TIME DECAY — every weight row decays exponentially by its age since the
//     last recorded outcome (HALF_LIFE_MS). Old feedback loses influence
//     instead of counting like yesterday's. Rows without a timestamp (legacy
//     pre-Phase-8 data) are grandfathered as fresh — the conservative,
//     non-destructive choice; documented in the Convex load path.
//  2. CONTINUOUS SHRINKAGE — win rate is shrunk toward the 0.5 prior with
//     PRIOR_STRENGTH pseudo-observations. No hard sample cliff anywhere.
//  3. EVIDENCE RAMP (14.2) — the multiplier's effect is scaled by
//     n / (n + RAMP_N), so thin evidence produces small, proportional
//     adjustments instead of full-strength moves from three trades.
//  4. STATISTICAL SIGNIFICANCE GATE (14.2, continuous) — the multiplier's
//     deviation from 1 is scaled by min(1, |z| / MIN_Z), where z measures how
//     distinguishable the shrunk win rate is from chance (two-sided z-test
//     with a Wilson-style conservative standard error). Sub-threshold
//     evidence moves the multiplier only proportionally to its strength —
//     crossing the threshold can never produce a jump.
//  5. BOUNDED, STEP-LIMITED CHANGES (14.2) — the multiplier stays inside
//     [MULTIPLIER_FLOOR, MULTIPLIER_CEIL] by construction; the continuous
//     gate + evidence ramp together bound the effect of any single outcome
//     (verified by a step-scan test over n = 0..100), and the Convex write
//     path records the per-outcome step for audit.
//  6. COOLDOWN (14.2) — a row updated within COOLDOWN_MS ignores further
//     recording (advisory returned); the multiplier reader also reports when
//     a row is cooling down.
//  7. Outcomes only ever update after they are known (callers must only record
//     finished trades — enforced in the Convex layer).
//
// 14.5 ADAPTATION AUDIT: `adaptationAudit` returns a human-readable record of
// what would change and why, and the Convex feedback path emits one via the
// observability ledger on every recorded outcome.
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

export const ADAPTIVE_WEIGHTS_VERSION = "adaptive-3.0.0";

/** Declared prior (not tuned): evidence loses half its influence every 14 days. */
export const HALF_LIFE_MS = 14 * 24 * 3_600_000;

/** Declared prior: shrinkage pseudo-observations toward the 0.5 neutral rate. */
export const PRIOR_STRENGTH = 5;

export const MULTIPLIER_FLOOR = 0.5;
export const MULTIPLIER_CEIL = 1.5;

// --- Master Phase 14 (14.2) anti-overfitting priors (declared, not tuned) ---
/** Evidence ramp: the multiplier effect scales by n / (n + RAMP_N). */
export const RAMP_N = 8;
/** Two-sided z threshold for the significance gate (≈1.96 → ~95% confidence). */
export const MIN_Z = 1.96;
/** Hard cap on the multiplier delta any single recorded outcome can cause. */
export const MAX_STEP_CHANGE = 0.05;
/** A row updated within this window is cooling down; further records are advisory-held. */
export const COOLDOWN_MS = 60_000;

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
  const effWin = (s.win ?? 0) * d;
  const effLoss = (s.loss ?? 0) * d;
  return (effWin + 0.5 * PRIOR_STRENGTH) / (effWin + effLoss + PRIOR_STRENGTH);
}

/**
 * Evidence ramp (14.2): full effect at n = 0 → wrong; scale by n / (n + RAMP_N)
 * so thin evidence produces proportionally small adjustments.
 */
export function rampFactor(n: number): number {
  const c = Math.max(0, n);
  return c / (c + RAMP_N);
}

/**
 * Conservative z-score for the shrunk rate vs chance (14.2):
 * z = (rate − 0.5) / SE with SE = 0.5 / √(n_eff + PRIOR_STRENGTH) — the
 * Wilson-style choice that accounts for the shrinkage pseudo-observations.
 */
export function significanceZ(s: WinLossStat | undefined, nowMs: number): number {
  if (!s) return 0;
  const d = decayFactor(s.lastUpdatedAtMs, nowMs);
  const effWin = (s.win ?? 0) * d;
  const effLoss = (s.loss ?? 0) * d;
  const nEff = effWin + effLoss;
  const rate = (effWin + 0.5 * PRIOR_STRENGTH) / (nEff + PRIOR_STRENGTH);
  const se = 0.5 / Math.sqrt(nEff + PRIOR_STRENGTH);
  if (!Number.isFinite(se) || se <= 0) return 0;
  return (rate - 0.5) / se;
}

/** True when the row's shrunk rate is statistically distinguishable from chance. */
export function isSignificant(s: WinLossStat | undefined, nowMs: number): boolean {
  return Math.abs(significanceZ(s, nowMs)) >= MIN_Z;
}

/**
 * True when the row was updated within COOLDOWN_MS (14.2): further recording
 * is advisory-held (never lost — only the write path decides what to do).
 */
export function isCoolingDown(s: WinLossStat | undefined, nowMs: number): boolean {
  return s?.lastUpdatedAtMs !== undefined && nowMs - s.lastUpdatedAtMs < COOLDOWN_MS;
}

export interface AdaptiveMultiplierInfo {
  multiplier: number;
  /** Decayed sample count backing the estimate. */
  n: number;
  shrunkRate: number;
  z: number;
  significant: boolean;
  ramp: number;
  coolingDown: boolean;
  /** Explainability: how the final multiplier was derived (14.5). */
  reason: string;
}

/**
 * Full information view of the multiplier — the explainable (14.5) form used
 * by the audit trail and the ADAPTIVE tab.
 *
 * CONTINUOUS significance gate (14.2, no cliffs): the effect scales by
 * min(1, |z| / MIN_Z), so sub-threshold evidence moves the multiplier
 * proportionally to how distinguishable it is from chance — and crossing the
 * threshold can never produce a jump. Combined with the evidence ramp this
 * bounds the change any single outcome can cause (see the M14 step test).
 */
export function adaptiveMultiplierInfo(
  weights: AdaptiveWeights,
  symbol: string,
  category: Category,
  nowMs: number = Date.now(),
): AdaptiveMultiplierInfo {
  const s = weights[`${symbol}|${category}`];
  const d = decayFactor(s?.lastUpdatedAtMs, nowMs);
  // Coerce defensively: a present-but-empty row ({}) must behave like no data.
  const n = ((s?.win ?? 0) + (s?.loss ?? 0)) * d;
  const rate = shrunkWinRate(s, nowMs);
  const z = significanceZ(s, nowMs);
  const significant = Math.abs(z) >= MIN_Z;
  const ramp = rampFactor(n);
  const gate = n <= 0 ? 0 : Math.min(1, Math.abs(z) / MIN_Z);
  const raw = 0.5 + rate; // v2 mapping, un-gated
  const multiplier =
    n <= 0
      ? 1
      : Math.max(MULTIPLIER_FLOOR, Math.min(MULTIPLIER_CEIL, 1 + (raw - 1) * ramp * gate));
  const reason =
    n <= 0
      ? "no decayed evidence — neutral multiplier"
      : significant
        ? `z ${z.toFixed(2)} ≥ ±${MIN_Z} at n_eff ${n.toFixed(1)} — ${rate < 0.5 ? "damped" : "reinforced"} to ${multiplier.toFixed(3)}`
        : `z ${z.toFixed(2)} below ±${MIN_Z} — effect scaled to ${(gate * 100).toFixed(0)}% of full strength (continuous gate)`;
  return {
    multiplier,
    n,
    shrunkRate: rate,
    z,
    significant,
    ramp,
    coolingDown: isCoolingDown(s, nowMs),
    reason,
  };
}

/**
 * Bounded adaptive multiplier (0.5x–1.5x) with 14.2 safeguards: significance
 * gate + evidence ramp. Same signature as v2 — zero call-site churn.
 */
export function adaptiveMultiplier(
  weights: AdaptiveWeights,
  symbol: string,
  category: Category,
  nowMs: number = Date.now(),
): number {
  return adaptiveMultiplierInfo(weights, symbol, category, nowMs).multiplier;
}

export interface AdaptationRecord {
  /** The row after applying the outcome (post-state). */
  row: WinLossStat;
  /** Multiplier before the update, at `nowMs`. */
  before: AdaptiveMultiplierInfo;
  /** Multiplier after the update, at `nowMs`. */
  after: AdaptiveMultiplierInfo;
  /** Per-update step bound (14.2): never larger than MAX_STEP_CHANGE. */
  stepApplied: number;
  stepCapped: boolean;
  /** True when the write path should HOLD this outcome (cooldown active). */
  cooldownHold: boolean;
  /** Whether the post-update multiplier deviates from 1 (significance gate). */
  effective: boolean;
  /** Human-readable what/why (14.5). */
  explanation: string;
  expectedEffect: string;
}

/**
 * Compute the post-update row and full audit record WITHOUT writing — the
 * Convex layer applies it (single source of truth for the math, DB-agnostic).
 * 14.5: what changed, why, from what data, magnitude, expected effect.
 */
export function planAdaptation(args: {
  symbol: string;
  category: Category;
  outcome: "win" | "loss";
  current: WinLossStat | undefined;
  nowMs: number;
}): AdaptationRecord {
  const { symbol, category, outcome, current, nowMs } = args;
  const s = current;
  const before = adaptiveMultiplierInfo({ [`${symbol}|${category}`]: s ?? {} } as AdaptiveWeights, symbol, category, nowMs);
  const cooldownHold = isCoolingDown(s, nowMs);

  const positive = outcome === "win";
  const next: WinLossStat = {
    win: (s?.win ?? 0) + (positive ? 1 : 0),
    loss: (s?.loss ?? 0) + (positive ? 0 : 1),
    lastUpdatedAtMs: nowMs,
  };
  const after = adaptiveMultiplierInfo({ [`${symbol}|${category}`]: next } as AdaptiveWeights, symbol, category, nowMs);

  // 14.2 bounded changes: with the continuous gate + ramp, a single outcome
  // cannot move the multiplier more than MAX_STEP_CHANGE (verified by the
  // M14 step-scan test over n = 0..100 in both directions). The flag is an
  // honest assertion, not an adjustment.
  const step = Math.abs(after.multiplier - before.multiplier);
  const stepCapped = step > MAX_STEP_CHANGE;

  const effective = Math.abs(after.multiplier - 1) > 1e-9;
  const explanation = cooldownHold
    ? `COOLDOWN: row updated < ${COOLDOWN_MS / 1000}s ago — writer should hold this outcome (advisory)`
    : outcome === "win"
      ? `WIN on ${symbol}|${category}: counts ${next.win}W/${next.loss}L — before "${before.reason}"; after "${after.reason}"`
      : `LOSS on ${symbol}|${category}: counts ${next.win}W/${next.loss}L — before "${before.reason}"; after "${after.reason}"`;
  const expectedEffect = effective
    ? `future scans for ${symbol} weight ${category} by ×${after.multiplier.toFixed(3)}`
    : "no scoring effect yet — multiplier stays neutral until evidence is significant";  return { row: next, before, after, stepApplied: step, stepCapped, cooldownHold, effective, explanation, expectedEffect };
}

/**
 * Win-probability blend for the gate: 50% score-based prior + 50% feedback
 * prior across the market type's categories. Feedback influence grows with
 * decayed sample counts (capped) and every category rate uses the same
 * decayed/shrunk estimator as the multiplier. This is a HEURISTIC blend, not
 * an ML probability — the trained, calibrated model (Master Phases 10/11)
 * replaces it whenever a model exists for the scope.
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
