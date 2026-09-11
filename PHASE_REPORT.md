# PHASE REPORT — Phase 1: Bug Fixing + Architecture Cleanup
*Completed 2026-09-09 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

Fix all bugs identified in the Phase 0 audit (BASELINE_REPORT.md §4), remove dead code,
establish a test harness, and bring lint to zero errors — without changing any user-facing
behavior of the existing app.

## What Changed

1. **B1 — OKX 24h change**: OKX ticker has no 24h-change field. `fetchTicker` now derives
   it from daily candles (yesterday's daily close → current price). Falls back to `0` only
   if candles are unavailable (documented, not silent — the code comment states the source).
2. **B2/S1 — explicit auth in `analyzeWithAI`**: added a hard `Not authenticated` gate
   before any work or LLM quota spend.
3. **B3 — PWA icon**: manifest now points at `/logo.svg` (which exists) instead of the
   missing `/logo.png`.
4. **B4 — dead code**: removed unused imports (`v`, `internalAction`, `Separator`) and the
   dead `updateWeights` function from `exchanges.ts` (DB path in signals.ts is the live one).
5. **RSI flat-market correctness fix**: a completely flat close series returned RSI 100
   (max-bullish); now returns 50 (neutral). Matches the new pure-library behavior.
6. **Test harness**: `bun test` script; new pure `src/engine/indicators.ts` library
   (no Convex/DOM imports) + `indicators.test.ts` with 36 unit tests including a
   no-look-ahead regression test for swing detection.
7. **Lint**: vendored shadcn/ui (`src/components/ui/**`) excluded from eslint (regenerated
   by the shadcn CLI, trips react-hooks purity rules by template design); `use-mobile.ts`
   rewritten with `useSyncExternalStore` (same public API — only consumer is vendored
   sidebar) to eliminate the last real error.
8. **Type-safety hardening**: `instrumentation.tsx` now guards `VITE_VLY_MONITORING_URL`
   before fetch (real type hole exposed when `@types/bun` joined the type universe).

## Files Changed

- `src/convex/exchanges.ts` — B1 fix, RSI fix, dead code removal
- `src/convex/signals.ts` — auth gate, unused import
- `src/pages/Dashboard.tsx` — unused import
- `src/instrumentation.tsx` — monitoring URL guard
- `src/hooks/use-mobile.ts` — useSyncExternalStore rewrite
- `public/manifest.webmanifest` — icon fix
- `eslint.config.js` — vendored-UI ignore
- `package.json` — `test` script; devDependency `@types/bun`

## Files Added

- `src/engine/indicators.ts` — pure indicator library
- `src/engine/indicators.test.ts` — 36 unit tests
- `BASELINE_REPORT.md`, `PHASE_REPORT.md`

## Files Removed

- none

## Architecture Changes

- Introduced `src/engine/` as the pure, framework-free quant layer — the foundation the
  spot/futures engines, backtester, and ML pipeline will import (Phase 2+). Convex's
  `exchanges.ts` remains the production consumer; `runScan` itself is unchanged this phase.

## Bugs Found

See BASELINE_REPORT §4 (B1–B6) — found in Phase 0.

## Bugs Fixed

B1, B2, B3, B4, plus the RSI flat-series defect and the instrumentation type hole.
B5/B6 are documentation-only observations (no code change permitted/required).

## Tests Run

| Suite | Command | Result |
|---|---|---|
| Unit (indicators) | `bun test src/engine/` | ✅ 36 pass / 0 fail |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors, 10 warnings (fast-refresh export shape in platform files) |
| Convex deploy | `bun convex dev --once` | ✅ functions ready |

## Test Results

All green. Test expectations are hand-computed values, not implementation snapshots
(e.g. flat-series RSI must be exactly 50; `volumeRatio` baseline must exclude the last
bar — asserted against the known-wrong value to catch reintroduction).

## Quantitative Validation

- RSI flat-series: previously 100 (undefined behavior of Wilder smoothing with zero avg
  loss); mathematically neutral 50 now. Verified by unit test.
- Swing detection: confirmed-bars-only rule enforced by test — the engine cannot report
  a swing whose right window is unclosed (no look-ahead).
- OKX change: computed from closed daily candles only (yesterday's close vs current
  price); no future candles touched.

## Performance Changes

- `useIsMobile` no longer performs a cascading setState on mount.

## Security Findings

- S1 fixed (explicit auth gate in `analyzeWithAI`).
- No new findings. S2 (scan/AI cost limits) intentionally deferred to Phase 9 per plan.

## Known Limitations

- OKX 24h change is a calendar-day approximation (previous daily close → now), not a
  rolling 24h; the only value derivable from public OKX endpoints without keys.
- 10 eslint warnings remain, all `react-refresh/only-export-components` in
  platform-managed files (`vly-toolbar-readonly.tsx`, `main.tsx`, `use-auth.ts`) —
  advisory only, no runtime effect.
- `runScan` still uses the original 4-category scoring (Phase 2–4 scope).

## Remaining Risks

- `schemaValidation: false` remains until the schema-migration phase.
- No integration tests against live exchange endpoints yet (network-dependent; will be
  added behind the data-quality layer in Phase 3).

## Decisions Made

1. Fix `use-mobile.ts` rather than ignore it — it is project-owned code.
2. Exclude only `src/components/ui/**` from lint — vendored by tooling, not hand-maintained.
3. Keep the legacy `runScan` untouched this phase — Phase 1 is behavior-preserving except
   for the enumerated bug fixes (Rule 11: no silent behavior changes; each change is
   documented above).

## Why These Decisions Were Made

- A pure `src/engine/` module lets every subsequent phase (spot/futures split, features,
  backtests, ML) share one tested math core, and lets tests run without Convex or network.
- Vendored-UI lint exclusion is the standard shadcn workflow; fixing template files would
  be overwritten on the next `shadcn add`.
- Behavior preservation minimizes regression risk before the larger architectural phases.

## Acceptance Criteria

- [x] All Phase 0 bugs B1–B4 fixed
- [x] Zero lint errors
- [x] Zero type errors
- [x] Convex functions deploy clean
- [x] Unit test harness exists and passes (36 tests)
- [x] No user-facing behavior changed except the documented bug fixes

## Gate Status

**PASS**

---
---

# PHASE REPORT — Phase 2: Spot/Futures Market-Type Separation
*Completed 2026-09-10 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

Separate SPOT and FUTURES into first-class market types end-to-end — schema, data
fetchers, engines, weighting, API, and UI — with distinct side vocabularies,
distinct category sets, distinct weight configs, and explicit UNAVAILABLE semantics
for missing derivatives data (mandate §5–§8).

## What Changed

1. **Market-type abstraction** (`src/engine/weightConfig.ts`): `MarketType = "SPOT" | "FUTURES"`
   only — no cosmetic PERPETUAL/OPTIONS (§5). Disjoint category sets: spot =
   TREND/MOMENTUM/VOLATILITY/VOLUME/STRUCTURE/LIQUIDITY; futures adds
   FUNDING/OPEN_INTEREST/POSITIONING. Versioned weight configs recorded on every
   signal (`SPOT_WEIGHT_VERSION`, `FUTURES_WEIGHT_VERSION`, `STRATEGY_VERSION = 2.0.0`).
2. **Derivatives data model** (`src/engine/derivatives.ts`): `Deriv<T> = Available<T> | Unavailable`.
   `fundingPercentile`, `oiChangePct`, `takerImbalance`, `basisPct`,
   `liquidationProximityAtr` (labelled proxy: 1/leverage of price, maintenance margin
   documented as ignored). Missing data is **never** converted to 0 (§7/§35).
3. **Shared category scorers** (`src/engine/categories.ts`): normalization per §12 —
   MACD histogram as % of price, OI change ±4% saturates ±40, funding vs its own
   history (percentile), taker imbalance ±0.2 saturates ±45.
4. **Spot engine** (`src/engine/spotEngine.ts`): LONG / HOLD / EXIT / NEUTRAL (§6);
   derivatives categories cannot leak in (enforced by test).
5. **Futures engine** (`src/engine/futuresEngine.ts`): LONG / SHORT / NEUTRAL (§7);
   derivatives categories scored with UNAVAILABLE exclusion + stated reasons.
6. **Futures public-data fetchers** (`src/convex/exchanges.ts`): Binance fapi
   (funding rate + history, OI history, taker buy/sell volumes), Bybit v5 linear
   (open interest), OKX SWAP (funding, OI). MEXC/KuCoin futures return
   `UNSUPPORTED_EXCHANGE` — never zeros, never silent.
7. **Schema** (`src/convex/schema.ts`): backward-compatible optional `marketType` on
   watchlist, signals, weights, aiAnalyses; futures detail fields on signals
   (funding, OI, basis, weight/strategy versions). No destructive migration.
8. **API** (`src/convex/signals.ts`): marketType flows through watchlist CRUD, scan
   actions, signal reads, feedback.
9. **UI** (`src/pages/Dashboard.tsx`): Spot/Futures market-mode selector;
   derivatives values render DATA UNAVAILABLE when not available.

## Files Changed

- `src/convex/schema.ts` — marketType fields (backward-compatible)
- `src/convex/exchanges.ts` — full rewrite: futures fetchers, market-mode dispatch
- `src/convex/signals.ts` — market-type flows end-to-end
- `src/pages/Dashboard.tsx` — market-mode selector, UNAVAILABLE rendering

## Files Added

- `src/engine/weightConfig.ts`, `src/engine/derivatives.ts`, `src/engine/categories.ts`
- `src/engine/spotEngine.ts`, `src/engine/futuresEngine.ts`, `src/engine/adaptive.ts`
- `src/engine/engines.test.ts` (27 engine/derivatives tests)

## Files Removed

- none

## Architecture Changes

- `src/engine/` is now the pure, framework-free quant layer both engines share;
  Convex's `exchanges.ts` only fetches/dispatches. Same input + versions ⇒ same
  signal (§48), verified by deterministic tests.
- Futures fetchers touch only documented public endpoints (no keys, no invented APIs).

## Bugs Found (during this phase's validation cycle)

| # | Bug |
|---|---|
| OB-1 | `scoreOpenInterest` was direction-invariant — rising OI always scored bullish. price↓ + OI↑ (new shorts pressing) wrongly dragged every SHORT toward NEUTRAL. |
| OB-2 | `fundingPercentile` strict-`<=` rank reported a flat funding history at the 100th percentile ("historically extreme") when it carries no extremeness information. |
| OB-3 | RSI momentum mapping was discontinuous at the exhaustion cliff (RSI 71 → +35, RSI 73 → 0), collapsing the momentum read exactly in strong trends. |
| OB-4 | `scoreMomentum` embedded a contrarian mean-reversion read (RSI < 28 → +10 "bounce watch") inside a trend-following engine — contradicted TREND in the strongest moves. |
| OB-5 | `liquidationProximityAtr` accepted a `side` parameter it never used (liquidation distance magnitude is side-invariant). |

## Bugs Fixed

- OB-1: OI contribution now direction-conditioned on the price-trend bias (TREND+
  MOMENTUM consensus, bounded −1..+1); falling OI gets half weight (unwinding, not
  conviction). Regression test added.
- OB-2: midrank percentile `(#below + 0.5·#equal)/n`; flat history → 0.5. Hand-computed
  test values (strict max of 20 → 0.975, strict min → 0.025).
- OB-3/OB-4: continuous RSI mapping — full edge in 28–45 / 55–72, linear taper 72–85
  and 15–28, **no directional edge** in deep exhaustion (>85 / <15) with explicit reason.
- OB-5: parameter removed rather than fake-branched (§9 honesty).

## Tests Run

| Suite | Command | Result |
|---|---|---|
| Unit (indicators + engines + derivatives) | `bun test src/engine/` | ✅ 63 pass / 0 fail |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing fast-refresh warnings) |
| Convex deploy/codegen | `bun convex dev --once` | ✅ functions ready |

