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
    const gross = ((trade.exitPrice / trade.entryPrice) - 1) * direction;
    const feeCost = 2 * config.feeRatePerSide;
    const slipCost = 2 * config.slippageRatePerSide;
    const net = (1 + gross) * (1 - config.slippageRatePerSide) ** 2 *
      (1 - config.feeRatePerSide) ** 2 - 1;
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
