import { describe, expect, test } from "bun:test";
import { evaluateOutOfSampleEconomics, type OutOfSampleTrade } from "./economic-evaluation";

const config = { feeRatePerSide: 0.001, slippageRatePerSide: 0.0005, initialEquity: 10_000 };
const trade = (overrides: Partial<OutOfSampleTrade> = {}): OutOfSampleTrade => ({
  id: "t1", fold: 0, trainEndAt: 100, validationStartAt: 200, validationEndAt: 500,
  entryAt: 210, exitAt: 220, entryPrice: 100, exitPrice: 110,
  side: "LONG", regime: "BULL", ...overrides,
});

describe("out-of-sample economic evaluation", () => {
  test("deducts round-trip fees and slippage and reports drawdown and profit factor", () => {
    const result = evaluateOutOfSampleEconomics([
      trade(),
      trade({ id: "t2", fold: 1, trainEndAt: 220, validationStartAt: 230, validationEndAt: 500,
        entryAt: 240, exitAt: 250, entryPrice: 110, exitPrice: 99, side: "LONG", regime: "BEAR" }),
    ], config);
    expect(result.status).toBe("OUT_OF_SAMPLE");
    expect(result.overall.feesPct).toBeCloseTo(0.4);
    expect(result.overall.slippagePct).toBeCloseTo(0.2);
    expect(result.overall.netReturnPct).toBeLessThan(result.overall.grossReturnPct);
    expect(result.overall.maxDrawdownPct).toBeGreaterThan(0);
    expect(result.overall.profitFactor).not.toBeNull();
    expect(result.byRegime.BULL.trades).toBe(1);
    expect(result.byRegime.BEAR.trades).toBe(1);
    expect(result.byRegime.NEUTRAL.trades).toBe(0);
  });


  test("builds a leak-audited single-position portfolio from walk-forward OOF predictions", async () => {
    const { buildOutOfSampleTradesFromWalkForward } = await import("./economic-evaluation");
    const { foldIsLeakFree } = await import("./walkforward");
    const candles = Array.from({ length: 40 }, (_, i) => ({
      time: i * 1_000, open: 100 + i, high: 102 + i, low: 99 + i,
      close: 100 + i, volume: 100,
    }));
    const rows = Array.from({ length: 30 }, (_, i) => ({
      signalIndex: i, side: "LONG" as const, x: [1], y: 1 as const,
      netReturnPct: 0.01, outcome: "TP", decisionTime: candles[i]!.time,
      entryIndex: i + 1, entryPrice: 100, exitPrice: 101, exitIndex: i + 1,
    }));
    const folds = [
      { fold: 0, trainRows: 7, purgedRows: 3, testRows: 10, testStartIndex: 10,
        testEndIndex: 19, selectedFeatures: ["rsi"], threshold: 0.5,
        trainF1: 1, testAuc: 1, testBrier: 0, testPositiveRate: 1 },
      { fold: 1, trainRows: 17, purgedRows: 3, testRows: 10, testStartIndex: 20,
        testEndIndex: 29, selectedFeatures: ["rsi"], threshold: 0.5,
        trainF1: 1, testAuc: 1, testBrier: 0, testPositiveRate: 1 },
    ];
    const result = {
      walkforwardVersion: "wf-test", config: { nFolds: 2, embargoBars: 2 },
      testRegionStartRow: 10, folds,
      oof: rows.slice(10).map(row => ({
        signalIndex: row.signalIndex, y: 1 as const, p: 0.9, logit: 2, fold: row.signalIndex < 20 ? 0 : 1,
      })),
      pooledAuc: 1, pooledPrAuc: 1, pooledBrier: 0,
      pooledConfusion: { tp: 20, fp: 0, tn: 0, fn: 0 },
      pooledPrecisionRecallF1: { precision: 1, recall: 1, f1: 1 },
      pooledClassBalance: { total: 20, positive: 20, negative: 0, positiveRate: 1 },
      pooledCalibration: [],
    } as unknown as import("./walkforward").WalkForwardResult;
    expect(foldIsLeakFree(rows, result)).toBe(true);
    const trades = buildOutOfSampleTradesFromWalkForward(candles, rows, result, 5);
    expect(trades.length).toBeGreaterThan(0);
    expect(trades.every(item => item.trainEndAt < item.validationStartAt)).toBe(true);
    expect(trades.every(item => item.entryAt >= item.validationStartAt && item.exitAt <= item.validationEndAt)).toBe(true);
    const report = evaluateOutOfSampleEconomics(trades, {
      feeRatePerSide: 0.0004, slippageRatePerSide: 0.0002,
      initialEquity: 10_000, pricesIncludeSlippage: true,
    });
    expect(report.audit.leakageFree).toBe(true);
    expect(report.byRegime.BULL.trades).toBeGreaterThan(0);
  });


  test("applies slippage directionally for LONG and SHORT when fill prices are raw", () => {
    const long = evaluateOutOfSampleEconomics([trade({
      entryPrice: 100, exitPrice: 110, side: "LONG",
    })], {
      feeRatePerSide: 0, slippageRatePerSide: 0.01, initialEquity: 10_000,
    });
    const expectedLong = (110 * 0.99) / (100 * 1.01) - 1;
    expect(long.overall.netReturnPct).toBeCloseTo(expectedLong * 100, 10);

    const short = evaluateOutOfSampleEconomics([trade({
      entryPrice: 100, exitPrice: 90, side: "SHORT",
    })], {
      feeRatePerSide: 0, slippageRatePerSide: 0.01, initialEquity: 10_000,
    });
    const expectedShort = 1 - (90 * 1.01) / (100 * 0.99);
    expect(short.overall.netReturnPct).toBeCloseTo(expectedShort * 100, 10);
  });

  test("charges fees on both actual fill notionals and does not reapply embedded slippage", () => {
    const result = evaluateOutOfSampleEconomics([trade({
      entryPrice: 100, exitPrice: 110, side: "LONG",
    })], {
      feeRatePerSide: 0.001, slippageRatePerSide: 0.01,
      initialEquity: 10_000, pricesIncludeSlippage: true,
    });
    // The prices are already fills; only the two fee legs affect net return.
    expect(result.overall.netReturnPct).toBeCloseTo(
      (1.1 * (1 - 0.001) - (1 + 0.001)) * 100, 10,
    );
  });

  test("rejects a trade whose label/exit window reaches beyond validation", () => {
    expect(() => evaluateOutOfSampleEconomics([
      trade({ trainEndAt: 250, validationStartAt: 200 }),
    ], config)).toThrow("INVALID_OR_LEAKED_OUT_OF_SAMPLE_TRADE");
  });

  test("rejects overlapping positions and invalid costs", () => {
    expect(() => evaluateOutOfSampleEconomics([
      trade(), trade({ id: "t2", entryAt: 215, exitAt: 230 }),
    ], config)).toThrow("INVALID_OR_LEAKED_OUT_OF_SAMPLE_TRADE");
    expect(() => evaluateOutOfSampleEconomics([trade()], { ...config, feeRatePerSide: -1 }))
      .toThrow("INVALID_ECONOMIC_EVALUATION_CONFIG");
  });
});