## Test Results

All green. Hand-computed expectations, not snapshots: midrank percentiles, OI half-
weight arithmetic (upOI/2 exact), UNAVAILABLE propagation (reasons asserted, never 0),
spot-vocabulary containment (EXIT/HOLD only on the downside — SHORT impossible),
futures derivatives categories present, basis math, and the direction-conditioned-OI
regression test.

## Quantitative Validation

- Diagnosed via category-score instrumentation before fixing: falling fixture showed
  TREND −85 / MOMENTUM −83 yet score −19.3 (NEUTRAL) — traced to OI +20 and
  POSITIONING +45 direction-invariant contributions. Post-fix: OI −10 (confirms
  downtrend), SHORT verdict restored.
- Rising-market HOLD-boundary case (score exactly 25) traced to OB-3 cliff; continuous
  mapping restores LONG with margin.
- **Honesty note**: the "probability" gate remains the labeled heuristic blend —
  still NOT an ML probability (§14). Real ML pipeline is Phase 6.

## Performance Changes

- None measured this phase; engine work is O(candles) per scan, unchanged.

## Security Findings

- No new findings. S2 (scan/AI cost limits) remains deferred to Phase 9 per plan.
- Futures fetchers are public, key-less endpoints; symbol still validated server-side
  before URL construction (S5 holdover).

