const baseUrl = (process.env.API_BASE_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const scope = "exchange=mexc&symbol=BTC%2FUSDT&marketType=SPOT";

const quoteResponse = await fetch(`${baseUrl}/api/v1/market/quote?${scope}`);
if (!quoteResponse.ok) {
  throw new Error(`Quote endpoint returned HTTP ${quoteResponse.status}: ${await quoteResponse.text()}`);
}
const quote = (await quoteResponse.json()) as {
  available: boolean;
  exchange: string;
  sourceExchange: string;
  price: number;
  observedAt: number;
};
if (
  !quote.available ||
  quote.exchange !== "mexc" ||
  quote.sourceExchange !== "mexc" ||
  !Number.isFinite(quote.price) ||
  quote.price <= 0 ||
  !Number.isFinite(quote.observedAt)
) {
  throw new Error("Quote endpoint returned an invalid or mismatched market snapshot.");
}

const candlesResponse = await fetch(
  `${baseUrl}/api/v1/market/candles?${scope}&timeframe=15m`,
);
if (!candlesResponse.ok) {
  throw new Error(
    `Candles endpoint returned HTTP ${candlesResponse.status}: ${await candlesResponse.text()}`,
  );
}
const candleBody = (await candlesResponse.json()) as {
  available: boolean;
  exchange: string;
  sourceExchange: string;
  candles: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }[];
};
if (
  !candleBody.available ||
  candleBody.exchange !== "mexc" ||
  candleBody.sourceExchange !== "mexc" ||
  !Array.isArray(candleBody.candles) ||
  candleBody.candles.length < 2
) {
  throw new Error("Candles endpoint returned an invalid or mismatched candle set.");
}
for (const candle of candleBody.candles) {
  const values = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume];
  if (!values.every(Number.isFinite) || candle.time <= 0 || candle.close <= 0) {
    throw new Error("Candles endpoint returned a non-finite or invalid OHLCV row.");
  }
}

console.info(
  JSON.stringify({
    status: "PASS",
    exchange: quote.sourceExchange,
    symbol: "BTC/USDT",
    quotePrice: quote.price,
    quoteObservedAt: quote.observedAt,
    candleCount: candleBody.candles.length,
    latestCandleClose: candleBody.candles.at(-1)?.close,
  }),
);
