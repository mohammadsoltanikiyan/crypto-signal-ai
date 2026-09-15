// Event-driven backtester — Phase 5 (spec §16).
//
// EXECUTION MODEL (documented, all assumptions configurable):
//   • Signals fire at bar close i; fills happen at the OPEN of bar i+1.
//   • TP/SL evaluated intrabar on every bar including the entry bar; when both
//     are touched in one candle, `intrabarAssumption` applies (default
//     pessimistic → SL). Barrier semantics are SHARED with labeling.ts via
//     checkBarrier/entryFill/exitFill so labels and trades can never diverge.
//   • TIME exit at the close of the last permitted bar (maxHoldingBars).
//   • Any position still open at the end of the data is force-closed at the
//     final close (the backtest window ends; nothing is left phantom-open).
//   • Fees are charged on entry and exit notional; slippage is adverse on
//     every fill. Funding (futures) is settled at exit as
//     fundingPctPer8h × (barMs / 8h) × barsHeld × entry notional.
//   • Position sizing: notional = equity × positionFraction × leverage at
//     fill time (fraction is per position). Equity ≤ 0 stops new entries.
//   • With maxConcurrent > 1 several positions may be open; signals that fire
//     while capacity is full EXPIRE (no queueing — spec §16 signal expiration).
//   • Equity is marked to market per bar: cash + Σ unrealized at close.
//     Accounting is quote-currency exact. BarrierLabel.netReturnPct remains
//     the ML-facing approximation (gross − 2 × feesPct) — see labeling.ts.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import {
  checkBarrier,
  entryFill,
  exitFill,
  LABELING_VERSION,
  netReturnPctOf,
  type BarrierOutcome,
  type LabelSide,
  type StrategySignal,
  type TripleBarrierConfig,
} from "./labeling";

export const BACKTEST_VERSION = "backtest-1.1.0"; // Pre-Phase-20 I/J/K: sizing model + exact net
const MS_PER_YEAR = 365 * 24 * 3_600_000;
const MS_PER_8H = 8 * 3_600_000;

export interface BacktestConfig extends TripleBarrierConfig {
  initialCapital: number;
  /** Fraction of current equity committed per position, (0, 1]. */
  positionFraction: number;
  /** 1 = spot. Futures > 1. */
  leverage: number;
  /**
   * Pre-Phase-20 I (mandate §15): position-sizing model. "FRACTION" (legacy,
   * default) commits equity × positionFraction × leverage regardless of stop
   * distance. "RISK" commits exactly the amount that loses riskPerTradePct of
   * equity if the stop is hit — the SAME sizing model the Risk Engine uses for
   * paper entries (single authoritative definition of realistic sizing), with
   * the R:R-implied stop when the signal lacks one. NOT_PRACTICAL if the stop
   * distance would demand more than positionFraction × leverage (capped there,
   * disclosed in sizingCapped).
   */
  sizingModel?: "FRACTION" | "RISK";
  /** Risk-per-trade as % of equity for sizingModel "RISK" (default 1%). */
  riskPerTradePct?: number;
  /** Set when a RISK-sized entry hit the notional cap (disclosed per trade). */
  sizingCapped?: boolean;
  /** Candle interval in ms — drives annualization and funding accrual. */
  barMs: number;
  /** Futures funding rate per 8h as a fraction; default 0. */
  fundingPctPer8h?: number;
  /** Default 1 (single position). */
  maxConcurrent?: number;
}

export interface BacktestTrade {
  labelingVersion: string;
  signalIndex: number;
  entryIndex: number;
  entryTime: number;
  entryPrice: number;
  side: LabelSide;
  takeProfit: number;
  stopLoss: number;
  maxHoldingBars: number;
  exitIndex: number;
  exitTime: number;
  exitPrice: number;
  outcome: BarrierOutcome;
  grossReturnPct: number;
  netReturnPct: number;
  mfePct: number;
  maePct: number;
  barsHeld: number;
  /** Pre-Phase-20 I: true when RISK sizing hit the positionFraction×leverage cap. */
  sizingCapped: boolean;
  /** Entry notional (margin × leverage basis). */
  notional: number;
  qty: number;
  feesQuote: number;
  fundingPaid: number;
  /** Realized quote PnL added to equity at exit (exact accounting). */
  pnlQuote: number;
}

