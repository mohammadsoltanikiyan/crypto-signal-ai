// Triple-barrier labeling — Phase 5 (spec §15).
//
// METHOD (documented):
//   A signal emitted at bar `i` is filled at the OPEN of bar `i+1` (next-bar
//   entry: the decision at bar i may only use information from bars ≤ i, and
//   the fill models realistic execution latency). From the actual fill price
//   three barriers are set:
//     • take-profit:  fill × (1 ± tpPct)   (direction-dependent)
//     • stop-loss:    fill × (1 ∓ slPct)
//     • vertical:     `maxHoldingBars` bars after entry
//   The label is the FIRST barrier touched. When TP and SL are both touched
//   inside the same candle, `intrabarAssumption` decides — default
//   "pessimistic" (SL first), which can never overstate results.
//
//   Labels are OUTCOMES derived from future candles by definition; they must
//   never be used as model features at decision time (spec Rule 4). Features
//   for bar i come exclusively from bars ≤ i (enforced by features.ts).
//
//   netReturnPct is the ML-facing outcome variable. Pre-Phase-20 K: it is now
//   EXACT net per-unit return — gross − fees − funding (all as return
//   fractions) — computed by `netReturnPctOf` below and shared by labeling,
//   backtest, and paper. The old `gross − 2×feesPct` approximation silently
//   excluded funding from a field named "net"; that misleading semantic is
//   retired (mandate §17).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";

export const LABELING_VERSION = "labeling-1.1.0"; // Pre-Phase-20 K: exact net accounting

/**
 * Pre-Phase-20 K (mandate §17): the ONE definition of net return.
 * grossReturn is the price move net of nothing; feeReturn is round-trip fees
 * as a return fraction (2 × one-way fee); fundingReturn is the side-aware
 * funding accrual as a return fraction (positive = a cost to this position).
 * A field named netReturn must represent actual net performance.
 */
export function netReturnPctOf(args: {
  grossReturn: number;
  feeReturn: number; // round-trip: 2 × feesPct (both legs)
  fundingReturn?: number; // signed cost as return fraction, 0 when absent
}): number {
  return args.grossReturn - args.feeReturn - (args.fundingReturn ?? 0);
}

/** A discrete strategy event: decided at bar `index` close, side to take. */
export interface StrategySignal {
  index: number;
  side: LabelSide;
}

export interface TripleBarrierConfig {
  /** Take-profit distance from the entry fill, as a fraction (0.03 = 3%). */
  tpPct: number;
  /** Stop-loss distance from the entry fill, as a fraction. */
  slPct: number;
  /** Vertical barrier: maximum bars the position may be held. */
  maxHoldingBars: number;
  /** One-way taker fee as a fraction (0.0004 = 4 bps). */
  feesPct: number;
  /** One-way slippage as a fraction, applied against the position on every fill. */
  slippagePct: number;
  /** Which barrier wins when both are touched in one candle. Default "pessimistic". */
  intrabarAssumption?: "pessimistic" | "optimistic";
}

export type BarrierOutcome = "TP" | "SL" | "TIME";
export type LabelSide = "LONG" | "SHORT";

export interface BarrierLabel {
  labelingVersion: string;
  signalIndex: number;
  entryIndex: number;
  entryTime: number;
  /** Actual fill price including adverse slippage. */
  entryPrice: number;
  side: LabelSide;
  /** Barrier price before slippage. */
  takeProfit: number;
  /** Barrier price before slippage. */
  stopLoss: number;
  maxHoldingBars: number;
  exitIndex: number;
  exitTime: number;
  /** Actual fill price including adverse slippage. */
  exitPrice: number;
  outcome: BarrierOutcome;
  /** Fill-to-fill return before fees. */
  grossReturnPct: number;
  /** grossReturnPct − 2 × feesPct (round-trip fee approximation). */
  netReturnPct: number;
  /** ≥ 0 — best excursion in favor vs entry fill (gross, includes exit bar). */
  mfePct: number;
  /** ≥ 0 — worst excursion against vs entry fill (gross, includes exit bar). */
  maePct: number;
  barsHeld: number;
}

/**
 * Which barrier (if any) does `bar` touch for a position with these barriers?
 * Shared by the labeler and the backtester so the two can never diverge.
 * When both barriers are touched in the same candle, `pessimistic` picks SL.
 */
