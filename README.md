# SignalDesk — Gated Crypto Signals

**Produced by Mohammad Mahdi Soltani Kiyan**

A quantitative crypto signal terminal: multi-exchange market scanning across SPOT and
FUTURES, a deterministic multi-factor scoring pipeline with regime detection, risk-aware
position sizing, a paper-trading portfolio loop, and a structured system-event ledger —
backed by an independent Node.js API and PostgreSQL. Adaptive learning, ML inference /
training, and AI analysis are currently withheld while their clean-start rebuilds are reviewed.

## Features

### Signal engine (active Node workspace)
- **Watchlist**: pairs across Binance, MEXC, Bybit, KuCoin, OKX — SPOT and FUTURES —
  with 15m / 1h / 4h / 1d timeframes
- **Scan engine**: public klines + tickers (no exchange API keys), 2-minute cache with
  stale fallback, per-exchange promise-gate rate limiting (FIFO semaphore, no busy-wait)
- **Indicators**: EMA 9/21/50 stack, RSI(14), MACD histogram, ATR(14), Bollinger
  position, volume z-score — all z-normalized against rolling windows
- **Data-quality gate**: every scan is graded GOOD / DEGRADED / BAD from persisted
  feature-quality JSON; degraded inputs are surfaced on the card, never silently zero
- **SPOT / FUTURES engines**: futures adds funding rate and basis context; market type
  is a first-class dimension of the schema, engine, and UI

### Scoring, regime, and risk
- **Modular scoring pipeline**: TREND / MOMENTUM / VOLATILITY / VOLUME category scores
  (−100..+100) blended by the validated baseline configuration, with regime context and explainability; closed-paper evidence is recorded, but adaptive weights remain gated and are not applied to scoring
- **Regime detection**: bounded market-state classification feeding score context
- **Adaptive learning (rebuild pending)**: the previous Win/Loss weighting implementation is retained only as legacy reference. The active workspace exposes no adaptive controls and loads no legacy weights. A new closed-paper evidence ledger and bounded processor exist behind global owner and per-user gates (both false); no adaptive weights are applied to signal scoring pending separate approval.
- **Risk management engine (M13)**: structure/ATR-based stops (never fixed percentages), TP1/TP2/TP3 partial-exit ladder, position sizing from equity × risk% ÷ stop distance, liquidation-before-stop protection on futures, deterministic drawdown guards (consecutive losses, daily loss, rolling drawdown, open-risk cap, volatility spike, bad data), cost-aware net R:R, and an explainable 7-dimension Risk Quality Score
- **Risk engine (operational)**: reserve-style limits on active cost-bearing actions (scans and paper trades) per user; AI/training quotas will be re-enabled with their rebuilt services

### ML rebuild (not currently exposed)
The earlier triple-barrier, logistic, and walk-forward research code remains in the repository for offline research reference only. The active Node workspace does not expose model training or use legacy trained artifacts. Model registry and training behavior will be rebuilt and validated from an empty state before being re-enabled.

### Paper trading & portfolio (simulation only)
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
  engine version, and paper engine version. The optional ML model-version field
  is reserved and currently unused.
- **Terminal UI**: dedicated SPOT and FUTURES workspaces, per-signal score sparklines,
  data-quality (DQ) and basis (BASIS) chips; the legacy adaptive controls are withheld

### Observability
- **SYSTEM tab**: per-kind action ledger (runs, error rate, avg/p95 latency, last
  outcome) over the last 24h plus a recent-events feed — active scan and paper actions
  are recorded fail-safely; AI/training event kinds remain reserved for rebuilt services
  (ledger failure can never alter the action it observes)
- **Bounded ledgers**: systemEvents and the rate-limit actionLog are both pruned by
  their writers

### Platform
- **Auth**: fresh email OTP registration through the Node API; anonymous/guest identities and old Convex sessions are not migrated.
- **Security**: every authenticated Node API operation is scoped to the verified session user; input validation and database-side ownership checks reject cross-user access
- **AI analysis**: temporarily withheld from the active workspace pending a clean redesign; no old analysis records are imported.

## Tech Stack

Vite 7 · TypeScript (strict) · React 19 · Tailwind CSS v4 · shadcn/ui · Framer Motion ·
Node.js + Hono API · PostgreSQL (Supabase) · email OTP · Bun (package manager, tests). AI provider integration is not active.

## Setup

```bash
bun install
bun run dev:api         # Node.js API (requires server environment variables and PostgreSQL)
# In another terminal:
bun run dev             # Vite frontend
bun test                # run the unit-test suite
bun run lint            # run ESLint
bun run build           # type-check and create the production build
```

## Environment Variables

Server-side environment (configure in the API host; never expose secrets through VITE_*):

| Key | Required | Purpose |
| --- | --- | --- |
| `GROQ_API_KEY` | reserved / unused | AI analysis is currently disabled; this key is not consumed by the active API |
| `GROQ_MODEL` | reserved / unused | AI analysis is currently disabled |

Client env: set `VITE_SIGNALDESK_API_URL=http://localhost:8787` in `.env.local` for the authenticated Node-backed workspace. `VITE_CONVEX_URL` is ignored by the application entry point.

