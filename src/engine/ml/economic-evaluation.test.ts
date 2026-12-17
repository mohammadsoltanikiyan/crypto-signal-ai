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