export interface BacktestMetrics {
  totalReturnPct: number;
  cagrPct: number | null;
  maxDrawdownPct: number;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  tradeCount: number;
  winRate: number;
  avgWinPct: number;
  avgLossPct: number;
  /** null when there are no losing trades (Infinity is not JSON-safe). */
  profitFactor: number | null;
  expectancyPct: number;
  totalFeesQuote: number;
  totalFundingQuote: number;
  /** Total entry notional traded / initial capital. */
  turnoverX: number;
}

export interface BacktestResult {
  backtestVersion: string;
  labelingVersion: string;
  initialCapital: number;
  finalEquity: number;
  equityCurve: number[];
  trades: BacktestTrade[];
  metrics: BacktestMetrics;
  /** Pre-Phase-20 I: the sizing model actually used (config echo). */
  sizingModel: "FRACTION" | "RISK";
}

interface OpenPosition {
  side: LabelSide;
  qty: number;
  fill: number;
  notional: number;
  sizingCapped: boolean;
  tp: number;
  sl: number;
  entryIndex: number;
  entryTime: number;
  signalIndex: number;
  mfe: number;
  mae: number;
}

function unrealized(p: OpenPosition, price: number): number {
  return p.side === "LONG" ? (price - p.fill) * p.qty : (p.fill - price) * p.qty;
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** Population standard deviation (Sharpe uses the full return series). */
function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length);
}

function validate(cfg: BacktestConfig): void {
  if (!(cfg.initialCapital > 0)) throw new Error("initialCapital must be > 0");
  if (!(cfg.positionFraction > 0 && cfg.positionFraction <= 1))
    throw new Error("positionFraction must be in (0, 1]");
  if (!(cfg.leverage >= 1)) throw new Error("leverage must be >= 1");
  if (!(cfg.maxHoldingBars >= 1)) throw new Error("maxHoldingBars must be >= 1");
  if (!(cfg.barMs > 0)) throw new Error("barMs must be > 0");
  if (!(cfg.tpPct > 0) || !(cfg.slPct > 0)) throw new Error("tpPct/slPct must be > 0");
}

