# SignalDesk API

Independent Node.js HTTP API service using Node's native HTTP server and Hono routing. Bun is used only to bundle the TypeScript entrypoint for Node. This is the primary authenticated backend for market data, email-OTP authentication, user data, signal scans, observability, and paper trading. New accounts and application state start empty; no historical Convex records are imported. Earlier adaptive-feedback, AI-analysis, and ML-training ports are provisional legacy implementations and are not exposed in the active workspace while those capabilities are redesigned.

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
- `SUPABASE_URL`: URL of the managed PostgreSQL project's REST endpoint
- `SUPABASE_SERVICE_ROLE_KEY`: server-only service role key; never expose to Vite/client code
- `AUTH_OTP_SECRET`: high-entropy secret used to HMAC email OTP values and rate-limit identifiers
- `AUTH_SESSION_SECRET`: separate high-entropy secret used to hash session tokens
- `FREEBUFF_EMAIL_API_KEY`: server-only key used to deliver one-time email codes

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

## Independent email authentication

The API exposes `POST /api/v1/auth/request-code`, `POST /api/v1/auth/verify-code`, `GET /api/v1/auth/me`, and `POST /api/v1/auth/logout`. The first user-data slice adds `GET`/`POST /api/v1/user/watchlist`, `DELETE /api/v1/user/watchlist/:id`, `GET /api/v1/user/signals`, `GET /api/v1/user/signal-history`, `GET /api/v1/user/adaptive-weights`, `GET /api/v1/user/analyses`, `GET /api/v1/user/ml-models`, `GET /api/v1/user/events`, `GET /api/v1/user/paper/account`, and `GET /api/v1/user/paper/positions`. Every read/write is scoped to the validated session user; watchlist mutations run transactionally and preserve the 40-item cap, idempotent adds, and related signal/weight cleanup. It uses PostgreSQL through the Supabase PostgREST interface so the Node service does not need a database driver dependency. Apply `migrations/001_auth.sql` to the PostgreSQL database before enabling these routes. The additive `migrations/002_user_data.sql` creates the PostgreSQL equivalents for watchlists, signals, adaptive weights, ML model artifacts, paper accounts/positions/fills, action logs, system events, and AI analyses. The SQL functions atomically enforce email/IP request limits, expire codes, cap verification attempts, create users only after successful verification, and persist hashed session tokens. The browser receives only an HttpOnly, SameSite=Lax session cookie; raw session tokens and OTP hashes are never stored in the database.

Email delivery currently reuses the existing Freebuff OTP provider via `FREEBUFF_EMAIL_API_KEY`. The key must be configured on the API server. Missing configuration fails closed with HTTP 503; there is no demo or hard-coded verification code.

The SQL migration also adds `signaldesk_reserve_action`, an atomic per-user rate-limit reservation matching the existing scan/quote/AI/training limits. It serializes concurrent reservations by user and action kind, so later Node scan and training routes can preserve the current cost controls instead of relying on non-atomic application-side counts.

In production, every browser state-changing request must include the exact configured `Origin`; missing and mismatched origins are rejected. The session cookie uses `HttpOnly; SameSite=Lax`. Host the frontend and API on the same site (for example, expose the API through a same-site `/api` reverse proxy) and set `WEB_ORIGIN` to the exact browser origin. A frontend and API on unrelated registrable domains will not share this Lax cookie; do not switch to `SameSite=None` without also designing and testing a CSRF protection policy. The API derives its rate-limit IP from the TCP peer and deliberately ignores client-supplied forwarding headers; when deploying behind a proxy, configure a trusted-proxy strategy before relying on per-client IP limits.

The authenticated frontend now uses the independent Node/PostgreSQL workspace whenever `VITE_SIGNALDESK_API_URL` is configured. The `VITE_CONVEX_URL` variable is ignored by the application entry point and cannot activate the legacy Convex dashboard or auth flow. The active workspace supports watchlists, scans/history, observability, and paper trading. Adaptive learning, ML training, and AI analysis controls are intentionally withheld while those systems are redesigned from first principles; the earlier API ports are not accepted as final implementations. PostgreSQL migrations create fresh empty application tables; users sign up again through email OTP and signals, paper accounts, positions, fills, and activity history are created anew. No historical Convex export/import, identity mapping, or session migration is planned.

