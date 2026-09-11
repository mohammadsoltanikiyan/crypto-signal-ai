// Phase 5 unit tests — event-driven backtester.
// Every PnL number is hand-computed quote-currency accounting from the
// documented execution model in backtest.ts, not snapshotted.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { describe, expect, test } from "bun:test";
import { runBacktest, type BacktestConfig } from "./backtest";
import { labelAt } from "./labeling";
import type { StrategySignal } from "./labeling";
import type { Candle } from "./indicators";

function bar(o: number, h: number, l: number, c: number, i: number): Candle {
  return { time: 1_700_000_000_000 + i * 3_600_000, open: o, high: h, low: l, close: c, volume: 1000 };
}

const CFG: BacktestConfig = {
  initialCapital: 10_000,
  positionFraction: 1,
  leverage: 1,
  barMs: 3_600_000,
  tpPct: 0.01,
  slPct: 0.02,
  maxHoldingBars: 5,
  feesPct: 0.001,
  slippagePct: 0,
};

describe("runBacktest — execution & accounting", () => {
  test("LONG TP: next-bar-open fill, exact fee accounting, cash conservation", () => {
    // fill = open(100) → notional 10_000, qty 100. tp 101 touched (high 101.5).
    // fees = 0.001×(10_000 + 10_100) = 20.1; pnl = 100 − 20.1 = 79.9.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 99.5, 101, 1), bar(101, 101.2, 100.8, 101.1, 2)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], CFG);
    expect(r.trades.length).toBe(1);
    const t = r.trades[0]!;
    expect(t.entryPrice).toBe(100);
    expect(t.outcome).toBe("TP");
    expect(t.grossReturnPct).toBeCloseTo(0.01, 12);
    expect(t.netReturnPct).toBeCloseTo(0.008, 12);
    expect(t.pnlQuote).toBeCloseTo(79.9, 8);
    expect(r.metrics.totalFeesQuote).toBeCloseTo(20.1, 8);
    expect(r.finalEquity).toBeCloseTo(10_079.9, 8);
    // Cash conservation: finalEquity = initial + Σ pnlQuote.
    expect(r.finalEquity).toBeCloseTo(10_000 + r.trades.reduce((a, x) => a + x.pnlQuote, 0), 8);
  });

  test("TP and SL in one bar → pessimistic SL (shared semantics)", () => {
    // tp 101 and sl 98 both inside bar1 (high 101.5, low 97) → SL.
    // pnl = (98−100)×100 − 0.001×(10_000+9_800) = −200 − 19.8 = −219.8.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 97, 99, 1), bar(99, 99.4, 98.5, 99.2, 2)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], CFG);
    expect(r.trades[0]?.outcome).toBe("SL");
    expect(r.trades[0]?.pnlQuote).toBeCloseTo(-219.8, 8);
    expect(r.finalEquity).toBeCloseTo(9_780.2, 8);
  });

  test("futures funding accrues per bar held: rate × barMs/8h × notional × bars", () => {
    // 1h bars, funding 0.0001/8h → per-bar 0.0000125. 1 bar held:
    // funding = 0.125; pnl = 100 − 20.1 − 0.125 = 79.775.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 99.5, 101, 1), bar(101, 101.2, 100.8, 101.1, 2)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], { ...CFG, fundingPctPer8h: 0.0001 });
    expect(r.trades[0]?.fundingPaid).toBeCloseTo(0.125, 10);
    expect(r.trades[0]?.pnlQuote).toBeCloseTo(79.775, 8);
    expect(r.metrics.totalFundingQuote).toBeCloseTo(0.125, 10);
  });

  test("leverage scales notional and PnL; turnover reflects it", () => {
    // leverage 5 → notional 50_000, qty 500. pnl = 500 − 0.001×(50_000+50_500) = 399.5.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 99.5, 101, 1), bar(101, 101.2, 100.8, 101.1, 2)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], { ...CFG, leverage: 5 });
    expect(r.trades[0]?.notional).toBeCloseTo(50_000, 8);
    expect(r.trades[0]?.pnlQuote).toBeCloseTo(399.5, 8);
    expect(r.finalEquity).toBeCloseTo(10_399.5, 8);
    expect(r.metrics.turnoverX).toBeCloseTo(5, 10);
  });

  test("slippage is adverse on both fills", () => {
    // fill = 100×1.001 = 100.1 → qty = 10_000/100.1; tp = fill×1.01 touched.
    // gross = 1.01×0.999 − 1 (same as labeling). Fees on actual notionals.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 102, 99.9, 101.5, 1), bar(101, 101.2, 100.8, 101.1, 2)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], { ...CFG, slippagePct: 0.001 });
    const t = r.trades[0]!;
    expect(t.entryPrice).toBeCloseTo(100.1, 10);
    expect(t.exitPrice).toBeCloseTo(100.1 * 1.01 * 0.999, 10);
    expect(t.grossReturnPct).toBeCloseTo(1.01 * 0.999 - 1, 12);
    const expectedFees = 0.001 * (10_000 + (10_000 / 100.1) * (100.1 * 1.01 * 0.999));
    expect(t.feesQuote).toBeCloseTo(expectedFees, 8);
  });

  test("maxConcurrent=1: a signal fired while capacity is full EXPIRES (no queueing)", () => {
    // Position A fills at bar1 open (signal 0). Signal 1 fires at bar1 close;
    // at bar2 open A is still open (exits evaluate AFTER fills within a bar —
    // margin freed mid-bar cannot fund an open-price entry). Signal 1 expires.
    const candles = [
      bar(100, 100.5, 99.5, 100, 0),
      bar(100, 100.9, 99.9, 100.4, 1),
      bar(100.4, 101.5, 100.5, 101.2, 2),
      bar(101.2, 101.4, 100.9, 101.1, 3),
    ];
    const signals: StrategySignal[] = [
      { index: 0, side: "LONG" },
      { index: 1, side: "LONG" },
    ];
    const r = runBacktest(candles, signals, CFG);
    expect(r.trades.length).toBe(1);
    expect(r.trades[0]?.signalIndex).toBe(0);
  });

  test("equity ≤ 0 stops new entries (bankruptcy guard)", () => {
    // capital 1_000, leverage 50 → notional 50_000. Pessimistic SL at bar1:
    // pnl = (98−100)×500 − 0.001×(50_000+49_000) = −1_000 − 99 = −1_099 → cash −99.
    // Signal 1 (index 1) attempted at bar2 open: equity −99 ≤ 0 → no entry.
    const cfg: BacktestConfig = { ...CFG, initialCapital: 1_000, leverage: 50 };
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 97, 99, 1), bar(99, 99.4, 98.5, 99.2, 2)];
    const r = runBacktest(candles, [
      { index: 0, side: "LONG" },
      { index: 1, side: "LONG" },
    ], cfg);
    expect(r.trades.length).toBe(1);
    expect(r.finalEquity).toBeCloseTo(-99, 8);
    expect(r.metrics.maxDrawdownPct).toBeCloseTo(1.099, 8); // (1000 − (−99))/1000
  });

  test("end of data force-closes open positions at the final close (TIME)", () => {
    // No barrier touched; data ends at bar1 → exit at close 100.3.
    // pnl = 30 − 0.001×(10_000+10_030) = 30 − 20.03 = 9.97.
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 100.9, 99.9, 100.3, 1)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], { ...CFG, maxHoldingBars: 5 });
    const t = r.trades[0]!;
    expect(t.outcome).toBe("TIME");
    expect(t.exitIndex).toBe(1);
    expect(t.exitPrice).toBeCloseTo(100.3, 10);
    expect(t.barsHeld).toBe(1);
    expect(t.pnlQuote).toBeCloseTo(9.97, 8);
  });

  test("no signals → flat equity, undefined statistics stay null (no fabrication)", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 100.6, 99.6, 100.1, 1), bar(100.1, 100.7, 99.7, 100.2, 2)];
    const r = runBacktest(candles, [], CFG);
    expect(r.trades.length).toBe(0);
    expect(r.finalEquity).toBeCloseTo(10_000, 10);
    expect(r.metrics.sharpe).toBeNull(); // sd = 0
    expect(r.metrics.profitFactor).toBeNull();
    expect(r.metrics.turnoverX).toBe(0);
    expect(r.metrics.winRate).toBe(0);
  });
});

