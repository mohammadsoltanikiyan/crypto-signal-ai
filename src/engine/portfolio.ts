// Paper-trading engine — Phase 9 (spec §25, debt T6: no portfolio/paper-trading).
//
// EXECUTION MODEL (documented, shared with the backtester):
//   • Entry fill = signal price with adverse slippage (entryFill from
//     labeling.ts — the SAME function the backtester uses, so paper results
//     and backtests can never diverge).
//   • Barriers (TP/SL) are absolute prices: the risk engine's approved levels
//     when present, otherwise the SL_PCT/TP_R priors derived from the fill.
//   • Settlement walks candles strictly after the entry anchor: intrabar
//     TP/SL via checkBarrier (pessimistic when both touched in one bar),
//     TIME exit at the close of the maxHoldingBars-th bar. A position still
//     open at the end of the data stays OPEN — live paper positions are not
//     force-closed (unlike a backtest window boundary).
//   • Accounting is quote-currency exact: fees on entry+exit notional,
//     funding per 8h fraction of notional per held bar (0 when not modeled —
//     the app does not fetch per-position funding rates and says so).
//
// Pure module — deterministic, unit-testable, no environment reads.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import {
  checkBarrier,
  entryFill,
  exitFill,
  type BarrierOutcome,
  type LabelSide,
} from "./labeling";

export const PAPER_VERSION = "paper-1.0.0";

// --- Documented priors (spec §8: explicit, versioned, NOT empirically tuned) ---
/** One-way taker fee as a fraction of notional (4 bps). */
export const PAPER_FEES_PCT = 0.0004;
/** One-way adverse slippage as a fraction (5 bps), applied on every fill. */
export const PAPER_SLIPPAGE_PCT = 0.0005;
/** Fraction of current account equity committed per position (spot cash / futures margin basis). */
export const PAPER_POSITION_FRACTION = 0.1;
/** Futures notional multiplier on the committed fraction. */
export const PAPER_DEFAULT_LEVERAGE = 3;
/** Vertical barrier: max bars a paper position may be held. */
export const PAPER_MAX_HOLDING_BARS = 24;
/** Max concurrently open paper positions per account. */
export const PAPER_MAX_OPEN_POSITIONS = 5;
/** Cap on total committed margin as a fraction of equity (portfolio guard). */
export const PAPER_MARGIN_USE_CAP = 0.8;

export type PaperExitOutcome = BarrierOutcome | "MANUAL" | "OPEN";

export interface PaperEntryInput {
  side: LabelSide;
  /** Raw market price at decision time (pre-slippage). */
  price: number;
  /** Risk-engine-approved absolute levels when available. */
  stopLoss?: number | null;
  takeProfit?: number | null;
  marketType: "SPOT" | "FUTURES";
  /** Futures only; clamped to >= 1. Spot is always 1. */
  leverage?: number;
  /** Marked-to-market account equity (realized) at entry. */
  equity: number;
  positionFraction?: number;
  slippagePct?: number;
  /**
   * Master Phase 13: when supplied, the notional comes from the risk engine's
   * position sizer (equity × risk% ÷ stop distance) instead of the flat
   * equity fraction. Sizing never derives from leverage alone.
   */
  notionalOverride?: number;
}

export interface PaperEntryPlan {
  side: LabelSide;
  marketType: "SPOT" | "FUTURES";
  /** Actual entry fill including adverse slippage. */
  fill: number;
  qty: number;
  notional: number;
  /** Margin committed (spot: the full notional; futures: notional / leverage). */
  marginReq: number;
  leverage: number;
  tp: number;
  sl: number;
  /** True when the risk-approved levels were unusable and priors were applied. */
  usedPriorLevels: boolean;
  priorNote: string | null;
}