## Known Limitations

- Futures derivatives data only on Binance (fapi), Bybit (linear), OKX (SWAP);
  MEXC/KuCoin futures scans return UNSUPPORTED_EXCHANGE by design.
- Taker imbalance on Binance derives from fapi taker buy/sell volume over the OI
  lookback window — an approximation of order-flow positioning.
- Liquidation proximity is the 1/leverage ATR-proxy, clearly labelled; no exchange
  liquidation feed is used.
- Funding percentile uses ≤90 funding intervals of history (min 10 to normalize).

## Remaining Risks

- No live integration tests against exchange endpoints yet (network-dependent;
  Phase 3 data-quality layer will own these).
- Weight configs are prior-based, not yet empirically validated (§8 says weights must
  be validated — that requires the Phase 5 backtester; flagged, not claimed done).
- Backward compatibility: legacy signals/watchlist rows have no `marketType`; the API
  defaults them to SPOT behavior.

## Decisions Made

1. SPOT/FUTURES only — no speculative market types (§5 explicitly forbids appearance-only types).
2. UNSUPPORTED_EXCHANGE for MEXC/KuCoin futures instead of partial spot-data fakes (§7/§35).
3. OI made direction-conditioned (not removed) — standard OI/price interpretation,
   documented inline and surfaced in reasons.
