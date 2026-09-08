# SignalDesk — Gated Crypto Signals

**Produced by Mohammad Mahdi Soltani Kiyan**

A quantitative crypto signal engine web app: multi-exchange market scanning, weighted multi-factor scoring, and a hard ML win-probability gate that suppresses low-conviction trades. Ported from a Telegram bot architecture to a full web experience on Vite + React + Convex.

## Features

- **Watchlist**: track pairs across Binance, MEXC, Bybit, KuCoin, OKX with 15m / 1h / 4h / 1d timeframes
- **Scan engine**: public klines + 24h tickers (no exchange API keys), 2-minute cache, per-exchange rate limiting
- **Indicators**: EMA 9/21/50 stack, RSI(14), MACD histogram, ATR(14) volatility regime
- **Weighted scoring**: TREND / MOMENTUM / VOLATILITY / VOLUME categories scored −100..+100, blended by adaptive weights
- **Hard ML gate**: win-probability estimate with `WARN < 50%` and `HARD BLOCK < 35%` thresholds — blocked signals are suppressed, not just labeled
- **Adaptive weights**: grade signals Win/Loss; categories that predict your outcomes gain weight (up to 1.5x), unreliable ones are damped (down to 0.5x) after 5+ samples
- **AI notes**: Groq (Llama 3.3 70B) narrative trading-desk briefs, with a rule-based fallback when no key is set
- **Auth**: email OTP + guest sign-in, protected terminal route

## Tech Stack

Vite · TypeScript · React 19 · Tailwind v4 · shadcn/ui · Framer Motion · Convex (backend, database, auth) · Groq Cloud (AI narratives)

## Setup

```bash
bun install
bun convex dev --once   # push Convex functions + generate types
bun run dev             # start the Vite dev server
```

## Environment Variables

Convex backend (set via `bun convex env set KEY value`):

| Key | Required | Purpose |
| --- | --- | --- |
| `GROQ_API_KEY` | optional | Enables LLM narrative AI notes (rule-based fallback without it) |
| `GROQ_MODEL` | optional | Defaults to `llama-3.3-70b-versatile` |

Client env (`VITE_CONVEX_URL`, `CONVEX_DEPLOYMENT`) is provisioned by the platform.

## Project Structure

```
src/
├── convex/
│   ├── schema.ts         # watchlist, signals, adaptiveWeights, aiAnalyses tables
│   ├── exchanges.ts      # market data fetchers, indicators, scoring, ML gate, adaptive weights
│   └── signals.ts        # queries / mutations / actions API
├── pages/
│   ├── Landing.tsx       # terminal-themed marketing page
│   ├── Dashboard.tsx     # signal terminal (protected)
│   └── Auth.tsx          # email OTP + guest sign-in
├── components/           # shadcn/ui primitives + RequireAuth
└── hooks/use-auth.ts     # auth state hook
```

## Signal Flow

1. Add a pair (e.g. BTC/USDT · binance · 1h) to the watchlist
2. **Scan** pulls candles + ticker through the cache, computes indicators, blends category scores, applies the ML gate
3. Trades that pass the gate can be taken; grade the outcome **Win/Loss**
4. Feedback updates the adaptive weights for that symbol+exchange+category
5. Future scans weight categories by what actually predicted your results

## Disclaimer

Public market data only. Signals are quantitative estimates, not financial advice.

---
© 2026 Mohammad Mahdi Soltani Kiyan. Produced by Mohammad Mahdi Soltani Kiyan.