/** Plan a paper entry: size, fill, barriers. Throws on nonsensical inputs. */
export function planPaperEntry(input: PaperEntryInput): PaperEntryPlan {
  const { side, price, marketType, equity } = input;
  if (!(price > 0) || !Number.isFinite(price)) throw new Error("Invalid entry price");
  if (!(equity > 0)) throw new Error("Account equity must be > 0 to open a paper position");

  const fraction = input.positionFraction ?? PAPER_POSITION_FRACTION;
  const leverage = marketType === "FUTURES" ? Math.max(1, input.leverage ?? PAPER_DEFAULT_LEVERAGE) : 1;
  const slip = input.slippagePct ?? PAPER_SLIPPAGE_PCT;

  const fill = entryFill(side, price, slip);
  const override = input.notionalOverride;
  const notional =
    override !== undefined && Number.isFinite(override) && override > 0
      ? override
      : equity * fraction * leverage;
  const qty = notional / fill;

  // Risk-approved absolute levels win when they sit on the correct side of the
  // fill; otherwise derive from the SL_PCT-style priors relative to the fill.
  const tpOk =
    input.takeProfit != null &&
    Number.isFinite(input.takeProfit) &&
    (side === "LONG" ? input.takeProfit > fill : input.takeProfit < fill);
  const slOk =
    input.stopLoss != null &&
    Number.isFinite(input.stopLoss) &&
    input.stopLoss > 0 &&
    (side === "LONG" ? input.stopLoss < fill : input.stopLoss > fill);

  const dir = side === "LONG" ? 1 : -1;
  // Prior level convention matches risk.ts: SL 2% of price, TP 1.5R.
  const sl = slOk ? (input.stopLoss as number) : fill * (1 - dir * 0.02);
  const tp = tpOk ? (input.takeProfit as number) : fill * (1 + dir * 0.03);
  const usedPriorLevels = !tpOk || !slOk;
  const priorNote = usedPriorLevels
    ? `Risk-approved levels incomplete — applied priors SL 2% / TP 3% from the fill (${sl.toFixed(4)} / ${tp.toFixed(4)})`
    : null;

  return {
    side,
    marketType,
    fill,
    qty,
    notional,
    marginReq: notional / leverage,
    leverage,
    tp,
    sl,
    usedPriorLevels,
    priorNote,
  };
}

/** Margin currently committed by open positions (quote currency). */
export function committedMargin(margins: readonly number[]): number {
  return margins.reduce((a, m) => a + m, 0);
}

/**
 * Portfolio guard: a new entry is allowed only when the count cap and the
 * margin-use cap both hold. Returns the rejecting guard codes (empty = ok).
 */
export function entryGuards(
  openCount: number,
  openMargins: readonly number[],
  equity: number,
  newMarginReq: number,
): string[] {
  const rejects: string[] = [];
  if (openCount >= PAPER_MAX_OPEN_POSITIONS) {
    rejects.push("MAX_OPEN_POSITIONS");
  }
  const used = committedMargin(openMargins);
  if (equity > 0 && (used + newMarginReq) / equity > PAPER_MARGIN_USE_CAP) {
    rejects.push("MARGIN_USE_CAP");
  }
  return rejects;
}

export interface PaperPositionSpec {
  side: LabelSide;
  /** Actual entry fill including adverse slippage. */
  entryPrice: number;
  qty: number;
  notional: number;
  leverage: number;
  tp: number;
  sl: number;
  maxHoldingBars: number;
  /** Entry anchor timestamp (ms). Evaluation starts at the first bar strictly after it. */
  entryTime: number;
  feesPct: number;
  slippagePct: number;
  /** Per-8h funding fraction; 0 = funding not modeled (disclosed in the UI). */
  fundingPctPer8h?: number;
  barMs: number;
}

export interface PaperSettlement {
  outcome: PaperExitOutcome;
  exitIndex: number | null;
  exitTime: number | null;
  /** Actual exit fill including adverse slippage (null while open). */
  exitPrice: number | null;
  grossReturnPct: number | null;
  /** ML-facing approximation: gross − 2 × feesPct (same convention as labeling.ts). */
  netReturnPct: number | null;
  mfePct: number;
  maePct: number;
  barsHeld: number;
  feesQuote: number | null;
  fundingPaid: number | null;
  /** Realized quote PnL incl. fees and funding (null while open). */
  pnlQuote: number | null;
  /** Mark-to-market quote PnL at the last seen close (0 when closed). */
  unrealizedPnlQuote: number;
  /** Last evaluated bar close (for unrealized attribution). */
  lastPrice: number | null;
}

function unrealized(p: PaperPositionSpec, price: number): number {
  return p.side === "LONG" ? (price - p.entryPrice) * p.qty : (p.entryPrice - price) * p.qty;
}

/**
 * Walk the candles after the entry anchor and settle the position under the
 * shared barrier semantics. Positions whose barriers never trigger (or whose
 * window has no data yet) come back OPEN with mark-to-market at the last close.
 */