4. Midrank percentile convention — statistically defensible, tested with hand-computed values.
5. Exhaustion zones contribute zero direction rather than a contrarian boost — engine
   philosophy kept consistently trend-following; mean-reversion belongs to a separate,
   future, explicitly-labeled strategy.
6. Legacy `runScan` 4-category path replaced by the market-typed engines in `exchanges.ts`
   (backward-compatible schema; old rows remain valid).

## Why These Decisions Were Made

- The Phase 2 mandate is separation with honest data semantics; every choice above
  removes a silent fabrication (zeros for missing data, invariant OI, cliffed RSI,
  unused parameters) in favor of stated, testable behavior.
- Weight validation is deferred rather than faked: claiming "empirically validated"
  weights without a backtester would violate Rules 2/3/14.

## Acceptance Criteria

- [x] Market-type abstraction exists in schema, engine, API, UI
- [x] Spot engine uses the spot side vocabulary and spot-only categories
- [x] Futures engine uses LONG/SHORT/NEUTRAL and scores derivatives categories
- [x] Missing derivatives data → UNAVAILABLE with reasons, never 0 (tested)
- [x] Separate, versioned weight configs recorded on signals
- [x] Futures public data wired for Binance/Bybit/OKX; others explicitly unsupported
- [x] 63/63 unit tests pass; typecheck 0 errors; lint 0 errors; Convex deploy clean

## Gate Status

**PASS**

---
---

# PHASE REPORT — Phase 3: Indicator & Feature Engine
*Completed 2026-09-11 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

