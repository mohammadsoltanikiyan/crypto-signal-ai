# BASELINE REPORT — SignalDesk
*Phase 0 audit · Recorded 2026-09-09 · Produced by Mohammad Mahdi Soltani Kiyan*

> Scope note: the user-declared known API-key issue is intentionally excluded from this
> audit and all implementation scope. It is not evaluated, listed, or tracked here.

---

## 1. Architecture Summary

**Stack**: Vite 7 + React 19 + TypeScript 5.9 (strict) · Tailwind CSS v4 + shadcn/ui ·
Convex backend (queries/mutations/actions, Convex Auth) · Bun as package manager.

```
Browser (React SPA)
  main.tsx → BrowserRouter → Landing (/) · Auth (/auth) · Dashboard (/dashboard, RequireAuth)
  ConvexReactClient → Convex deployment (greedy-eagle-115, dev)

Convex backend (src/convex/)
  schema.ts      4 app tables + authTables (schemaValidation: FALSE)
  exchanges.ts   PURE engine module: indicators, exchange fetchers, cache,
                 rate limiting, adaptive weights math, runScan scoring
  signals.ts     API layer: watchlist CRUD, scan actions (runQuery/runMutation
                 bridge), signals read, feedback → weights, Groq AI narrative
  auth.ts / auth.config.ts / auth/emailOtp.ts   Convex Auth (email OTP + anonymous)
  users.ts / http.ts                             current-user query, HTTP routes
```

**Engine data flow**: watchlist → `scanAllAction`/`runScanAction` (action) →
`fetchMarketData` (klines + ticker, public endpoints, no keys) → `runScan`
(EMA stack, RSI, MACD, ATR → 4 category scores → adaptive-weighted blend →
side/score → "win probability" → PASS/WARN/BLOCK gate) → insert into `signals`.

---

## 2. Feature Inventory (current state)

| Feature | Status |
|---|---|
| Watchlist CRUD (symbol/exchange/timeframe, validation) | ✅ works |
| Single scan + scan-all (sequential, rate-limit aware) | ✅ works |
| Indicators: EMA(9/21/50), RSI(14), MACD hist, ATR(14) | ✅ works, minimal set |
| Category scoring: TREND, MOMENTUM, VOLATILITY, VOLUME | ✅ works, hardcoded thresholds |
| Adaptive weights (per symbol/exchange/category, 0.5x–1.5x, min 5 samples) | ✅ works via DB |
| ML-style gate: HARD BLOCK < 35 / WARN < 50 | ✅ works — **not real ML** (see §6) |
| Win/loss feedback → weight updates | ✅ works |
| Groq AI notes (Llama-3.3-70B, rule-based fallback) | ✅ works |
| Auth: email OTP + guest, returnTo preserved, RequireAuth | ✅ works |
| Landing page (terminal theme) + producer credits | ✅ works |
| Exchanges: binance, mexc, bybit, kucoin, okx (spot public data) | ✅ works |
| 2-minute cache + stale fallback + per-exchange limiter | ✅ works |
| Spot/Futures separation | ❌ absent |
| Multi-timeframe engine | ❌ absent |
| Real ML pipeline / labels / backtesting | ❌ absent |
| Risk engine, portfolio engine, paper trading | ❌ absent |
| Tests | ❌ none |
| Cron/scheduled scans | ❌ absent |

---

