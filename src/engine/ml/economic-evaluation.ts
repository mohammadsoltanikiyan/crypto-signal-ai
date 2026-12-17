import type { Candle } from "../indicators";
import type { DatasetRow } from "./dataset";
import { foldIsLeakFree, type WalkForwardResult } from "./walkforward";

export type MarketRegime = "BULL" | "BEAR" | "NEUTRAL";
export type TradeSide = "LONG" | "SHORT";

export interface OutOfSampleTrade {
  id: string;
  fold: number;
  trainEndAt: number;
  validationStartAt: number;
  validationEndAt: number;
  entryAt: number;
  exitAt: number;
  entryPrice: number;
  exitPrice: number;
  side: TradeSide;
  regime: MarketRegime;
}

export interface EconomicEvaluationConfig {
  feeRatePerSide: number;
  slippageRatePerSide: number;
  initialEquity: number;
  /** True when entry/exit prices already include adverse slippage from the fill simulator. */
  pricesIncludeSlippage?: boolean;
}

export interface ReturnMetrics {
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  grossReturnPct: number;
  netReturnPct: number;
  feesPct: number;
  slippagePct: number;
  maxDrawdownPct: number;
  profitFactor: number | null;
  endingEquity: number;
}

export interface EconomicEvaluation {
  status: "OUT_OF_SAMPLE";
  config: EconomicEvaluationConfig;
  overall: ReturnMetrics;
  byRegime: Record<MarketRegime, ReturnMetrics>;
  folds: Array<{ fold: number; metrics: ReturnMetrics; trades: number }>;
  audit: { trades: number; rejected: 0; firstEntryAt: number; lastExitAt: number; leakageFree: true };
}

const REGIMES: MarketRegime[] = ["BULL", "BEAR", "NEUTRAL"];

function validateConfig(config: EconomicEvaluationConfig) {
  if (!Number.isFinite(config.feeRatePerSide) || config.feeRatePerSide < 0 || config.feeRatePerSide > 0.02 ||
      !Number.isFinite(config.slippageRatePerSide) || config.slippageRatePerSide < 0 || config.slippageRatePerSide > 0.05 ||
      !Number.isFinite(config.initialEquity) || config.initialEquity <= 0) {
    throw new Error("INVALID_ECONOMIC_EVALUATION_CONFIG");
  }
}

function validateTrades(trades: ReadonlyArray<OutOfSampleTrade>) {
  if (!trades.length) throw new Error("NO_OUT_OF_SAMPLE_TRADES");
  const ids = new Set<string>();
  const ordered = [...trades].sort((a, b) => a.entryAt - b.entryAt);
  let previousExit = -Infinity;
  for (const trade of ordered) {
    if (!trade.id || ids.has(trade.id) || !Number.isInteger(trade.fold) || trade.fold < 0 ||
        !REGIMES.includes(trade.regime) || !["LONG", "SHORT"].includes(trade.side) ||
        ![trade.trainEndAt, trade.validationStartAt, trade.validationEndAt, trade.entryAt, trade.exitAt,
          trade.entryPrice, trade.exitPrice].every(Number.isFinite) ||
        trade.trainEndAt >= trade.validationStartAt || trade.entryAt < trade.validationStartAt ||
        trade.exitAt < trade.entryAt || trade.exitAt > trade.validationEndAt ||
        trade.entryPrice <= 0 || trade.exitPrice <= 0 || trade.entryAt <= previousExit) {
      throw new Error("INVALID_OR_LEAKED_OUT_OF_SAMPLE_TRADE");
    }
    ids.add(trade.id);
    previousExit = trade.exitAt;
  }
  return ordered;
}

function metrics(trades: ReadonlyArray<OutOfSampleTrade>, config: EconomicEvaluationConfig): ReturnMetrics {
  let equity = config.initialEquity;
  let peak = equity;
  let maxDrawdown = 0;
  let grossSum = 0;
  let feesSum = 0;
  let slippageSum = 0;
  let gains = 0;
  let losses = 0;
  let wins = 0;
  for (const trade of trades) {
    const direction = trade.side === "LONG" ? 1 : -1;
    // Dataset fill prices already include adverse slippage. For other callers,
    // model each leg directionally: LONG pays up on entry and sells lower;
    // SHORT sells lower on entry and buys back higher on exit.
    const slip = config.pricesIncludeSlippage ? 0 : config.slippageRatePerSide;
    const entryFill = trade.entryPrice * (trade.side === "LONG" ? 1 + slip : 1 - slip);
    const exitFill = trade.exitPrice * (trade.side === "LONG" ? 1 - slip : 1 + slip);
    const gross = trade.side === "LONG"
      ? exitFill / entryFill - 1
      : 1 - exitFill / entryFill;
    // Fees are charged on both actual fill notionals. Express the round trip
    // relative to entry notional instead of multiplying the gross return by
    // (1-fee)^2, which misstates short-side and non-zero-return trades.
    const exitToEntry = exitFill / entryFill;
    const net = trade.side === "LONG"
      ? exitToEntry * (1 - config.feeRatePerSide) - (1 + config.feeRatePerSide)
      : (1 - config.feeRatePerSide) - exitToEntry * (1 + config.feeRatePerSide);
    const feeCost = config.feeRatePerSide * (1 + exitToEntry);
    const slipCost = 2 * config.slippageRatePerSide;
    grossSum += gross;
    feesSum += feeCost;
    slippageSum += slipCost;
    const pnl = equity * net;
    equity += pnl;
    if (net > 0) { wins++; gains += pnl; }
    else if (net < 0) losses += Math.abs(pnl);
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak);
  }
  return {
    trades: trades.length, wins, losses,
    winRate: trades.length ? wins / trades.length : null,
    grossReturnPct: grossSum * 100,
    netReturnPct: (equity / config.initialEquity - 1) * 100,
    feesPct: feesSum * 100,
    slippagePct: slippageSum * 100,
    maxDrawdownPct: maxDrawdown * 100,
    profitFactor: losses > 0 ? gains / losses : gains > 0 ? null : 0,
    endingEquity: equity,
  };
}

