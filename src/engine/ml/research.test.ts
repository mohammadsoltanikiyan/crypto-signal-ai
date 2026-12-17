import { describe, expect, test } from "bun:test";
import { auditResearchCandles, partitionContiguousResearchSegments, runIsolatedMlResearch } from "./research";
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


describe("gap-aware research segmentation", () => {
  test("splits at missing intervals and never includes the missing span", () => {
    const rows = candles(450);
    rows.splice(220, 1);
    const partition = partitionContiguousResearchSegments(rows, 3_600_000);
    expect(partition.gapIntervals).toBe(1);
    expect(partition.skippedShortSegments).toBe(0);
    expect(partition.segments.map((segment) => segment.candleCount)).toEqual([220, 229]);
    expect(partition.segments[0]!.endIndexExclusive).toBe(partition.segments[1]!.startIndex);
    expect(partition.segments[0]!.lastTime + 3_600_000).toBeLessThan(partition.segments[1]!.firstTime);
  });

  test("omits short segments instead of padding or merging them", () => {
    const rows = candles(450);
    rows.splice(220, 1);
    const partition = partitionContiguousResearchSegments(rows, 3_600_000, 225);
    expect(partition.segments).toHaveLength(1);
    expect(partition.segments[0]!.candleCount).toBe(229);
    expect(partition.skippedShortSegments).toBe(1);
  });

  test("rejects non-monotonic timestamps and invalid segment floors", () => {
    const rows = candles(220);
    rows[100] = { ...rows[100]!, time: rows[99]!.time };
    expect(() => partitionContiguousResearchSegments(rows, 3_600_000)).toThrow("INVALID_CANDLE_SERIES");
    expect(() => partitionContiguousResearchSegments(candles(), 3_600_000, 0)).toThrow("INVALID_MIN_SEGMENT_BARS");
  });
});


describe("segmented isolated research orchestration", () => {
  test("keeps every model run confined to one contiguous segment", () => {
    const rows = candles(450);
    rows.splice(220, 1);
    const partition = partitionContiguousResearchSegments(rows, 3_600_000, 200);
    expect(partition.segments).toHaveLength(2);
    for (const segment of partition.segments) {
      const slice = rows.slice(segment.startIndex, segment.endIndexExclusive);
      for (let i = 1; i < slice.length; i++) {
        expect(slice[i]!.time - slice[i - 1]!.time).toBe(3_600_000);
      }
    }
  });
});
