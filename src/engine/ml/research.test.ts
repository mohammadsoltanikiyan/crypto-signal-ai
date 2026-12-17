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
    rows.splice(100, 1);
    const audit = auditResearchCandles(rows, 3_600_000);
    expect(audit.count).toBe(219);
    expect(audit.gaps).toBe(1);
    expect(audit.closedBarsOnly).toBe(true);
  });

  test("rejects duplicate, out-of-order, malformed, unaligned, and still-open candles", () => {
    const duplicate = candles();
    duplicate[50] = { ...duplicate[50]!, time: duplicate[49]!.time };
    expect(() => auditResearchCandles(duplicate, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
    const malformed = candles();
    malformed[20] = { ...malformed[20]!, high: malformed[20]!.low - 1 };
    expect(() => auditResearchCandles(malformed, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
    const unaligned = candles();
    unaligned[20] = { ...unaligned[20]!, time: unaligned[20]!.time + 1 };
    expect(() => auditResearchCandles(unaligned, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
    const open = candles();
    open[open.length - 1] = { ...open[open.length - 1]!, time: Math.ceil(Date.now() / 3_600_000) * 3_600_000 };
    expect(() => auditResearchCandles(open, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
  });

  test("reports gap counts but refuses to train across missing intervals", () => {
    const rows = candles();
    rows.splice(100, 1);
    expect(auditResearchCandles(rows, 3_600_000).gaps).toBe(1);
    expect(() => runIsolatedMlResearch(rows, {
      exchange: "binance", sourceExchange: "binance", symbol: "BTC/USDT",
      timeframe: "1h", marketType: "SPOT", barMs: 3_600_000,
    })).toThrow("RESEARCH_GAPS_PRESENT:1");
  });

  test("rejects futures until historical funding and derivatives are available", () => {
    expect(() => runIsolatedMlResearch(candles(), {
      exchange: "binance", sourceExchange: "binance", symbol: "BTC/USDT",
      timeframe: "1h", marketType: "FUTURES", barMs: 3_600_000,
    })).toThrow("FUTURES_RESEARCH_BLOCKED");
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