Node.js API configuration:

| Key | Required | Purpose |
| --- | --- | --- |
| `VITE_SIGNALDESK_API_URL` | required for authenticated routes | Base URL for the Node.js API |
| `API_PORT` | optional | Node API port (default `8787`) |
| `API_HOST` | optional | Node API bind host (default `0.0.0.0`) |
| `WEB_ORIGIN` | optional | Allowed frontend origin for CORS (default `http://localhost:5173`) |

For local development, set `VITE_SIGNALDESK_API_URL=http://localhost:8787` in `.env.local`, configure the server-only variables shown in `.env.server.example`, apply the SQL migrations to a fresh PostgreSQL project, then start `bun run dev:api` and `bun run dev` in separate terminals. If the API URL or server configuration is absent, authenticated routes fail closed and the public demo remains available at `/demo`. New users register again through email OTP; no historical Convex accounts, sessions, signals, adaptive weights, trained models, analyses, paper accounts, or activity records are imported.

The email-auth backend uses PostgreSQL through the Supabase REST interface. Apply migrations in `server/migrations/` in numeric order and configure `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `AUTH_OTP_SECRET`, `AUTH_SESSION_SECRET`, and `FREEBUFF_EMAIL_API_KEY` on the server. Never add these secrets to `VITE_*` variables or commit them. The backend exposes `/api/v1/auth/request-code`, `/api/v1/auth/verify-code`, `/api/v1/auth/me`, and `/api/v1/auth/logout`; missing configuration fails closed. The authenticated frontend always uses this Node API, regardless of any stale `VITE_CONVEX_URL`. The legacy Convex runtime, schema, auth, and dashboard source have been removed from the application tree. The direct `convex` and `@convex-dev/auth` dependencies have been removed from the application manifest and workspace lockfile. No Convex runtime or historical Convex data is used.

## Project Structure

```
server/
├── auth.ts, user-data.ts, signals.ts, paper-trading.ts
├── ml.ts, observability.ts, rate-limit.ts
└── migrations/            # fresh PostgreSQL schema; no historical import

src/
├── engine/               # PURE, unit-tested math — no DB, no fetches
│   ├── indicators.ts, features.ts, categories.ts, dataQuality.ts
│   ├── spotEngine.ts, futuresEngine.ts, adaptive.ts, weightConfig.ts
│   ├── regime.ts, risk.ts, portfolio.ts, terminal.ts
│   ├── labeling.ts, backtest.ts, baselines.ts, observability.ts
│   └── ml/               # logistic.ts, dataset.ts, calibration.ts, metrics.ts,
│                         # walkforward.ts, gate.ts, pipeline.ts
├── pages/                # landing, auth, dashboard, and demo terminal
├── components/           # dashboard, layout, market, signal, and shadcn/ui components
├── hooks/                # responsive layout, desk section, and time hooks
├── assets/               # bundled frontend assets
├── demo/                 # deterministic demo market data
└── engine/               # pure quantitative logic and unit tests

docs/                     # environment, research, audit, and phase reports
data/                     # versioned raw/normalized market data and manifests
.phase20-data/             # Phase 20 research inputs and registry
.phase21-data/             # Phase 21 datasets, OOF predictions, and registry
.phase221-data/            # Phase 22.1 incremental model artifacts

scripts/
├── phase20/               # acquisition and experiments
├── phase205/              # baseline and diagnostics
├── phase21/               # training, ablation, validation, and audits
├── phase22/               # ingestion, strategy, and training
├── phase22_1/             # incremental model updates and storage
├── train-model.ts         # reproducible training artifact
└── walkforward.ts         # purged anchored walk-forward validation
```

## Repository housekeeping

Research datasets, phase registries, model artifacts, and audit reports are retained as
versioned research evidence. They are not disposable build output. Generated local
builds, dependency folders, coverage reports, and environment files should stay out of
git; see `.gitignore`.

## Signal Flow

1. Add a pair (e.g. BTC/USDT · binance · 1h · SPOT) to the watchlist.
2. **Scan** pulls candles + ticker through the cache, checks data quality, computes
   normalized features, and blends deterministic category scores under regime context.
   Adaptive weights and ML inference are currently disabled.
3. **Signal Detail** expands the WHY: supporting and contradicting observations, the
   baseline gate result, data-quality caveats, and the market chart (candles + EMA21 +
   VWAP + volume with the risk plan's SL/TP marked).
4. Take the idea on paper: **open → settle → close** a simulated position sized by the
   portfolio engine. No real exchange orders are submitted.
5. Review paper-position outcomes and portfolio statistics. Adaptive feedback is not
   captured in an immutable closed-paper audit ledger but not applied to signal scoring.
6. The SYSTEM tab shows scan and paper-trading events; AI/training events are reserved
   for future rebuilt services.

## Engineering Guarantees

- **435 unit tests** over the pure engine (indicators, features, labeling, backtest,
  walk-forward, portfolio + execution realism, risk, regime,
  correlation/concentration, terminal, observability; ML/AI/adaptive rebuilds are pending)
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