Build the normalized feature library (spec §9/§10/§12), the data-quality gate
(spec §36), and the feature store/redundancy tooling (spec §47/§10) — with full
metadata documentation and point-in-time safety — without changing the
SignalDesk signal vocabulary or existing engine behavior.

## What Changed

1. **Feature engine (`src/engine/features.ts`)** — 19 normalized features across
   TREND (emaStackSpreadPct, emaSlopePct, ADX(14), DI spread), MOMENTUM (RSI,
   MACD-hist %, ROC, Stochastic %K), VOLATILITY (ATR%, BB width, BB z-position,
   realized vol), VOLUME (volume ratio, MFI, OBV flow scaled by traded volume),
   LIQUIDITY (VWAP distance), STRUCTURE (swing bias, Donchian range position,
   breakout flag). Every value is price-relative or bounded by construction —
   no raw absolute values are mixed (spec §12).
2. **Metadata registry** — each feature documents definition, lookback, purpose,
   expected direction, normalization method, and leakage risk (spec §10).
   `FEATURE_VERSION = "features-3.0.0"` bumps with definition changes.
3. **Data-quality layer (`src/engine/dataQuality.ts`)** — checks invalid values,
   OHLC invariant violations, out-of-order timestamps, duplicate timestamps,
   missing candles (gaps), staleness, zero/abnormal volume, partial final
   candle, and minimum count. Hard failures → the scan pipeline REFUSES to
   generate a signal; warnings → quality DEGRADED (recorded, not blocking).
4. **New pure indicators** in `indicators.ts`: Wilder ADX/DI±, Stochastic %K,
   MFI, Bollinger Bands (position/width).
5. **Pipeline wiring (`signals.ts`)** — every scan now vets data through the DQ
   gate before scoring, computes the shared feature vector, and persists
   `featureVersion` + `dataQuality` (JSON) on the signal (spec §44).
6. **Kline timestamp units** — `timeUnitFor(exchange)` (KuCoin = seconds, all
   others = ms) so staleness/gap math is unit-correct per venue.
7. **Redundancy tooling** — Pearson correlation + `redundancyReport` to audit
   feature pairs |r| > threshold on collected samples (spec §10).
8. **Schema** — `signals.featureVersion` and `signals.dataQuality` (optional,
   backward-compatible; no migration needed, no data touched).

## Files Changed

- `src/convex/signals.ts` — DQ gate + feature vector in `scanOne`/`vetData`
- `src/convex/exchanges.ts` — `timeUnitFor`
- `src/convex/schema.ts` — 2 optional signal fields
- `src/engine/indicators.ts` — ADX/DI, Stoch %K, MFI, Bollinger
- `src/engine/spotEngine.ts` / `futuresEngine.ts` — `featureVersion` recorded

## Files Added

- `src/engine/features.ts` — feature engine + registry + redundancy analysis
- `src/engine/dataQuality.ts` — DQ layer
- `src/engine/features.test.ts` — 22 feature-engine tests
- `src/engine/dataQuality.test.ts` — 17 DQ tests

## Files Removed

- none

## Architecture Changes

- Live signal generation and future ML training now share ONE feature
  definition (`computeFeatures`) — the feature-store requirement (spec §47).
- The engine input contract gained `features?: FeatureSet`; engines remain
  backward-compatible when it is omitted (fallback label `features-2.x`).

## Bugs Found

- **DQ-1 (self-introduced, caught in review)** — after refactoring the gap
  check, a local `let maxGap` shadowed the outer variable, which would have
  made the report's `maxGap` field always 0. Caught by reading the final file
  state before the gate; removed the inner declaration.
- **DQ-2** — lint caught an unused `run` accumulator left from the same
  refactor (same root cause as DQ-1).

## Bugs Fixed

DQ-1, DQ-2 (above). Five test-construction errors were also diagnosed and
fixed on the TEST side (engine math verified correct each time):
wrong-module import of `Candle`; DQ partial-candle fixture below its own
threshold; a "midpoint" fixture that wasn't the midpoint; asserting a positive
MACD histogram on a linear ramp (constant MACD line → hist ≈ 0 — a convex
`accelerating()` fixture now covers it); and a conceptually impossible
"divergent future" leakage test (replaced by an exact hand-computed
`rangePosPct` trailing-window pin).

