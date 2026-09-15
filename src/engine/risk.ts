// Risk engine v1.0.0 — MASTER PHASE 13 (⚖️ Risk Management).
//
// History: v0.1.0 (Phase 4) decided whether a signal is tradeable AT ALL
// (fixed 2% SL / 1.5R TP + guards). Master Phase 13 extends it into a full
// risk-management engine while preserving the v0 API surface:
//
//   13.1 Entry logic        — planned entry context (the signal supplies
//                             entry/side/marketType/timeframe/timestamp;
//                             invalidation = stop breach). Not every signal
//                             becomes a trade: the risk verdict + sizing are
//                             separate decisions.
//   13.2 Stop-loss engine   — deterministic structure/ATR stops (swing
//                             anchor + 1.5×ATR, sanity-clamped), NOT fixed
//                             percentages, with explicit fallback tiers.
//   13.3 Take-profit engine — TP1/TP2/TP3 R-multiple ladder with partial
//                             exit fractions and a cost-aware R:R.
//   13.4 Position sizing    — equity × risk% ÷ stop distance; leverage never
//                             determines size; exchange-style min/max caps.
//   13.5 Risk per trade     — explicit documented limits (defaults conservative).
//   13.6 Drawdown protect.  — consecutive-loss, daily-loss, rolling drawdown,
//                             open-risk, volatility-spike, data-quality guards.
//   13.7 Risk/Reward        — stop/reward distance, net R:R after fees+slippage.
//   13.8 Spot vs Futures    — separate sizing/risk models: spot has no
//                             liquidation and is capital-capped; futures has
//                             leverage, margin, liquidation-distance and
//                             liquidation-before-stop checks.
//   13.9 Risk Quality Score — transparent weighted breakdown (each dimension
//                             exposed with its own score + reason; unavailable
//                             inputs are excluded, never scored as 0).
//
// All constants are documented engineering priors — explicitly NOT
// empirically tuned; validation is deferred to outcome data (Rule 14).
//
// Pure module — deterministic, unit-testable, no environment reads.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import type { FeatureSet } from "./features";
import type { RegimeAssessment } from "./regime";
// Execution-cost priors: single source of truth shared with the paper and
// backtest engines (portfolio.ts), so risk estimates and simulations can
// never disagree about costs.
import { PAPER_FEES_PCT, PAPER_SLIPPAGE_PCT } from "./portfolio";
/** One-way taker fee fraction used in R:R cost estimates (mirrors paper/backtest). */
export const EST_FEES_PCT = PAPER_FEES_PCT;
/** One-way adverse slippage fraction used in R:R cost estimates (mirrors paper/backtest). */
export const EST_SLIPPAGE_PCT = PAPER_SLIPPAGE_PCT;
/** Legacy v0 take-profit R-multiple — kept for reproducibility of v0.1.0 artifacts. */
export const TP_R = 1.5;

export const RISK_VERSION = "risk-1.0.0";

/**
 * Pre-Phase-20 L (mandate §19): LIQUIDATION_ESTIMATE semantics.
 * `liquidationDistancePct ≈ 100 / leverage` is the isolated-margin LINEAR
 * approximation for USDT-margined perpetuals assuming zero maintenance
 * margin. It is NOT an exchange liquidation price: real venues apply tiered
 * maintenance-margin rates (≈0.4–5% by notional/asset), so the TRUE distance
 * is somewhat SHORTER than this estimate. Tiered per-venue MMR data would add
 * fake precision without live contract specs, so the approximation is kept —
 * explicitly labeled ESTIMATE in the engine, the UI, and all reports, and
 * always used with a safety factor (LIQ_BEFORE_STOP_MARGIN), never alone.
 */
export const LIQUIDATION_MODEL = "ISOLATED_LINEAR_ESTIMATE" as const;
export const LIQUIDATION_ESTIMATE_NOTE =
  "~1/leverage of entry — approximate venue liquidation estimate (true distance is shorter; maintenance margin > 0)";

// --- Documented priors (spec §8 discipline: explicit, versioned, tunable) ---

/** Stop-loss anchor: ATR multiple from entry (structure anchor may widen it). */
export const ATR_STOP_MULT = 1.5;
/** A little beyond the swing high/low so the stop is not exactly AT structure. */
export const STRUCTURE_BUFFER_ATR_MULT = 0.25;
/** Swing lookback (closed bars) for the structure anchor. */
export const SWING_LOOKBACK = 10;
/** Stop-distance sanity clamp, % of price (tight side — fees/slippage dominate below this). */
export const MIN_STOP_PCT = 0.4;
/** Stop-distance sanity clamp, % of price (wide side — risk sprawl above this). */
export const MAX_STOP_PCT = 8;
/** Legacy fallback stop when neither candles nor features supply ATR. */
export const SL_PCT = 2;

