// Isolated ML candidate training. This script never persists or promotes a model.
import { fetchKlinesHistory, timeUnitFor, EXCHANGES, FUTURES_EXCHANGES, TIMEFRAMES, type ExchangeName, type Timeframe } from "../src/lib/exchanges";
import type { Candle } from "../src/engine/indicators";
import { runIsolatedMlResearch } from "../src/engine/ml/research";

const BAR_MS: Record<Timeframe, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

async function main() {
  const symbol = (process.argv[2] ?? "BTC/USDT").trim().toUpperCase();
  const timeframe = (process.argv[3] ?? "1h") as Timeframe;
  const marketType = (process.argv[4] ?? "SPOT").toUpperCase() as "SPOT" | "FUTURES";
  const exchange = (process.argv[5] ?? "binance").toLowerCase() as ExchangeName;
  if (!EXCHANGES.includes(exchange)) throw new Error("Unsupported exchange.");
  if (!TIMEFRAMES.includes(timeframe)) throw new Error("Unsupported timeframe.");
  if (marketType !== "SPOT" && marketType !== "FUTURES") throw new Error("marketType must be SPOT or FUTURES.");
  if (marketType === "FUTURES") throw new Error("FUTURES_RESEARCH_BLOCKED: historical funding and derivatives are not available.");
  if (marketType === "FUTURES" && !FUTURES_EXCHANGES.includes(exchange as never)) {
    throw new Error("Futures are not supported by this exchange.");
  }
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) throw new Error("Invalid symbol.");

  const barMs = BAR_MS[timeframe];
  const requested = exchange === "okx" ? 300 : 1000;
  const raw = await fetchKlinesHistory(exchange, symbol, timeframe, marketType, requested);
  if (!raw?.length) throw new Error("No historical candles returned by the exchange.");
  const normalized: Candle[] = timeUnitFor(exchange) === "s"
    ? raw.map((candle) => ({ ...candle, time: candle.time * 1000 }))
    : raw;
  const now = Date.now();
  const closed = normalized.filter((candle) => candle.time + barMs <= now);
  const candidate = runIsolatedMlResearch(closed, {
    exchange,
    sourceExchange: exchange,
    symbol,
    timeframe,
    marketType,
    barMs,
  });
  console.log(JSON.stringify(candidate, null, 2));
}

main().catch((error) => {
  console.error(`[ml-research] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
