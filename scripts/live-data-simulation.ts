/**
 * Live-data simulation smoke test.
 *
 * Pulls public Binance BTC/USDT SPOT data, validates the snapshot and closed
 * candle series, then runs the existing pure signal engine. It never creates
 * exchange orders or writes to a paper account.
 */
import { fetchSpotData, isUsableTicker, timeUnitFor } from "../src/convex/exchanges";
import { runSpotScan } from "../src/engine/spotEngine";
import { computeFeatures } from "../src/engine/features";
import { checkCandleQuality } from "../src/engine/dataQuality";

const exchange = "binance";
const symbol = "BTC/USDT";
const timeframe = "15m";

const market = await fetchSpotData(exchange, symbol, timeframe);
if (!market) throw new Error("Live-data simulation failed: Binance returned no market snapshot");
if (!isUsableTicker(market.ticker)) throw new Error("Live-data simulation failed: invalid ticker snapshot");
if (market.klines.length < 40) throw new Error(`Live-data simulation failed: only ${market.klines.length} closed candles`);

const quality = checkCandleQuality(market.klines, timeframe, timeUnitFor(exchange), Date.now());
if (!quality.ok) {
  throw new Error(`Live-data simulation failed: candle quality rejected: ${quality.issues.map((x) => x.code).join(", ")}`);
}

const features = computeFeatures(market.klines);
if (!features) throw new Error("Live-data simulation failed: feature generation returned null");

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
  if (!Number.isFinite(value)) throw new Error(`Live-data simulation failed: ${name} is not finite`);
}

if (!["LONG", "HOLD", "EXIT", "NEUTRAL"].includes(result.side)) {
  throw new Error(`Live-data simulation failed: unexpected engine side ${result.side}`);
}

console.log(JSON.stringify({
  status: "PASS",
  mode: "PUBLIC_LIVE_DATA_TO_SIGNAL_ENGINE_SIMULATION",
  exchange,
  symbol,
  timeframe,
  closedCandles: market.klines.length,
  price: market.ticker.price,
  changePct24h: market.ticker.changePct24h,
  score: result.score,
  side: result.side,
  gate: result.gate,
  atrPct: result.atrPct,
  dataQuality: quality.quality,
  ordersPlaced: 0,
}, null, 2));