export function runBacktest(
  candles: Candle[],
  signals: ReadonlyArray<StrategySignal>,
  cfg: BacktestConfig,
): BacktestResult {
  validate(cfg);
  const maxConcurrent = Math.max(1, Math.floor(cfg.maxConcurrent ?? 1));
  const pessimistic = (cfg.intrabarAssumption ?? "pessimistic") === "pessimistic";
  const fundingPerBarPct = ((cfg.fundingPctPer8h ?? 0) * cfg.barMs) / MS_PER_8H;

  const byIndex = new Map<number, StrategySignal[]>();
  for (const s of signals) {
    const list = byIndex.get(s.index);
    if (list) list.push(s);
    else byIndex.set(s.index, [s]);
  }

  let cash = cfg.initialCapital;
  let notionalTraded = 0;
  let open: OpenPosition[] = [];
  let pending: StrategySignal[] = [];
  const trades: BacktestTrade[] = [];
  const equityCurve: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];

    // 1) Fill pending entries (fired at bar i-1 close) at this bar's open.
    if (pending.length) {
      for (const sig of pending) {
        if (open.length >= maxConcurrent) break; // signal expires
        const equity =
          cash + open.reduce((a, p) => a + unrealized(p, bar.open), 0);
        if (equity <= 0) break; // bankrupt — no new entries
        const fill = entryFill(sig.side, bar.open, cfg.slippagePct);
        const dir = sig.side === "LONG" ? 1 : -1;
        const tp = fill * (1 + dir * cfg.tpPct);
        const sl = fill * (1 - dir * cfg.slPct);
        // Pre-Phase-20 I: sizing model selection (single source of truth for
        // "realistic trade sizing", shared semantics with the Risk Engine).
        let notional: number;
        let sizingCapped = false;
        if ((cfg.sizingModel ?? "FRACTION") === "RISK") {
          const riskFraction = (cfg.riskPerTradePct ?? 1) / 100;
          const stopDistPct = Math.abs(fill - sl) / fill;
          if (stopDistPct <= 0 || !Number.isFinite(stopDistPct)) {
            notional = 0; // degenerate stop — skip this entry honestly
          } else {
            const riskNotional = (equity * riskFraction) / stopDistPct;
            const capNotional = equity * cfg.positionFraction * cfg.leverage;
            sizingCapped = riskNotional > capNotional;
            notional = Math.min(riskNotional, capNotional);
          }
        } else {
          notional = equity * cfg.positionFraction * cfg.leverage;
        }
        if (notional <= 0) continue;
        open.push({
          side: sig.side,
          qty: notional / fill,
          fill,
          notional,
          sizingCapped,
          tp,
          sl,
          entryIndex: i,
          entryTime: bar.time,
          signalIndex: sig.index,
          mfe: 0,
          mae: 0,
        });
        notionalTraded += notional;
      }
      pending = [];
    }

    // 2) Evaluate exits on this bar for every open position (incl. just filled).
    const stillOpen: OpenPosition[] = [];
    for (const p of open) {
      const fav = p.side === "LONG" ? bar.high / p.fill - 1 : 1 - bar.low / p.fill;
      const adv = p.side === "LONG" ? 1 - bar.low / p.fill : bar.high / p.fill - 1;
      if (fav > p.mfe) p.mfe = fav;
      if (adv > p.mae) p.mae = adv;

      const barsHeld = i - p.entryIndex + 1;
      const touch = checkBarrier(p.side, p.tp, p.sl, bar, pessimistic);
      const timeUp = barsHeld >= cfg.maxHoldingBars;
      const endOfData = i === candles.length - 1;
      if (touch || timeUp || endOfData) {
        const raw = touch ? (touch === "TP" ? p.tp : p.sl) : bar.close;
        const xf = exitFill(p.side, raw, cfg.slippagePct);
        const exitNotional = p.qty * xf;
        const feesQuote = cfg.feesPct * (p.notional + exitNotional);
        // Pre-Phase-20 K: funding is SIDE-AWARE (the same convention M15 fixed
        // in paper): a LONG pays a positive rate, a SHORT is mirrored (receives
        // it). The old unsigned accrual charged shorts — a latent bug while the
        // default rate was 0. Signed: negative fundingPaid = income.
        const fundingPaid = (p.side === "LONG" ? 1 : -1) * fundingPerBarPct * p.notional * barsHeld;
        const grossQuote =
          p.side === "LONG" ? (xf - p.fill) * p.qty : (p.fill - xf) * p.qty;
        const pnlQuote = grossQuote - feesQuote - fundingPaid;
        cash += pnlQuote;
        const grossReturnPct =
          p.side === "LONG" ? xf / p.fill - 1 : 1 - xf / p.fill;
        // Pre-Phase-20 K: netReturn is EXACT — gross − fees − funding, all as
        // return fractions. pnlQuote / entryNotional is the same number by
        // construction; the two must never diverge again.
        const fundingReturnPct = fundingPaid / p.notional;
        trades.push({
          labelingVersion: LABELING_VERSION,
          signalIndex: p.signalIndex,
          entryIndex: p.entryIndex,
          entryTime: p.entryTime,
          entryPrice: p.fill,
          side: p.side,
          takeProfit: p.tp,
          stopLoss: p.sl,
          maxHoldingBars: cfg.maxHoldingBars,
          exitIndex: i,
          exitTime: bar.time,
          exitPrice: xf,
          outcome: touch ?? "TIME",
          grossReturnPct,
          netReturnPct: netReturnPctOf({
            grossReturn: grossReturnPct,
            feeReturn: 2 * cfg.feesPct,
            fundingReturn: fundingReturnPct,
          }),
          sizingCapped: p.sizingCapped,
          mfePct: Math.max(0, p.mfe),
          maePct: Math.max(0, p.mae),
          barsHeld,
          notional: p.notional,
          qty: p.qty,
          feesQuote,
          fundingPaid,
          pnlQuote,
        });
      } else {
        stillOpen.push(p);
      }
    }
    open = stillOpen;

    // 3) Mark equity to market at this bar's close.
    equityCurve.push(cash + open.reduce((a, p) => a + unrealized(p, bar.close), 0));

    // 4) Consume signals fired at this bar's close → fill at next open.
    const fired = byIndex.get(i);
    if (fired) pending = fired.slice();
  }

  return {
    backtestVersion: BACKTEST_VERSION,
    labelingVersion: LABELING_VERSION,
    initialCapital: cfg.initialCapital,
    finalEquity: equityCurve.length ? equityCurve[equityCurve.length - 1] : cfg.initialCapital,
    equityCurve,
    trades,
    metrics: computeMetrics(equityCurve, trades, cfg, notionalTraded),
    sizingModel: cfg.sizingModel ?? "FRACTION",
  };
}

