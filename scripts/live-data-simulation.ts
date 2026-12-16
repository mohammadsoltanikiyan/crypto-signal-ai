/**
 * Live-data simulation smoke test.
 *
 * Tries public exchange SPOT endpoints in order, validates a real ticker and
 * closed-candle series, then runs the existing pure signal engine. Some
 * hosted CI regions are restricted by individual exchanges, so the test
 * falls back to another already-supported public venue. It never submits
 * orders or writes to a paper account.
 */
import { EXCHANGES, fetchSpotData, isUsableTicker, timeUnitFor } from "../src/convex/exchanges";
import { runSpotScan } from "../src/engine/spotEngine";
import { computeFeatures } from "../src/engine/features";
import { checkCandleQuality } from "../src/engine/dataQuality";

const symbol = "BTC/USDT";
const timeframe = "15m";
const attempts: string[] = [];
let completed: {
  exchange: string;
  price: number;
  changePct24h: number;
  closedCandles: number;
  score: number;
  side: string;
  gate: string;
  atrPct: number;
  dataQuality: string;
} | null = null;

for (const exchange of EXCHANGES) {
  const market = await fetchSpotData(exchange, symbol, timeframe);
  if (!market || !isUsableTicker(market.ticker) || market.klines.length < 40) {
    attempts.push(`${exchange}: no usable ticker/candle snapshot`);
    continue;
  }

  const quality = checkCandleQuality(market.klines, timeframe, timeUnitFor(exchange), Date.now());
  if (!quality.ok) {
    attempts.push(`${exchange}: candle quality rejected (${quality.issues.map((x) => x.code).join(", ")})`);
    continue;
  }

  const features = computeFeatures(market.klines);
  if (!features) {
    attempts.push(`${exchange}: feature generation returned null`);
    continue;
  }

  const result = runSpotScan({
    symbol,
    exchange,
    timeframe,
    candles: market.klines,
    price: market.ticker.price,
    quoteVolume24h: market.ticker.quoteVolume24h,
    weights: {},
    features,
    now: Date.now(),
  });

  for (const [name, value] of Object.entries({
    price: market.ticker.price,
    changePct24h: market.ticker.changePct24h,
    score: result.score,
    probability: result.probability,
    atrPct: result.atrPct,
  })) {
    if (!Number.isFinite(value)) throw new Error(`${exchange}: ${name} is not finite`);
  }

  if (!["LONG", "HOLD", "EXIT", "NEUTRAL"].includes(result.side)) {
    throw new Error(`${exchange}: unexpected engine side ${result.side}`);
  }

  completed = {
    exchange,
    price: market.ticker.price,
    changePct24h: market.ticker.changePct24h,
    closedCandles: market.klines.length,
    score: result.score,
    side: result.side,
    gate: result.gate,
    atrPct: result.atrPct,
    dataQuality: quality.quality,
  };
  break;
}

if (!completed) {
  throw new Error(`No supported exchange returned valid live BTC/USDT data. Attempts: ${attempts.join("; ")}`);
}

console.log(JSON.stringify({
  status: "PASS",
  mode: "PUBLIC_LIVE_DATA_TO_SIGNAL_ENGINE_SIMULATION",
  symbol,
  timeframe,
  ...completed,
  ordersPlaced: 0,
  attemptsBeforeSuccess: attempts,
}, null, 2));