/** Take-profit ladder as R-multiples of the stop distance. */
export const TP_R_MULTIPLES = [1, 2, 3] as const;
/** Partial-exit fractions per TP rung (sum to 1). */
export const TP_FRACTIONS = [0.5, 0.3, 0.2] as const;
/** Minimum cost-aware R:R for a candidate to be considered acceptable (advisory). */
export const MIN_RR_NET = 1.2;

/** 13.5 Risk limits (defaults conservative, all documented). */
/** Fraction of account equity risked per trade (stop-to-entry loss). */
export const RISK_PER_TRADE_PCT = 1;
/** Sum of open trade risks as a fraction of equity. */
export const MAX_TOTAL_OPEN_RISK_PCT = 6;
/** Engine-level leverage cap for futures sizing (account cap can be tighter). */
export const MAX_LEVERAGE_FUTURES = 10;
/** Max fraction of equity committed as spot notional in one position. */
export const SPOT_MAX_NOTIONAL_FRACTION = 0.95;
/** Default exchange-style minimum notional (quote) for a planned order. */
export const MIN_NOTIONAL_QUOTE = 5;
/** Halt new entries after this many consecutive losses. */
export const MAX_CONSECUTIVE_LOSSES = 4;
/** Daily-loss halt: equity down this % from the 24h-ago mark blocks entries. */
export const MAX_DAILY_LOSS_PCT = 5;
/** Rolling drawdown halt: equity down this % from the high-water mark blocks entries. */
export const MAX_DRAWDOWN_PCT = 15;

/** Volatility entry caps, % ATR (v0 semantics preserved). */
export const MAX_ATR_PCT = 10;
export const MAX_ATR_PCT_FUTURES = 6;
/** Regime-confidence minimum (v0 semantics preserved). */
export const MIN_REGIME_CONFIDENCE = 0.25;
/** Futures: liquidation-proximity guard, % of price (v0 semantics preserved). */
export const LIQ_PROXIMITY_GUARD_PCT = 3;
/** Hard clamp on requested leverage (v0 semantics preserved). */
export const MAX_LEVERAGE = 125;
/** Liquidation must sit at least this multiple of the stop distance away. */
export const LIQ_BEFORE_STOP_MARGIN = 1.5;

export type RiskVerdict = "APPROVED" | "REJECTED";

export interface SpotRiskInput {
  marketType: "SPOT";
  price: number;
  features?: FeatureSet;
  regime?: RegimeAssessment;
  /** Master Phase 13: closed bars (oldest → newest) for structure-based stops. */
  candles?: Candle[];
  /** Master Phase 13: quote volume 24h for the liquidity dimension of the RQS. */
  quoteVolume24h?: number;
}

export interface FuturesRiskInput {
  marketType: "FUTURES";
  price: number;
  /** Requested leverage (1..20). Liquidation distance shrinks as 100/lev %. */
  leverage: number;
  features?: FeatureSet;
  regime?: RegimeAssessment;
  candles?: Candle[];
  quoteVolume24h?: number;
}

export type RiskInput = SpotRiskInput | FuturesRiskInput;

export interface TakeProfitLevel {
  /** R-multiple of the stop distance. */
  r: number;
  price: number;
  /** Fraction of the position exited at this rung. */
  fraction: number;
}

export interface RiskQualityDimension {
  key: string;
  label: string;
  /** 0..100 (higher = safer). null = input unavailable (excluded, never 0). */
  score: number | null;
  weight: number;
  reason: string;
}

export interface RiskQualityScore {
  version: string;
  /** Weighted mean over the AVAILABLE dimensions (0..100); null when none are. */
  score: number | null;
  /** STRONG / ACCEPTABLE / WEAK / UNACCEPTABLE — null when no dimensions. */
  band: "STRONG" | "ACCEPTABLE" | "WEAK" | "UNACCEPTABLE" | null;
  dimensions: RiskQualityDimension[];
  /** Human-readable explanation of the aggregation. */
  explanation: string;
}

export interface RiskPlan {
  /** Absolute stop price. */
  stopLoss: number;
  /** Stop distance from entry (absolute + % of price). */
  stopDistance: number;
  stopDistancePct: number;
  /** Which anchor produced the stop: structure / atr / fallback-prior. */
  stopBasis: "structure" | "atr" | "fallback-prior";
  /** TP1/TP2/TP3 ladder with partial-exit fractions. */
  takeProfits: TakeProfitLevel[];
  /** Fraction-weighted reward R (0.5·1R + 0.3·2R + 0.2·3R = 1.7R). */
  plannedRewardR: number;
  /** Gross R:R using the planned reward (before costs). */
  riskReward: number;
  /** Net R:R after round-trip fees + slippage on both stop and reward legs. */
  riskRewardNet: number;
  /** Round-trip cost as % of price (2×fee + 2×slippage). */
  roundTripCostPct: number;
}