function computeMetrics(
  equity: number[],
  trades: BacktestTrade[],
  cfg: BacktestConfig,
  notionalTraded: number,
): BacktestMetrics {
  const initial = cfg.initialCapital;
  const finalEquity = equity.length ? equity[equity.length - 1] : initial;
  const totalReturnPct = finalEquity / initial - 1;
  const bars = equity.length;
  const cagrPct =
    bars > 0 && finalEquity > 0
      ? Math.pow(finalEquity / initial, MS_PER_YEAR / (cfg.barMs * bars)) - 1
      : null;

  let peak = equity[0] ?? initial;
  let maxDD = 0;
  for (const e of equity) {
    if (e > peak) peak = e;
    if (peak > 0) maxDD = Math.max(maxDD, (peak - e) / peak);
  }

  const rets: number[] = [];
  for (let i = 1; i < equity.length; i++) rets.push(equity[i] / equity[i - 1] - 1);
  const m = mean(rets);
  const sd = stdev(rets);
  const ann = Math.sqrt(MS_PER_YEAR / cfg.barMs);
  const sharpe = sd > 0 ? (m / sd) * ann : null;
  const downside = Math.sqrt(mean(rets.map((r) => Math.min(r, 0) ** 2)));
  const sortino = downside > 0 ? (m / downside) * ann : null;
  const calmar = maxDD > 0 && cagrPct !== null ? cagrPct / maxDD : null;

  const wins = trades.filter((t) => t.pnlQuote > 0);
  const losses = trades.filter((t) => t.pnlQuote <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnlQuote, 0);
  const grossLoss = -losses.reduce((a, t) => a + t.pnlQuote, 0);
  const rel = (t: BacktestTrade) => t.pnlQuote / t.notional;

  return {
    totalReturnPct,
    cagrPct,
    maxDrawdownPct: maxDD,
    sharpe,
    sortino,
    calmar,
    tradeCount: trades.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    avgWinPct: wins.length ? mean(wins.map(rel)) : 0,
    avgLossPct: losses.length ? mean(losses.map((t) => Math.abs(rel(t)))) : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    expectancyPct: trades.length ? mean(trades.map(rel)) : 0,
    totalFeesQuote: trades.reduce((a, t) => a + t.feesQuote, 0),
    totalFundingQuote: trades.reduce((a, t) => a + t.fundingPaid, 0),
    turnoverX: notionalTraded / initial,
  };
}