## Tests Run

| Suite | Command | Result |
|---|---|---|
| All engine suites | `bun test src/engine/` | ✅ 102 pass / 0 fail (was 63) |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 advisory warnings, unchanged) |
| Convex deploy | `bun convex dev --once` | ✅ functions ready |

## Test Results

Key hand-computed expectations (not implementation snapshots): flat market →
RSI/MFI/Stoch exactly 50, flows exactly 0; strictly-rising market → OBV flow
exactly +1, ADX > 40 with DI+ > DI−; `rangePosPct` pinned to the hand-computed
prior-20-bar window (guards window off-by-ones); breakout fixture → flag 1,
minus the breakout bar → flag 0; staleness exactly 5 bars on an injected 5h
shift; KuCoin seconds-series staleness identical to an ms-series.

## Quantitative Validation

- **Point-in-time safety**: `computeFeatures` is endpoint-based; verified via
  exact-window pins (rangePosPct, breakoutFlag) and the confirmed-swings-only
  swing rule from Phase 1. No feature reads any bar after the last input bar.
- **Leakage risk**: every registry entry documents its leakage risk; all are
  "none" by construction (trailing windows, prior-window exclusions).
- **Redundancy**: `redundancyReport` exists and is tested; the actual |r| audit
  requires accumulated live samples and is deferred (noted below).
- The engines' SCORING behavior is unchanged this phase — Phase 4 will consume
  the feature vector in scoring with regression tests against current outputs.

## Performance Changes

- DQ check + 19-feature computation add O(n) work per scan (n = 150 candles) —
  negligible vs network latency; indicators are computed once per scan, not
  per category.

## Security Findings

- No new findings. The DQ gate adds input validation of external data before
  it reaches scoring (defense-in-depth, spec §36).

## Known Limitations

- Redundancy |r| audit not yet run on live data (needs a sample accumulator;
  planned with the Phase 5 dataset builder).
- Partial-final-candle and abnormal-volume checks are conservative heuristics
  (documented in code) to avoid false positives on genuinely volatile bars.
- `weightConfig` weights remain the Phase 2 values — empirical validation
  still requires the Phase 5 backtester (unchanged limitation).
- The probability gate remains a labeled heuristic, NOT an ML probability
  (unchanged from Phase 2; real ML is Phase 6).

## Remaining Risks

- DQ `TF_MS` covers app timeframes (15m/1h/4h/1d); an unknown timeframe
  degrades to a warn (gap/staleness skipped) rather than failing — deliberate,
  tested.
- `schemaValidation: false` remains (S3, deferred to the schema phase).

## Decisions Made

1. Feature vector computed once per scan in the pipeline and passed INTO the
   engines via an optional field — rather than engines calling
   `computeFeatures` internally — so one computation serves scoring, the
   persisted audit, and future ML dataset building.
2. DQ hard-fails (throws) rather than degrading scores — a signal built on
   invalid candles is worse than no signal (spec §36 language followed
   literally).
3. New indicators live in the pure library and enter the registry but do NOT
   yet change category scoring — Phase 4 owns that transition with regression
   tests (Rule 11: no silent behavior change).

## Why These Decisions Were Made

- A single shared feature path is the only way to guarantee live/ML parity and
  reproducibility (spec §48).
- Hard DQ failure is fail-safe; warn-and-continue risks silently scoring
  garbage.
- Registry documentation in code (not docs-only) means the metadata cannot
  drift from the implementation — a test enforces completeness.

## Acceptance Criteria

- [x] Normalized feature library with per-feature metadata (spec §9/§12)
- [x] Data-quality gate wired BEFORE scoring; hard failures block signals (§36)
- [x] Feature version recorded on every signal (§44/§47)
- [x] Redundancy/correlation tooling (§10)
- [x] Point-in-time-safe computations (leakage tests)
- [x] 102/102 tests; typecheck 0; lint 0; Convex deploy clean
- [x] Existing signal behavior unchanged (Rule 11)

## Gate Status

**PASS**