## 3. Baseline Verification Results (measured, not assumed)

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun tsc -b --noEmit` | ✅ PASS (0 errors) |
| Lint | `bun eslint .` | ⚠️ 6 errors, 17 warnings (details §7) |
| Convex deploy/codegen | `bun convex dev --once` | ✅ PASS ("Convex functions ready", 3.0s) |
| Unit tests | — | ⛔ no test runner configured |
| E2E tests | — | ⛔ none exist |
| Generated types | `src/convex/_generated/` | ✅ present and current |

---

## 4. Known Bugs (found in audit)

| # | Severity | Bug |
|---|---|---|
| B1 | Medium | **OKX 24h change hardcoded to 0** — `fetchTicker` for OKX returns `changePct24h: 0` because the ticker endpoint lacks it. OKX signal cards show `+0.00%` and VOLATILITY/MOMENTUM context is silently wrong-by-omission. |
| B2 | Medium | **`analyzeWithAI` does not explicitly check auth** — `getAuthUserId` result is ignored (`await getAuthUserId(ctx);` discarded). Unauthenticated callers are only blocked incidentally (internal query returns null → "Scan first" throw). The Groq HTTP call sits before any guaranteed auth gate → quota-burn risk by accident, and fragile by design. |
| B3 | Low | **PWA icon broken in dev** — `public/manifest.webmanifest` points to `/logo.png`; only `logo.svg` exists in `public/` (a stale `dist/` from June contains a png). |
| B4 | Low | **Dead code**: unused imports (`v` in exchanges.ts, `internalAction` in signals.ts, `Separator` in Dashboard.tsx); `updateWeights` in exchanges.ts is dead (signals.ts reimplements feedback in DB) and diverges conceptually from the live DB path. |
| B5 | Info | `vite.config.ts` sets `hmr: { overlay: false }` while its comment claims HMR is kept on. **Not modified** — Freebuff platform manages dev-server/HMR config; changes are explicitly out of scope. |
| B6 | Info | History of preview failures ("Failed to fetch dynamically imported module") — resolved earlier by cache-busting; no source defect. Documented for regression awareness. |

---

## 5. Current Trading-Engine Behavior (factual)

- 150 candles per fetch; requires ≥ 40 valid candles else scan fails ("No market data").
- Score: mean of 4 category scores (−100..+100) with adaptive per-category weights.
- Side: LONG ≥ +25, SHORT ≤ −25, else NEUTRAL. Thresholds hardcoded, no regime context.
- "Probability": `0.5 * |score| + 0.5 * feedback-weighted category win-rate prior`,
  clamped 0–100. **This is a heuristic blend, not a trained model output.** It is
  uncalibrated; treating it as P(win) is not statistically justified (Rule 14 / §14 of
  the upgrade mandate: do NOT call a weighted score an ML probability).
- Gate: NEUTRAL → BLOCK; probability < 35 → BLOCK; < 50 → WARN; else PASS.
- All fetched data is spot public data on every exchange — there is **no market-type
  concept anywhere** in schema, engine, or UI.

## 6. Current ML Behavior (factual)

- No training, no labels, no dataset, no model artifact, no calibration, no validation.
  The "ML gate" is the heuristic above with env-tunable thresholds hardcoded at
  `ML_HARD_BLOCK_PROB = 35` / `ML_WARN_PROB = 50` in `exchanges.ts`.
- Adaptive weights: bounded 0.5x–1.5x, min 5 samples — sane bounds, but no decay, no
  versioning, no out-of-sample evaluation, and feedback is manual user grading.
- **Honest assessment: the system currently contains zero machine learning.**

## 7. Lint Findings (all 6 errors)

```
src/components/ui/carousel.tsx:96  react-hooks/set-state-in-effect (shadcn template)
src/components/ui/sidebar.tsx:611  react-hooks/purity — Math.random in useMemo (shadcn)
src/convex/exchanges.ts:1          unused import v
src/convex/signals.ts:9            unused import internalAction
src/hooks/use-mobile.ts:14         react-hooks/set-state-in-effect (shadcn template)
src/pages/Dashboard.tsx:22         unused import Separator
```
(17 warnings: fast-refresh export shape in main.tsx / vly-toolbar / use-auth patterns.)

## 8. Security Findings (user-declared API-key issue excluded)

| # | Severity | Finding |
|---|---|---|
| S1 | Medium | `analyzeWithAI` auth gap (see B2). |
| S2 | Medium | No per-user rate/cost limits on `scanAllAction` / `analyzeWithAI` — a signed-in user can loop scans and burn exchange goodwill + Groq quota. |
| S3 | Low | `schema.ts` uses `schemaValidation: false` — documents are not validated against schema on write; typos in field names would be silently accepted. Template ships this way; enabling it is a migration decision (deferred to a dedicated phase with data check). |
| S4 | Low | Feedback mutation has no cooldown; repeated toggles before `feedback` set are idempotent (checked) but weight rows could be double-patched under concurrent feedback — negligible at current scale, noted for Phase 9. |
| S5 | OK | Symbol format validated server-side (`^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$`) before use in URL construction — no SSRF/injection path via symbol. Exchange/timeframe are literal unions. |
| S6 | OK | `returnTo` redirect validated (`/` prefix, `//` rejected) — no open redirect. |
| S7 | OK | All DB access is user-scoped via `getAuthUserId`; ownership checked on mutation targets. Secrets only read server-side (`process.env.GROQ_API_KEY` in action, never sent to client). |

