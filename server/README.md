# SignalDesk API

Independent Node.js HTTP API service using Node's native HTTP server and Hono routing. Bun is used only to bundle the TypeScript entrypoint for Node. This is the first migration slice: public
market data only. It deliberately reuses the existing exchange adapters and
does not replace authentication, persistence, signal scans, ML, or paper
trading yet.

## Run locally

```bash
bun run dev:api
```

The API listens on `http://localhost:8787` by default. Node.js 20+ is recommended for the built server.

For the production-style Node.js build, run `bun run build:api` followed by `bun run start:api`. The development script runs the TypeScript entrypoint with Bun watch mode.

## Environment

- `API_PORT`: API port (default: `8787`)
- `API_HOST`: bind host (default: `0.0.0.0`)
- `WEB_ORIGIN`: allowed browser origin (default: `http://localhost:5173`)

No exchange API keys are required for these public market-data endpoints.

## Endpoints

- `GET /health`
- `GET /api/v1/market/quote?exchange=binance&symbol=BTC%2FUSDT&marketType=SPOT`
- `GET /api/v1/market/candles?exchange=binance&symbol=BTC%2FUSDT&marketType=SPOT&timeframe=1h`

Supported exchanges: Binance, MEXC, Bybit, KuCoin, OKX. Futures are currently
supported only by Binance, Bybit, and OKX, matching the existing adapter
capability matrix.

Responses identify the requested/source exchange and observation time. The
API does not silently switch venues and does not return cached stale quotes.

## Scope and migration safety

The existing Convex-backed application remains unchanged during this stage.
Do not remove Convex dependencies or route/auth providers until the replacement
auth, user data, scan, ML, observability, and paper-trading services have been
implemented and verified.
