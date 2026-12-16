# SignalDesk — Gated Crypto Signals

**Produced by Mohammad Mahdi Soltani Kiyan**

A quantitative crypto signal terminal: multi-exchange market scanning across SPOT and
FUTURES, a modular multi-factor scoring pipeline with regime detection, an honest ML
meta-label gate trained on triple-barrier labels, risk-aware position sizing, a full
paper-trading portfolio loop, and a structured system-event ledger — ported from a
Telegram bot architecture to a full web experience on Vite + React + Convex.

## Features

### Signal engine
- **Watchlist**: pairs across Binance, MEXC, Bybit, KuCoin, OKX — SPOT and FUTURES —
  with 15m / 1h / 4h / 1d timeframes
- **Scan engine**: public klines + tickers (no exchange API keys), short-lived market-data
  caching, per-exchange promise-gate rate limiting (FIFO semaphore, no busy-wait)
- **Exchange failover**: SPOT scans try the preferred venue followed by supported
  alternatives; FUTURES scans stay within futures-capable venues. Invalid or low-quality
  snapshots trigger the next venue instead of silently producing a signal
- **Live quotes**: dashboard refreshes live prices independently of scan snapshots;
  quote polling uses the same venue fallback and never treats stale cache as a live quote
- **Indicators**: EMA 9/21/50 stack, RSI(14), MACD histogram, ATR(14), Bollinger
  position, volume z-score — all z-normalized against rolling windows
- **Data-quality gate**: every scan is graded GOOD / DEGRADED / BAD from persisted
  feature-quality JSON; degraded inputs are surfaced on the card, never silently zero
- **SPOT / FUTURES engines**: futures adds funding rate and basis context; market type
  is a first-class dimension of the schema, engine, and UI

### Scoring, regime, and risk
- **Modular scoring pipeline**: TREND / MOMENTUM / VOLATILITY / VOLUME category scores
  (−100..+100) blended by adaptive weights, with regime context and explainability
- **Regime detection**: bounded market-state classification feeding score context
- **Adaptive learning (M14)**: Win/Loss feedback moves per-category weights through a time-decayed, shrunk estimator with a continuous statistical-significance gate (z vs chance) and an evidence ramp — thin evidence nudges, proven edge moves. Bounded 0.5x–1.5x, cooldown between updates, per-outcome steps verified ≤ 0.05, and every adaptation logged with what/why/expected-effect
- **Risk management engine (M13)**: structure/ATR-based stops (never fixed percentages), TP1/TP2/TP3 partial-exit ladder, position sizing from equity × risk% ÷ stop distance, liquidation-before-stop protection on futures, deterministic drawdown guards (consecutive losses, daily loss, rolling drawdown, open-risk cap, volatility spike, bad data), cost-aware net R:R, and an explainable 7-dimension Risk Quality Score
- **Risk engine (operational)**: reserve-style limits on every cost-bearing action (scans, AI notes, training, paper trades) per user

### Honest ML (no fabricated metrics)
- **Triple-barrier labeling** with vertical timeout on real candle history
- **Regularized logistic meta-label baseline** — the heuristic probability is *never*
  labeled as ML; the UI only claims a model when a trained model actually gated the scan
- **Purged, embargoed walk-forward validation** with per-fold metrics, pooled AUC/PR-AUC/
  Brier, calibration bins, and class-balance checks; results without demonstrated edge
  are printed as **EDGE NOT DEMONSTRATED** — the ML gate suppresses signals only when a
  validated model is live, otherwise the label says so
- **Reproducibility scripts**: `scripts/train-model.ts` and `scripts/walkforward.ts`
  run the same shared pipeline as the Convex action (identical inputs + versions ⇒
  identical model)

### Paper trading & portfolio
- **Paper account** per user: cash balance, open positions, equity curve
- **Open / settle / close** paper positions sized by the risk engine — paper ≠
  execution: no orders, no keys, no withdrawals
- **Execution realism (M15)**: size-aware slippage on entry and exit
  (base + impact vs 24h ADV, capped, flat-base fallback disclosed when ADV is
  unknown), real side-aware funding accrual at the venue rate captured at
  entry (longs pay positive rates; manual closes accrue too), and an
  append-only **fill ledger** (ENTRY/EXIT with raw vs slipped price, fees,
  volume reference) behind the position
- **Reproducibility stamps**: every position records strategy version, risk
  engine version, paper engine version, and the ML model version when the
  origin signal was ML-gated
- **Terminal UI**: dedicated SPOT and FUTURES terminals, per-signal score sparklines,
  data-quality (DQ) and basis (BASIS) chips, and an ADAPTIVE tab for feedback weights

### Observability
- **SYSTEM tab**: per-kind action ledger (runs, error rate, avg/p95 latency, last
  outcome) over the last 24h plus a recent-events feed — scan_one, scan_all, ai_analysis,
  train_model, paper_open, paper_settle, paper_close are all recorded, fail-safely
  (ledger failure can never alter the action it observes)
- **Bounded ledgers**: systemEvents and the rate-limit actionLog are both pruned by
  their writers