export function settlePaperPosition(
  candles: readonly Candle[],
  pos: PaperPositionSpec,
): PaperSettlement {
  if (!(pos.entryPrice > 0)) throw new Error("Invalid entry price");
  const pessimistic = true; // shared with the backtester default
  const fundingPerBarPct = ((pos.fundingPctPer8h ?? 0) * pos.barMs) / (8 * 3_600_000);

  const startIdx = candles.findIndex((c) => c.time > pos.entryTime);
  if (startIdx < 0) {
    // No bar after the entry anchor yet.
    const last = candles.length ? candles[candles.length - 1] : null;
    return {
      outcome: "OPEN",
      exitIndex: null,
      exitTime: null,
      exitPrice: null,
      grossReturnPct: null,
      netReturnPct: null,
      mfePct: 0,
      maePct: 0,
      barsHeld: 0,
      feesQuote: null,
      fundingPaid: null,
      pnlQuote: null,
      unrealizedPnlQuote: last ? unrealized(pos, last.close) : 0,
      lastPrice: last?.close ?? null,
    };
  }

  let mfe = 0;
  let mae = 0;
  let outcome: PaperExitOutcome = "OPEN";
  let exitIdx = -1;
  let rawExit = NaN;

  for (let j = startIdx; j < candles.length; j++) {
    const bar = candles[j];
    const fav = pos.side === "LONG" ? bar.high / pos.entryPrice - 1 : 1 - bar.low / pos.entryPrice;
    const adv = pos.side === "LONG" ? 1 - bar.low / pos.entryPrice : bar.high / pos.entryPrice - 1;
    if (fav > mfe) mfe = fav;
    if (adv > mae) mae = adv;

    const barsHeld = j - startIdx + 1;
    const touch = checkBarrier(pos.side, pos.tp, pos.sl, bar, pessimistic);
    if (touch) {
      outcome = touch;
      exitIdx = j;
      rawExit = touch === "TP" ? pos.tp : pos.sl;
      break;
    }
    if (barsHeld >= pos.maxHoldingBars) {
      outcome = "TIME";
      exitIdx = j;
      rawExit = bar.close;
      break;
    }
  }

  if (outcome === "OPEN") {
    const lastIdx = candles.length - 1;
    const last = candles[lastIdx];
    return {
      outcome: "OPEN",
      exitIndex: null,
      exitTime: null,
      exitPrice: null,
      grossReturnPct: null,
      netReturnPct: null,
      mfePct: Math.max(0, mfe),
      maePct: Math.max(0, mae),
      barsHeld: lastIdx - startIdx + 1,
      feesQuote: null,
      fundingPaid: null,
      pnlQuote: null,
      unrealizedPnlQuote: unrealized(pos, last.close),
      lastPrice: last.close,
    };
  }

  const exitBar = candles[exitIdx];
  // TP/SL/TIME all exit at a barrier or close price with adverse slippage —
  // identical to the backtester. MANUAL exits go through closePaperPosition.
  const xf = exitFill(pos.side, rawExit, pos.slippagePct);
  const exitNotional = pos.qty * xf;
  const feesQuote = pos.feesPct * (pos.notional + exitNotional);
  const barsHeld = exitIdx - startIdx + 1;
  const fundingPaid = fundingPerBarPct * pos.notional * barsHeld;
  const grossQuote =
    pos.side === "LONG" ? (xf - pos.entryPrice) * pos.qty : (pos.entryPrice - xf) * pos.qty;
  const grossReturnPct = pos.side === "LONG" ? xf / pos.entryPrice - 1 : 1 - xf / pos.entryPrice;

  return {
    outcome,
    exitIndex: exitIdx,
    exitTime: exitBar.time,
    exitPrice: xf,
    grossReturnPct,
    netReturnPct: grossReturnPct - 2 * pos.feesPct,
    mfePct: Math.max(0, mfe),
    maePct: Math.max(0, mae),
    barsHeld,
    feesQuote,
    fundingPaid,
    pnlQuote: grossQuote - feesQuote - fundingPaid,
    unrealizedPnlQuote: 0,
    lastPrice: exitBar.close,
  };
}

/** Manual close fill: the chosen price with adverse slippage, shared semantics. */
export function manualExitFill(side: LabelSide, raw: number, slippagePct: number): number {
  return exitFill(side, raw, slippagePct);
}