export interface RiskAssessment {
  version: string;
  marketType: "SPOT" | "FUTURES";
  verdict: RiskVerdict;
  /** Machine-readable guard codes — empty when APPROVED. */
  rejects: string[];
  /** Human-readable reasons (always present; explainability, spec §13). */
  reasons: string[];
  /** Planned stop (absolute price). null when rejected or indeterminate. */
  stopLoss: number | null;
  /** TP1 (absolute price) — kept for backward compatibility with v0 consumers. */
  takeProfit: number | null;
  /** Full TP ladder + stop analytics (Master Phase 13). */
  plan: RiskPlan | null;
  /** R:R implied by the plan (fraction-weighted, gross). */
  riskReward: number;
  /** Futures only: liquidation distance % and guard status. */
  liquidationDistancePct: number | null;
  /** Explainable risk quality breakdown (Master Phase 13, 13.9). */
  riskScore: RiskQualityScore | null;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;
const r4 = (x: number): number => Math.round(x * 10000) / 10000;

// ---------------------------------------------------------------------------
// 13.2 — Stop-loss engine
// ---------------------------------------------------------------------------

/**
 * Deterministic stop distance from entry, in absolute price units.
 *
 * Anchor priority (documented, deterministic):
 *   1. structure — the swing extreme over the lookback window buffered by
 *      0.25×ATR, chosen when it is FARTHER than the ATR anchor (more room ⇒
 *      smaller size for the same 1R risk; sizing adapts, risk does not).
 *   2. atr       — ATR_STOP_MULT × ATR(14) from entry.
 *   3. fallback  — the legacy SL_PCT prior when no volatility data exists.
 * The resulting distance is clamped into [MIN_STOP_PCT, MAX_STOP_PCT]%.
 */
export function computeStopDistance(
  side: "LONG" | "SHORT",
  price: number,
  input: { atrAbs?: number | null; candles?: readonly Candle[] },
): { distance: number; basis: RiskPlan["stopBasis"] } {
  const dir = side === "LONG" ? 1 : -1;
  const atrAbs = input.atrAbs != null && Number.isFinite(input.atrAbs) && input.atrAbs > 0 ? input.atrAbs : null;

  const atrDist = atrAbs != null ? ATR_STOP_MULT * atrAbs : null;

  let structureDist: number | null = null;
  if (input.candles && input.candles.length > 0 && atrAbs != null) {
    const window = input.candles.slice(-SWING_LOOKBACK);
    let extreme: number | null = null;
    for (const c of window) {
      const lo = side === "LONG" ? c.low : c.high;
      // Only anchors on the correct side of entry are structurally valid.
      if (Number.isFinite(lo) && lo > 0 && (side === "LONG" ? lo < price : lo > price)) {
        if (extreme === null) extreme = lo;
        else extreme = side === "LONG" ? Math.min(extreme, lo) : Math.max(extreme, lo);
      }
    }
    if (extreme !== null) {
      const d = dir * (price - extreme) + STRUCTURE_BUFFER_ATR_MULT * atrAbs;
      if (Number.isFinite(d) && d > 0) structureDist = d;
    }
  }

  // Prefer the farther valid anchor (structure wins when it gives more room).
  const candidates = [atrDist, structureDist].filter((d): d is number => d !== null);
  let distance: number;
  let basis: RiskPlan["stopBasis"];
  if (candidates.length === 0) {
    distance = price * (SL_PCT / 100);
    basis = "fallback-prior";
  } else {
    distance = Math.max(...candidates);
    basis = structureDist !== null && structureDist >= (atrDist ?? 0) ? "structure" : "atr";
  }

  const minDist = price * (MIN_STOP_PCT / 100);
  const maxDist = price * (MAX_STOP_PCT / 100);
  distance = Math.min(Math.max(distance, minDist), maxDist);
  return { distance, basis };
}

// ---------------------------------------------------------------------------
// 13.3 — Take-profit engine
// ---------------------------------------------------------------------------

/** TP ladder from a stop distance: R-multiples × fractions, correct side of entry. */
export function computeTakeProfits(
  side: "LONG" | "SHORT",
  entry: number,
  stopDistance: number,
): TakeProfitLevel[] {
  const dir = side === "LONG" ? 1 : -1;
  return TP_R_MULTIPLES.map((r, i) => ({
    r,
    price: r4(entry + dir * r * stopDistance),
    fraction: TP_FRACTIONS[i],
  }));
}

/** Round-trip cost (both legs' fees + slippage) as a fraction of price. */
export function roundTripCostPct(): number {
  return 2 * EST_FEES_PCT + 2 * EST_SLIPPAGE_PCT;
}

/**
 * Cost-aware R:R (13.7): the reward leg is reduced and the stop leg is widened
 * by the round-trip execution cost — a conservative, symmetric treatment.
 */
export function netRiskReward(entry: number, stopDistance: number, rewardDistance: number): number {
  if (!(stopDistance > 0) || !Number.isFinite(stopDistance)) return 0; // degenerate: no defined risk
  const cost = entry * roundTripCostPct();
  const rewardNet = rewardDistance - cost;
  const stopNet = stopDistance + cost;
  return stopNet > 0 ? rewardNet / stopNet : 0;
}

// ---------------------------------------------------------------------------
// 13.4 — Position sizing (never from leverage alone)
// ---------------------------------------------------------------------------

export interface PositionPlanInput {
  marketType: "SPOT" | "FUTURES";
  side: "LONG" | "SHORT";
  entry: number;
  stop: number;
  /** Account equity available to the position (realized, quote currency). */
  equity: number;
  /** Risk-per-trade as % of equity (default RISK_PER_TRADE_PCT). */
  riskPerTradePct?: number;
  /** Futures only: requested leverage (clamped to MAX_LEVERAGE_FUTURES). */
  leverage?: number;
  minNotional?: number;
  maxNotional?: number;
}

export interface PositionPlan {
  ok: boolean;
  rejects: string[];
  notes: string[];
  /** Size in base units. */
  qty: number;
  notional: number;
  /** Spot: equals notional (full cash). Futures: notional / leverage. */
  marginReq: number;
  leverage: number;
  /** Quote amount lost if the stop is hit (before costs). */
  riskAmount: number;
  riskPctOfEquity: number;
  stopDistance: number;
  stopDistancePct: number;
  /** True when min/max constraints reduced the size below the 1R target. */
  capped: boolean;
  liquidationDistancePct: number | null;
  /** Futures: true when the liquidation price sits before the stop. */
  liquidationBeforeStop: boolean;
}

/**
 * Deterministic sizing: qty = (equity × risk%) / stopDistance.
 * Spot is capital-capped (no liquidation); futures sizes on margin with a
 * liquidation-before-stop check. Leverage widens notional capacity only —
 * it NEVER increases the risk amount, which is fixed by the stop distance.
 */
export function planPosition(input: PositionPlanInput): PositionPlan {
  const rejects: string[] = [];
  const notes: string[] = [];
  const { marketType, side, entry, stop, equity } = input;

  const base: PositionPlan = {
    ok: false,
    rejects,
    notes,
    qty: 0,
    notional: 0,
    marginReq: 0,
    leverage: 1,
    riskAmount: 0,
    riskPctOfEquity: 0,
    stopDistance: 0,
    stopDistancePct: 0,
    capped: false,
    liquidationDistancePct: null,
    liquidationBeforeStop: false,
  };

  if (!(entry > 0) || !Number.isFinite(entry)) {
    rejects.push("INVALID_ENTRY");
    return base;
  }
  if (!(equity > 0) || !Number.isFinite(equity)) {
    rejects.push("INVALID_EQUITY");
    return base;
  }
  const stopDistance = side === "LONG" ? entry - stop : stop - entry;
  if (!(stopDistance > 0) || !Number.isFinite(stopDistance)) {
    rejects.push("INVALID_STOP_SIDE");
    return base;
  }
  const stopDistancePct = (stopDistance / entry) * 100;
  if (stopDistancePct < MIN_STOP_PCT) {
    rejects.push(`STOP_TOO_TIGHT (< ${MIN_STOP_PCT}% of price)`);
    return base;
  }
  if (stopDistancePct > MAX_STOP_PCT) {
    rejects.push(`STOP_TOO_WIDE (> ${MAX_STOP_PCT}% of price)`);
    return base;
  }

  const riskPct = input.riskPerTradePct ?? RISK_PER_TRADE_PCT;
  const targetRiskAmount = (equity * riskPct) / 100;
  let qty = targetRiskAmount / stopDistance;
  let notional = qty * entry;
  let capped = false;

  if (marketType === "SPOT") {
    const maxNotional = input.maxNotional ?? equity * SPOT_MAX_NOTIONAL_FRACTION;
    if (notional > maxNotional) {
      notional = maxNotional;
      qty = notional / entry;
      capped = true;
      notes.push(
        `Spot capital cap applied: 1R target would need ${(notional / maxNotional).toFixed(2)}× available capital — size reduced, effective risk lowered`,
      );
    }
    const minNotional = input.minNotional ?? MIN_NOTIONAL_QUOTE;
    if (notional < minNotional) {
      rejects.push(`NOTIONAL_BELOW_MIN (${notional.toFixed(2)} < ${minNotional})`);
      return { ...base, stopDistance, stopDistancePct };
    }
    const riskAmount = qty * stopDistance;
    return {
      ...base,
      ok: true,
      qty,
      notional,
      marginReq: notional, // spot commits the full cash
      leverage: 1,
      riskAmount,
      riskPctOfEquity: (riskAmount / equity) * 100,
      stopDistance,
      stopDistancePct,
      capped,
    };
  }

  // --- FUTURES: margin sizing + liquidation-before-stop check ---
  const leverage = Math.max(1, Math.min(MAX_LEVERAGE_FUTURES, input.leverage ?? 1));
  const maxNotional = input.maxNotional ?? equity * leverage;
  if (notional > maxNotional) {
    notional = maxNotional;
    qty = notional / entry;
    capped = true;
    notes.push(
      `Margin cap applied at ${leverage}x: risk target would need more notional than ${leverage}× equity allows — size reduced, effective risk lowered`,
    );
  }
  const marginReq = notional / leverage;
  // LIQUIDATION_ESTIMATE (see LIQUIDATION_MODEL above): linear isolated-margin
  // approximation, NOT a venue liquidation price.
  const liquidationDistancePct = 100 / leverage;
  const liquidationBeforeStop = liquidationDistancePct <= stopDistancePct * LIQ_BEFORE_STOP_MARGIN;
  if (liquidationBeforeStop) {
    rejects.push(
      `LIQUIDATION_BEFORE_STOP (liq ${liquidationDistancePct.toFixed(2)}% ≤ ${LIQ_BEFORE_STOP_MARGIN}× stop ${stopDistancePct.toFixed(2)}% at ${leverage}x)`,
    );
  }
  const minNotional = input.minNotional ?? MIN_NOTIONAL_QUOTE;
  if (notional < minNotional) {
    rejects.push(`NOTIONAL_BELOW_MIN (${notional.toFixed(2)} < ${minNotional})`);
  }
  if (rejects.length > 0) {
    return { ...base, stopDistance, stopDistancePct, liquidationDistancePct, liquidationBeforeStop };
  }
  const riskAmount = qty * stopDistance;
  return {
    ...base,
    ok: true,
    qty,
    notional,
    marginReq,
    leverage,
    riskAmount,
    riskPctOfEquity: (riskAmount / equity) * 100,
    stopDistance,
    stopDistancePct,
    capped,
    liquidationDistancePct,
    liquidationBeforeStop,
  };
}

// ---------------------------------------------------------------------------
// 13.6 — Drawdown / portfolio-level protection (deterministic guards)
// ---------------------------------------------------------------------------

export interface PortfolioRiskInput {
  marketType: "SPOT" | "FUTURES";
  /** Current realized equity (quote). */
  equity: number;
  /** Account high-water mark / starting equity. */
  highWaterEquity: number;
  /** Equity ~24h ago (daily-loss anchor). */
  dayStartEquity: number;
  /** Current consecutive-loss streak (most recent outcomes first). */
  consecutiveLosses: number;
  /** Sum of open-position risk amounts (quote). */
  openRiskAmount: number;
  /** Current ATR% (volatility-spike guard). */
  atrPct?: number;
  /** Data-quality gate result for the latest scan. */
  dataQuality?: "GOOD" | "DEGRADED" | "BAD" | "UNAVAILABLE";
  limits?: Partial<Record<"maxDailyLossPct" | "maxDrawdownPct" | "maxConsecutiveLosses" | "maxTotalOpenRiskPct", number>>;
}

export interface PortfolioRiskAssessment {
  /** Guard codes that BLOCK a new entry. */
  blocked: string[];
  /** Advisory notes that do not block. */
  advisories: string[];
}

/**
 * Deterministic, testable drawdown protection. A new entry is blocked when:
 * the consecutive-loss streak hits the cap, the daily loss exceeds the cap,
 * the rolling drawdown from the high-water mark exceeds the cap, total open
 * risk exceeds the exposure cap, volatility spikes past the market-type ATR
 * cap, or the data-quality gate says BAD.
 */
export function assessPortfolioRisk(input: PortfolioRiskInput): PortfolioRiskAssessment {
  const blocked: string[] = [];
  const advisories: string[] = [];
  const lim = {
    maxDailyLossPct: input.limits?.maxDailyLossPct ?? MAX_DAILY_LOSS_PCT,
    maxDrawdownPct: input.limits?.maxDrawdownPct ?? MAX_DRAWDOWN_PCT,
    maxConsecutiveLosses: input.limits?.maxConsecutiveLosses ?? MAX_CONSECUTIVE_LOSSES,
    maxTotalOpenRiskPct: input.limits?.maxTotalOpenRiskPct ?? MAX_TOTAL_OPEN_RISK_PCT,
  };

  if (input.consecutiveLosses >= lim.maxConsecutiveLosses) {
    blocked.push("CONSECUTIVE_LOSSES");
  }
  const dailyLossPct =
    input.dayStartEquity > 0 ? ((input.dayStartEquity - input.equity) / input.dayStartEquity) * 100 : 0;
  if (dailyLossPct >= lim.maxDailyLossPct) {
    blocked.push("DAILY_LOSS_LIMIT");
  }
  const drawdownPct =
    input.highWaterEquity > 0 ? ((input.highWaterEquity - input.equity) / input.highWaterEquity) * 100 : 0;
  if (drawdownPct >= lim.maxDrawdownPct) {
    blocked.push("MAX_DRAWDOWN");
  }
  const openRiskPct = input.equity > 0 ? (input.openRiskAmount / input.equity) * 100 : 0;
  if (openRiskPct > lim.maxTotalOpenRiskPct) {
    blocked.push("TOTAL_OPEN_RISK");
  }
  const maxAtr = input.marketType === "FUTURES" ? MAX_ATR_PCT_FUTURES : MAX_ATR_PCT;
  if (input.atrPct !== undefined && input.atrPct > maxAtr) {
    blocked.push("VOLATILITY_SPIKE");
  }
  if (input.dataQuality === "BAD") {
    blocked.push("DATA_QUALITY_BAD");
  }
  if (input.dataQuality === "DEGRADED") {
    advisories.push("Data quality DEGRADED — entries allowed but flagged");
  }
  if (input.consecutiveLosses > 0 && input.consecutiveLosses < lim.maxConsecutiveLosses) {
    advisories.push(`${input.consecutiveLosses} consecutive loss(es) — ${lim.maxConsecutiveLosses} halts entries`);
  }
  return { blocked, advisories };
}

// ---------------------------------------------------------------------------
// 13.9 — Risk Quality Score (transparent, per-dimension explainability)
// ---------------------------------------------------------------------------

const RQS_WEIGHTS = {
  stopQuality: 0.2,
  rewardQuality: 0.25,
  volatility: 0.15,
  liquidity: 0.1,
  leverage: 0.1,
  dataQuality: 0.1,
  regimeSuitability: 0.1,
} as const;

/** Bands chosen once, documented: ≥75 STRONG, ≥60 ACCEPTABLE, ≥45 WEAK, else UNACCEPTABLE. */
function rqsBand(score: number): RiskQualityScore["band"] {
  if (score >= 75) return "STRONG";
  if (score >= 60) return "ACCEPTABLE";
  if (score >= 45) return "WEAK";
  return "UNACCEPTABLE";
}

const clamp01 = (x: number): number => Math.max(0, Math.min(100, x));

/**
 * Structured risk assessment with every dimension exposed. Unavailable
 * inputs produce a null score that is EXCLUDED from the weighted mean
 * (renormalized weights) — never silently scored as 0.
 */
export function computeRiskScore(args: {
  marketType: "SPOT" | "FUTURES";
  stopDistancePct: number;
  riskRewardNet: number;
  atrPct?: number;
  quoteVolume24h?: number;
  leverage?: number;
  dataQuality?: "GOOD" | "DEGRADED" | "BAD" | "UNAVAILABLE";
  regime?: RegimeAssessment;
}): RiskQualityScore {
  const dims: RiskQualityDimension[] = [];

  // stopQuality: bell centered on the 0.4–5% band (tighter than 0.4% or
  // wider than MAX_STOP_PCT is structurally rejected upstream anyway).
  {
    const d = args.stopDistancePct;
    let s: number;
    let why: string;
    if (d < MIN_STOP_PCT) {
      s = 20;
      why = `stop ${d.toFixed(2)}% is tighter than the ${MIN_STOP_PCT}% floor — costs dominate`;
    } else if (d <= 5) {
      s = clamp01(100 - Math.abs(d - 2) * 12);
      why = `stop ${d.toFixed(2)}% sits in the healthy 0.4–5% band`;
    } else if (d <= MAX_STOP_PCT) {
      s = clamp01(70 - (d - 5) * 10);
      why = `stop ${d.toFixed(2)}% is wide (5–${MAX_STOP_PCT}%) — slower, size adapts`;
    } else {
      s = 15;
      why = `stop ${d.toFixed(2)}% exceeds the ${MAX_STOP_PCT}% cap`;
    }
    dims.push({ key: "stopQuality", label: "Stop quality", score: r2(s), weight: RQS_WEIGHTS.stopQuality, reason: why });
  }

  // rewardQuality: net R:R vs MIN_RR_NET floor and 2.0 target.
  {
    const rr = args.riskRewardNet;
    const s = clamp01((rr / 2) * 100);
    dims.push({
      key: "rewardQuality",
      label: "Reward quality",
      score: r2(s),
      weight: RQS_WEIGHTS.rewardQuality,
      reason:
        rr < MIN_RR_NET
          ? `net R:R ${rr.toFixed(2)} below the ${MIN_RR_NET} floor after costs`
          : `net R:R ${rr.toFixed(2)} after round-trip costs (2.0 = full marks)`,
    });
  }

  // volatility: lower ATR% is safer, floor at half the cap.
  if (args.atrPct !== undefined) {
    const cap = args.marketType === "FUTURES" ? MAX_ATR_PCT_FUTURES : MAX_ATR_PCT;
    const s = clamp01(100 - Math.max(0, args.atrPct - cap / 2) * (100 / (cap / 2)) * 0.5);
    dims.push({
      key: "volatility",
      label: "Volatility",
      score: r2(s),
      weight: RQS_WEIGHTS.volatility,
      reason: `ATR ${args.atrPct.toFixed(2)}% vs ${cap}% entry cap (market type ${args.marketType})`,
    });
  } else {
    dims.push({
      key: "volatility",
      label: "Volatility",
      score: null,
      weight: RQS_WEIGHTS.volatility,
      reason: "ATR unavailable — excluded from the score, not assumed zero",
    });
  }

  // liquidity: log-scaled quote volume against a 10M-quote reference.
  if (args.quoteVolume24h !== undefined && args.quoteVolume24h > 0) {
    const s = clamp01((Math.log10(args.quoteVolume24h) / Math.log10(10_000_000)) * 100);
    dims.push({
      key: "liquidity",
      label: "Liquidity",
      score: r2(s),
      weight: RQS_WEIGHTS.liquidity,
      reason: `24h quote volume ${Math.round(args.quoteVolume24h).toLocaleString("en-US")} (log-scaled, 10M reference)`,
    });
  } else {
    dims.push({
      key: "liquidity",
      label: "Liquidity",
      score: null,
      weight: RQS_WEIGHTS.liquidity,
      reason: "24h volume unavailable — excluded from the score",
    });
  }

  // leverage: futures only — 1x is safest, MAX_LEVERAGE_FUTURES worst. Spot is
  // structurally 100 (no leverage risk exists).
  if (args.marketType === "FUTURES") {
    const lev = args.leverage ?? 1;
    const s = clamp01(100 - ((lev - 1) / (MAX_LEVERAGE_FUTURES - 1)) * 100);
    dims.push({
      key: "leverage",
      label: "Leverage",
      score: r2(s),
      weight: RQS_WEIGHTS.leverage,
      reason: `${lev}x leverage (1x safest, ${MAX_LEVERAGE_FUTURES}x = 0)`,
    });
  } else {
    dims.push({
      key: "leverage",
      label: "Leverage",
      score: 100,
      weight: RQS_WEIGHTS.leverage,
      reason: "Spot: no leverage or liquidation risk",
    });
  }

  // dataQuality: GOOD 100 / DEGRADED 55 / UNAVAILABLE 50 / BAD 0.
  if (args.dataQuality !== undefined) {
    const table: Record<string, [number, string]> = {
      GOOD: [100, "scan passed the data-quality gate"],
      DEGRADED: [55, "scan DEGRADED — some inputs failed the quality gate"],
      UNAVAILABLE: [50, "data-quality report unavailable"],
      BAD: [0, "scan BAD — too many invalid inputs"],
    };
    const [s, why] = table[args.dataQuality] ?? [50, "unknown data-quality state"];
    dims.push({ key: "dataQuality", label: "Data quality", score: s, weight: RQS_WEIGHTS.dataQuality, reason: why });
  } else {
    dims.push({
      key: "dataQuality",
      label: "Data quality",
      score: null,
      weight: RQS_WEIGHTS.dataQuality,
      reason: "data-quality report not supplied — excluded from the score",
    });
  }

  // regimeSuitability: directional regime alignment + confidence.
  if (args.regime && args.regime.regime !== "UNKNOWN") {
    let s: number;
    let why: string;
    if (args.regime.regime === "RANGING") {
      s = 45;
      why = "RANGING regime — directional entries de-prioritized";
    } else {
      s = clamp01(50 + args.regime.confidence * 50);
      why = `regime ${args.regime.regime} at confidence ${args.regime.confidence.toFixed(2)}`;
    }
    dims.push({
      key: "regimeSuitability",
      label: "Regime suitability",
      score: r2(s),
      weight: RQS_WEIGHTS.regimeSuitability,
      reason: why,
    });
  } else {
    dims.push({
      key: "regimeSuitability",
      label: "Regime suitability",
      score: null,
      weight: RQS_WEIGHTS.regimeSuitability,
      reason: "regime UNKNOWN — excluded from the score",
    });
  }

  const available = dims.filter((d) => d.score !== null);
  const weightSum = available.reduce((acc, d) => acc + d.weight, 0);
  const score =
    weightSum > 0 ? available.reduce((acc, d) => acc + (d.score as number) * d.weight, 0) / weightSum : null;
  const excluded = dims.length - available.length;
  return {
    version: RISK_VERSION,
    score: score !== null ? r2(score) : null,
    band: score !== null ? rqsBand(score) : null,
    dimensions: dims,
    explanation:
      score === null
        ? "No risk dimensions were available to score."
        : `Weighted mean over ${available.length}/${dims.length} available dimensions` +
          (excluded > 0 ? ` (${excluded} excluded — inputs unavailable, never assumed zero)` : "") +
          `. Band thresholds: ≥75 STRONG, ≥60 ACCEPTABLE, ≥45 WEAK, else UNACCEPTABLE.`,
  };
}

// ---------------------------------------------------------------------------
// assessRisk — the v0 entry point, extended in place (API-compatible)
// ---------------------------------------------------------------------------

/**
 * Evaluate a trade proposal. `side` is the engine's directional verdict
 * (LONG/SHORT trade; HOLD/EXIT/NEUTRAL are never "approved" as entries).
 * Master Phase 13: the stop is now structure/ATR-derived (not a fixed %),
 * the TP ladder is computed, and the RQS is attached — while the verdict
 * semantics (guards → REJECTED veto on entries) are preserved.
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

  // --- Stop / TP plan (13.2 + 13.3) ---
  let stopLoss: number | null = null;
  let takeProfit: number | null = null;
  let plan: RiskPlan | null = null;
  if (directional && Number.isFinite(price) && price > 0) {
    const atrAbs =
      atrPct !== undefined && price > 0 ? (atrPct / 100) * price : null;
    const { distance, basis } = computeStopDistance(side, price, {
      atrAbs,
      candles: input.candles,
    });
    stopLoss = r2(side === "LONG" ? price - distance : price + distance);
    const tps = computeTakeProfits(side, price, distance);
    takeProfit = tps[0].price; // backward-compatible field = TP1
    const rewardDistance = tps.reduce((acc, t) => acc + t.fraction * t.r * distance, 0);
    const rrNet = netRiskReward(price, distance, rewardDistance);
    plan = {
      stopLoss,
      stopDistance: r4(distance),
      stopDistancePct: r2((distance / price) * 100),
      stopBasis: basis,
      takeProfits: tps,
      plannedRewardR: r2(rewardDistance / distance),
      riskReward: r2(rewardDistance / distance),
      riskRewardNet: r2(rrNet),
      roundTripCostPct: r4(roundTripCostPct() * 100),
    };
    reasons.push(
      `SL ${plan.stopDistancePct.toFixed(2)}% (${basis}) → stop ${stopLoss}; TP ladder ${tps
        .map((t) => `${t.r}R@${t.price}(${Math.round(t.fraction * 100)}%)`)
        .join(" ")}`,
    );
    if (directional && plan.riskRewardNet < MIN_RR_NET) {
      reasons.push(
        `Advisory: net R:R ${plan.riskRewardNet.toFixed(2)} below the ${MIN_RR_NET} floor after round-trip costs`,
      );
    }
  }

  // --- Futures: leverage, liquidation proximity + liquidation-before-stop ---
  let liquidationDistancePct: number | null = null;
  let leverageUsed: number | undefined;
  if (input.marketType === "FUTURES") {
    const lev = Math.max(1, Math.min(MAX_LEVERAGE, input.leverage || 1));
    leverageUsed = lev;
    liquidationDistancePct = 100 / lev;
    if (directional && liquidationDistancePct <= LIQ_PROXIMITY_GUARD_PCT) {
      rejects.push("LIQUIDATION_PROXIMITY");
      reasons.push(
        `Liquidation distance ${liquidationDistancePct.toFixed(2)}% of price at ${lev}x leverage — below the ${LIQ_PROXIMITY_GUARD_PCT}% guard`,
      );
    } else if (directional) {
      reasons.push(
        `Liquidation distance ${liquidationDistancePct.toFixed(2)}% at ${lev}x (guard ${LIQ_PROXIMITY_GUARD_PCT}%)`,
      );
    }
    // Master Phase 13, 13.8: the stop must fire long before liquidation.
    if (directional && plan) {
      const liq = liquidationDistancePct;
      if (liq <= plan.stopDistancePct * LIQ_BEFORE_STOP_MARGIN) {
        rejects.push("LIQUIDATION_BEFORE_STOP");
        reasons.push(
          `Liquidation (${liq.toFixed(2)}%) would trigger before/at ${LIQ_BEFORE_STOP_MARGIN}× the stop distance (${plan.stopDistancePct.toFixed(2)}%) at ${lev}x — reduce leverage`,
        );
      }
    }
  }

  const verdict: RiskVerdict = directional && rejects.length === 0 ? "APPROVED" : "REJECTED";
  if (!directional) {
    reasons.push(`Side ${side} is not an entry — risk approval not applicable`);
  }

  // --- 13.9 RQS (computed for directional candidates; explainability only) ---
  const riskScore = directional
    ? computeRiskScore({
        marketType: input.marketType,
        stopDistancePct: plan?.stopDistancePct ?? SL_PCT,
        riskRewardNet: plan?.riskRewardNet ?? 0,
        atrPct,
        quoteVolume24h: input.quoteVolume24h,
        leverage: leverageUsed,
        regime: input.regime,
      })
    : null;

  return {
    version: RISK_VERSION,
    marketType: input.marketType,
    verdict,
    rejects,
    reasons,
    stopLoss,
    takeProfit,
    plan,
    riskReward: plan ? plan.riskReward : 1.5, // v0 TP_R prior when no plan exists
    liquidationDistancePct,
    riskScore,
  };
}
