import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { Candle } from "../src/engine/indicators";
import { auditResearchCandles } from "../src/engine/ml/research";

const BAR_MS: Record<string, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

/** Parse one symbol's newline-delimited candle file; never merges market series. */
export function parseCandleJsonl(content: string): Candle[] {
  const rows: Candle[] = [];
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error(`INVALID_JSONL_ROW:${index + 1}`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`INVALID_CANDLE_ROW:${index + 1}`);
    }
    const row = value as Record<string, unknown>;
    const keys = ["time", "open", "high", "low", "close", "volume"] as const;
    if (!keys.every((key) => typeof row[key] === "number")) {
      throw new Error(`INVALID_CANDLE_ROW:${index + 1}`);
    }
    rows.push({
      time: row.time as number,
      open: row.open as number,
      high: row.high as number,
      low: row.low as number,
      close: row.close as number,
      volume: row.volume as number,
    });
  }
  return rows;
}

async function main() {
  const [filePath, symbolArg, timeframeArg = "15m", expectedArg = "200000"] = process.argv.slice(2);
  if (!filePath || !symbolArg || !/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbolArg)) {
    throw new Error("Usage: bun run ml:audit-data -- <one-symbol.jsonl> <BASE/USDT> [15m|1h|4h|1d] [expected-count]");
  }
  const symbol = symbolArg.toUpperCase();
  const timeframe = timeframeArg;
  const barMs = BAR_MS[timeframe];
  const expectedCount = Number(expectedArg);
  if (!barMs || !Number.isSafeInteger(expectedCount) || expectedCount < 200) {
    throw new Error("INVALID_AUDIT_OPTIONS");
  }
  const expectedFile = `${symbol.replace("/", "-")}.jsonl`;
  if (basename(filePath) !== expectedFile) {
    throw new Error(`SYMBOL_FILE_MISMATCH: expected ${expectedFile}`);
  }

  const candles = parseCandleJsonl(await readFile(filePath, "utf8"));
  const audit = auditResearchCandles(candles, barMs);
  const report = {
    status: candles.length === expectedCount
      ? audit.gaps === 0 ? "PASS_CONTIGUOUS" : "PASS_COUNT_GAPS_REVIEW_REQUIRED"
      : "FAIL_COUNT",
    symbol,
    timeframe,
    expectedCount,
    actualCount: candles.length,
    exactCount: candles.length === expectedCount,
    ...audit,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.exactCount) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`[ml:audit-data] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