### Platform
- **Auth**: email OTP + guest sign-in, protected terminal route with returnTo preservation
- **Security**: every public Convex function is auth-scoped to the calling user; input
  clamping on list reads; Convex schema validation is ON (typo'd fields are rejected)
- **AI notes**: Groq (Llama 3.3 70B) narrative trading-desk briefs with a rule-based
  fallback when no key is set

## Tech Stack

Vite 7 · TypeScript (strict) · React 19 · Tailwind CSS v4 · shadcn/ui · Framer Motion ·
Convex (backend, database, auth) · Groq Cloud (AI narratives) · Bun (package manager,
tests)

## Setup

```bash
bun install
bun convex dev --once   # push Convex functions + generate types
bun run dev             # start the Vite dev server
bun test                # run unit tests
bun run build           # type-check and create the production build
```

## Live market data validation

The `Live market data validation` GitHub Actions workflow runs on pushes to
`feature/live-market-data`, pull requests targeting `main`, and manual dispatch. It
installs from the frozen Bun lockfile, runs the unit suite, executes a public BTC/USDT
15m market-data-to-signal simulation, and performs a TypeScript + production build.
The simulation only reads public market data; it does not place orders or create paper
trades. Exchange availability can vary by CI region, so the simulation tries supported
SPOT venues until it finds a valid, quality-checked snapshot.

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
│   ├── schema.ts         # watchlist, signals, adaptiveWeights, aiAnalyses, mlModels,
│   │                     # paperAccounts, paperPositions, paperFills, actionLog, systemEvents
│   ├── exchanges.ts      # market-data fetchers, cache, FIFO rate limiter, scan driver
│   ├── signals.ts        # watchlist CRUD, scan actions, feedback, AI notes (auth-scoped)
│   ├── ml.ts             # model training / registry (self-scoped reads)
│   ├── paper.ts          # paper open / settle / close (S2-limited)
│   ├── limits.ts         # reserve-style per-user cost ledger + pruning
│   ├── observability.ts  # event ledger writer (pruning) + SYSTEM tab queries
│   └── auth.ts, auth.config.ts, http.ts, users.ts
├── engine/               # PURE, unit-tested math — no DB, no fetches
│   ├── indicators.ts, features.ts, categories.ts, dataQuality.ts
│   ├── spotEngine.ts, futuresEngine.ts, adaptive.ts, weightConfig.ts
│   ├── regime.ts, risk.ts, portfolio.ts, terminal.ts
│   ├── labeling.ts, backtest.ts, baselines.ts, observability.ts
│   └── ml/               # logistic.ts, dataset.ts, calibration.ts, metrics.ts,
│                         # walkforward.ts, gate.ts, pipeline.ts
├── pages/
│   ├── Landing.tsx       # terminal-themed marketing page
│   ├── Dashboard.tsx     # signal terminal (protected): SPOT / FUTURES / ADAPTIVE /
│   │                     # PAPER / SYSTEM tabs
│   ├── Auth.tsx          # email OTP + guest sign-in
│   └── NotFound.tsx
├── components/           # shadcn/ui primitives + app components
├── hooks/                # auth, responsive layout, and time hooks
└── assets/               # bundled frontend assets

scripts/
├── train-model.ts        # reproducible training artifact (same pipeline as the action)
└── walkforward.ts        # purged anchored walk-forward on real exchange history
```

## Signal Flow

1. Add a pair (e.g. BTC/USDT · binance · 1h · SPOT) to the watchlist
2. **Scan** pulls candles + ticker through the cache, checks data quality, computes
   normalized features, blends category scores under regime context, and applies the
   adaptive weights
3. If a validated ML model exists for that scope it gates the result; otherwise the
   heuristic score stands and the card says so honestly
4. **Signal Detail** expands the WHY: what supports the direction, what contradicts it,
   why the gate passed/warned/blocked, the audit chain, and the market chart (candles +
   EMA21 + VWAP + volume with the risk plan's SL/TP marked)
4. Take the idea on paper: **open → settle → close** a paper position sized by the
   portfolio engine
5. Grade outcomes **Win/Loss** — feedback drives the decayed, shrunk adaptive weights
6. The SYSTEM tab shows what every scan, AI call, training run, and paper trade cost
   and how long it took

## Engineering Guarantees

- **435 unit tests** over the pure engine (indicators, features, labeling, backtest,
  walk-forward, adaptive weights, portfolio + execution realism, risk, regime,
  correlation/concentration, terminal, observability, ML)
- No look-ahead anywhere: features use only past bars; walk-forward folds are purged and
  embargoed; missing exchange data renders as `unavailable`, never `0`
- Unvalidated results are labeled **EDGE NOT DEMONSTRATED** rather than dressed up
- Correlated exposure is bounded: entries are blocked on duplicate same-side assets,
  base/sector concentration, and correlation-weighted effective open risk — ten
  "good" signals can never silently become one large bet
- Phase 0→19 roadmap complete: **v1.0 Release Candidate** — audited and hardened,
  explicitly honest that walk-forward edge is NOT demonstrated on reachable data
- Live trading stays disabled: Signal generation is not execution

## Disclaimer

Public market data only. Signals are quantitative estimates, not financial advice.
Paper trading results are simulated and do not represent real trading performance.

---
© 2026 Mohammad Mahdi Soltani Kiyan. Produced by Mohammad Mahdi Soltani Kiyan.