## Scope and migration safety

The Node/PostgreSQL API is the only authenticated application path. Keep real-money exchange execution disabled; paper trading is simulation-only. The legacy Convex runtime, source tree, and direct package dependencies have been removed. The active application does not connect to Convex or import historical Convex data.


## Signal scans

The authenticated endpoint `POST /api/v1/signals/scan-all` processes the current user's watchlist sequentially and reserves one `scan_all` quota slot. Adaptive weighting and ML inference are disabled; scans use the deterministic baseline engine with neutral category weights. It returns per-pair success/failure results without aborting the entire batch after one unavailable market.

The authenticated endpoint `POST /api/v1/signals/scan/:watchlistId` runs the deterministic pure SPOT/FUTURES scoring engines in the Node API. It resolves the watchlist item under the current user, reserves the existing per-user `scan_one` quota in PostgreSQL, validates closed-candle data quality, uses neutral adaptive weights, does not load or apply ML artifacts, and stores the result in that user's PostgreSQL signal history. The history remains bounded to 40 rows per full market scope.

The scan route is served by the primary Node API. A failed quota store or signal persistence operation fails closed; the endpoint does not return a fabricated or partially stored signal.


## Paper account initialization

`POST /api/v1/user/paper/account` creates or safely resets a per-user SPOT/FUTURES paper account. Starting equity is bounded to 100–10,000,000 quote units; SPOT leverage is always 1x and FUTURES leverage is clamped to 1–20x. The database transaction serializes concurrent account changes, refuses reset while any position is open, and preserves closed position history. This endpoint only manages simulated paper capital; it never places real exchange orders.


## Paper position execution

The Node API now exposes authenticated, simulated-only position lifecycle routes:

- `POST /api/v1/user/paper/open` — opens a SPOT/FUTURES paper position using a fresh quote from the explicitly requested exchange. The client supplies exchange, symbol, timeframe, market type, side, optional stop/target/leverage, optional owned origin-signal ID, and a required UUID `idempotencyKey`. The API does not accept a client-supplied execution price.
- `POST /api/v1/user/paper/:positionId/close` — manually closes an open position using a fresh quote from that position's exchange. The user ID is always taken from the verified session.

Both routes reuse the existing pure risk, portfolio, correlation, sizing, fill, fee, slippage, and funding engines. Entries are rejected when the risk/concentration checks, available cash, five-position cap, or 80% margin-use cap fail. SPOT remains 1x; FUTURES leverage is bounded by the account and engine caps. Missing funding data is explicitly modeled as zero and disclosed rather than fabricated.

Migration 004 adds service-role-only PostgreSQL RPCs. Each open transaction locks the account, rechecks cash and portfolio limits, inserts the position and ENTRY fill, and reserves margin atomically. Each close transaction locks the account and position, refuses an already-closed position, appends one EXIT fill, releases margin, and realizes net PnL atomically. Entry idempotency keys prevent retries from creating duplicate positions or debiting margin twice. These APIs do not place, cancel, or modify real exchange orders.

The Node paper API is the authenticated workspace implementation. It only manages simulated capital and never places real exchange orders.


## Paper position settlement

`POST /api/v1/user/paper/settle` accepts `{ "marketType": "SPOT" | "FUTURES" }` and processes the authenticated user's open positions sequentially. It fetches each position's candle history from its recorded exchange and reuses the existing `settlePaperPosition` engine for pessimistic TP/SL barrier ordering, max-holding TIME exits, adverse exit slippage, fees, funding, MFE/MAE, and unrealized marks. Positions with unavailable candles are returned as `NO_DATA`; they are not force-closed.

Migration 005 adds service-role-only, account/position-locked RPCs for live mark updates and automatic TP/SL/TIME settlement. A settlement transaction verifies the PnL identity against the stored position and fee schedule, appends one EXIT fill, closes the position, releases margin, and realizes PnL atomically. Repeated settlement attempts cannot credit the account twice. This is a user-triggered endpoint, not a background scheduler; automatic scheduling and operational cadence remain separate work.