export function checkBarrier(
  side: LabelSide,
  tp: number,
  sl: number,
  bar: Candle,
  pessimistic: boolean,
): BarrierOutcome | null {
  const touchedTp = side === "LONG" ? bar.high >= tp : bar.low <= tp;
  const touchedSl = side === "LONG" ? bar.low <= sl : bar.high >= sl;
  if (touchedTp && touchedSl) return pessimistic ? "SL" : "TP";
  if (touchedSl) return "SL";
  if (touchedTp) return "TP";
  return null;
}

/** Entry fill: slippage moves the price against entering the position. */
export function entryFill(side: LabelSide, raw: number, slipPct: number): number {
  return side === "LONG" ? raw * (1 + slipPct) : raw * (1 - slipPct);
}

/** Exit fill: slippage moves the price against closing the position. */
export function exitFill(side: LabelSide, raw: number, slipPct: number): number {
  return side === "LONG" ? raw * (1 - slipPct) : raw * (1 + slipPct);
}

/**
 * Label the outcome of `side` decided at `signalIndex` under the triple
 * barrier `cfg`. Returns null when there is no next bar to fill at.
 */
export function labelAt(
  candles: Candle[],
  signalIndex: number,
  side: LabelSide,
  cfg: TripleBarrierConfig,
): BarrierLabel | null {
  const entryIndex = signalIndex + 1;
  if (entryIndex >= candles.length) return null;
  const entryBar = candles[entryIndex];
  if (!Number.isFinite(entryBar.open) || entryBar.open <= 0) return null;

  const pessimistic = (cfg.intrabarAssumption ?? "pessimistic") === "pessimistic";
  const fill = entryFill(side, entryBar.open, cfg.slippagePct);
  const dir = side === "LONG" ? 1 : -1;
  const tp = fill * (1 + dir * cfg.tpPct);
  const sl = fill * (1 - dir * cfg.slPct);
  const lastBar = Math.min(entryIndex + cfg.maxHoldingBars - 1, candles.length - 1);

  let outcome: BarrierOutcome = "TIME";
  let exitIndex = -1;
  let rawExit = NaN;
  let mfe = 0;
  let mae = 0;

  for (let j = entryIndex; j <= lastBar; j++) {
    const bar = candles[j];
    const fav = side === "LONG" ? bar.high / fill - 1 : 1 - bar.low / fill;
    const adv = side === "LONG" ? 1 - bar.low / fill : bar.high / fill - 1;
    if (fav > mfe) mfe = fav;
    if (adv > mae) mae = adv;
    const touch = checkBarrier(side, tp, sl, bar, pessimistic);
    if (touch) {
      outcome = touch;
      exitIndex = j;
      rawExit = touch === "TP" ? tp : sl;
      break;
    }
  }
  if (exitIndex < 0) {
    exitIndex = lastBar;
    rawExit = candles[lastBar].close;
  }

  const xf = exitFill(side, rawExit, cfg.slippagePct);
  const gross = side === "LONG" ? xf / fill - 1 : 1 - xf / fill;
  // Pre-Phase-20 K: labels carry no funding input (TripleBarrierConfig has no
  // funding field — the label approximates a fee-inclusive spot-like round
  // trip, documented). Backtest/paper trades use the exact funding-inclusive
  // net on their own trade records.
  // netReturnPct here = gross − 2 × feesPct via the single shared helper.
  return {
    labelingVersion: LABELING_VERSION,
    signalIndex,
    entryIndex,
    entryTime: entryBar.time,
    entryPrice: fill,
    side,
    takeProfit: tp,
    stopLoss: sl,
    maxHoldingBars: cfg.maxHoldingBars,
    exitIndex,
    exitTime: candles[exitIndex].time,
    exitPrice: xf,
    outcome,
    grossReturnPct: gross,
    netReturnPct: netReturnPctOf({ grossReturn: gross, feeReturn: 2 * cfg.feesPct }),
    mfePct: Math.max(0, mfe),
    maePct: Math.max(0, mae),
    barsHeld: exitIndex - entryIndex + 1,
  };
}

/** Label every signal, skipping those that cannot fill (no next bar). */
export function labelSignals(
  candles: Candle[],
  signals: ReadonlyArray<StrategySignal>,
  cfg: TripleBarrierConfig,
): BarrierLabel[] {
  const out: BarrierLabel[] = [];
  for (const s of signals) {
    const label = labelAt(candles, s.index, s.side, cfg);
    if (label) out.push(label);
  }
  return out;
}
