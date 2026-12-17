import { describe, expect, test } from "bun:test";
import { parseCandleJsonl } from "./audit-ml-research-data";

describe("single-symbol research JSONL parser", () => {
  test("parses valid candles without combining symbol streams", () => {
    const rows = parseCandleJsonl([
      JSON.stringify({ time: 900000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }),
      JSON.stringify({ time: 1800000, open: 1.5, high: 2, low: 1, close: 1.8, volume: 12 }),
    ].join("\n"));
    expect(rows).toHaveLength(2);
    expect(rows[1]!.time).toBe(1800000);
  });

  test("rejects malformed JSON and missing numeric candle fields", () => {
    expect(() => parseCandleJsonl("{bad json}")).toThrow("INVALID_JSONL_ROW:1");
    expect(() => parseCandleJsonl(JSON.stringify({ time: 1, open: "1" })))
      .toThrow("INVALID_CANDLE_ROW:1");
  });
});