The paper read API also exposes authenticated `GET /api/v1/user/paper/stats?marketType=SPOT`, `GET /api/v1/user/paper/summary?marketType=SPOT`, and `GET /api/v1/user/paper/:positionId/fills`. Stats and summary reuse the stored position/fill ledger and correlation engine; fill lookup first verifies that the position belongs to the current session user. These are read-only endpoints and never accept a caller-supplied user ID.


## Legacy adaptive feedback endpoint (disabled; rebuild pending)

The endpoint is intentionally blocked with HTTP 410 in the active app. Its previous implementation is retained only for reference and must not be re-enabled without a fresh design, tests, and an empty-state validation. The historical handler accepted `{ "outcome": "win" | "loss" }` for a directional signal owned by the authenticated user. It reuses the canonical `planAdaptation` engine to plan category-specific win/loss post-states. Migration 006 applies the feedback marker, adaptive-weight post-states, and best-effort adaptation events in one service-role-only transaction. Row/advisory locks and expected-state checks prevent concurrent feedback from double-counting or overwriting a newer adaptive snapshot. A stale snapshot returns HTTP 409 so the client can retry after re-reading state. Duplicate feedback is idempotent.


## New closed-paper adaptive ledger (inactive)

Migration 009 adds an entry-time category snapshot and an immutable event for each verified closed paper position. The service-role processor applies signed category-direction semantics, full-scope isolation, evidence decay, bounded multiplier steps, and cooldown holds. Both the database-wide owner gate and per-user opt-in default to false. There is no HTTP route or UI for the processor, and the active signal scan does not read the new weights. This ledger is audit/research infrastructure only until separate owner approval and scoring integration.

## Legacy AI analysis endpoint (disabled; rebuild pending)

The endpoint is intentionally blocked with HTTP 410 in the active app. Its previous implementation is retained only for reference and must not be re-enabled without a fresh design, tests, and an empty-state validation. The historical handler accepted a market scope and requires a recent signal for that exact user/symbol/exchange/timeframe/market. It reserves the existing per-user `ai_analysis` quota before generating the note. With `GROQ_API_KEY` configured it calls the configured Groq model (default `llama-3.3-70b-versatile)); without a key it produces the deterministic rule-based desk note fallback. The note is upserted by user and market scope through migration 007. Success and failure events are recorded best-effort in the bounded `system_events` ledger.


## Legacy ML training endpoint (disabled; rebuild pending)

The ML route family is intentionally blocked with HTTP 410 in the active app. Its previous implementation is retained only for reference and must not be re-enabled without a fresh design, tests, and an empty-state validation. The historical handler accepted an authenticated market scope and uses the existing per-user `train_model` quota. It fetches up to 1,000 public candles (300 for OKX), requires at least 200, normalizes second-based timestamps, and runs the shared `runTrainingPipeline` with the same labeling, purged/embargo split, 3-fold walk-forward validation, threshold selection, calibration, and feature artifact used by the Node signal scan gate. Migration 008 appends historical-format scoring artifacts to `ml_models`; it never overwrites a previous model. These records are not consumed by the active signal scan path. The read-only `GET /api/v1/user/ml-models` endpoint may list existing rows, but no training route or model promotion/inference path is active. The old training handler and registry contract are reference material only.


## System observability

The active Node API writes user-scoped events for successful watchlist mutations, scans, paper account/position actions, and settlement. AI analysis, adaptive feedback, and model training endpoints return HTTP 410 while their clean-start replacements are built; they do not record successful action events. Event writes use the service-role-only `signaldesk_record_system_event` RPC, truncate free-text fields, and retain at most 500 events per user. `GET /api/v1/user/events` returns recent events; `GET /api/v1/user/events/summary` reuses the shared 24-hour `summarizeEvents` engine for counts, error rates, average latency, and p95 latency. Instrumentation is best-effort and must never mask the underlying API result.