/** Evaluate only trades whose entry AND exit are wholly inside a later validation window. */
export function evaluateOutOfSampleEconomics(
  input: ReadonlyArray<OutOfSampleTrade>,
  config: EconomicEvaluationConfig,
): EconomicEvaluation {
  validateConfig(config);
  const trades = validateTrades(input);
  const overall = metrics(trades, config);
  const byRegime = Object.fromEntries(REGIMES.map(regime => [
    regime, metrics(trades.filter(t => t.regime === regime), config),
  ])) as Record<MarketRegime, ReturnMetrics>;
  const foldIds = [...new Set(trades.map(t => t.fold))].sort((a, b) => a - b);
  const folds = foldIds.map(fold => {
    const rows = trades.filter(t => t.fold === fold);
    return { fold, trades: rows.length, metrics: metrics(rows, config) };
  });
  return {
    status: "OUT_OF_SAMPLE", config, overall, byRegime, folds,
    audit: {
      trades: trades.length, rejected: 0,
      firstEntryAt: trades[0]!.entryAt,
      lastExitAt: trades[trades.length - 1]!.exitAt,
      leakageFree: true,
    },
  };
}


/** Convert purged walk-forward OOF predictions into a conservative, single-position OOS portfolio. */
export function buildOutOfSampleTradesFromWalkForward(
  candles: ReadonlyArray<Candle>,
  rows: ReadonlyArray<DatasetRow>,
  result: WalkForwardResult,
  regimeLookback = 20,
): OutOfSampleTrade[] {
  if (!Number.isInteger(regimeLookback) || regimeLookback < 2 ||
      !foldIsLeakFree(rows, result)) throw new Error("WALK_FORWARD_LEAKAGE_AUDIT_FAILED");
  const byIndex = new Map(rows.map(row => [row.signalIndex, row]));
  const trades: OutOfSampleTrade[] = [];
  let previousExitAt = -Infinity;
  for (const fold of result.folds) {
    const validationStartAt = candles[fold.testStartIndex]?.time;
    const validationEndAt = candles[fold.testEndIndex]?.time;
    if (!Number.isFinite(validationStartAt) || !Number.isFinite(validationEndAt)) {
      throw new Error("INVALID_WALK_FORWARD_CANDLE_RANGE");
    }
    const embargoFrom = fold.testStartIndex - result.config.embargoBars;
    const trainRows = rows.filter(row => row.signalIndex < fold.testStartIndex && row.exitIndex < embargoFrom);
    if (!trainRows.length) throw new Error("WALK_FORWARD_TRAIN_CUTOFF_UNAVAILABLE");
    const trainEndIndex = Math.max(...trainRows.map(row => row.exitIndex));
    const trainEndAt = candles[trainEndIndex]?.time;
    if (!Number.isFinite(trainEndAt) || trainEndAt >= validationStartAt!) {
      throw new Error("WALK_FORWARD_TRAIN_CUTOFF_LEAKAGE");
    }
    const oof = result.oof.filter(item => item.fold === fold.fold && item.p >= fold.threshold);
    for (const prediction of oof) {
      const row = byIndex.get(prediction.signalIndex);
      if (!row || row.entryIndex == null || row.entryPrice == null || row.exitPrice == null ||
          row.exitIndex > fold.testEndIndex || row.entryIndex >= candles.length ||
          row.exitIndex >= candles.length) continue;
      const entry = candles[row.entryIndex]!;
      const exit = candles[row.exitIndex]!;
      const prior = candles[row.signalIndex - regimeLookback];
      if (!prior || prior.close <= 0 || entry.open <= 0 || row.entryPrice <= 0 || row.exitPrice <= 0) continue;
      const trend = candles[row.signalIndex]!.close / prior.close - 1;
      const regime: MarketRegime = trend > 0.01 ? "BULL" : trend < -0.01 ? "BEAR" : "NEUTRAL";
      // Single-position portfolio rule: skip signals while a prior OOS position is open.
      if (entry.time <= previousExitAt) continue;
      trades.push({
        id: `wf${fold.fold}-signal${row.signalIndex}`,
        fold: fold.fold,
        trainEndAt: trainEndAt!,
        validationStartAt: validationStartAt!,
        validationEndAt: validationEndAt!,
        entryAt: entry.time,
        exitAt: exit.time,
        entryPrice: row.entryPrice,
        exitPrice: row.exitPrice,
        side: row.side,
        regime,
      });
      previousExitAt = exit.time;
    }
  }
  return trades;
}