## 9. Performance Observations

- `scanAll` is sequential (correct for rate limits); each item re-loads ALL weight rows
  for the exchange — fine at personal scale, quadratic at scale.
- `loadWeightsInternal` / `latestSignalInternal` collect-then-filter in JS instead of
  index-ordered queries — acceptable now, should use compound indexes as data grows.
- Dashboard: single-page list with per-card state Sets — fine for < 100 items; no
  virtualization (defer until needed).
- Busy-wait limiter (`while active >= max → sleep 40ms`) instead of a real semaphore —
  minor CPU waste, functionally correct.

## 10. Technical Debt Register

| ID | Debt | Level |
|---|---|---|
| T1 | Market-type (SPOT/FUTURES) absent everywhere | L1 |
| T2 | Indicator set minimal; no normalization layer; hardcoded thresholds | L1 |
| T3 | "ML probability" is heuristic; no real ML pipeline | L2 |
| T4 | No labeling / backtesting / validation framework | L2 |
| T5 | No regime detection; adaptive weights lack decay/versioning | L2 |
| T6 | No risk/portfolio/paper-trading engines | L3 |
| T7 | UI single-page; no Spot/Futures differentiated terminals, no signal detail | L3 |
| T8 | No tests of any kind | L0 |
| T9 | No structured logging/observability | L3 |
| T10 | schemaValidation disabled | L1 decision |

## 11. Recommended Implementation Order

Aligned with the mandated phases; adjusted to what the codebase actually needs first:

1. **Phase 1** — bugs B1–B4, dead code removal, explicit auth guard, `bun test`
   harness + first indicator unit tests (engine is pure → testable now).
2. **Phase 2** — market-type abstraction: schema (`marketType` on watchlist/signals/
   weights), engine split `spot.ts` / `futures.ts`, futures public endpoints (funding,
   OI where exchanges expose them without keys), UI mode selector.
3. **Phase 3** — feature library + normalization + feature metadata (documented).
4. **Phase 4** — modular scoring pipeline, regime field, risk filter v0, explainability.
5. **Phase 5–7** — labeling (triple-barrier), backtester, honest ML baseline +
   walk-forward/purge/embargo (only as data availability allows — candle history from
   public endpoints is limited; constraints documented, results marked NOT VALIDATED
   where they are).
6. **Phase 8–9** — regime detection, bounded adaptive-weight upgrade, risk + portfolio +
   paper trading.
7. **Phase 10–12** — frontend redesign (Spot vs Futures terminals, signal detail,
   charts), observability, production audit.

## 12. Constraints & Non-Negotiables Noted for All Phases

- Never use future information in features/labels/backtests; no shuffled time-series CV.
- Missing exchange data → `UNAVAILABLE`, never `0`.
- No fake metrics; unvalidated results marked NOT VALIDATED.
- Live trading stays disabled; Signal generation ≠ execution.
- Do not modify `vite.config.ts` / HMR config or the Freebuff-managed dev server.
- Producer credit (Mohammad Mahdi Soltani Kiyan) preserved in all existing locations.