describe("runBacktest — metrics", () => {
  test("win + loss: winRate, profit factor, expectancy, drawdown (hand-computed)", () => {
    // Trade 1 (signal 0): TP at bar1 → pnl 79.9, notional 10_000.
    // Trade 2 (signal 3): fills bar4 open 100 → notional = equity = 10_079.9,
    // qty = 10_079.9/100. sl = 98 touched (low 97.5):
    //   pnl2 = −2×(10_079.9/100) − 0.001×(10_079.9 + 98×10_079.9/100).
    const candles = [
      bar(100, 100.5, 99.5, 100, 0),
      bar(100, 101.5, 99.5, 101, 1),
      bar(101, 101.2, 100.8, 101.1, 2),
      bar(101.1, 101.4, 100.9, 100, 3),
      bar(100, 100.4, 97.5, 99.5, 4),
      bar(99.5, 99.8, 99.2, 99.6, 5),
    ];
    const r = runBacktest(candles, [
      { index: 0, side: "LONG" },
      { index: 3, side: "LONG" },
    ], CFG);
    expect(r.trades.length).toBe(2);
    const pnl2 = -2 * (10_079.9 / 100) - 0.001 * (10_079.9 + 98 * (10_079.9 / 100));
    expect(r.trades[1]?.pnlQuote).toBeCloseTo(pnl2, 6);
    expect(r.metrics.winRate).toBeCloseTo(0.5, 12);
    const rel2 = pnl2 / 10_079.9;
    expect(r.metrics.expectancyPct).toBeCloseTo((0.00799 + rel2) / 2, 10);
    expect(r.metrics.profitFactor).toBeCloseTo(79.9 / -pnl2, 6);
    expect(r.metrics.maxDrawdownPct).toBeCloseTo(-pnl2 / 10_079.9, 6); // peak after win
    // Trade 1 fees 20.1; trade 2 fees on notional 10_079.9 → exit 98×100.799.
    expect(r.metrics.totalFeesQuote).toBeCloseTo(
      20.1 + 0.001 * (10_079.9 + 98 * (10_079.9 / 100)), 4,
    );
  });

  test("no negative per-bar returns → sortino null, sharpe defined", () => {
    const candles = [bar(100, 100.5, 99.5, 100, 0), bar(100, 101.5, 99.5, 101, 1), bar(101, 101.2, 100.8, 101.1, 2)];
    const r = runBacktest(candles, [{ index: 0, side: "LONG" }], CFG);
    expect(r.metrics.sharpe).not.toBeNull();
    expect(r.metrics.sortino).toBeNull(); // downside stdev of non-negative rets = 0
  });
});

