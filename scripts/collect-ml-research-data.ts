/**
 * Collect a large, per-symbol Binance SPOT candle corpus for isolated ML research.
 * Raw files are written locally and are intentionally not committed to git.
 *
 * Usage:
 *   bun run ml:collect
 *   bun run ml:collect -- 1000000 15m
 *   bun run ml:collect -- 1000000 15m BTC/USDT,ETH/USDT,SOL/USDT
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchBinanceSpotKlinesPaged, TIMEFRAMES, type Timeframe } from "../src/lib/exchanges";
import { auditResearchCandles } from "../src/engine/ml/research";

// Five highly liquid, established Binance SPOT USDT markets.
// The default one-million-candle corpus is split evenly: 200,000 per symbol.
const DEFAULT_SYMBOLS = [
  "BTC/USDT", "ETH/USDT", "BNB/USDT", "SOL/USDT", "XRP/USDT",
];

function parseArgs() {
  const args = process.argv.slice(2);
  const targetTotal = Number(args[0] ?? 1_000_000);
  const timeframe = (args[1] ?? "15m") as Timeframe;
  const symbols = (args[2] ?? DEFAULT_SYMBOLS.join(","))
    .split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (!Number.isSafeInteger(targetTotal) || targetTotal < 2_000 || targetTotal > 3_000_000) {
    throw new Error("TARGET_TOTAL_MUST_BE_2000_TO_3000000");
  }
  if (!TIMEFRAMES.includes(timeframe)) throw new Error("UNSUPPORTED_TIMEFRAME");
  if (!(symbols.length === 5 || symbols.length === 10) || new Set(symbols).size !== symbols.length ||
      symbols.some((s) => !/^[A-Z0-9]{2,20}\/USDT$/.test(s))) {
    throw new Error("USE_FIVE_OR_TEN_UNIQUE_USDT_SYMBOLS");
  }
  if (Math.floor(targetTotal / symbols.length) < 200) {
    throw new Error("EACH_SYMBOL_NEEDS_AT_LEAST_200_CANDLES");
  }
  return { targetTotal, timeframe, symbols };
}

async function main() {
  const { targetTotal, timeframe, symbols } = parseArgs();
  const outputDir = join("data", "ml-research", `binance-spot-${timeframe}-${Date.now()}`);
  await mkdir(outputDir, { recursive: true });
  const baseCount = Math.floor(targetTotal / symbols.length);
  const remainder = targetTotal % symbols.length;
  const manifest: {
    source: "binance-public-spot-klines";
    timeframe: Timeframe;
    targetTotal: number;
    collectedTotal: number;
    outputDir: string;
    symbols: Array<{ symbol: string; target: number; collected: number; file: string; audit: ReturnType<typeof auditResearchCandles> }>;
  } = {
    source: "binance-public-spot-klines",
    timeframe,
    targetTotal,
    collectedTotal: 0,
    outputDir,
    symbols: [],
  };

  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i]!;
    const target = baseCount + (i < remainder ? 1 : 0);
    console.log(`[ml:collect] ${symbol}: requesting ${target.toLocaleString()} closed candles`);
    const candles = await fetchBinanceSpotKlinesPaged(symbol, timeframe, target);
    if (!candles || candles.length < 200) {
      throw new Error(`INSUFFICIENT_HISTORY:${symbol}:${candles?.length ?? 0}`);
    }
    const audit = auditResearchCandles(candles, timeframe === "15m" ? 900_000 :
      timeframe === "1h" ? 3_600_000 : timeframe === "4h" ? 14_400_000 : 86_400_000);
    const file = `${symbol.replace("/", "-")}.jsonl`;
    const body = candles.map((c) => JSON.stringify(c)).join("\n") + "\n";
    await writeFile(join(outputDir, file), body, "utf8");
    manifest.collectedTotal += candles.length;
    manifest.symbols.push({ symbol, target, collected: candles.length, file, audit });
    console.log(`[ml:collect] ${symbol}: saved ${candles.length.toLocaleString()} bars; gaps=${audit.gaps}`);
  }

  await writeFile(join(outputDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  console.log(JSON.stringify(manifest, null, 2));
  if (manifest.collectedTotal !== targetTotal) {
    throw new Error(`TARGET_NOT_MET: requested ${targetTotal}, collected ${manifest.collectedTotal}`);
  }
}

main().catch((error) => {
  console.error(`[ml:collect] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
