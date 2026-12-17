import { describe, expect, test } from "bun:test";
import { auditResearchCandles, runIsolatedMlResearch } from "./research";
import type { Candle } from "../indicators";

function candles(count = 220): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + Math.sin(i / 5) * 4 + i * 0.03;
    return {
      time: (Math.floor(1_700_000_000_000 / 3_600_000) * 3_600_000 + i * 3_600_000),
      open: close - 0.2,
      high: close + 0.8,
      low: close - 0.8,
      close,
      volume: 100 + (i % 13) * 5,
    };
  });
}

describe("isolated ML research boundary", () => {
  test("audits valid chronological candles and reports gaps", () => {
    const rows = candles();
    rows[100] = { ...rows[100]!, time: rows[99]!.time + 2 * 3_600_000 };
    const audit = auditResearchCandles(rows, 3_600_000);
    expect(audit.count).toBe(220);
    expect(audit.gaps).toBe(1);
    expect(audit.closedBarsOnly).toBe(true);
  });

  test("rejects duplicate, out-of-order, malformed, and unaligned candles", () => {
    const duplicate = candles();
    duplicate[50] = { ...duplicate[50]!, time: duplicate[49]!.time };
    expect(() => auditResearchCandles(duplicate, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
    const malformed = candles();
    malformed[20] = { ...malformed[20]!, high: malformed[20]!.low - 1 };
    expect(() => auditResearchCandles(malformed, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
    const unaligned = candles();
    unaligned[20] = { ...unaligned[20]!, time: unaligned[20]!.time + 1 };
    expect(() => auditResearchCandles(unaligned, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
  });

  test("rejects a mismatched source venue before training", () => {
    expect(() => runIsolatedMlResearch(candles(), {
      exchange: "binance", sourceExchange: "bybit", symbol: "BTC/USDT",
      timeframe: "1h", marketType: "SPOT", barMs: 3_600_000,
    })).toThrow("SOURCE_EXCHANGE_MISMATCH");
  });

  test("refuses insufficient historical data", () => {
    expect(() => auditResearchCandles(candles(199), 3_600_000)).toThrow("INSUFFICIENT_DATA");
  });
});