describe("runBacktest — validation & invariants", () => {
  const good: BacktestConfig = { ...CFG };
  const bad: Partial<BacktestConfig>[] = [
    { initialCapital: 0 }, { positionFraction: 0 }, { positionFraction: 1.5 },
    { leverage: 0 }, { maxHoldingBars: 0 }, { barMs: 0 }, { tpPct: 0 },
  ];

  test.each(bad)("rejects invalid config (%o)", (patch) => {
    expect(() => runBacktest([bar(100, 100.5, 99.5, 100, 0)], [], { ...good, ...patch })).toThrow();
  });

  test("invariant: labeling and backtesting agree EXACTLY on solo trades", () => {
    // Same shared barrier/fill code path must produce identical fills,
    // outcomes, exits and excursions. Divergence here = execution-model bug.
    const candles: Candle[] = [];
    let price = 100;
    for (let i = 0; i < 30; i++) {
      const close = 100 + 3 * Math.sin(i / 2.5);
      const open = price;
      candles.push({
        time: 1_700_000_000_000 + i * 3_600_000,
        open,
        high: Math.max(open, close) + 0.4,
        low: Math.min(open, close) - 0.4,
        close,
        volume: 1000,
      });
      price = close;
    }
    const cfg: BacktestConfig = {
      ...CFG, tpPct: 0.02, slPct: 0.03, maxHoldingBars: 8, maxConcurrent: 3,
    };
    const signals: StrategySignal[] = [
      { index: 0, side: "LONG" },
      { index: 5, side: "SHORT" },
      { index: 12, side: "LONG" },
    ];
    const r = runBacktest(candles, signals, cfg);
    expect(r.trades.length).toBe(3);
    for (const t of r.trades) {
      const sig = signals.find((s) => s.index === t.signalIndex)!;
      const l = labelAt(candles, sig.index, sig.side, cfg)!;
      expect(t.entryPrice).toBeCloseTo(l.entryPrice, 12);
      expect(t.exitPrice).toBeCloseTo(l.exitPrice, 12);
      expect(t.outcome).toBe(l.outcome);
      expect(t.exitIndex).toBe(l.exitIndex);
      expect(t.barsHeld).toBe(l.barsHeld);
      expect(t.grossReturnPct).toBeCloseTo(l.grossReturnPct, 12);
      expect(t.mfePct).toBeCloseTo(l.mfePct, 12);
      expect(t.maePct).toBeCloseTo(l.maePct, 12);
    }
  });
});
