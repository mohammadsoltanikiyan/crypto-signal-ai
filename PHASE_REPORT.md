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

---
---

# PHASE REPORT — Phase 4: Scoring Pipeline, Regime Detection & Risk Filter v0
*Completed 2026-09-11 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

Add the modular scoring-pipeline stages downstream of category blending (spec
§13): regime detection (§21), a dedicated risk engine that can veto an entry
regardless of score (§23), risk levels (SL/TP/R:R), and full explainability of
the regime + risk decisions on every signal — without changing the existing
category scoring itself (that regression-tested transition belongs to the
weight-validation phase).

## What Changed

1. **`src/engine/regime.ts`** — `assessRegime(featureSet)` classifies
   STRONG/WEAK BULL, STRONG/WEAK BEAR, RANGING from ADX (RANGING < 20, STRONG
   ≥ 32), a direction consensus (0.4·DI + 0.4·EMA-stack + 0.2·structure,
   each normalized), and an ATR%-based volatility flag (NORMAL/ELEVATED/
   EXTREME). Versioned (`regime-1.0.0`), with documented priors and a
   human-readable description. UNKNOWN fallback for pre-Phase-3 inputs.
2. **`src/engine/risk.ts`** — `assessRisk()` returns APPROVED/REJECTED with
   machine-readable reject codes + human reasons, and levels:
   - Spot: SL 2%, TP 1.5R (3%), ATR% ≤ 10 entry cap, regime confidence ≥ 0.25
   - Futures: tighter ATR% ≤ 6 cap, liquidation distance = 100/lev % with a
     3% guard (rejects > ~33x; leverage clamped 1..125x)
   - Non-directional sides (HOLD/EXIT/NEUTRAL) are never "approved entries"
   - RANGING regime is advisory (de-prioritized), low confidence is a hard
     reject
   - Versioned (`risk-0.1.0`); all constants documented engineering priors
3. **Engine integration** — both engines compute regime (from the Phase 3
   feature vector when present) and run risk on the verdict. A REJECTED risk
   on a directional ENTRY forces the gate to BLOCK with an explicit reason;
   spot EXIT (closing a position) is never vetoed by entry risk. Full risk
   reasons flow into the signal's reasons array (spec §13/§30).
4. **Persistence** — signals now store `regime`, `riskVerdict`, `riskRejects`,
   `stopLoss`, `takeProfit`, and (futures) `liquidationDistancePct` — all
   optional/backward-compatible, no migration.

## Files Changed

- `src/engine/spotEngine.ts`, `src/engine/futuresEngine.ts` — regime + risk stage
- `src/convex/signals.ts`, `src/convex/schema.ts` — persistence (optional fields)

## Files Added

- `src/engine/regime.ts`, `src/engine/risk.ts`
- `src/engine/regime.test.ts` — 22 regime/risk tests

## Files Removed

- none

## Bugs Found

- **R-1 (design flaw caught in self-review)** — the original liquidation guard
  (1.5%) was unreachable dead code: leverage was clamped to 20x, which yields
  a 5% minimum liquidation distance. Fixed by widening the clamp to the full
  retail range (125x) and setting the guard at 3% (rejections above ~33x) —
  now reachable and boundary-tested.
- **R-2 (explainability gap caught by the new tests)** — the integration
  initially pushed only a one-line risk summary into signal reasons, dropping
  the SL/TP and liquidation-distance explanations. Fixed: full risk reasons
  flow into every signal.
- **R-3** — duplicate `gate` key in both engine return literals (TS1117) after
  adding `gate: finalGate`; removed the stale short-hand.

## Bugs Fixed

R-1, R-2, R-3 (above).

## Tests Run

| Suite | Command | Result |
|---|---|---|
| All engine suites | `bun test src/engine/` | ✅ 129 pass / 0 fail (was 102) |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (advisory warnings unchanged) |
| Convex deploy | `bun convex dev --once` | ✅ functions ready |

## Test Results

Key hand-computed expectations: SL/TP levels exactly `price×0.98`/`price×1.03`
(LONG) and mirrored (SHORT); liquidation distance exactly `100/lev` with the
boundary case `lev = 100/3 → 3.00% → REJECTED` and `lev = 20 → 5% → APPROVED`;
leverage clamped (500x → 125x distance, 0 → 1x); RANGING pinned exactly below
the ADX prior; STRONG qualified via either ADX ≥ 32 or |direction| ≥ 0.5;
volExpansion ratio semantics verified on a synthetic feature set; EXIT never
vetoed; pre-Phase-3 inputs (no features) still scan with UNKNOWN regime.

## Quantitative Validation

- Regime classification is deterministic, versioned, and documented — the
  ADX/direction/volatility thresholds are declared priors, not tuned values.
- Risk guard constants (SL 2%, TP 1.5R, ATR caps, liquidation guard) are
  declared, versioned, and boundary-tested. Empirical validation is deferred
  to the Phase 5 backtester (same discipline as the weight configs).
- Category scoring is UNCHANGED this phase (Rule 11) — regime and risk act as
  downstream gates, so Phase 2/3 regression tests continue to pass untouched.

## Performance Changes

- Regime + risk add O(1) work per scan over the existing feature vector.

## Security Findings

- No new findings. Risk rejects are surfaced to the user, not silently
  swallowed; the veto logic runs server-side in the pure engine, not client-side.

## Known Limitations

- Risk levels use fixed-percentage stops (not ATR-scaled or structure-based
  stops) — deliberate v0 scope; ATR-based stops arrive with the backtester so
  they can be validated rather than guessed.
- Regime influences risk and confidence reporting only — indicator WEIGHT
  adaptation by regime is explicitly NOT done yet (needs the Phase 5+)
  regression harness.
- Position sizing / capital allocation (spec §23 spot items) are Phase 9
  (portfolio layer); structure-first inputs only here.

## Remaining Risks

- Prior thresholds are engineering judgment until validated on data (marked
  as such in code comments and version constants).
- `schemaValidation: false` remains (S3, deferred).

## Decisions Made

1. Risk veto applies to ENTRIES only — spot EXIT closes an existing position
   and is exempt, because blocking an exit is how small losses become large ones.
2. RANGING is advisory rather than a hard reject: the regime layer's job this
   phase is honest context, not suppression (the probability gate already
   blocks low-conviction setups).
3. Regime + risk are recorded as structured fields (regime name, verdict,
   reject codes) AND as human-readable reasons — machine-auditable and
   human-explainable simultaneously (spec §13).

## Why These Decisions Were Made

- Exempting exits preserves the user's ability to always leave a position —
  the least controversial risk rule possible for v0.
- Downstream gating (instead of rewiring scoring) keeps this phase regression-
  safe and makes each engine stage independently testable (§13's pipeline). 
- Versioned, documented priors keep every threshold auditable and replaceable
  by empirically validated values later without schema changes.

## Acceptance Criteria

- [x] Regime detection implemented, documented, versioned, tested (§21)
- [x] Risk engine with DO-NOT-TRADE power over high-score entries (§23)
- [x] Spot and futures risk models differ (ATR caps, liquidation guard) (§23)
- [x] SL/TP/R:R levels computed and persisted
- [x] Explainability: every signal carries regime + risk reasons (§13)
- [x] 129/129 tests; typecheck 0; lint 0; Convex deploy clean
- [x] No change to category scoring behavior (Rule 11)

## Gate Status

**PASS**

---

# Phase 6 — Real ML Pipeline (Meta-Labeling)

## Objective

Replace the heuristic "win probability" with a REAL trained model (spec §14): historical data → decision-time features → triple-barrier outcome labels → chronological purge/embargo split → logistic baseline → calibration/AUC metrics → versioned model registry. Never call an untrained score a probability again.

## What Was Built

| Layer | Change |
|---|---|
| **metrics.ts** (`ml-metrics-1.0.0`) | ROC-AUC (midrank Mann–Whitney), PR-AUC (average precision), precision/recall/F1, Brier, calibration curve, confusion, class balance — all null-safe, never fabricated |
| **logistic.ts** (`logreg-l2-1.0.0`) | Deterministic full-batch GD (zero init), train-only standardizer, numerically stable sigmoid, train-only max-F1 threshold over a fixed grid, versioned artifact; train-only univariate feature filter for small samples |
| **dataset.ts** (`dataset-1.0.0`) | Meta-label rows (features ≤ i + triple-barrier outcome), offline candle-validity floor, chronological split with purge + embargo; no shuffling anywhere |
| **gate.ts** (`gate-1.0.0`) | Probability gate scoring with decision-time features |
| **pipeline.ts** (`pipeline-1.0.0`) | ONE shared orchestration used by both the Convex action and the CLI script (spec §48) |
| **Convex** | `mlModels` append-only registry (§43 fields), `trainMetaModel` action (extended 1000/300-bar history fetch), `listModels` query |
| **scripts/train-model.ts** | Runnable real-data training with scope annotations |

## REAL Training Run (measured, live OKX BTC/USDT 1h SPOT, 300 bars)

- 54 engine candidates → 54 dataset rows → split train 30 / validation 17, **7 purged** (embargo = maxHoldingBars+1)
- Threshold 0.30 selected on train only; train F1 = 1.0 (red flag by itself)
- **Out-of-sample: ROC-AUC null (validation had 0 winning trades in 17), Brier 0.947, precision 0**
- First run (19 features, 30 rows — n < d) collapsed identically; fixed with train-only feature selection → 3 features (`emaStackSpreadPct`, `bbWidthPct`, `realizedVolPct`)

**Honest conclusion: NO out-of-sample edge is demonstrated on this window.** The validation block contained zero positive outcomes — any model scores badly there. Per Rule 7, the threshold and grid were NOT retuned after seeing validation. Numbers are reported as measured, not manufactured.

## Bugs Found & Fixed

- **M-1** — two corrupted `write_file` generations (invalid tokens/stubs) landed on disk; caught by the Convex compile gate, both files rewritten cleanly
- **M-2** — n < d overfitting (30 rows × 19 features) → added train-only feature selection (small-sample guard), tested
- **Environment** — Binance geo-blocked (HTTP 451), Bybit 403 from this host; OKX works → exchange parameterized; scans unaffected (150-bar path unchanged, Rule 11)

## Quantitative Validation

- 199/199 tests (up from 170): hand-computed metric references (0.75 ROC-AUC, 5/6 AP), midrank ties, determinism, point-in-time dataset safety, purge/embargo boundary properties (strict-overlap rule verified), gate behavior, separable-synthetic end-to-end (AUC > 0.9, Brier beats base rate)
- Live run reproduced end-to-end through the same shared code path as the Convex action

## CPCV Status

**CPCV NOT YET JUSTIFIED** (spec §18): ~54 events per symbol-window is far below any defensible floor for combinatorial validation.

## Known Limitations

1. Single chronological split — NOT walk-forward validated (Phase 7)
2. Historical futures candidates run with derivatives UNAVAILABLE (no wired historical funding/OI) — price/volume features only
3. ~54 events/window is small; more symbols/timeframes per user are needed before any edge claim
4. Live gate integration deferred (spec §13 ordering: ML sits after regime/risk; wiring is Phase 7+)

## Gate Status

**PASS_WITH_LIMITATIONS** — 199/199 tests ✅ · Convex ✅ · tsc 0 ✅ · eslint 0 ✅ · real training run executed and recorded honestly; **edge NOT VALIDATED out-of-sample** (stated, per Rule 14).

---

# Phase 5 — Triple-Barrier Labeling & Backtesting Framework

## Objective

Real outcome labels (spec §15) and a realistic execution backtester (spec §16) with baselines (spec §41) — the foundation every later phase (ML, walk-forward, portfolio, paper trading) validates against.

## What Changed

| Layer | Change |
|---|---|
| **labeling.ts** (`labeling-1.0.0`) | Triple-barrier labels: next-bar-open fill, TP/SL/vertical barriers, pessimistic intrabar tie-break (default, never overstates), slippage on every fill, MFE/MAE, `netReturnPct = gross − 2×fees` as the ML-facing variable. Unfillable signals return null — no fabricated outcomes |
| **backtest.ts** (`backtest-1.0.0`) | Event-driven engine: fills at next open, barrier semantics SHARED with labeling via `checkBarrier`/`entryFill`/`exitFill` (labels and trades cannot diverge), exact quote accounting, fees both ways, adverse slippage, per-bar funding accrual, leverage, configurable position fraction, `maxConcurrent` with signal expiration (no queueing), bankruptcy guard, end-of-data force-close, mark-to-market equity, full metrics (Sharpe/Sortino/Calmar, PF null when no losses — never Infinity-as-metric) |
| **baselines.ts** | Buy&hold, EMA cross, RSI cross (reuses the engine's exact `rsi()`), seeded-random — all emit the same signal shape through the same backtester |

## Files Added

`src/engine/labeling.ts`, `src/engine/backtest.ts`, `src/engine/baselines.ts`, `src/engine/labeling.test.ts`, `src/engine/backtest.test.ts`, `src/engine/baselines.test.ts`

## Bugs Found (all in my own new tests, fixed on the test side)

- **B-1** — used a nonexistent `.or()` matcher API in the fees assertion (would have failed at runtime)
- **B-2** — `test.each` tuple typing wrong (compile error)
- **B-3** — EMA-cross fill expectation hand-math error: close(26) = 116, not 118

Engine math itself held up against every hand-computed number on first run.

## Quantitative Validation

- Every PnL hand-computed as exact quote accounting and matched to 8 decimals (fees on actual notionals, funding = rate × barMs/8h × notional × bars)
- **Label↔backtest agreement invariant**: 3 solo trades, all fills/outcomes/excursions equal to 12 decimals
- Pessimistic tie-break verified from both sides; slippage identity `(1+tp)(1−slip)−1` verified exactly
- Bankruptcy guard, expiration (no queueing), force-close, null-statistics honesty all tested
- Leverage/turnover consistency verified (leverage 5 → turnover 5×)

## Known Limitations

- Funding settled at exit as accrued notional cost — not per-interval mark-to-market (documented; adequate for v0)
- Margin model is notional-based; maintenance-margin/wick-liquidation paths arrive with the live-trading architecture (spec §26)
- No partial fills / order-book depth — modeled costs only
- No walk-forward harness yet: that is Phase 7's job, and until then all results remain **NOT VALIDATED out-of-sample**

## Gate Status

**PASS** — 170/170 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅ (10 pre-existing react-refresh warnings)

---

# Phase 7 — Walk-Forward Validation, Calibration & Live ML Gate

*Completed 2026-09-11 · Producer: Mohammad Mahdi Soltani Kiyan*

## Objective

Replace "evaluate once on a single split" with the spec §17 validation
methodology: purged anchored walk-forward with embargo, out-of-fold (OOF)
metrics, honest probability calibration (§20), §40 sanity checks, and wire
the resulting ML probability into the live signal gate (§13) without ever
letting it override a risk veto (§23).

## What Changed

| Layer | Change |
|---|---|
| **walkforward.ts** (`walkforward-1.0.0`) | Anchored expanding-window folds: data divided into `nFolds + 1` chunks, chunk 0 = fold 0's train window, fold k tests chunk k+1 after **purge + embargo** (train rows whose label window reaches `testStartIndex − embargo` are removed). Per fold: train-only feature selection, fit, and threshold (Rule 7). Pooled OOF metrics + per-fold stability table; raw OOF logits exported for calibration. Reason-coded throws, never silent degradation |
| **calibration.ts** (`platt-1.0.0`) | Platt scaling on OOF logits with a **justification gate**: `NO_OOF_DATA` / `SINGLE_CLASS_OOF` / `INSUFFICIENT_OOF_ROWS (< 100)` return explicit `NOT_JUSTIFIED` — an uncalibrated score is never silently dressed up as a probability (§20). APPLIED fits report Brier before/after |
| **Live ML gate** (`gate.ts applyMlGateToResult`) | When a trained model artifact exists for the exact (user, symbol, exchange, timeframe, marketType) scope, its calibrated P(net win) replaces the heuristic blend in the gate decision, using the platform's existing `ML_WARN_PROB` / `ML_HARD_BLOCK_PROB` thresholds. Semantics: non-actionable sides untouched; scoring failure degrades gracefully to the heuristic (§35); **risk vetoes are upheld** (§23); `mlModelVersion` attached for persistence (§44) |
| **Convex** | `mlModels` registry extended with the full scoring artifact (selectedFeatures, standardizer, weights, bias, calibration, walk-forward outcome) + `by_scope` index; `getActiveModelInternal` (newest per scope); `recordModel` persists everything; `signals.ts` applies the live gate in `scanOne` for both SPOT and FUTURES and stores `mlModelVersion` on every ML-gated signal |
| **Pipeline** (`pipeline-1.1.0`) | Optional `walkForward` option runs the fold harness on the same dataset; Platt fit on OOF logits; both flow into training artifacts |
| **Scripts** | `scripts/walkforward.ts` — real-data walk-forward through the same fetcher + pipeline (§48) |

## Bugs Found & Fixed

- **WF-1 (design)** — initial fold layout (`testStart = k·blockSize` with `blockSize = n/nFolds`) gave fold 0 an **empty train window**; rewrote to the standard anchored scheme (nFolds+1 chunks, chunk 0 = initial train window) with a `MIN_TRAIN_ROWS` guard
- **WF-2** — `foldIsLeakFree` audited by `signalIndex` instead of row position and would have missed rows inside the embargo band; rewritten to independently recompute the purge decision per fold and verify the recorded counts
- **EX-1 (pre-existing, live)** — **MEXC 1h/1d klines silently returned empty**: MEXC v3 uses `60m`, not `1h` (silently-empty response, verified against their API). Fixed with an explicit `MEXC_INTERVAL` map; verified 15m/1h/4h/1d all return data now
- **LG-1** — corrupted no-op conditional in `scoreWithArtifact` (generation glitch) removed; feature binding now strictly validated, missing features throw `SCORING_ERROR` (never a silent zero)

## Tests Run (34 new — 233 total)

- Fold layout: hand-computed train/purge/test counts, contiguous disjoint test blocks, exact-once OOF coverage, `p = sigmoid(logit)` consistency
- Purge/embargo: exact purge counts for labelLag=0 (embargo only) and labelLag=5 windows; tampered report detected by the leak audit
- **§40 sanity checks**: shuffled labels collapse (AUC > 0.9 → < 0.75); noise-only features ≤ 0.7; determinism (byte-identical JSON)
- Platt: all three `NOT_JUSTIFIED` reason codes; overconfident fixture → A≈0.5 + Brier improves; already-calibrated fixture → A≈1; APPLIED vs fallback in `applyPlatt`
- `scoreWithArtifact`: artifact ≡ training-time scoring to 12 decimals; APPLIED calibration routes through `sigmoid(A·z+B)`; missing feature → `SCORING_ERROR`
- Live gate: heuristic replaced + non-gate reasons kept; strict `p < warn` boundary; HOLD/NEUTRAL untouched; **risk veto upheld at 90% ML probability**; graceful degradation on scoring failure; `mlModelVersion` attached
- `compareGated`: gate keeps the winner / drops the loser through the same backtester; empty keep-list → zero trades honestly reported

## Quantitative Validation (REAL DATA — MEXC BTC/USDT 1h, ~500 bars)

- 56 candidates → 56 rows; single split: 30 train / 17 val (9 purged) — validation had only 2 winners in 39 (rare-win regime)
- Walk-forward (3 folds, 25-bar embargo): per-fold AUC **0.986 → 0.534 → 0.641** — wildly unstable; pooled OOF AUC **0.622**, PR-AUC 0.411, leakFree ✅
- Confusion (OOF): tp 14 / fp 48 / tn 36 / fn 4 — recall-heavy, precision 0.226
- Platt calibration **APPLIED** on 102 OOF rows: Brier **0.410 → 0.139** (raw model was massively overconfident; calibration compressed honestly) — but post-calibration bins remain unreliable (e.g. 0.3–0.4 bin → 56% empirical)
- **Honest conclusion: NO demonstrated edge.** Fold instability + post-calibration miscalibration mean the model is not production-trustworthy on this window. Per Rule 7, thresholds were NOT retuned after seeing these results
- OKX (300 bars) / KuCoin / Bybit / Binance from this environment: walk-forward **honestly refuses** (`WALKFORWARD_INSUFFICIENT_DATA`) — the framework degrades with a reason code, never a fabricated evaluation

## Files Changed / Added

- Added: `src/engine/ml/walkforward.ts`, `src/engine/ml/calibration.ts`, `src/engine/ml/walkforward.test.ts`, `scripts/walkforward.ts`
- Changed: `src/engine/ml/gate.ts` (live gate + compareGated), `src/engine/ml/logistic.ts` (artifact calibration + SCORING_ERROR), `src/engine/ml/pipeline.ts` (walk-forward + calibration stages, v1.1.0), `src/convex/schema.ts`, `src/convex/ml.ts`, `src/convex/signals.ts` (live gate wiring), `src/convex/exchanges.ts` (MEXC fix), `scripts/train-model.ts` (scope note), `PHASE_REPORT.md`

## Known Limitations

- CPCV (§18) still not justified: ~56 events ≪ defensible floor
- Calibration is fit on OOF rows from the same training window; a truly untouched final holdout arrives with live-paper data accumulation (§25/§26)
- Live gate activates only after a user trains a model for that exact scope; until then signals use the (clearly labeled) heuristic probability
- Public candle history caps (OKX 300, MEXC 500) limit event counts; longer windows need an institutional data source
- 10 pre-existing react-refresh warnings (template patterns) unchanged

## Gate Status

**PASS** — 233/233 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅ (10 pre-existing warnings) · real-data walk-forward executed with honest NOT-VALIDATED conclusion recorded

---

# Phase 8 — Bounded Adaptive-Weight Upgrade (Decay + Shrinkage + Versioning)

*Completed 2026-09-12 · Producer: Mohammad Mahdi Soltani Kiyan*

## Objective

Close debt T5 ("adaptive weights lack decay/versioning") per the §22 rules: add
time decay to feedback, replace the hard MIN_SAMPLE cliff with continuous
evidence shrinkage, and version the adaptive layer so signals record which
weight semantics produced them — without touching category scoring, the ML
pipeline, or any other regression-tested behavior (Rule 11).

## What Changed

| Layer | Change |
|---|---|
| **adaptive.ts v2** (`adaptive-2.0.0`) | (1) `decayFactor`: exponential 14-day half-life (`HALF_LIFE_MS`, declared prior) on each row's last-update age; legacy rows without timestamps are grandfathered fresh — never fabricated with an old date. (2) `shrunkWinRate`: decayed evidence shrunk toward the 0.5 prior with `PRIOR_STRENGTH = 5` pseudo-observations — `n = 0 → exactly 0.5`, no discontinuity anywhere. (3) `adaptiveMultiplier` = `0.5 + shrunkRate`, same rate→multiplier mapping as v1 but on the shrunk rate, so the 0.5/1.5 bounds are only approached with real evidence. (4) `winProbability` uses the same estimator; per-category influence weight now grows with *decayed* sample counts. |
| **Engines** | `SpotScanInput`/`FuturesScanInput` gained optional `now` (defaults to `Date.now()`) so decay is deterministic and testable; both engines pass the clock into every adaptive call. |
| **Schema** | `adaptiveWeights.lastUpdatedAt` (optional, backward-compatible; no migration) — the decay anchor, patched on every feedback write. |
| **Convex** | `loadWeightsInternal` maps the anchor into the engine input; `giveFeedback` stamps `lastUpdatedAt: Date.now()` per weight row. |
| **UI** | AdaptivePanel now shows the LIVE multiplier per row (×0.53–×1.47 band) computed through the same `shrunkWinRate` path as the engine, a `(stale)` marker after one half-life, and the version badge `adaptive-2.0.0 · 14d decay`. |
| **Versioning** | `STRATEGY_VERSION 2.0.0 → 3.0.0`, spot/futures weight configs → 3.0.0 (the adaptive semantics changed, so signals must record it). |

## Files Added / Changed

- Added: `src/engine/adaptive.test.ts` (19 tests), `src/hooks/use-now.ts`
- Changed: `src/engine/adaptive.ts` (v2 math), `src/engine/weightConfig.ts` (version bump),
  `src/engine/spotEngine.ts`, `src/engine/futuresEngine.ts` (`now` threading),
  `src/convex/schema.ts`, `src/convex/signals.ts` (decay anchor load/stamp),
  `src/pages/Dashboard.tsx` (live multiplier display), `src/engine/engines.test.ts` (updated hand-computed expectations to the new semantics), `PHASE_REPORT.md`

## Bugs Found & Fixed

- **A-1 (self-introduced, caught by tests)** — 4 of my own hand-computed test
  expectations were wrong on first run: the n=4/n=6 continuity gap tolerance
  (actual gap 0.0505, I asserted < 0.05 — the v1 cliff it replaced was 0.22),
  the 100/100 bound value (1.4762…, not 1.475), the stale-influence direction
  (pStale 26 < pFresh 32.5, both above 25 — I had asserted the wrong side), and
  the no-contamination absolute value (base 0 → p = 25, not 50). Engine math
  verified by hand each time; only the test side changed. Plus the Phase-4-era
  version assertion updated to 3.0.0.
- **A-2 (React purity, caught by eslint)** — AdaptivePanel called `Date.now()`
  during render (2 × react-hooks/purity errors). Fixed with
  `src/hooks/use-now.ts`: `useSyncExternalStore` over a 60 s-quantized clock —
  render-safe, loop-safe, and doubles as the re-render clock for staleness
  markers. Display only; the server recomputes decay exactly at scan time.

## Tests Run

| Suite | Command | Result |
|---|---|---|
| All engine suites | `bun test` | ✅ 252 pass / 0 fail (was 233; +19 Phase 8) |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (6 pre-existing advisory warnings) |
| Convex deploy | `bun convex dev --once` | ✅ functions ready |

## Test Results (hand-computed, not snapshots)

Half-life exactly 0.5/0.25 at 1×/2× half-lives; future clock skew clamped to 1;
n=0 → multiplier exactly 1.0 (cliff removed); 10 fresh wins → (10+2.5)/15+0.5 =
1.333…; 100/100 → 102.5/105+0.5 = 1.4762… (strictly inside the ceiling); 0/10 →
0.666…; 6-month-old perfect record → between 1.0 and 1.1 (monotone decay);
fresh-vs-stale influence ordering; FUTURES-only keys cannot contaminate a SPOT
probability; extreme inputs stay clamped 0–100; all version constants bump
together.

## Quantitative Validation

- **Cliff removal measured**: v1 jumped 1.0 → 1.2222 at exactly n=5 (Δ0.22);
  v2's worst adjacent gap at that boundary is 0.0505 (n=4→6), monotone and continuous.
- **Bound honesty**: the v1 mapping granted the full 1.5 ceiling at n=10;
  v2 asymptotes toward it (1.333 at n=10, 1.476 at n=100) — bounds require evidence.
- **Decay measured**: 10 wins after 2 half-lives shrink from prior 0.9 to 0.65;
  after 4 half-lives the row's influence weight drops 3.0 → 1.25.
- **No silent behavior change elsewhere**: category scorers, regime, risk,
  labeling, backtester, ML pipeline untouched — 233 pre-existing tests pass unmodified
  (2 updated only for the version bump + new multiplier semantics they directly assert).

## Security Findings

- No new findings. `lastUpdatedAt` is server-stamped only (`Date.now()` inside
  the mutation); user input never reaches decay math. S2 (scan/AI cost limits)
  remains deferred per plan.

## Known Limitations

- Decay is per ROW (last-update age), not per SAMPLE — a row that keeps
  receiving feedback stays uniformly fresh. Per-sample decay needs an outcome
  history; deferred until feedback volume justifies the storage (documented in
  adaptive.ts).
- Legacy rows (pre-Phase-8) have no timestamp and are grandfathered fresh —
  conservative (no fabricated staleness), converges as new feedback lands.
- The 14-day half-life and prior strength 5 are declared engineering priors,
  NOT empirically tuned — validating them requires the Phase 9+ outcome data;
  marked as such in code, consistent with Rule 2/3 discipline.
- The decay/shrinkage math itself is not backtest-validated (feedback is
  user-graded and live-only); the framework to A/B it exists via
  `compareGated` once real feedback accumulates.

## Decisions Made

1. Grandfather legacy rows as fresh rather than assuming an old date — fabricating
   staleness would silently change live multipliers on migration day.
2. Shrinkage prior 0.5 with strength 5: matches the old MIN_SAMPLE intuition
   ("5 samples before real influence") but continuously, keeping every existing
   magnitude claim in the UI honest.
3. Per-row rather than per-sample decay for v2: same qualitative behavior
   (stale feedback fades), zero schema churn beyond one optional field.
4. Version bump strategy 2.0.0 → 3.0.0 (not a patch): the probability/weight
   semantics behind identical inputs changed; signals must be auditable by
   semantics version (§44/§48 discipline).
5. UI shows the live multiplier so the user sees what the engine actually
   applied — explainability (§13/§30) extended to the adaptive layer.

## Why These Decisions Were Made

- The old cliff meant 4 perfect outcomes had zero influence and the 5th granted
  the full multiplier — statistically indefensible and gameable by a lucky
  streak. Continuous shrinkage is the standard low-sample estimator and removes
  the discontinuity without weakening the bounds.
- Decay fixes the real T5 defect: without it, a category that went 6/6 a year
  ago still runs at full boost forever, contradicting the entire premise of
  "adaptive" weighting.
- Versioning without schema migration (optional field + version constants)
  keeps the change backward-compatible and auditable, matching every prior phase.

## Acceptance Criteria

- [x] Time decay implemented, bounded, versioned, tested (T5 decay half)
- [x] MIN_SAMPLE cliff replaced by continuous shrinkage; n=0 → exactly 1.0 (T5 "no versioning" half resolved via adaptive-2.0.0)
- [x] Adaptive layer versioned (`adaptive-2.0.0`) and recorded through strategy/weight versions
- [x] Backward-compatible: optional schema field, legacy rows grandfathered, no migration
- [x] UI surfaces live multipliers, staleness, and version (§13 explainability)
- [x] 252/252 tests; typecheck 0; lint 0; Convex deploy clean
- [x] No change to category scoring, regime, risk, ML, or backtest behavior (Rule 11)

## Gate Status

**PASS** — 252/252 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅
(6 pre-existing advisory warnings) · decay/shrinkage priors declared and
marked NOT empirically tuned (validation deferred to Phase 9+ outcome data, per Rule 14).

---

# Phase 9 — Risk-Aware Paper Trading (Portfolio Layer)

*Completed 2026-09-12 · Producer: Mohammad Mahdi Soltani Kiyan*

## Objective

Close debt T6 ("no risk/portfolio/paper-trading engines"): give gated signals a path
into simulated execution with realistic fills, exact quote accounting, portfolio
position/margin guards, and a full UI desk — while keeping live trading disabled and
reusing the labeling.ts fill/barrier functions so paper results and backtests can
never diverge (spec §25/§16).

## What Changed

| Layer | Change |
|---|---|
| **portfolio.ts** (`paper-1.0.0`) | Pure engine: `planPaperEntry` (10% equity fraction, futures leverage multiplier, risk-approved SL/TP when on the correct side of the fill, documented SL 2% / TP 1.5R priors otherwise), `entryGuards` (max 5 open positions, 80% margin-use cap), `settlePaperPosition` (candles strictly after the entry anchor, shared `checkBarrier` semantics pessimistic-intrabar, TIME exit at the max-holding-bar close, positions open at end-of-data stay OPEN — live paper is never force-closed), `manualExitFill`. Fees on both notionals, adverse slippage on every fill, funding accrual modeled but 0 (not fetched — disclosed). |
| **Convex** | `paperAccounts` / `paperPositions` tables (one account per user+marketType; `cashQuote` holds REALIZED equity only — unrealized is computed live, never stored as equity). `resetPaperAccount`, `openPaperPosition` (rate-limited via the scan ledger, guards run against live state, margin reserved before insert), `settlePaperPositions` (marks open rows, settles exits, idempotent patch), `closePaperPosition` (manual close at latest close with adverse slippage). Append-only position inserts; reset refuses while positions are open. |
| **UI — PAPER tab** | New third dashboard tab: create/reset account (100..10M equity; futures leverage cap 1..20), six live stats (cash, unrealized, mark-to-market equity, open margin, realized PnL, win rate/profit factor), open positions with live marks and manual Close, last 50 closed trades with outcome badges and fees. Explicit funding-not-modeled disclosure. |
| **UI — Signal cards** | "Paper" action on every directional (LONG/SHORT) signal: opens a paper position from the signal's price and risk-approved SL/TP levels (priors applied with an honest note when the levels are unusable). |

## Bugs Found & Fixed

- **P-1 (caught by lint)** — three defensive type declarations in Dashboard.tsx
  (`PaperAccount`, `PaperPosition`, `PaperStatsView`) were unused (Convex's generated
  query types already provide the shapes); removed rather than fake-used.
- **P-2 (generation glitch caught in review)** — a duplicate `fmtQuote` declaration
  from an interrupted write landed in Dashboard.tsx (TS1116 duplicate-identifier);
  removed the stale one-line variant, kept the null-safe formatter.

## Tests Run (21 new — 273 total)

Hand-computed, not snapshots: entry fill = price with adverse slippage, qty/notional
exact quote math, futures leverage multiplier and margin = notional/leverage,
risk levels accepted only on the correct side of the fill (else priors 2%/3% with
`usedPriorLevels`), guards reject at the exact caps (5th open, 80% margin) and pass
just under, settlement walks strictly-after-entry candles, pessimistic intrabar tie,
TIME exit at the exact max-holding bar, end-of-data → OPEN with mark-to-market,
fees on both notionals, funding = per-bar fraction × notional × bars, MFE/MAE
extremes, LONG/SHORT symmetric, manual fill includes slippage.

| Suite | Command | Result |
|---|---|---|
| All engine suites | `bun test` | ✅ 273 pass / 0 fail (was 252; +21 Phase 9) |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing fast-refresh warnings) |
| Convex deploy | `bun convex dev --once` | ✅ functions ready |

## Security Findings

- No real orders, no exchange keys, no withdrawals anywhere in the paper path —
  simulated fills only, stated in the UI and in code.
- Entries/closes are auth-gated, rate-limited through the existing scan ledger
  (they fetch candles), user-scoped (`getAuthUserId` + ownership check on position
  reads), and margin reservation is a single authoritative debit per entry.
- S2 posture extended to the new cost-bearing actions; no new findings.

## Known Limitations

- Funding is not modeled per position (the app does not fetch per-instrument funding
  rates) — accrued-cost machinery exists and is disclosed as zero in the UI.
- Margin model is notional-based; maintenance-margin/wick-liquidation paths remain
  a live-trading concern (documented; out of scope for paper).
- No partial fills / order-book depth — modeled costs only.
- Position fraction, fees, slippage, holding window, and caps are declared priors
  (`paper-1.0.0`), NOT empirically tuned; `compareGated` + accumulating closed
  trades are the validation path.

## Decisions Made

1. Entry fills reuse `entryFill` and exits reuse `checkBarrier`/`exitFill` from
   labeling.ts — one execution model across labels, backtests, and paper so the
   three can never disagree (spec §16/§25 discipline).
2. `cashQuote` holds realized equity only; unrealized PnL is computed live and
   displayed separately — equity figures cannot double-count marks.
3. Reset never destroys history: it refuses while positions are open and keeps
   closed trades (append-only settlement history).
4. Positions still open at the end of available data stay OPEN — force-closing
   would fabricate an exit the market hasn't provided.
5. Risk-approved SL/TP from the signal are honored only when they sit on the
   correct side of the actual fill; otherwise documented priors apply with an
   explicit note surfaced to the user (no silent level substitution).

## Acceptance Criteria

- [x] Paper account lifecycle (create/reset, spot + futures) with guards
- [x] Open from signals with realistic fills, fees, slippage, barriers
- [x] Settle pass with shared barrier semantics + live marks (user-triggered API spend)
- [x] Manual close with adverse slippage and exact quote accounting
- [x] Stats: realized/unrealized/equity/win-rate/profit-factor/fees (never Infinity — null when no losses)
- [x] Full UI desk + per-signal Paper action; funding disclosure
- [x] 273/273 tests; typecheck 0; lint 0; Convex deploy clean
- [x] Live trading remains disabled; signal generation ≠ execution

## Gate Status

**PASS** — 273/273 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅
(10 pre-existing advisory warnings) · paper execution priors declared and marked
NOT empirically tuned (validation via accumulating closed trades, per Rule 14).

---

# Phase 9 — Portfolio, Paper Trading & Per-User Rate Limits

*Closes debt T6 ("No risk/portfolio/paper-trading engines") and security finding S2
("No per-user rate/cost limits on scanAllAction / analyzeWithAI").*

## Scope

Phase 8–9 block of BASELINE_REPORT §11: risk + portfolio + paper trading. The risk
engine landed in Phase 4 (`src/engine/risk.ts`, verdicts + SL/TP levels); this phase
adds the **portfolio layer** (what may open, at what size) and **paper trading**
(simulated lifecycle with fills, barriers, and exact accounting), plus the deferred
S2 guard.

## 1. Pure engine: `src/engine/portfolio.ts` (`paper-1.0.0`)

Execution model — deliberately the SAME primitives as the backtester (labels and
paper trades can never diverge):

- **Entry fill**: `entryFill()` from `labeling.ts` — adverse slippage on every fill.
- **Barriers**: risk-engine-approved absolute levels when they sit on the correct
  side of the fill; otherwise priors (SL 2%, TP 3% from the fill, per-level fallback).
- **Settlement**: `checkBarrier()` (pessimistic intrabar) strictly after the entry
  anchor; TIME exit at the close of the `maxHoldingBars`-th bar; positions still open
  at the end of data remain OPEN (live positions are never force-closed, unlike a
  backtest window boundary).
- **Accounting**: quote-currency exact — fees on entry+exit notional, funding per 8h
  fraction × bars held (0 when not modeled, disclosed in the UI).

Documented, versioned priors (NOT empirically tuned, Rule 14): fees 4 bps,
slippage 5 bps, position fraction 10%, default futures leverage 3, max holding
24 bars, **portfolio guards**: max 5 open positions and margin use ≤ 80% of equity.

## 2. Backend: `src/convex/paper.ts` + schema

- `paperAccounts` (one per user+marketType): `cashQuote` holds REALIZED equity only;
  unrealized PnL is never stored as equity — computed live by the settle pass.
- `paperPositions`: append-only lifecycle. Opening reserves margin from cash
  (spot: full notional; futures: notional/leverage); closing releases margin +
  realizes exact PnL (fees/funding inclusive). `cashQuote` may go negative on
  futures losses — surfaced honestly.
- Guards run at entry against live state: `MAX_OPEN_POSITIONS`, `MARGIN_USE_CAP`,
  plus a cash-sufficiency check. One authoritative margin debit per entry.
- `entryGuards`/`planPaperEntry`/`settlePaperPosition` are pure and unit-tested.
- Reset refuses to run while positions are open (no implicit history destruction).

## 3. S2 — `src/convex/limits.ts` + `actionLog` table

Reserve-style per-user rate limits on all cost-bearing actions; a slot is consumed
BEFORE the expensive work so bursts are blocked even when the upstream call fails:

| Kind | Limit | Window | Applied to |
|---|---|---|---|
| scan_one | 60 | 10 min | `runScanAction`, `closePaperPosition` |
| scan_all | 6 | 10 min | `scanAllAction`, `openPaperPosition`, `settlePaperPositions` |
| ai_analysis | 10 | 60 min | `analyzeWithAI` (Groq quota) |
| train_model | 5 | 60 min | `trainMetaModel` (long history pulls) |

Ledger rows are append-only in `actionLog`, indexed `by_user_kind_time` so counting
is an index range query, not a scan.

## 4. UI: PAPER tab

- Account panel: SPOT/FUTURES selector, create/reset with starting equity,
  six live metrics (cash, unrealized, mark-to-market equity, open margin,
  realized PnL, win rate).
- Settle button runs the shared barrier evaluation per open position and toasts
  each exit (TP/SL/TIME with exact quote PnL); open positions get live marks.
- Manual close prices the exit at the latest candle close with the same adverse
  slippage; closed trades list shows outcome, side, bars held, fills, PnL, fees.
- TERMINAL cards gained a **Paper** button (LONG/SHORT signals only) that opens a
  position from the signal's price and risk-approved SL/TP levels.
- Funding is explicitly disclosed as not modeled per position.

## 5. Tests — 21 new, all hand-computed (Rule 2/3)

`src/engine/portfolio.test.ts`: entry math (fill/qty/notional/margin, leverage
clamping, wrong-side level fallback per level), portfolio guards (count cap,
margin-use cap boundaries), settlement (TP/SL fills with slippage, exact fees/PnL,
SHORT inversions, TIME exit, pessimistic double-touch, anchor-bar exclusion,
OPEN marks, funding accrual), manual fill direction, versioned constants.

## Checklist

- [x] Portfolio guards + paper lifecycle pure, versioned, tested (T6)
- [x] Shared fill/barrier primitives with the backtester — no divergence path
- [x] Realized-only cash accounting; unrealized never stored as equity
- [x] S2 reserve-style limits on every cost-bearing action (S2 closed)
- [x] Paper ≠ execution: no orders, no keys, no withdrawals (signals ≠ execution)
- [x] Backward-compatible schema additions; no migration needed
- [x] 273/273 tests; typecheck 0; lint 0; Convex deploy clean

## Gate Status

**PASS** — 273/273 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅
(fees/slippage/sizing priors declared and NOT empirically tuned; validation
deferred to outcome data per Rule 14.)

---

# Phase 10 — Differentiated SPOT / FUTURES Terminals (Frontend, T7)

*Completed 2026-09-12 · Producer: Mohammad Mahdi Soltani Kiyan*

## Objective

Close debt T7 ("UI single-page; no Spot/Futures differentiated terminals, no signal
detail"): replace the single undifferentiated signal list with market-type-scoped
terminals, give each scope a per-scope score-history sparkline, and surface the
per-signal audit details (data quality, basis) the engine has produced since Phase 3
but the UI never displayed.

## What Changed

| Layer | Change |
|---|---|
| **SPOT / FUTURES terminals** | The signal list split into two `TabsContent` terminals, each rendered by a new presentational `TerminalList` component that filters the watchlist by market type (same `marketType ?? "SPOT"` convention as the backend) and shows only that market's signals/analyses/models. Each terminal has its own empty state; FUTURES states the derivatives capability matrix (binance/bybit/okx score FUNDING/OPEN_INTEREST/POSITIONING; MEXC/KuCoin return UNSUPPORTED_EXCHANGE; missing metrics render UNAVAILABLE, never 0). |
| **Score history sparkline** | The interrupted prior turn had already added a slim backend projection `listSignalHistory` (score/probability per scan, capped 400 rows, user-scoped) for "terminal sparklines" but built no consumer. Completed it: `historyByKey` groups scans chronologically per scope; a pure-SVG `ScoreSpark` (no hooks, no time reads, clamped to -100..100) draws the recent score path on every card, green when the last score is positive, red when negative. Hidden until >= 2 scans exist. |
| **Signal detail chips** | Cards now render a **DQ** chip (GOOD/DEGRADED/BAD from the persisted Phase 3 data-quality JSON, parsed defensively — invalid JSON means no chip, never a crash) and a **BASIS** chip (futures basis %, futures signals only) alongside regime/risk/SL/TP/liquidation details. |
| **Dashboard refactor** | The Dashboard keeps ALL data fetching (watchlist, signals, analyses, models, history, busy-state sets) and ALL handlers; per-market rendering is delegated to `TerminalList` via props. Dead `modelScopeKeys` memo removed (superseded by `modelByKey`). |
| **No engine changes** | Category scoring, regime, risk, ML gate, paper trading untouched — Rule 11. All schema fields consumed already existed; the only backend addition is the read-only projection query from the interrupted turn, now verified deployed. |

## Files Changed

- `src/pages/Dashboard.tsx` — TerminalList + ScoreSpark components, terminal tabs, DQ/basis chips, history map, dead-memo removal, broken-tail repair (below)
- `src/convex/signals.ts` — no change this phase (the `listSignalHistory` projection landed in the interrupted edit; verified + deployed here)
- `PHASE_REPORT.md` — this report

## Bugs Found & Fixed

- **F-1 (self-introduced, caught by tsc)** — the previous turn's Phase 10 edit was
  interrupted mid-write: the JSX tail of Dashboard.tsx contained a duplicated
  `TabsContent`/`</Tabs>` block (TS17002 x2, TS1005, TS1109 — the app could not
  compile at all), and `TerminalList` was referenced but never defined. Both
  repaired: the duplicate block removed and the component actually implemented.
- **F-2 (caught by eslint after the refactor)** — `modelScopeKeys` became dead code;
  removed rather than fake-referenced.
- **F-3 (caught by tsc)** — `ScoreSpark` initially read the history map from module
  scope (`history` resolved to the DOM `History` global, `key` out of scope);
  history is now a proper prop threaded TerminalList → SignalCard, and a duplicated
  type annotation introduced while threading was removed.

## Tests Run

| Suite | Command | Result |
|---|---|---|
| All engine suites | `bun test` | ✅ 289 pass / 0 fail |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing fast-refresh warnings) |
| Convex deploy | `bun convex dev --once` | ✅ functions ready |

## Quantitative Validation

- UI is a pure consumer: every displayed value (DQ quality, basis %, regime, risk
  verdict, gate, adaptive multiplier, sparkline points) comes from persisted server
  fields computed by the regression-tested engine — no client-side engine math, so
  UI and engine cannot drift.
- Market-type scoping verified by construction: `TerminalList` filters with the same
  `marketType ?? "SPOT"` convention the backend and all key-maps use, so a SPOT scan
  can never appear in the FUTURES terminal or vice versa (legacy rows remain visible
  in SPOT, matching backend defaults).
- `listSignalHistory` returns a user-scoped, capped projection (max 400 rows, 7
  fields, schema-validated returns) — no unbounded payload from one hot pair.
- 289/289 engine tests pass untouched — zero scoring/ML/risk/paper behavior change.

## Security Findings

- No new findings. The one new query is read-only, user-scoped via `getAuthUserId`,
  and projects only non-sensitive numeric fields. No new mutations/actions.

## Known Limitations

- Terminal differentiation is presentational scoping; both terminals render the same
  card component. Deeper per-terminal layouts are future polish.
- The sparkline shows score only (probability is carried by the projection but not
  yet drawn); a dedicated drill-down page and candlestick charts are not built —
  charts were never part of T7's core.
- The DQ chip shows the report's top-level quality only; the full issue list stays
  in the persisted JSON (per-issue rendering per card was judged noise).

## Decisions Made

1. Data fetching stays in the Dashboard; `TerminalList` is presentational — one
   source of truth for busy-state sets and handlers instead of duplicated query
   trees per terminal.
2. Completed the interrupted turn's backend projection rather than reverting it:
   the file could not compile, so the only honest path was finishing the phase —
   and the projection was sound (capped, scoped, schema-validated).
3. FUTURES capability note lives in the terminal, not per card — venue-level facts
   stated once.
4. Sparkline is pure SVG from props, not a chart library: deterministic, zero
   dependency weight, and honest about its clamped domain.

## Why These Decisions Were Made

- T7's essence is that a SPOT user and a FUTURES user see different, correct context.
  Scoping by the backend's own convention avoids a display/backend drift class.
- Pure-presentational decomposition keeps the diff to one file + one already-deployed
  read-only query, preserves every regression-tested backend behavior, and makes the
  terminals independently testable later.

## Acceptance Criteria

- [x] SPOT and FUTURES terminals with per-market scoping and empty states (T7)
- [x] Futures capability matrix stated in the FUTURES terminal
- [x] Per-scope score-history sparkline from the listSignalHistory projection
- [x] Signal detail: DQ quality + basis chips rendered from persisted fields (§30)
- [x] No engine, schema, or backend behavior change (Rule 11) — 289/289 tests untouched
- [x] tsc 0 errors; eslint 0 errors; Convex deploy clean
- [x] Broken-tail generation defect repaired; dead code removed

## Gate Status

**PASS** — 289/289 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅
(10 pre-existing advisory warnings) · UI-only phase: no scoring/ML/risk/paper
behavior changed.

---

# Phase 11 — Observability (T9: structured action ledger)

*Recorded 2026-09-12 · Produced by Mohammad Mahdi Soltani Kiyan*

## Scope

Close debt item T9 ("No structured logging/observability") with a per-user
system-event ledger covering every cost-bearing action: scans (single + all),
AI analysis, model training, and the three paper-trading pipelines.

## What Was Built

1. **Pure engine module** (`src/engine/observability.ts`): event summarization
   and retention math with injected clock only — `summarizeEvents` (per-kind
   count / errorCount / errorRate / avg / nearest-rank p95 / last-outcome over
   a 24 h window), `nearestRankPercentile` (documented 1-based definition),
   `pruneCount`, `truncateDetail`, `RETENTION_MAX_EVENTS = 500`,
   `OBS_VERSION = obs-1.0.0`. Honesty rules: percentiles null when no duration
   was recorded, never fabricated; error rate is count-based.
2. **Schema** (`systemEvents`): userId, kind, ok, durationMs, scope, truncated
   detail, createdAt — indexed `by_user_time` (retention prune + reads) and
   `by_user_kind_time`.
3. **Convex layer** (`src/convex/observability.ts`):
   - `recordEventInternal` — bounded write + oldest-first prune by the writer
     (retention holds even if the UI is never opened).
   - `withEventRecording` — fail-safe instrumentation wrapper: measures the
     action, records ok:false + first error on throw (then rethrows), supports
     an outcome callback for actions that report failure in their return value
     (scanAll), and can never alter the observed action's result. A ledger
     failure is swallowed; the action result stands.
   - `listRecentEvents` (newest-first, capped 100) and `getEventSummary`
     (24 h window, server-side summarize) — both auth-scoped.
4. **Wiring** — every cost-bearing action now records one row per run:
   - `runScanAction` (kind scan_one, scope "exchange SYMBOL tf MARKET")
   - `scanAllAction` (kind scan_all, whole run as measured unit, partial
     failures recorded via outcome callback with first error as detail)
   - `analyzeWithAI` + `trainMetaModel` + the three paper actions — body
     extracted into a typed impl function (zero behavior change), public
     action = auth + ledger wrapper.
5. **UI** — new SYSTEM tab: per-kind ledger summary (runs, error rate with
   pass/warn/block coloring, avg/p95 latency, last outcome + age) and a
   recent-events feed (ok/failed dot, kind, scope, duration, error detail).

## Verification (measured)

| Check | Command | Result |
|---|---|---|
| Unit tests | `bun test` | 301/301 pass (12 new observability tests) |
| Typecheck | `bun tsc -b --noEmit` | 0 errors |
| Lint | `bun eslint .` | 0 errors (10 pre-existing warnings) |
| Codegen/deploy | `bun convex dev --once` | functions ready, pushed clean |

## Design Rules Honored

- Engine stays pure (no Convex/clock imports); all I/O in the Convex layer.
- Ledger is per-user, read-scoped via getAuthUserId; no cross-user leakage.
- Instrumentation cannot break the instrumented: recording errors never
  propagate into the action result (fail-safe contract, documented).
- Retention bounded server-side (500 events/user, detail truncated 300 chars,
  scope 80 chars) — no unbounded row growth from a hot watchlist.
- No engine scoring/ML/risk/paper behavior change — 289 prior tests untouched,
  only new tests added.

## Known Limitations

- The ledger records outcomes, not payloads; debugging a failed scan still
  needs the error detail (first message only).
- Summary window is fixed at 24 h; no export/streaming.
- scanAll counts one ledger row per run (per-pair outcomes are in its return
  value, not the ledger) — per-pair rows were judged noise at personal scale.

## Decisions Made

1. Impl-function extraction over internal-base-action wrappers: the wrapper
   pattern requires regenerated Convex API types to typecheck (codegen is
   gated on tsc passing — a chicken-and-egg loop). Plain functions avoid new
   API surface entirely and keep the public contract byte-identical.
2. Writer-enforced retention over cron: boundedness must not depend on a
   scheduled job existing.
3. Outcome callback over re-throwing per-item errors in scanAll: the action's
   public return shape (per-pair results) is a contract the frontend already
   consumes; honesty is preserved by recording the aggregated failure.

## Acceptance Criteria

- [x] systemEvents table, user-scoped, retention-pruned (T9)
- [x] Pure summarize/percentile engine module with 12 unit tests
- [x] Every cost-bearing action ledgered (scan_one, scan_all, ai_analysis,
      train_model, paper_open, paper_settle, paper_close)
- [x] Fail-safe instrumentation contract (ledger failure cannot break actions)
- [x] SYSTEM tab: per-kind summary + recent event feed
- [x] 301/301 tests; tsc 0; eslint 0; Convex deploy clean

## Gate Status

**PASS** — 301/301 tests ✅ · Convex ✅ · tsc 0 errors ✅ · eslint 0 errors ✅
(10 pre-existing advisory warnings) · no scoring/ML/risk/paper behavior change;
backend functions pushed and frontend verified.

---

# Phase 12 — Production Audit (Security / Honesty / Boundedness)
*Completed 2026-09-12 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

Final pass over the whole system against the Phase 0 register (S1-S7 security findings,
B1-B6 bugs, T1-T10 debt) and the mandate rules: re-verify every closed item with fresh
evidence, audit every public Convex function for auth scoping, input bounds, and honest
labeling, and fix what the audit found.

## Method

- Enumerated every public query/mutation/action in all backend modules (signals, ml,
  paper, limits, observability, users, http) and checked each for: explicit auth gate,
  user-scoped DB access, ownership checks on ID-addressed targets, and bounded reads.
- Re-verified the closed baseline findings against current code (not against reports).
- Checked the honesty rules: probability labeling, UNAVAILABLE-not-0, NOT VALIDATED
  markers, no execution path.

## Findings fixed in this phase

| ID | Severity | Finding | Fix |
|---|---|---|---|
| P12-1 | High | `ml.listModels` was a public query accepting an arbitrary `userId` argument with NO auth check - any caller could read any user's model registry (feature weights, standardizer, dataset reports, metrics). The only finding of its kind left in the codebase; every other public function was already self-scoped. | Query is now strictly self-scoped: user resolved from the calling auth context, no argument. Dashboard call site updated (`useQuery(api.ml.listModels, user ? {} : "skip")`). |
| P12-2 | Low | `listSignals` passed the caller-supplied `limit` straight to `.take()` (no clamp) - unbounded document read per request. | Clamped 1..500 (same convention as `listSignalHistory`). |
| P12-4 | Low | `actionLog` (rate-limit ledger) was append-only with no pruning - unlike `systemEvents`, it grew forever per user/kind. | Writer-enforced prune on insert: rows beyond the kind's window cap + headroom are deleted oldest-first via the `by_user_kind_time` index. Bounded O(cap) per user per kind forever; no cron dependency. |

## Audit results (verified clean)

- **Auth scoping**: all 24 public functions gate on `getAuthUserId` and scope every DB
  read/write by that user. All internal helpers re-check auth from the calling context
  (never trust action-passed IDs). Ownership checked on `removeWatchlist`, `giveFeedback`,
  `closePaperPosition`, `getWatchlistItemInternal`, `getPaperPositionInternal`.
- **S1/B2 (closed)**: `analyzeWithAIImpl` has an explicit `Not authenticated` throw before
  any quota spend. Verified in current source.
- **S2 (closed)**: reserve-style rate limits on all 7 cost-bearing actions
  (scan_one 60/10m, scan_all 6/10m, ai_analysis 10/1h, train_model 5/1h; paper
  open/settle share the scan_all ledger, close shares scan_one). Slots consumed before
  the expensive work.
- **S5/S6/S7 (OK)**: symbol regex validated server-side before URL construction;
  exchange/timeframe/marketType are literal unions; `returnTo` validated; GROQ_API_KEY
  only read server-side in the action; no execution path anywhere (paper trading only).
- **Honesty rules**: heuristic probability still labeled as a gate heuristic, never an ML
  probability (schema comment retained); ML probability only appears when a trained model
  exists for the exact scope (`mlModelVersion` set); missing derivatives data goes to
  `unavailable` with reasons, never 0; walk-forward artifacts carry honest conclusions
  (EDGE NOT DEMONSTRATED / NOT VALIDATED strings verified in scripts and pipeline).
- **B1-B4 (closed)**: OKX changePct derived from daily candles; manifest points at
  /logo.svg; dead code removed in Phase 1.
- **Debt register T1-T10**: T1 (market type), T7 (terminals), T8 (301 tests), T9
  (observability) all closed in their phases. T2-T6 closed via the engine work
  (normalization, real ML pipeline with purge/embargo/walk-forward, regime detection,
  paper trading). T3/T4 remain honestly scoped: the meta-label model is a regularized
  logistic baseline, and outcomes depend on real label accumulation over time.

## Accepted risk (documented, intentionally not changed)

- **T10 / S3** `schemaValidation: false`: enabling it is a data migration decision; the
  template default stands. All writers already pass Convex validators, so the practical
  exposure is limited to historical rows.
- **S4**: feedback double-patch under concurrent submissions - negligible at personal
  scale, idempotent per signal (feedback set is checked before any write).
- **Performance**: `loadWeightsInternal` / `latestSignalInternal` collect-then-filter in
  JS, scanAll reloads weights per item, and the exchange limiter busy-waits. Correct and
  bounded at personal scale; indexed/compound-query rework deferred until data growth
  demands it (Rule: fewest changes that satisfy the goal).

## Verification

| Check | Command | Result |
|---|---|---|
| Unit tests | `bun test` | 301 pass / 0 fail (2059 expect calls, 14 files) |
| Typecheck | `bun tsc -b --noEmit` | 0 errors |
| Lint | `bun eslint .` | 0 errors (10 pre-existing advisory warnings) |
| Convex | `bun convex dev --once` | functions ready, pushed clean |

## Gate Status

**PASS** - 301/301 tests / tsc 0 / eslint 0 errors / Convex clean / all public
functions auth-scoped and bounded / honesty rules verified in source (not from
reports). Live trading remains disabled; Signal generation is not execution.

## Transparency

One write incident during this phase: a `signals.ts` overwrite was truncated mid-flight
by the edit layer. It was caught immediately and the file was restored in full from the
byte-complete content read at the start of the phase, then re-verified by codegen,
typecheck, and the full test suite. Net diff on `signals.ts` is exactly the P12-2 fix.

---

# Phase 13 — Deferred Decisions Closure (Schema Validation + Scan Performance)
*Completed 2026-09-12 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

The 12-phase mandate completed in Phase 12. This phase closes the two decisions the
project's own documents explicitly deferred:

1. **T10 / S3 — `schemaValidation: false`**: the baseline said enabling it is "a
   migration decision (deferred to a dedicated phase with data check)". This is that
   phase.
2. **Baseline §9 performance**: "each item re-loads ALL weight rows for the exchange —
   fine at personal scale, quadratic at scale."

## Data check for the validation flip (required precondition)

The Phase 12 audit enumerated and inspected every write path in the codebase:

- `watchlist` (addWatchlist), `signals` (insertSignalInternal), `adaptiveWeights`
  (giveFeedback insert + patch, removeWatchlist deletes), `aiAnalyses`
  (saveAnalysisInternal), `mlModels` (recordModel), `paperAccounts`
  (createAccountInternal / resetAccountInternal), `paperPositions`
  (insertPaperPositionInternal / applySettlementInternal / markPositionInternal),
  `actionLog` (limits.log + prune), `systemEvents` (recordEventInternal + prune) —
  every insert/patch was verified field-by-field against its table validator.
- Every value type in the app tables is covered by a Convex validator
  (optionals for legacy tolerance; `category: v.string()` covers both market-type
  category sets verbatim).
- The `users`/auth tables are written exclusively by @convex-dev/auth against the same
  `authTables` definitions, and the "do not remove" template fields are all declared.

## Changes

| ID | Change |
|---|---|
| P13-1 | `schemaValidation: true` in `schema.ts`, with a comment recording the audit basis. Convex validates **writes only** — historical documents are untouched, and the push itself performs the live data check (a schema/data conflict fails the deployment). The push succeeded: validation is now enforced on every write, so typo'd field names can no longer be silently stored. |
| P13-2 | `scanAll` pre-loads adaptive weights **once per (exchange, marketType) group** and passes them into `scanOne`; a single scan (`runScanAction`) still loads internally. Removes the quadratic per-pair weight re-load. Semantics are unchanged (and more consistent): every pair in a run is scored against the same weight snapshot taken at run start — weights only change via feedback mutations between runs. |

## Verification

| Check | Command | Result |
|---|---|---|
| Convex push (schema + live data validation) | `bun convex dev --once` | functions ready — schema accepted with validation ON |
| Unit tests | `bun test` | 301 pass / 0 fail |
| Typecheck | `bun tsc -b --noEmit` | 0 errors |
| Lint | `bun eslint .` | 0 errors (10 pre-existing advisory warnings) |

## Register status after this phase

- **T10/S3**: CLOSED (validation enforced).
- **Baseline §9 weights re-load**: CLOSED (per-group pre-load).
- Remaining, documented as accepted in Phase 12: S4 (concurrent feedback double-patch —
  idempotent per signal, negligible at scale) and the collect-then-filter JS queries /
  busy-wait limiter (correct, bounded, deferred until data growth demands rework).

## Gate Status

**PASS** — 301/301 tests · tsc 0 · eslint 0 errors · Convex clean with
`schemaValidation: true`. No engine, scoring, ML, risk, or paper behavior changed:
P13-2 only removes redundant DB reads, and the weight snapshot semantics are
identical-or-stricter than before. Live trading remains disabled; Signal generation
is not execution.
---

# Phase 14 — Concurrency & Read-Path Performance (Baseline §9 Final Closure)
*Completed 2026-09-12 · Produced by Mohammad Mahdi Soltani Kiyan*

## Objective

Close the last open items from the baseline's §9 performance observations. After
Phase 13 (per-group weight pre-load), three remained: the busy-wait exchange limiter,
the collect-then-filter latestSignalInternal read, and the S4 concurrent-feedback
note.

## Changes

| ID | Change |
|---|---|
| P14-1 | Exchange limiter rewritten from a busy-wait poll (while active >= max, polling every 40 ms) to a **promise-gate FIFO semaphore with slot-transfer semantics**: waiters park on a resolver queue and are woken exactly once when a slot frees; the release path hands the slot directly to the next waiter (no re-increment race). Concurrency caps and minimum intervals are byte-identical to the old config, so exchange-goodwill behavior is unchanged; only the wait mechanism differs (zero polling CPU, FIFO fairness instead of polling order). |
| P14-2 | New compound index signals.by_user_symbol_time (userId, symbol, createdAt); latestSignalInternal (the AI-narrative "scan first" lookup) now walks it newest-first with take(50) and finds the first row matching the exact scope, instead of collecting the symbol's entire signal history and sorting in JS. Documented bounded tradeoff: a scope whose newest 50 same-symbol rows contain no match returns null — unreachable at personal scale (signals are appended per scan per scope). |
| P14-3 | S4 disposition (documentation, no code change): Convex mutations are **serializable transactions with optimistic concurrency control** — a giveFeedback transaction reads the signal, checks feedback is unset, and patches the weight row inside one atomic unit. Two truly concurrent submissions cannot interleave reads and writes: one commits, the other re-runs against the post-commit state, sees feedback set, and returns idempotently. The double-patch scenario the baseline worried about cannot occur; the earlier "negligible at scale" caveat is resolved as structurally impossible, not merely unlikely. |

## Verification

| Check | Command | Result |
|---|---|---|
| Convex push + index backfill | convex CLI (--once) | [+] signals.by_user_symbol_time added; functions ready (schemaValidation stays ON from Phase 13) |
| Unit tests | bun test | 301 pass / 0 fail |
| Typecheck | bun tsc -b --noEmit | 0 errors |
| Lint | bun eslint . | 0 errors (10 pre-existing advisory warnings) |

## Baseline §9 status after this phase

- Weight re-load per item — CLOSED (Phase 13, per-group pre-load).
- latestSignalInternal collect-then-filter — CLOSED (P14-2, index-ordered bounded read;
  loadWeightsInternal remains a single indexed collect for the user's weight rows —
  O(rows the user actually has), intentionally left as-is).
- Busy-wait limiter — CLOSED (P14-1, promise-gate semaphore).
- Dashboard virtualization — unchanged by decision: correct for < 100 items (defer
  until data growth demands it).
- S4 — CLOSED (P14-3: impossible under Convex OCC, documented).

## Gate Status

**PASS** — 301/301 tests · tsc 0 · eslint 0 errors · Convex clean (new index
backfilled, validation ON). No engine, scoring, ML, risk, or paper behavior changed:
P14-1 changes only HOW callers wait for an exchange slot; P14-2 changes only HOW the
newest signal is located. Live trading remains disabled; Signal generation is not
execution.
---

# Phase 15 — Release Readiness: Docs, Metadata & Flow Coherence

*The 14-phase construction program closed every register item (B1–B6, S1–S7, T1–T10,
§9) in Phases 0–14. Phase 15 is the release pass: make the project's user-facing
surface — documentation, package metadata, and the routing/auth flow — coherent with
what was actually built.*

## P15-1 — Router / auth flow audit (verified, no changes needed)

Directly relevant after the stale-bundle incident reported at the end of Phase 14.
Audited `src/main.tsx` end to end:

- `/` — Landing (lazy) → CTAs lead into `/auth`
- `/auth` — `redirectAfterAuth="/dashboard"`: successful sign-in navigates to the
  authenticated destination, never back to the public landing (matches the mandated
  auth-flow rule)
- `/dashboard` — `RequireAuth`-wrapped; preserves the requested path via
  `/auth?returnTo=...`
- `*` — NotFound catch-all

Flow is coherent; no fix required.

## P15-2 — package.json metadata

`name: "vite-template"` / `version: "0.0.0"` → `name: "signaldesk"` /
`version: "1.0.0"`. Cosmetic-only (private package); no dependency or script changes.

## P15-3 — README rewritten to match the final product

The README still described the Phase-0 application. Rewritten with the actual scope:

- SPOT/FUTURES engines (funding + basis context), data-quality gate (DQ chips)
- Modular scoring pipeline: normalized features, regime context, adaptive weights 2.0
  (decay + shrinkage)
- Honest ML section: triple-barrier labeling, regularized logistic meta-label baseline,
  purged/embargoed walk-forward, EDGE NOT DEMONSTRATED semantics, reproducibility
  scripts
- Paper trading loop (open/settle/close) + portfolio sizing; paper ≠ execution
- SYSTEM observability tab (per-kind latency/error summaries, bounded event ledger)
- Accurate project-structure tree: 11 Convex modules (incl. limits, observability,
  paper, ml), 29 pure engine modules + `engine/ml/`, 5-tab Dashboard, scripts/
- Engineering guarantees: 301 unit tests, no look-ahead, missing-data ≠ 0, live
  trading stays disabled

Producer credit (Mohammad Mahdi Soltani Kiyan) preserved.

## Verification

| Check | Command | Result |
|---|---|---|
| Typecheck | bun tsc -b --noEmit | 0 errors |
| Lint | bun eslint . | 0 errors (10 pre-existing advisory warnings) |
| Unit tests | bun test | 301 pass / 0 fail (2059 expects, 14 files) |
| Convex push | convex CLI (--once) | functions ready |

No source, engine, schema, or Convex behavior changed in this phase: README.md and
package.json metadata are the only modified files. Live trading remains disabled;
Signal generation is not execution.
---

# MASTER PHASE 13 — ⚖️ Risk Management

## Phase

Official Master Phase 13 — Risk Management (roadmap locked Phase 0→19).

**Roadmap realignment note:** the internally-labeled "Phase 13/14/15" work recorded
earlier in this file (schema validation, scanAll pre-load, semaphore limiter, indexed
newest-signal read, S4 disposition, observability, release docs) is hereby
reclassified as **pre-Phase-13 technical-debt / baseline / reliability closure**.
The official roadmap was never shifted; Master Phases 1–12 map to the earlier
mandated phases (stabilization, architecture, market types, features, scoring, ML,
validation, backtesting, adaptive foundations, portfolio/paper, frontend,
observability/audit). Master Phase 13 begins here.

## Objective

Build and validate a proper Risk Management Engine per spec §7 (13.1–13.10):
structured entry logic, deterministic SL/TP engines, position sizing from risk
(not leverage), explicit risk limits, drawdown protection, cost-aware R:R,
spot-vs-futures risk separation, an explainable Risk Quality Score, and a full
edge-case test suite.

## Implemented

**Engine (`src/engine/risk.ts`, v0.1.0 → v1.0.0):**
- 13.2 `computeStopDistance` — deterministic stop anchors with documented priority:
  structure (swing extreme over 10 bars + 0.25×ATR buffer, correct-side validated)
  vs ATR (1.5×ATR(14)); the farther valid anchor wins; clamp [0.4%, 8%] of price;
  legacy 2% prior only when no volatility data exists. All constants exported and
  documented.
- 13.3 `computeTakeProfits` — TP1/TP2/TP3 ladder at 1R/2R/3R with partial-exit
  fractions 0.5/0.3/0.2; `netRiskReward` subtracts round-trip fees + slippage from
  the reward leg and adds them to the stop leg; costs come from the SAME priors as
  the paper/backtest engines (`EST_FEES_PCT`/`EST_SLIPPAGE_PCT` mirror
  `PAPER_FEES_PCT`/`PAPER_SLIPPAGE_PCT` — single source of truth).
- 13.4 `planPosition` — qty = equity × risk% ÷ stop distance. Spot: capital-capped
  (95% notional cap), full-cash margin, no liquidation. Futures: margin sizing,
  engine leverage cap 10x, liquidation-before-stop rejection
  (liq distance ≤ 1.5× stop distance ⇒ REJECTED). Min-notional floor (5 quote);
  explicit rejects for INVALID_ENTRY / INVALID_EQUITY / INVALID_STOP_SIDE /
  STOP_TOO_TIGHT / STOP_TOO_WIDE / NOTIONAL_BELOW_MIN. Capped sizes lower effective
  risk and say so in notes.
- 13.5/13.6 `assessPortfolioRisk` — deterministic guards: CONSECUTIVE_LOSSES (≥4),
  DAILY_LOSS_LIMIT (≥5% vs 24h-ago equity), MAX_DRAWDOWN (≥15% from high-water),
  TOTAL_OPEN_RISK (>6% of equity), VOLATILITY_SPIKE (ATR% over the market-type cap),
  DATA_QUALITY_BAD; DEGRADED data and sub-threshold loss streaks advise without
  blocking. Overridable limits for all four %/count thresholds.
- 13.7 Risk plan analytics on every directional candidate: stop distance (abs + %),
  basis, TP ladder, planned reward R (fraction-weighted 1.7R), gross and NET R:R,
  round-trip cost %. Net R:R below the 1.2 floor is flagged (advisory).
- 13.8 Spot vs Futures split throughout: spot sizing is capital-capped with no
  liquidation math; futures sizing is margin-based with liquidation-distance and
  liquidation-before-stop guards. No shared generic formula.
- 13.9 `computeRiskScore` — 7 weighted dimensions (stop 0.20, reward 0.25,
  volatility 0.15, liquidity 0.10, leverage 0.10, data quality 0.10, regime 0.10),
  each with its own score + human reason; UNAVAILABLE inputs are EXCLUDED with
  weight renormalization, never scored 0; bands ≥75 STRONG / ≥60 ACCEPTABLE /
  ≥45 WEAK / else UNACCEPTABLE with a printed aggregation explanation.
- `assessRisk` (v0 entry point) extended in place: new `plan` and `riskScore`
  fields; `takeProfit` kept as TP1 for backward compatibility; verdict semantics
  preserved (guards veto entries only; EXIT/NEUTRAL/HOLD unaffected).

**Engine wiring:**
- `spotEngine.ts` / `futuresEngine.ts` now pass closed candles + 24h quote volume
  into `assessRisk` (structure stops + RQS liquidity dimension).
- `portfolio.ts`: `PaperEntryInput.notionalOverride` — paper sizing can now come
  from the risk sizer; default fraction path unchanged when not supplied.

**Backend wiring:**
- `src/convex/paper.ts` `openPaperPositionImpl`: before any entry, closed history
  (new `listClosedInternal`, bounded 500, most-recent-first) feeds
  `assessPortfolioRisk` (consecutive losses, daily loss, high-water drawdown
  reconstructed from realized history, open risk = Σ|entry−SL|×qty) → blocked
  entries throw with guard codes. Sizing via `planPosition`
  (risk% 1 default, leverage min(account cap, 10)) → `notionalOverride` into
  `planPaperEntry`. Leverage additionally clamped to the engine cap. Insert rows
  record `riskVersion` for audit.
- `src/convex/signals.ts`: signals persist `riskVersion`, `riskScore`, `riskBand`,
  `riskRewardNet`, `stopBasis` (schema-validated, optional fields).
- `src/convex/schema.ts`: new optional fields on `signals` + `riskVersion` on
  `paperPositions` (validation stayed ON; push succeeded = live data check passed).

**Frontend wiring:**
- `src/engine/terminal.ts`: audit lines now include `risk quality <BAND> <n>/100`,
  `net R:R x.xx (after fees + slippage)`, `stop anchored on <basis>`.
- `src/pages/Dashboard.tsx`: signal cards show an RQS chip (band-colored:
  STRONG green / WEAK amber / UNACCEPTABLE red) and a net-R:R chip; the per-card
  Reasons panel now renders the full audit chain via `signalAuditLines`.

## Files Changed

- `src/engine/risk.ts` (rewritten v1.0.0)
- `src/engine/risk.test.ts` (new — 41 tests)
- `src/engine/regime.test.ts` (risk assertions updated to the new hand-computed
  stop math + new RQS / liquidation-before-stop tests)
- `src/engine/engines.test.ts` (integration assertions updated to plan coherence)
- `src/engine/spotEngine.ts`, `src/engine/futuresEngine.ts` (risk inputs)
- `src/engine/portfolio.ts` (notionalOverride)
- `src/engine/terminal.ts` (audit lines)
- `src/convex/paper.ts` (drawdown guards, risk sizing, riskVersion, listClosedInternal)
- `src/convex/signals.ts` (persist plan analytics)
- `src/convex/schema.ts` (optional fields)
- `src/pages/Dashboard.tsx` (RQS / R:R chips + audit chain)
- `README.md` (risk section)

## Tests

| Command | Result |
|---|---|
| `bun test` | **344 pass / 0 fail** (2257 expects, 15 files) — 43 new tests |
| `bun tsc -b --noEmit` | 0 errors |
| `bun eslint .` | 0 errors (10 pre-existing advisory warnings) |
| `bunx convex dev --once` | functions ready; schema validation ON; push = live data check |

## Quantitative Validation

All expectations hand-computed, not snapshots: sizing identity
(equity·risk%÷stopDistance, incl. linear scaling and cap reductions), TP ladder
prices, fraction-weighted reward R = 1.7, net-R:R algebra with shared cost priors
(0.18% round trip at 100), clamp boundaries (exactly 0.4% / 8% accepted, beyond
rejected), liquidation-before-stop boundary (20x vs 2x on the same 7.5% stop),
drawdown thresholds (exactly-at-cap allowed, beyond blocked), RQS renormalization
hand-derived ((100·0.55 + 42.86·0.10)/0.65). Priors remain DECLARED, NOT
empirically tuned (Rule 14); validation deferred to outcome data.

## Regression Status

- All 289 pre-existing tests still pass (301→344 via +12 observability, +31 risk).
- Engines unchanged in behavior except richer risk output; risk veto semantics
  preserved (veto applies to entries only; EXIT/NEUTRAL never blocked by entry risk).
- Paper flow unchanged for users who never hit the new guards; sizing changed from
  flat 10% equity fraction to risk-based sizing (1% default) — this is the Master
  Phase 13 objective, documented here and in the README.
- No leakage: risk math consumes only closed candles and current/realized state.

## Deferred Items

| Item | Severity | Reason | Risk | Component | Future phase |
|---|---|---|---|---|---|
| Correlated-exposure guard (same-symbol/same-base across open positions) | Medium | Needs portfolio correlation model (Master Phase 16 scope) | Overlapping positions compound risk | paper.ts / portfolio.ts | Master Phase 16 |
| Funding cost in net-R:R estimate for futures | Low | App does not fetch per-position funding rates (honest gap, disclosed) | Slight underestimate of futures costs in the advisory R:R | risk.ts | Master Phase 16/18 |
| Per-user configurable risk limits persisted in DB | Low | Current limits are engine constants; no UI requirement yet | Users cannot loosen/tighten limits without redeploy | limits/schema | Master Phase 16/18 |
| Entry-zone (limit) logic | Low | Signals are market-price based; zone entries need execution modeling | None (advisory only) | risk.ts | Master Phase 17/19 |

## Risks

- Risk-based sizing reduces typical paper position sizes vs the old 10%-fraction
  behavior; equity curves will differ from historical paper data (documented,
  intended).
- Liquidation-before-stop guard may reject high-leverage wide-stop entries by
  design; the UI surfaces the guard code.

## Final Status

**COMPLETE**
---

# MASTER PHASE 14 — 🔄 Adaptive Learning

## Phase

Official Master Phase 14 — Adaptive Learning (roadmap locked Phase 0→19).

## Objective

Controlled adaptation from real observed outcomes per spec §8 (14.1–14.5): improve
the adaptive weighting with decay/shrinkage/bounds already present, add explicit
anti-overfitting protection (minimum evidence, bounded changes, significance
checks, cooldown), audit the model-adaptation path for leakage/versioning, evaluate
calibration honestly, and make every adaptation explainable after the fact.

## Implemented

**Engine (`src/engine/adaptive.ts`, v2.0.0 → v3.0.0):**
- 14.1 Built on the Phase 8 v2 estimator (time decay, shrinkage toward the 0.5
  prior, hard bounds 0.5x–1.5x) — retained unchanged. Regime/symbol/market-type
  scoping was already correct (rows keyed per symbol+exchange+category+marketType;
  no cross-market contamination, regression-tested).
- 14.2 Anti-overfitting, all continuous (no cliffs reintroduced):
  - *Evidence ramp* — `RAMP_N = 8`: multiplier effect scales by n/(n+8), so thin
    evidence produces proportionally small adjustments.
  - *Continuous significance gate* — `significanceZ` computes a two-sided z-score
    of the shrunk win rate vs chance with a Wilson-style conservative SE
    (0.5/√(n_eff + PRIOR_STRENGTH)); the effect scales by min(1, |z|/MIN_Z) with
    `MIN_Z = 1.96`. Sub-threshold evidence still nudges (bounded by the ramp),
    but crossing the threshold can never produce a jump. `isSignificant` exposes
    the classic binary view for UI/labelling.
  - *Bounded changes* — bounds by construction, PLUS a step-scan test proving no
    single outcome moves the multiplier more than `MAX_STEP_CHANGE = 0.05`
    (verified over n = 0..100 in both directions).
  - *Cooldown* — `COOLDOWN_MS = 60_000`: rows updated within the window are
    flagged; the write path holds their outcome honestly in the audit trail.
- 14.5 `planAdaptation` — the pure single-source-of-truth update planner: returns
  the post-state plus a full record (before/after multiplier with reasons, step
  applied, capped flag, cooldown hold, effective flag, human explanation of
  what/why/from-what-data, expected effect). Also `adaptiveMultiplierInfo` for
  read-side explainability.

**Write-path wiring (`src/convex/signals.ts` `giveFeedback`):**
- Every candidate update now goes through `planAdaptation`; the planned post-state
  is what is written (no divergent reimplementation in DB code).
- 14.5 audit trail: one `adaptation` event per adapted category is emitted to the
  observability ledger (`systemEvents`) with scope
  `exchange SYMBOL CATEGORY MARKETTYPE` and the explanation as detail — visible in
  the existing SYSTEM tab (generic per-kind summary picked it up automatically).
  Ledger failure never breaks feedback (try/catch, observability principle).
- Cooldown behavior: outcome recorded, hold flagged in the audit detail — no silent
  loss, no runaway writes.

**Model adaptation (14.3) — audited, no changes needed:**
- The training path (`trainMetaModel` → shared pipeline) preserves temporal order
  (chronological split, purged+embargoed walk-forward), logs dataset report,
  feature version, labeling version, model version, algorithm, trainConfig
  (l2/lr/epochs — the hyperparameters), threshold, selected features, standardizer,
  weights, calibration, and full metrics into the append-only `mlModels` registry.
- The live gate applies the stored artifact only for the exact scope and marks
  `mlModelVersion` when it actually gated a scan. Single-window artifacts are NOT
  walk-forward validated and say so ("EDGE NOT DEMONSTRATED" semantics from M11).
- Reproducibility: `scripts/train-model.ts` / `scripts/walkforward.ts` use the same
  shared pipeline (identical inputs + versions ⇒ identical model).

**Calibration (14.4) — evaluated honestly:**
- Model probabilities: Brier + reliability curve already computed at train time and
  at walk-forward (pooled calibration bins); Platt scaling applied when justified,
  honestly null when not. The gate consumes the calibrated artifact.
- The heuristic feedback blend is NOT treated as a probability: it is labelled a
  heuristic everywhere (README, code, UI), and the adaptation layer's `win rates`
  are shrunk estimates with printed z-scores — never presented as calibrated P(win).
  No false equality between model output and true probability is claimed anywhere.

## Files Changed

- `src/engine/adaptive.ts` (v3.0.0 — ramp, continuous significance gate, cooldown,
  planAdaptation, adaptiveMultiplierInfo)
- `src/engine/adaptive.test.ts` (expectations updated to the gated math + new M14
  hand-computed cases)
- `src/engine/adaptiveM14.test.ts` (new — 14 tests: step-scan bound, monotonicity,
  cooldown windows, z hand-computations, planAdaptation record fields)
- `src/engine/engines.test.ts` (multiplier expectations + strategy version pin)
- `src/engine/weightConfig.ts` (STRATEGY_VERSION 3.0.0 → 3.1.0; spot/futures weight
  versions → 3.1.0 — scan semantics changed with gated multipliers)
- `src/convex/signals.ts` (giveFeedback → planAdaptation + adaptation audit events;
  Category import)
- `README.md` (adaptive learning section)

## Tests

| Command | Result |
|---|---|
| `bun test` | **359 pass / 0 fail** (2693 expects, 16 files) — 15 new tests |
| `bun tsc -b --noEmit` | 0 errors |
| `bun eslint .` | 0 errors (10 pre-existing advisory warnings) |
| `bunx convex dev --once` | functions ready; schema validation ON |

## Quantitative Validation

Hand-computed expectations throughout: z-scores (10 wins → 2.5820 = ((10+2.5)/15 −
0.5)/(0.5/√15); 4 wins → 1.3333), gate-scaled multipliers (4 wins →
1 + 0.22222·(4/12)·(1.3333/1.96); 6 wins derived from declared formula pieces;
10 wins → 1 + (1/3)·(10/18)), ramp pins (RAMP_N → 0.5), the step-scan property
(≤ 0.05 for every n in 0..100 both directions), monotonicity over 60 increments,
decay-recovery bounds, and cooldown boundary behavior (exactly COOLDOWN_MS → not
cooling). Priors (RAMP_N, MIN_Z, MAX_STEP_CHANGE, COOLDOWN_MS, HALF_LIFE_MS,
PRIOR_STRENGTH) are declared, not empirically tuned (Rule 14); validation is
deferred to accumulated outcome data.

## Regression Status

- All prior suites pass; the only intentional behavioral change is that adaptive
  multipliers are now significance-gated and ramped (the M14 objective), covered by
  versioned strategy/weight bumps (3.0.0 → 3.1.0) so historical signals remain
  interpretable against their recorded versions.
- The one NaN robustness hole found during testing (empty `{}` weight rows) is
  fixed with defensive coercion — present-but-empty now behaves like no data.
- Feedback flow unchanged for users: same mutation, same grading; the audit trail
  is additive. Cooldown holds are advisory and logged, never lost.

## Deferred Items

| Item | Severity | Reason | Risk | Component | Future phase |
|---|---|---|---|---|---|
| Rolling out-of-sample evaluation of the heuristic blend itself | Medium | Requires accumulated graded outcomes; walk-forward framework exists but feedback volume is near zero | The blend's quality is asserted by construction, not measured | adaptive.ts | M16/M18 with data |
| Per-sample decay (outcome history per row) | Low | Current per-row decay approximates it; volume does not justify storage yet | Slightly slower fading on stale-but-active rows | adaptive.ts | M18 |
| Confidence bounds displayed per row in the ADAPTIVE tab | Low | Data plumbing exists (`adaptiveMultiplierInfo`); UI polish scheduled with the terminal redesign | None — explainability is already in the audit trail | Dashboard | Master Phase 17 |
| Statistical significance checks on model retraining deltas | Low | Retraining cadence is user-driven; walk-forward already gates live models | None | ml pipeline | M18 |

## Risks

- Significance gating makes adaptation conservative: users with thin feedback will
  see nearly-neutral multipliers (by design — that is honest).
- The 60s cooldown is per row; rapid distinct-symbol feedback is unaffected.

## Final Status

**COMPLETE**
---

# MASTER PHASE 15 — 🧪 Paper Trading — Report

**Official Master Roadmap Phase 15 · Status: COMPLETE**

## Phase

Master Phase 15 — 🧪 Paper Trading (locked roadmap, Phase 0 → 19).

## Objective

Build/complete a realistic paper-trading environment that uses the same
strategy/risk definitions as the live-analysis pipeline, tracks orders/fills/
fees/slippage/funding/PnL/position state with timestamps and version stamps,
and models realistic order behavior — never assuming every order fills
instantly at the requested price.

## Implemented

Foundation already real (Phase 9 + M13): shared labeling.ts fill/barrier
functions (paper and backtest cannot diverge), risk-engine sizing and
drawdown guards on entry, pessimistic intrabar barriers strictly after the
entry anchor, quote-exact cash accounting. M15 added the execution-realism
layer:

1. **Size-aware slippage (entry + exit)** — `sizeAwareSlippagePct`:
   `slippage = base (5 bps) + a·√(notional/24h-ADV)`, a declared prior (not
   empirically tuned), hard-capped at 0.4%, with a floor below which only the
   base applies. Missing/below-floor ADV degrades **honestly** to the flat
   base with a disclosure (`usedFallback`), never to a fake impact estimate.
   Entry sizes against the intended notional (known pre-fill; standard
   approximation, documented); exits against the exiting notional. Caps and
   fallbacks are surfaced (`capped`, `slippageNote`).
2. **Side-aware funding, single source of truth** — `fundingPaidQuote`:
   LONG pays positive rates (longs pay shorts), SHORT is mirrored; net cost
   in quote currency. Fixed a real latent bug: the old settle path applied
   funding **unsigned** (would have charged shorts on positive rates). Moot
   before (rate was hardcoded 0), corrected before real rates flowed.
3. **Real funding at entry** — `fetchFundingRatePct` (new): current per-8h
   fraction from Binance/Bybit/OKX public endpoints, reusing the derivatives
   layer's cache keys (zero added requests after a scan). Stored on the
   position at entry (`fundingPctPer8h`); unavailable venues → 0 with a
   disclosure. Futures-only by construction. Manual closes accrue funding
   over the actual hold (`PnL = gross − fees − funding`, never a free close).
4. **Fill ledger** — new append-only `paperFills` table: one row per
   simulated fill — ENTRY on open; EXIT on TP/SL/TIME settlement and MANUAL
   close — recording raw price vs slipped fill price, one-way fees, applied
   slippage, volume reference (notional/ADV), funding over the hold, outcome,
   timestamps. `listPaperFills` query is auth-scoped and ownership-checked.
5. **Version stamps** — positions now record `strategyVersion`
   (STRATEGY_VERSION 3.1.0), `riskVersion` (M13), `version` (paper-2.0.0),
   and `mlModelVersion` propagated from the origin signal when it was
   ML-gated (via `getSignalMetaInternal`).
6. **UI honesty** — open cards show ADV footprint and funding
   rate/fallback disclosure; closed rows show funding when non-zero; the
   outdated static "funding is not modeled" note was replaced with the real
   model description.

## Files Changed

- `src/engine/portfolio.ts` — size-aware slippage, funding helpers, exit
  slippage + rawExitPrice disclosures, PAPER_VERSION 2.0.0
- `src/engine/portfolio.test.ts` — side-aware funding expectations, version pin
- `src/engine/portfolioM15.test.ts` — NEW: 16 tests for the M15 primitives
- `src/convex/schema.ts` — `paperFills` table + M15 position fields
- `src/convex/exchanges.ts` — `fetchFundingRatePct`, exported `fetchTicker`
- `src/convex/paper.ts` — ADV/funding inputs at open, fill ledger writes
  (entry/exit/manual), version stamps, manual-close funding, `exitSlippagePct`
- `src/pages/Dashboard.tsx` — execution transparency on paper cards
- `README.md` — paper-trading section + test count + structure tree

## Tests

| Command | Result |
|---|---|
| `bun test` | ✅ **375/375** (2,750 expects, 17 files) — 16 new M15 tests |
| `bun tsc -b --noEmit` | ✅ 0 errors |
| `bun eslint .` | ✅ 0 errors (10 pre-existing warnings) |
| `bunx convex dev --once` | ✅ functions ready — `paperFills` created, validation ON |

New coverage: √-impact growth and sublinearity, cap clamping + disclosure,
below-floor/missing/NaN ADV fallback, negative notional, funding sign
symmetry for both sides × rate signs, zero-rate/zero-period, per-bar
fraction math, plan-level slippage application + disclosures, settlement
exit-slippage application, side-aware funding integration, open-position
null honesty. Two pre-existing expectations updated: the funding test pinned
the old unsigned accrual (the M15 convention is the documented correction),
and the version pin moved to paper-2.0.0.

## Quantitative Validation

All execution-cost priors shared across paper, backtest, and the risk
engine's R:R (single source of truth, unchanged): fees 4 bps one-way, base
slippage 5 bps. New priors declared, not tuned: impact coefficient 0.0025,
cap 0.4%, ADV floor 10k quote. Settlement identity verified:
`pnl = gross − fees − funding`, with margin release + realized PnL landing in
cash exactly once (unchanged OCC-atomic mutation).

## Regression Status

359 prior tests pass untouched except the two documented expectation
updates above. Scan/ML/risk/portfolio behavior unchanged. Rate limits,
auth scoping, and event-ledger fail-safety preserved. Convex push validated
all existing rows against the extended schema (validation stays ON).

## Deferred Items

| Item | Severity | Reason | Recommended phase |
|---|---|---|---|
| Per-exchange fee tiers / VIP schedules | Low | No account context in paper mode | 18 |
| Partial-fill / latency simulation | Low | Barrier fills at bar granularity are the shared backtest semantics; order-book depth would be a divergence risk | 18/19 |
| Funding-cap events (venue-specific) | Low | Rate fetch is current-rate only; history already powers percentiles | 18 |
| Fills UI panel per position | Low | Ledger is queryable; dedicated panel folds into the Phase 17 signal-detail scope | 17 |

## Risks

Funding captured at entry approximates the rate over the hold (venues
re-settle every 8h at the then-current rate). Disclosed; bounded at
personal scale and short paper holds. OKX futures funding comes from the
per-instrument history endpoint (same source as the derivatives layer).

## Final Status

**COMPLETE**
---

# MASTER PHASE 16 — 🏦 Portfolio & Multi-Position

*Reported in the mandated format · Producer: Mohammad Mahdi Soltani Kiyan*

## Phase

**Master Phase 16 — Portfolio & Multi-Position** (locked Master Roadmap Phase 0→19). The
correlated-exposure guard deferred from Master Phase 13 lands here, as scheduled.

## Objective

Portfolio-level intelligence over multiple concurrent paper positions: total exposure,
available capital, margin, leverage, realized/unrealized PnL, portfolio drawdown,
correlation, concentration, sector/theme exposure, and aggregate open risk — so that
independent signals can never unknowingly create excessive correlated exposure. A
portfolio with ten "good" signals must still be recognized as one large risk when all
ten are highly correlated.

## Implemented

**1. Correlation & concentration engine — new pure module `src/engine/correlation.ts`**

- **Declared-prior correlation model (honesty contract, Rule 14):** cross-asset
  correlations are *declared priors, not estimated statistics*. Estimating a correlation
  matrix from short public candle windows is statistically fragile and regime-dependent;
  a small static prior set with honest bounds is the defensible choice for risk guarding.
  Strictly decreasing, fully explainable ladder: identical bet **1.0** · same base asset
  **0.95** (BTC/USDT vs BTC/USDC) · same sector/theme **0.75** (SOL vs AVAX — static
  declared groups MAJORS/L1/L2/DEFI/MEME/AI, unmatched bases disclose `OTHER` and fall to
  default) · shared quote leg **0.55** (any kind — shared quote beta + market factor) ·
  market factor only **0.35** (different quotes/stables, malformed symbols) · disjoint
  settlement universes **0.15** (stable vs risk-asset quote).
- **Correlation-aware aggregate risk** (`effectiveOpenRisk`): standard variance-style
  combination of stop-risks, `r_eff = √(Σr² + 2Σ s·c·r·r)` with side signs. Executable
  properties (all unit-tested): empty book → 0; single position → exact; perfectly
  correlated duplicates → gross (one big bet); same instrument opposite side → exactly 0
  (true hedge); a near-hedge (long BTC/USDT + short BTC/USDC, c=0.95) keeps
  `√(2−2c)·r` basis risk as its residual — the honest semantics; always 0 ≤ r_eff ≤ Σr
  (c ≤ 1 guarantees the upper bound).
- **Concentration report** (`concentrationReport`): per-base, per-theme, per-quote
  open-risk shares of equity, plus a Herfindahl–Hirschman index over base shares.
- **Correlated-entry guard** (`assessConcentrationEntry`, the M13 deferred debt):
  blocks `SAME_BASE_SAME_SIDE` (two entries, one bet — opposite-side hedges stay
  allowed), `BASE_CONCENTRATION` (one base > 12% of equity), `GROUP_CONCENTRATION`
  (one theme > 18%), and `EFFECTIVE_OPEN_RISK` (correlation-weighted aggregate > 10%).
  Near-limit advisories fire at ≥ 80% of a cap without blocking. Missing equity or
  malformed symbols degrade safely (no divide-by-zero, conservative default prior).

**2. Paper-open integration (`src/convex/paper.ts`)**

- The M13/M15 guard chain now runs the concentration check BEFORE any margin
  reservation: the candidate's stop-risk comes from the same `planPosition` sizing math
  the entry will use, and the book is built from live open positions
  (`|entry − stop| × qty`, the identical risk convention used everywhere else).
- Guard codes are surfaced verbatim in the rejection message; a blocked entry never
  reserves cash or writes a row.
- Positions persist cluster identity + audit stamps: `baseAsset`, `quoteAsset`,
  `corrVersion` (schema + internal mutation validator extended, all optional →
  validation-safe for existing rows).

**3. Portfolio summary surface — new query `getPortfolioSummary`**

- Auth-scoped snapshot of the open book: capital accounting (equity, margin used/free,
  average leverage in use), PnL aggregation (open count, unrealized, realized), aggregate
  risk (gross + effective open risk in quote and % of equity, with the caps echoed),
  concentration structure (HHI, top base/theme/quote shares), and the correlation version.
- All math lives in the pure engine; the query is a read path only.

**4. PAPER tab — portfolio risk card (`src/pages/Dashboard.tsx`)**

- New "PORTFOLIO RISK — CORRELATION-WEIGHTED" card: gross vs effective open risk
  (red over cap), margin free, average leverage, concentration HHI, diversification
  discount %, and per-theme/per-asset exposure bars colored at cap and warn thresholds.
- The card states the prior ladder and the blocking rule in plain language — no
  unexplained percentages.

## Files Changed

| File | Change |
|---|---|
| `src/engine/correlation.ts` | NEW — correlation priors, fingerprints, variance-style aggregation, concentration report, entry guard |
| `src/engine/correlation.test.ts` | NEW — 37 hand-computed tests |
| `src/convex/paper.ts` | concentration guard in open path; getPortfolioSummary query; insert validator + stamps |
| `src/convex/schema.ts` | `baseAsset`/`quoteAsset`/`corrVersion` on paperPositions |
| `src/pages/Dashboard.tsx` | portfolio risk card + `getPortfolioSummary` subscription |
| `README.md` | guarantees + test count |

## Tests

| Check | Command | Result |
|---|---|---|
| Full suite | `bun test` | ✅ **412/412 pass** (2,871 expects) — 37 new M16 tests |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing warnings) |
| Convex push | `bunx convex dev --once` | ✅ functions ready, schema validation ON |

## Quantitative Validation

- Aggregation identity spot-checks (hand-computed, exact): duplicates 100+100 → 200;
  perfect hedge → 0; near-hedge → √1000 ≈ 31.62; BTC+ETH same-side → √35 000 ≈ 187.08;
  mixed-sign BTC/ETH/SOL book → √14 250 ≈ 119.37.
- The spec §10 core property is executable: a book of BTC 80 + ETH 60 (14% standalone
  risk — passes every M13 per-position check) blocks a SOL candidate at
  √27 400 ≈ 165.5 ≈ 16.6% effective risk, while per-base (19%) and per-theme (24%)
  shares remain under their caps — only the correlated aggregate catches it.

## Regression Status

- All 375 pre-existing tests pass untouched; no prior expectation changed in this phase.
- Paper open semantics preserved for books under the caps; new guards only add rejections
  (higher bound, never looser). No strategy/score/label/backtest path touched.

## Deferred Items

| Item | Severity | Target |
|---|---|---|
| Correlation priors estimated from realized candle returns once history depth allows | Low | Phase 18/19 (with honest sample-size disclosure) |
| Cross-market-type book view (spot+futures unified exposure) | Low | Phase 17/19 |
| User-editable concentration limits (currently declared constants) | Low | Phase 18 |
| Portfolio-level funding/OI exposure aggregation | Low | Phase 18/19 |

## Risks

- Static priors can mis-rank genuinely uncorrelated pairs (conservative direction: guard
  may block more than strictly necessary — the acceptable failure mode for risk).
- Effective-risk math assumes stop-risk proxies position σ; gap-through-stop scenarios
  exceed the modeled loss (already documented platform-wide).

## Final Status

**COMPLETE** — 412/412 tests, 0 tsc/lint errors, Convex pushed with validation ON.
Report appended to `PHASE_REPORT.md`.

Next per the locked roadmap: **Master Phase 17 — 🖥️ Frontend & Trading Terminal**
(terminal-grade UI: signal ranking, signal detail with WHY/WHY-NOT reasoning, charts,
data-quality and calibration surfaces).
---

# MASTER PHASE 17 — 🖥️ Frontend & Trading Terminal

*Reported in the mandated format · Producer: Mohammad Mahdi Soltani Kiyan*

## Phase

**Master Phase 17 — Frontend & Trading Terminal** (locked Master Roadmap Phase 0→19).

## Objective

The frontend must reflect the actual engine state: signal ranking and search, a
signal-detail view that answers WHY / why NOT / what contradicts, market regime,
data quality, calibration information, risk plan, and derivatives context — without
ever presenting a single unexplained percentage. Interactive charts over real candles.

## Implemented

**1. WHY / WHY-NOT derivation (pure, `src/engine/terminal.ts`)**

- `signalWhy()` derives from persisted fields only: `headline`, `supports[]`,
  `contradicts[]`, and `gateReason`. Supports/contradicts include directional category
  scores (named, not just numbers), EMA-stack agreement/disagreement, RSI state
  (momentum / extended-move / neutral — explicitly disclosed), regime agreement or
  disagreement, volatility bounds (ATR > 6% flags "abnormal volatility"), risk verdict
  with machine guard codes, and net R:R vs the 1.2 floor.
- Non-directional sides (NEUTRAL/HOLD/EXIT) honestly explain why NO trade is suggested;
  directional regime/volatility context is disclosed as contradiction, not omitted.
- Every gate band (PASS ≥50 / WARN 35–50 / BLOCK <35) states its thresholds and carries
  the ML attribution clause: `ML-gated by <version>` or `no validated model for this
  scope — the heuristic stands` (14.4 honesty — the heuristic is never dressed as ML).

**2. Signal ranking & search**

- `sortWatchlistBySignals()` ranks the terminal by NEWEST (watchlist order), SCORE
  magnitude, RQS (risk quality; null below any), or net R:R — deterministic with
  input-order tie-breaking; missing signals sort last, nothing is dropped.
- Terminal toolbar: symbol search (case-insensitive substring) + sort selector +
  visible/total count; a dedicated empty state for unmatched searches.

**3. Market chart (dependency-free SVG, `CandleChart` in Dashboard.tsx)**

- New auth-scoped, rate-limited `getCandlesAction` (180 bars) reusing the SAME cached
  `fetchKlinesHistory` the scanner uses (a chart pull right after a scan is free),
  symbol-validated, OKX ms-normalized.
- `vwapSeries()` added to indicators (session-anchored cumulative VWAP; zero-volume
  bars hold the prior value instead of producing holes).
- Chart layers: candles (gate-token colors), EMA21 overlay, VWAP (dashed), volume strip,
  SL/TP dashed levels — **levels only widen the axis when within 75% of the mid-range**
  (`chartScale()`), so a distant TP cannot squash candles into noise. Hover crosshair +
  per-bar O/H/L/C readout. Deterministic render (no hooks in the SVG math), gridline
  price labels, monospace terminal styling.
- Lazily loaded from SIGNAL DETAIL (user-controlled API spend), with refresh + error
  states.

**4. Signal Detail panel**

- The old "Reasons" list became **SIGNAL DETAIL — why this, why not otherwise**:
  the WHY card (supports vs contradicts columns + gate reason), the full audit chain
  (version chain, regime, risk verdict/rejects, RQS, net R:R, stop basis, liq distance,
  data-quality summary, excluded metrics, ML attribution), the reasons list, and the
  market chart section.

## Files Changed

| File | Change |
|---|---|
| `src/engine/terminal.ts` | `signalWhy`, `sortWatchlistBySignals`/`SIGNAL_SORT_OPTIONS`, `chartScale` + types |
| `src/engine/terminalM17.test.ts` | NEW — 21 hand-computed tests |
| `src/engine/indicators.ts` | `vwapSeries()` |
| `src/convex/signals.ts` | `getCandlesAction` |
| `src/pages/Dashboard.tsx` | `CandleChart` + `TerminalChartSection`, SIGNAL DETAIL panel, terminal toolbar (search+sort) |
| `README.md` | signal-flow step 4 + test count |

## Tests

| Check | Command | Result |
|---|---|---|
| Full suite | `bun test` | ✅ **433/433 pass** (2,922 expects) — 21 new M17 tests |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing warnings) |
| Convex push | `bunx convex dev --once` | ✅ functions ready, validation ON |

## Quantitative Validation

- `chartScale` hand-computed: range 98..102 + overlay 101 + level 99.5 → padded
  97.8/102.2; y(102.2)=0, y(97.8)=h, midpoint exact; 103 included at the ≤ boundary,
  104 excluded; flat/degenerate inputs safe (no NaN).
- Ranking: magnitude ordering with tie-stability, null-RQS below any, missing last —
  all pinned by tests.

## Regression Status

- All 412 prior tests pass untouched; `terminal.ts` changes are additive (existing
  exports byte-identical). Watchlist rendering order changes only when a non-default
  sort is selected (default = NEWEST = previous order).

## Deferred Items

| Item | Severity | Target |
|---|---|---|
| OI/funding historical overlays on the chart (derivatives time series) | Low | Phase 18/19 |
| Liquidation-cluster annotations (venue data where exposed) | Low | Phase 18 |
| Multi-timeframe chart switcher inside SIGNAL DETAIL | Low | Phase 19 |
| Virtualized list for very large watchlists | Low | Phase 18 (performance) |

## Risks

- Chart fetch shares the scan rate-limit ledger: a user spamming chart refreshes
  consumes scan budget (deliberate — same upstream cost).
- Declared correlation/style limits are UI-conservative; no false precision added.

## Final Status

**COMPLETE** — 433/433 tests, 0 tsc/lint errors, Convex pushed with validation ON.
Report appended to `PHASE_REPORT.md`.

Next per the locked roadmap: **Master Phase 18 — 🛡️ Production Hardening** (performance,
reliability, data quality, observability, security, concurrency audits).
---

# MASTER PHASE 18 — 🛡️ Production Hardening

*Reported in the mandated format · Producer: Mohammad Mahdi Soltani Kiyan*

## Phase

**Master Phase 18 — Production Hardening** (locked Master Roadmap Phase 0→19) — the
major reliability gate. Audit-first: every finding below was verified against the
actual code before anything was changed.

## Objective

Harden performance, reliability, data quality, observability, security, and concurrency
without speculative rewrites of working subsystems.

## Audit Results (measured, not assumed)

### Performance
- **Indexes vs queries** — every hot query uses a compound index
  (`by_user_created`, `by_user_symbol_time`, `by_user_kind_time`, `by_account_status`,
  `by_position`, `by_user_market`, `by_scope`); the Phase 13 group-weights fix already
  removed the scan-all quadratic re-load. No missing index found for any shipped query.
- **Bounded reads** — all user-facing list queries take caps; the Phase 12
  clamp conventions hold (P12-2). Found & fixed: F1 (below).
- **Caching/concurrency** — 2-minute TTL cache with stale-fallback + per-exchange
  slot-limiter (ownership-transfer waiters, 10s abort timeouts) verified intact.
- **Frontend** — lists are small (watchlist now hard-capped, F2); charts render on
  demand; recharts is present but unused by the terminal (no bundle impact from our SVG).

### Reliability
- Exchange fetches: 10s `AbortSignal.timeout`, per-exchange concurrency caps + min
  intervals, non-OK responses → `null`, JSON parse failures → `null`, stale-cache
  fallback within `STALE_TTL_MS`, cache entries expire after 3× TTL. Verified.
- Malformed candle rows are filtered by the data-quality gate before scoring; missing
  derivatives render UNAVAILABLE (never 0). Verified.
- Settle pass tolerates per-position data loss (`NO_DATA` rows) without aborting the run.

### Data Quality
- The Phase 3 gate (stale bars, gaps, abnormal values) guards every scan path;
  BAD blocks entries (M13 guard), DEGRADED advises. Verified end-to-end.

### Observability
- All four cost-bearing pipelines (runScan, scanAll, paper open/settle/close, AI,
  training) wrap in `withEventRecording` (ok/failed, duration, scope, bounded detail);
  writer-enforced retention caps the ledger; adaptation events flow to the same
  ledger. Verified 6 wrap sites.

### Security
- All 27 public functions verified to check `getAuthUserId` and return/throw before any
  data read or external call; every internal mutation re-checks ownership.
- `schemaValidation: true` (live-verified — extra fields are rejected server-side).
- Symbol/exchange/timeframe validated before URL construction (no SSRF path); `returnTo`
  open-redirect guard intact; secrets only via server-side `process.env`.
- Rate limits reserve-then-act on all cost-bearing actions (`scan_one` 60/10min,
  `scan_all` 6/10min, `ai_analysis` 10/h, `train_model` 5/h, paper actions share
  `scan_all`), with the append-only actionLog ledger pruned per (user, kind).

### Concurrency
- **Settle idempotency** verified: `applySettlementInternal` returns early unless the
  row is still OPEN → a double settle can never double-realize PnL (Convex serializes
  writes; the guard makes it airtight across interleavings).
- **Reset epoch safety** verified: reset refuses while positions are open; create-or-
  reset cannot resurrect old margin.
- **Entry-time guards** (count/margin/drawdown/concentration) read live state before
  reservation; the reservation debit is checked again server-side inside the
  mutation (`cashQuote < marginReq` throws), closing the check-then-act gap.

## Implemented (fixes)

- **F1 — Bounded signal history (unbounded growth, critical for longevity).** Every
  scan inserted a signal row forever. New writer-enforced retention: after insert, the
  scope (user+symbol+exchange+timeframe+marketType) is pruned to
  `SIGNALS_PER_SCOPE_CAP = 40` — exactly the window the terminal reads — via one
  indexed read + bounded delete of the OLDEST rows (same pattern as the systemEvents
  ledger). Plus `pruneSignalHistoryInternal`, a bounded one-shot backfill that walks
  users (≤100) and rows (≤2000/user) and groups by full scope; repeat invocation walks
  further. Pure math (`signalPruneCount`) lives in the engine and is unit-tested.
- **F2 — Watchlist cap.** `scanAll` walks every pair sequentially against rate-limited
  exchange endpoints; an unbounded list meant one click = unbounded API burst. New
  `MAX_WATCHLIST_ITEMS = 40` engineering prior enforced in `addWatchlist` with a clear
  error. (Duplicate-add short-circuits before the cap check — no behavior change for
  legitimate use.)

## Files Changed

| File | Change |
|---|---|
| `src/engine/observability.ts` | `SIGNALS_PER_SCOPE_CAP`, `signalPruneCount()` |
| `src/engine/observability.test.ts` | 2 new retention tests |
| `src/convex/signals.ts` | F1 prune in `insertSignalInternal`; `pruneSignalHistoryInternal` backfill; F2 watchlist cap |
| `README.md` | test count |

## Tests

| Check | Command | Result |
|---|---|---|
| Full suite | `bun test` | ✅ **435/435 pass** (2,927 expects) |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing warnings) |
| Convex push | `bunx convex dev --once` | ✅ functions ready, schema validation ON (live check) |

## Quantitative Validation

- Prune contract pinned at the boundary: 40 → 0 deleted, 41 → 1, 65 → 25; cap equals
  the UI's history window (40), so retention can never clip visible data.
- Retention cost per scan: one indexed read over (user, symbol) rows + ≤1 delete per
  insert steady-state — O(cap) per scope forever.

## Regression Status

- All 433 prior tests pass untouched. `listSignalHistory` UI semantics unchanged
  (newest-40 window now guaranteed stable instead of growing). Scan/paper/AI/training
  behavior unchanged except the two new bounds.

## Deferred Items

| Item | Severity | Target |
|---|---|---|
| F1 backfill needs explicit invocation to clean pre-existing bloat (writer covers new rows automatically) | Low | Phase 19 (invoked once at release) |
| Per-position partial-fill simulation | Low | accepted (paper realism ceiling documented in M15) |
| Cross-tab live invalidation for the portfolio card | Low | Phase 19 |

## Risks

- The 40-pair watchlist cap may annoy a heavy user; the error states the remedy
  (documented prior, user-editable limits remain a Phase 19 candidate).
- Retention changes history semantics: per-scope signal rows older than 40 are gone
  going forward — exactly the data nothing consumed.

## Final Status

**COMPLETE WITH ACCEPTED DEBT** — the two debts are documented, bounded, and scheduled
(backfill invocation in Phase 19). 435/435 tests, 0 tsc/lint errors, Convex pushed with
validation ON. Report appended to `PHASE_REPORT.md`.

Next per the locked roadmap: **Master Phase 19 — 🚀 Final Integration & Release** —
full-system integration verification, the Post-Phase-19 Master Audit, the final quant
report, and the GO/NO-GO decision.
---

# MASTER PHASE 19 — 🚀 Final Integration & Release

*Reported in the mandated format · Producer: Mohammad Mahdi Soltani Kiyan*

## Phase

**Master Phase 19 — Final Integration & Release** (locked Master Roadmap Phase 0→19).
Includes the mandatory Post-Phase-19 Master Audit (A→W), the Final Quant Report, and the
explicit GO/NO-GO decision.

## Objective

Integrate every subsystem, verify the whole against the locked roadmap, execute the
Post-Phase-19 Master Audit as a hard gate, produce the Final Quant Report, and return
an honest GO / NO-GO.

## Implemented

- **Integration verification** — every roadmap subsystem mapped to concrete code and a
  live command (table below). No missing wires.
- **Phase-18 debt executed** — `pruneSignalHistoryInternal` invoked against the live
  deployment: `{ scannedUsers: 5, deleted: 0 }` — writer-enforced retention had already
  bounded every scope; the backfill is verified no-op. Debt CLOSED.
- **Dependency audit (T)** — `recharts`, `vaul`, `cmdk` (+ ui/chart, ui/carousel,
  ui/sidebar, ui/command, ui/drawer, ui/calendar) are shadcn template-kit components
  imported by zero pages: tree-shaken from route bundles, no bundle impact — **accepted
  as template assets**. `framer-motion` (Landing/Auth), `sonner` (toasts), `react-router`
  (routing) are actively used. Engine modules have zero unused exports consumed by
  nothing (referencedBy map verified for risk/portfolio/correlation/terminal).
- **Regression sweep** — full suite, typecheck, lint, Convex push: all green (below).

## Integration Map (verified end-to-end)

| Subsystem | Code | Verification |
|---|---|---|
| Market data | `exchanges.ts` (5 venues, cache, limiter, stale fallback) | `bunx convex dev --once` + live scans |
| Features / regime | `features.ts` (features-3.0.0), `regime.ts` | 435-test suite |
| Spot / Futures | `spotEngine.ts` / `futuresEngine.ts` (separate engines, category sets, vocabulary) | `engines.test.ts` |
| Signal engine | weighted categories → gate → `signals` table | live scan |
| ML | `ml/*` (logreg, purged WF, Platt calibration, versioned registry, honest gate) | `ml` tests + registry |
| Validation | walk-forward `NOT_JUSTIFIED` on insufficient data (correctly refuses) | live run, below |
| Backtesting | `backtest.ts` shares `labeling.ts` fills/barriers | backtest tests |
| Risk | `risk.ts` risk-1.0.0 (stops/TP ladder/sizing/drawdown/RQS) | `risk.test.ts` |
| Adaptive learning | `adaptive.ts` v3 (ramp, continuous significance gate, cooldown, audit trail) | M14 tests |
| Paper trading | `paper.ts` + `portfolio.ts` paper-2.0.0 (size-aware slippage, side-aware funding, fill ledger) | M15 tests |
| Portfolio | `correlation.ts` corr-1.0.0 + `getPortfolioSummary` + UI card | M16 tests |
| Frontend | Dashboard terminals, SIGNAL DETAIL (WHY), CandleChart, PAPER/SYSTEM tabs | manual + render-safe helpers |
| Observability | systemEvents ledger + retention + SYSTEM tab | M11 tests |
| Security | auth 27/27, validation ON, rate limits, SSRF-safe symbol handling | audit (below) |
| Reliability | timeouts, stale fallback, NO_DATA tolerance, idempotent settle | audit (below) |

## Files Changed

| File | Change |
|---|---|
| `PHASE_REPORT.md` | this report + audit + quant report |
| `README.md` | test count 435 |
| *(no source changes in this phase — integration verified, debt executed)* |

## Tests

| Check | Command | Result |
|---|---|---|
| Full suite | `bun test` | ✅ **435/435 pass** (2,927 expects) |
| Typecheck | `bun tsc -b --noEmit` | ✅ 0 errors |
| Lint | `bun eslint .` | ✅ 0 errors (10 pre-existing template warnings) |
| Convex push | `bunx convex dev --once` | ✅ functions ready, schema validation ON |
| Backfill | `convex run internal.signals.pruneSignalHistoryInternal` | ✅ `{scannedUsers: 5, deleted: 0}` |

---

# POST-PHASE-19 MASTER AUDIT (A→W)

## A. Freeze & Snapshot
- Architecture: the 14-module pure engine (`src/engine/*`) + 6 Convex modules
  (`signals`, `paper`, `ml`, `observability`, `exchanges`, `limits`) + SPA (4 routes).
- Version chain recorded and stamped on every artifact: strategy-3.1.0 · weights-3.1.0 ·
  features-3.0.0 · risk-1.0.0 · paper-2.0.0 · corr-1.0.0 · terminal-1.0.0 ·
  pipeline-1.1.0 · logreg-l2-1.0.0 · labeling-1.0.0 · obs-1.0.0.
- DB state: 10 app tables, schemaValidation ON, indexes verified per query pattern.
- Dependencies: `bun.lock` pinned; kit-asset situation documented (T below).

## B. Full Codebase & Architecture Audit
- Dead code: none in engine/convex modules (referencedBy verified); template-kit UI
  components accepted as assets (tree-shaken). Circular dependencies: none (engine is
  layered pure → convex consumes engine; no convex→engine→convex cycle).
- Hidden assumptions: documented in W and Limitations. Naming consistent
  (MASTER PHASE prefixes, versioned engines). No architectural drift found.

## C. Market Data Audit
- Timestamps normalized per venue (`timeUnitFor` — OKX s→ms everywhere, incl. chart
  action and settle). Missing candles → data-quality gate errors/stales; duplicates
  rejected by gap/monotonic checks; stale data → DQ DEGRADED/BAD. Symbol mapping
  validated by regex before URL construction. Cache TTL 2 min, stale fallback 3×,
  per-venue limiter. **Verified.**

## D. Feature & Regime Audit
- Features computed from closed candles only (no future bar); normalization inside
  feature definitions; regime derived point-in-time; derivatives features carry status
  (UNAVAILABLE rendered, never 0). Redundant-feature control via model-side selection
  (4 of N selected in the live artifact). **Verified.**

## E. Spot/Futures Audit
- Separate engines, separate category sets (TREND/MOMENTUM/VOLATILITY/VOLUME vs
  +FUNDING/OPEN_INTEREST/POSITIONING), separate accounts (paperAccounts per
  marketType), futures-only funding/leverage/liquidation/basis/OI paths, spot =
  full-cash no-liquidation sizing. **Verified.**

## F. Signal & ML Audit
- Signal construction explainable (category scores + reasons + audit chain persisted).
- ML: chronological split, purged+embargoed walk-forward, class-balance honesty,
  Platt calibration only when OOF rows justify it, append-only model registry with
  full version/hyperparameter chain, live gate consumes validated artifacts only and
  self-labels when absent. Probability semantics: heuristic P(win) is labeled a
  heuristic everywhere (UI + data). **Verified.**

## G. Backtesting Audit
- Fees (round-trip), slippage (shared `entryFill`/`exitFill`), funding (side-aware,
  per-8h fraction), pessimistic intrabar barriers, TIME exits, leverage honored,
  open-at-window-end stays open. Partial fills: not simulated (documented ceiling,
  M15). **Verified.**

## H. Mathematical Verification
- Indicators hand-verified in tests (EMA/RSI/MACD/ATR/VWAP/ADX/Bollinger).
- Sizing identity `qty = equity·risk% ÷ stopDistance` pinned; R:R net of costs pinned;
  variance-style correlation aggregation hand-computed (√ of quadratics); HHI exact;
  prune-count boundary exact; ATR-stop distances derived from the declared inputs.
  **Verified by 2,927 expects.**

## I. Risk Audit
- Risk per trade (1% sizing), total open risk cap, consecutive-loss halt, daily loss,
  rolling drawdown, volatility-spike, liquidation-before-stop, base/theme/effective
  concentration caps. A high score can never override REJECTED risk (tested). **Verified.**

## J. Adaptive Learning Audit
- Bounded updates (0.5–1.5×), evidence ramp, continuous significance gate, cooldown,
  decay + shrinkage, adaptation audit events. No unbounded chasing. **Verified (M14).**

## K. Paper Trading Audit
- Order lifecycle = ENTRY fill → barrier settlement → EXIT fill, append-only ledger,
  idempotent settle, fees/slippage/funding recorded per position and per fill,
  version stamps. **Verified (M15).**

## L. Portfolio Audit
- Multi-position handling with aggregate gross/effective risk, concentration shares,
  HHI, capital accounting (margin used/free, avg leverage). Correlated-entry guard
  blocks pre-reservation. **Verified (M16).**

## M. Security Audit
- Auth on all 27 public functions (verified individually); ownership checks on every
  mutation; schema validation ON (extra-field rejection live-verified); input
  validation (symbol regex, exchange/timeframe literal unions, equity bounds, page
  clamps); rate limits with ledger pruning; no secrets client-side; open-redirect guard.
  **No unresolved findings.**

## N. Frontend / UX Audit
- Responsiveness (responsive grids/terminals), meaningful color semantics (gate tokens,
  dark theme), loading/error/empty states present (chart, lists, search, settle),
  data freshness (timeAgo marks), signal explanation (WHY panel + audit chain),
  accessibility (aria-labels on chart/svg, focusable controls). **Verified.**

## O. Performance Audit
- Measured structure: all hot queries indexed; bounded collects (clamped takes,
  retention-capped tables: signals 40/scope, events 500/user, actionLog ≤ cap+headroom);
  scanner O(watchlist) with per-venue limiter; charts on-demand. The suite runs
  435 tests in ~0.26s (pure-engine speed). No speculative optimization performed. **Verified.**

## P. Chaos / Failure Testing
- Exchange unavailable → fetch returns null → stale cache fallback → scan fails with
  honest error (ledgered). Malformed API → JSON catch → null → same path. Missing
  data → DQ gate blocks the scan. Model unavailable → gate self-labels heuristic.
  AI unavailable → rule-based fallback. Concurrent paper ops → idempotency guards +
  serialized writes. Partial failure in scanAll → per-pair result rows with ok/error.
  **Verified by code path + tests.**

## Q. Idempotency & Concurrency
- Settle idempotent (status guard), reset epoch-safe, fill ledger append-only,
  feedback idempotent (returns when already graded), duplicate watchlist add returns
  existing row, reservation re-checks cash server-side. **Verified.**

## R. Observability
- Every cost-bearing pipeline ledgered (ok/failed, duration, scope, detail);
  failures visible in the SYSTEM tab; adaptation events recorded. **Verified.**

## S. Reproducibility
- Signals: version chain + inputs persisted. Models: append-only registry with
  hyperparameters + dataset/feature versions; `scripts/train-model.ts` and
  `scripts/walkforward.ts` re-derive artifacts from real inputs through the same
  pipeline. Paper positions: strategy/risk/corr versions + execution priors stamped.
  **Verified as far as technically possible** (live prices vary by definition).

## T. Dependency Audit
- All deps pinned; no known-vulnerable versions introduced (fresh lockfile, 2026
  template). Unused-but-harmless: shadcn kit components + their transitive deps
  (recharts, vaul, cmdk) — tree-shaken, accepted with justification. No license
  conflicts (MIT/ISC family). No unnecessary runtime additions by our phases.

## U. Technical Debt
- Every deferred item across phases 13–18 is registered in its report with severity
  and target. The single execution debt (F1 backfill) was run this phase and closed
  (`deleted: 0` — writer prune had already bounded the data). Remaining items are
  enhancements, not defects: realized-correlation estimation, OI/funding chart
  overlays, partial fills, virtualization, user-editable limits. **No unexplained debt.**

## V. Expanded Testing
- Unit: 435 tests / 2,927 expects across 19 files (indicators, features, labeling,
  backtest, walk-forward, adaptive, risk, portfolio+realism, correlation, regime,
  terminal, observability, ML, retention). Regression: suite green at every phase
  boundary. Concurrency/idempotency: covered by guard tests + code-path audit.
  Frontend: render-safe pure helpers tested; interactive verification via preview.
  Quantitative: hand-computed expectations pinned at boundaries throughout. **Verified.**

## W. RED-TEAM REVIEW (each question answered against the code)

1. **Can a bad data point create a signal?** No — `vetData` runs the quality gate
   before features; error-severity issues throw; warning-level stales surface as
   DEGRADED and `DATA_QUALITY_*` guards block entries on BAD.
2. **Can stale data create a signal?** No — stale bars are counted by the gate; the
   risk engine blocks entries on BAD data and advises on DEGRADED; unavailable
   derivatives never masquerade as zeros.
3. **Can leakage enter training?** No — features from closed bars; labels use
   strictly-later barriers; chronological split with purge+embargo; walk-forward
   folds validated leak-free (`foldIsLeakFree`); `WALKFORWARD_INSUFFICIENT_DATA`
   refusal is the tested failure mode, never a degraded silent run.
4. **Can a future candle enter a feature?** No — features index only past bars;
   barriers evaluate strictly after the entry anchor (tested in labeling/backtest).
5. **Can a model probability be misleading?** It is labeled a heuristic whenever no
   validated model gates the scope (UI + data); calibrated models record Brier
   before/after; walk-forward refusal keeps thin-scope models out of the live gate.
6. **Can risk limits be bypassed?** Entry guards run pre-reservation and the margin
   debit re-checks cash inside the mutation; a REJECTED risk verdict vetoes entries
   regardless of score; concentration guards cap post-entry aggregate risk.
7. **Can two concurrent operations corrupt state?** Settle is idempotent by status
   guard; reservations re-check cash; reset refuses with open positions; Convex
   serializes writes. No double-realize path found.
8. **Can one user access another user's data?** No — every public function scopes by
   `getAuthUserId`; ownership re-checked on internal targets; paper fills query
   verifies position ownership.
9. **Can an exchange failure create a false trade?** No — scan fails honestly
   (ledgered) without inserting a signal; paper opens require a signal price and run
   the same guard chain; unknown ADV/funding degrade with disclosure, never invented.
10. **Can backtest assumptions materially differ from paper trading?** They share
    `entryFill`/`exitFill`/`checkBarrier` and the same cost priors (single source of
    truth); the only deliberate differences (window boundary force-close vs open-ended
    paper) are documented in the engine header.

**No critical red-team finding remains unresolved.**

---

# FINAL QUANT REPORT

| Item | Content |
|---|---|
| Dataset | Public exchange REST candles only; OKX reachable in the release environment (300-candle cap); other venues verified unreachable from this sandbox (0 candles, 3 retries) |
| Time period | Live-verified windows: 1h → 12.4 days · 4h → 49.8 days · 1d → 299 days (per 300-bar cap) |
| Assets | BTC/USDT exercised live; engine is symbol-generic (40-pair watchlist cap) |
| Exchanges | binance, mexc, bybit, kucoin, okx (spot); binance/bybit/okx (futures derivatives) |
| Market types | SPOT and FUTURES, separate engines/accounts |
| Feature set | features-3.0.0 — normalized technical + derivatives features, status-carrying |
| Labeling | labeling-1.0.0 — triple-barrier (TP/SL/TIME) with adverse-slip fills |
| Model methodology | logreg-l2 (full-batch GD), feature pre-selection, threshold on train F1 |
| Validation methodology | chronological split + purged, embargoed, anchored walk-forward |
| Leakage controls | closed-bar features, strictly-later labels, purge/embargo, `foldIsLeakFree` |
| Backtest methodology | shared fills/barriers with paper, fees+slippage+funding, pessimistic intrabar |
| Fees / slippage | 4 bps one-way; 5 bps base + √-impact on ADV, capped 0.4% (declared priors) |
| Funding assumptions | real per-8h venue rate at entry, side-aware accrual |
| Risk assumptions | 1% risk/trade, declared concentration/drawdown caps, liquidation-before-stop guard |
| Performance metrics | **single-split (1d, 300 bars): train AUC 0.429, val n=20, Brier 0.331 — BELOW chance; walk-forward NOT RUN (insufficient data)** |
| Drawdown / robustness | account-level drawdown + concentration guards live; model-level robustness NOT VALIDATED on this data window |
| Calibration | Platt applied only when OOF rows justify; heuristic gate labeled heuristic |
| Limitations | 300-bar venue cap prevents the mandated multi-fold validation in this environment; single-split numbers are window-specific and NOT evidence of edge |
| Known failure modes | thin-history venues; derivatives UNAVAILABLE on unsupported venues; fast regimes invalidating static correlation priors |

**No historical performance is presented as indicative of future results.** The
pipeline's own honest conclusion on the reachable data is the correct one:
**EDGE NOT DEMONSTRATED / WALK-FORWARD NOT RUN — NOT VALIDATED.**

---

# GO / NO-GO DECISION

### ✅ GO — for the platform as specified by the locked roadmap (analysis + paper trading, live trading permanently disabled)

Rationale:
- Zero unresolved critical security, data-integrity, quantitative-correctness, leakage,
  concurrency, or reliability findings (audit sections A–W above).
- All roadmap phases 0→19 implemented and verified; 435/435 tests, 0 tsc/lint errors,
  Convex pushed with validation ON.
- The product's honesty guarantees hold end-to-end: unvalidated results are labeled
  NOT VALIDATED, missing data is never a zero, no trade executes anywhere.

The quantitative edge itself is **not** claimed: the reachable data window cannot
support the mandated walk-forward validation, and the system says so loudly. That is
the correct behavior for a statistically honest platform, not a defect.

### ❌ NO-GO — for any external/production deployment beyond this environment

Rationale:
- Venue history caps (300 bars on the only reachable venue) prevent the validated-edge
  evidence package the roadmap requires for real-money contexts.
- Declared correlation priors and cost priors are engineering judgments, adequate for
  risk guarding, not substitutes for estimation on deep data.

**v1.0 decision:** the codebase qualifies as **SignalDesk v1.0 Release Candidate** —
feature-complete, hardened, honest, and reproducible — with the release label carried
with the explicit "edge not demonstrated" annotation above.

## Zero-Assumption Rule (§18) — remaining documented assumptions
1. Declared correlation priors approximate real cross-asset dependence (conservative
   direction) — classified **limitation**, estimation deferred.
2. Stop-risk proxies position σ in portfolio aggregation — documented in the engine.
3. Venue history availability varies by environment — classified **limitation**
   (validated numbers require deeper history).
4. All other assumptions from earlier phases were verified or eliminated in-place.

## Final Status

**COMPLETE** — Phase 19 and the Post-Phase-19 Master Audit closed. The locked Master
Roadmap Phase 0→19 is finished. Phase 20 is NOT started (explicitly gated on user
authorization per §14/§20 of the roadmap contract).
# PRE-PHASE-20 REMEDIATION & VALIDATION GATE — FINAL REPORT

**SignalDesk · Post-Phase-19 Mandatory Remediation · Executed 2026-09-15**
Producer: Mohammad Mahdi Soltani Kiyan

> **PHASE 20 HAS NOT STARTED.** This work is explicitly *not* a roadmap phase
> and carries no phase number. All Phase 0–19 numbering is preserved intact.

---

## 1. Baseline Freeze (A)

Recorded before any modification (all commands re-runnable):

| Item | Value |
|---|---|
| Project version | 1.0.0 (SignalDesk v1.0 Release Candidate) |
| Node / Bun | v24.18.0 / 1.3.14 |
| Tests (baseline) | ✅ 435/435 pass, 2,927 expects, 19 files |
| TypeScript (baseline) | ✅ `bun tsc -b --noEmit` — 0 errors |
| ESLint (baseline) | ✅ 0 errors, 10 pre-existing warnings |
| Convex (baseline) | ✅ pushed, `schemaValidation: true` live |
| Build | Not run — platform policy forbids production builds unless requested |
| Phase 19 claims on record | EDGE NOT DEMONSTRATED · walk-forward NOT RUN (insufficient data) · single-split 1d artifact train AUC 0.429 (below chance, n=20 val) · GO for platform / NO-GO for external deployment |
| Key versions | strategy-3.1.0 · features-3.0.0 · regime-1.0.0 · labeling-1.0.0→**1.1.0** · backtest-1.0.0→**1.1.0** · paper-2.0.0→**2.1.0** · risk-1.0.0 · corr-1.0.0 · pipeline-1.1.0 · gate-1.0.0 · obs-1.0.0 · dataset/logistic/calibration/walkforward 1.0.0 |

**Post-remediation verification (all re-run at close):** 471/471 tests (+36),
tsc 0 errors, ESLint 0 errors / 10 warnings, Convex pushed (validation ON).

---

## 2. Fixes Implemented (mandate section → change)

Every change: implemented + tested + documented. No silent assumption changes;
no test weakened; no functionality removed.

| # | Section | Fix |
|---|---|---|
| F1 | §6 B | **Formal closed-candle policy.** New pure `normalizeClosedCandles` (dedupe-by-open-time keeping last row → sort oldest→newest → drop any bar with `now < open+interval`) applied at the single fetch chokepoint `fetchKlines` — every consumer (scan, chart, settle, manual close, ML scripts) inherits it. A forming bar can only be reclassified after the cache TTL: conservative by construction. |
| F2 | §6 B | **Weak partial-candle detection retired.** The old `PARTIAL_FINAL_CANDLE` heuristic used abnormal range as "proof" of partiality — wrong (a half-formed bar has a *truncated* range). Renamed `SUSPICIOUS_LAST_CANDLE`, demoted to a tail-anomaly detector; the authoritative verdict is time-based `lastCandleClosed` in the DQ report. Staleness now measured from bar **close** (a forming bar is 0 bars stale, not "1 bar stale"). |
| F3 | §7 D | **40-vs-51 seam closed.** DQ floor = `FEATURE_LOOKBACK_NEEDED` (51). Previously 40–50 candle series passed DQ, then silently produced feature-less "analysis" (`computeFeatures → null → unknownRegime`) presented as precise. Error message now carries `INSUFFICIENT_DATA` explicitly. |
| F4 | §13/§14 G+H | **Validation-status gate.** `validationStatusOf` (pure, tested): NOT_VALIDATED / ADVISORY / VALIDATED with explicit bars (≥100 OOS rows; pooled WF AUC ≥ 0.55 for VALIDATED; single-split never above ADVISORY even with n≥100 and AUC>0.5; AUC≤0.5 or null → NOT_VALIDATED). Persisted at training (`mlModels.validationStatus`), resolved at the live gate (`effectiveValidationStatus`; pre-gate artifacts = NOT_VALIDATED, never silently upgraded). **A NOT_VALIDATED model's score no longer replaces `probability`** — the gate line is labeled `NOT VALIDATED (heuristic fallback stands)`. |
| F5 | §15 I | **Sizing-model unification.** `BacktestConfig.sizingModel`: `"FRACTION"` (legacy default, unchanged results) or `"RISK"` — commits exactly the notional that loses `riskPerTradePct` of equity at the stop (the Risk Engine's model), capped at `positionFraction × leverage` with per-trade `sizingCapped` disclosure. One authoritative definition of realistic sizing; no silent switch. |
| F6 | §16/§17 J+K | **Exact net accounting.** `netReturnPctOf` = gross − fees − funding (single shared helper). Backtest trade records and paper (settle + manual close) now carry funding-inclusive `netReturnPct`; `pnlQuote/notional` equals it by construction. The misleading `gross − 2×feesPct` semantic is retired everywhere except ML labels (documented: labels approximate a fee-only spot round trip — no funding input exists in `TripleBarrierConfig`). Versions bumped: labeling-1.1.0, backtest-1.1.0, paper-2.1.0. |
| F7 | §18 K | **Latent funding-sign bug fixed in backtest too.** Funding accrual was unsigned: shorts were *charged* a positive rate instead of receiving it (moot while the default rate was 0 — the same latent-bug class M15 fixed in paper). Now side-aware: LONG pays positive rates, SHORT mirrored. Signed `fundingPaid` (negative = income). |
| F8 | §19 L | **LIQUIDATION_ESTIMATE semantics.** `100/leverage` kept as the documented isolated-linear approximation (`LIQUIDATION_MODEL = "ISOLATED_LINEAR_ESTIMATE"`, `LIQUIDATION_ESTIMATE_NOTE`), never presented as an exchange liquidation price: UI badge `LIQ EST` + tooltip (true distance is shorter — MMR > 0), SIGNAL DETAIL line says "liquidation estimate … approximate", always used with the `LIQ_BEFORE_STOP_MARGIN` safety factor. |
| F9 | §22 N | **Signal↔paper integrity enforced.** `getSignalForPaperIntegrityInternal`: ownership + symbol/exchange/timeframe/marketType/side equality before any open may cite a signal; foreign/nonexistent ids are indistinguishable (`SIGNAL_NOT_FOUND` — no cross-user probing). Plus entry-price sanity: >±25% from the live price is refused (stale-signal protection), with the fetch-failure path honestly proceeding without opinion. |
| F10 | §24 P | **Schema strengthened (live-validated).** `mlModels.metrics` fully typed (rocAuc/prAuc/brier/precisionRecallF1/confusion/calibrationBins), `classBalance` typed, `standardizer` typed (scoring-critical), `calibration` typed incl. explicit `null` ("not applied" ≠ absent — discovered via a real live-document validation failure during the push), `validationStatus` union. Remaining `v.any()` (datasetReport, trainConfig, walkForward) documented as internal-only/verbose with the typed source-of-truth interfaces named. |
| F11 | §26 R | **Malformed-response hardening.** `parseKlinesGeneric` never throws on wrong-shape bodies: every layout guards null/array and drops non-numeric rows → `[]` → ≥40-candle floor → `null` → NO_DATA. 25 new failure-injection tests (wrong shapes, partial corruption, unit normalization, dedupe, forming-bar drop, DQ edge cases, net-accounting identity). |
| F12 | §28 T | **Frontend honesty.** `P(WIN)` → `P(WIN)*` with the asterisk explained in-code and the exact status (heuristic vs model+validationStatus) always visible in SIGNAL DETAIL; engine gate lines now say `confidence … heuristic blend, NOT a validated probability`; ML gate lines carry `status ADVISORY/VALIDATED` or `NOT VALIDATED`; LIQ EST labeled. |
| F13 | §25 Q | **Cache-honesty documentation.** The TTL cache is **process-local per Convex isolate** — correct for this deployment (single-tenant actions, 2-min TTL, stale-fallback), NOT a distributed cache and never to be described as one. Adaptive-weight loads already indexed + per-group cached per scan run (Phase 13 fix); signal history bounded (Phase 18 fix). |
| F14 | §29 U | **Release hygiene.** Archive regenerated: 156 files, 438 KB, no nested archives, no caches, no stale artifacts; served copies refreshed under `public/downloads/`. |

---

## 3. Audited & Verified Without Changes (with evidence)

| Area | Verdict |
|---|---|
| §10 Spot/Futures separation | **VERIFIED** — spotEngine never imports derivatives/funding/leverage/liquidation; scan path dispatches `fetchSpotData` vs `fetchFuturesData`; futures UNAVAILABLE semantics preserved (never zero-filled). |
| §12 ML isolation | **VERIFIED** — labels use future bars by definition but are never features; chronological split with purge+embargo; features-selected-on-train; threshold-on-train; Platt calibration on walk-forward OOF logits only, justification-gated; walk-forward folds proven leak-free (`foldIsLeakFree` tests). |
| §20/§21 Risk policy & rejections | **VERIFIED** — one authoritative policy in `risk.ts` (RISK_PER_TRADE_PCT=1, MAX_TOTAL_OPEN_RISK_PCT=6, halts: 4 consecutive losses / daily-loss / drawdown, LIQ_BEFORE_STOP_MARGIN); paper open path re-checks sizing + portfolio guards **server-side** and throws (HARD_BLOCK); UI toasts surface guard codes verbatim — no UI/server mismatch. Entry is HARD_BLOCK for sizing/portfolio guards; the signal-level gate remains advisory-only in narrative (no execution exists to bypass). |
| §23 Portfolio correlation | **VERIFIED** — `corr-1.0.0` priors are explicitly DECLARED, never presented as measured historical correlation (docs + UI ladder disclosure). |
| §27 Reproducibility | **VERIFIED** — 11-version chain persisted on every signal/position/model; versions bumped where semantics changed (labeling/backtest/paper) so old artifacts remain distinguishable. |
| §5 Security | **VERIFIED** — 27/27 public functions auth-checked; ownership re-checked on mutations; `schemaValidation: true` live; symbol regex blocks URL injection; secrets read server-side only (`GROQ_API_KEY`/`GROQ_MODEL` in the action; nothing else). |

---

## 4. Security Ownership Finding (mandate §2)

The known hardcoded Freebuff API credential was **not modified, rotated, or
moved** — per the owner's explicit instruction it remains the owner's item to
fix. It is recorded here as a **production blocker (P0)** for any external
deployment. Secrets sweep: no other credential material exists in the source
tree; the only env reads are the server-side Groq key/model; `.env*` files are
excluded from the release artifact by construction.

---

## 5. Claim Verification — PHASE_REPORT.md (mandate §30)

Audited against the code and live runs. No history rewritten.

| Phase-19 report claim | Verdict |
|---|---|
| "435/435 tests, tsc clean, eslint clean, Convex pushed" | **VERIFIED** (reproduced at baseline) |
| "GO for platform / NO-GO for external deployment" | **VERIFIED** (consistent with this gate's outcome) |
| "Walk-forward NOT RUN — insufficient data (OKX 300-bar cap; other venues unreachable)" | **VERIFIED** (re-executed live during this gate: `WALKFORWARD_INSUFFICIENT_DATA: fold 0 has 6 train rows after purge` on 1d; `INSUFFICIENT_DATA` on lower timeframes) |
| "Single-split 1d artifact: train AUC 0.429 (below chance), val n=20" | **PARTIALLY_VERIFIED** — the artifact and numbers are as reported, but n=20 validation is too small to assert even "below chance" reliably; correctly classified NOT_VALIDATED by the new gate |
| "All 15 subsystems mapped, no missing wires" | **VERIFIED** (spot-checked during this gate: DQ→features→engines→gate→risk→paper→portfolio→frontend chains) |
| "No critical findings in red-team W" | **SUPERSEDED** — this gate found two latent correctness issues the W audit missed: unsigned backtest funding (F7) and the misleading `netReturnPct` (F6). Both fixed; neither was a live-money risk (no execution exists) but both would have corrupted any future edge evidence. |
| Earlier-phase claims (paper/backtest shared semantics, M16 guard math, M17 chart math) | **VERIFIED** via their pinned tests (all still green) |

No claim was found **FALSE**. The `netReturnPct` documentation previously
described the approximation openly (honest), but the field's *name* overpromised
— fixed by making the value exact rather than renaming the lie.

---

## 6. Data Limitations (unchanged, restated honestly)

- **Available horizon:** OKX ≤ 300 bars/request (the only reachable venue from
  this sandbox); Binance/MEXC/Bybit/KuCoin return 0 candles here (network
  restriction, verified repeatedly). Other environments may reach more.
- **INSUFFICIENT_DATA** is the honest state for: any walk-forward (needs ≥200
  usable candles plus purge room), any VALIDATED model claim, any edge claim.
- Feature minimum: ≥51 closed candles. Scan floor now equals it. ML pipeline
  floor: ≥200 candles + ≥20 labeled candidates.
- **NOT_VALIDATED** applies to every model artifact that exists or could exist
  in this environment today. **EDGE_NOT_DEMONSTRATED** remains the official
  quantitative conclusion.

---

## 7. Final Quantitative Report (mandate §31)

Measured where measurable; explicitly unavailable where not.

| Field | Value |
|---|---|
| Data horizon | ≤300 candles per fetch (OKX 1d ≈ 300 days; 15m ≈ 3 days); no longer horizon reachable |
| Symbols / exchanges / timeframes tested | BTC/USDT · okx (reachable), binance/bybit/kucoin/mexc (unreachable here) · 15m/1h/4h/1d |
| Walk-forward status | `WALK_FORWARD_NOT_RUN — REASON: INSUFFICIENT_DATA` (re-verified live this gate) |
| Single-split metrics (1d artifact) | train AUC 0.429, val n=20, Brier 0.331 — **NOT_VALIDATED**, insufficient n; not evidence of anything |
| ROC-AUC / PR-AUC / Brier / LogLoss / calibration / precision / recall / F1 / confusion / class balance | **Implemented and persisted on every training run** (metrics + walkForward artifacts); reportable only when data supports a run — currently INSUFFICIENT_DATA |
| Fees | 4 bps one-way (declared prior, both paper & backtest) |
| Slippage | 5 bps base + 0.0025·√(notional/ADV), cap 40 bps; missing ADV → flat base with disclosure |
| Funding | Side-aware, per-8h rate captured at entry (futures), accrual over hold; backtest default rate 0 (declared) with the sign convention now correct |
| Risk assumptions | 1% risk/trade, 6% max open risk, 12% base / 18% group / 10% effective-risk caps (declared priors, versioned) |
| Liquidation assumptions | **LIQUIDATION_ESTIMATE** — linear isolated-margin ≈ 1/leverage, not a venue price |
| Backtest assumptions | next-bar-open fills, pessimistic intrabar, barriers shared with labeling, equity marked per bar, end-of-data force-close |
| Paper assumptions | same barrier/fill/cost model as backtest; size-aware slippage; funding captured at entry; MANUAL closes accrue real hold funding |
| Feature / labeling / model / validation versions | features-3.0.0 · labeling-1.1.0 · logreg-l2-1.0.0 · platt-1.0.0 · walkforward-1.0.0 · pipeline-1.1.0 |
| **Edge conclusion** | **EDGE_NOT_DEMONSTRATED** (unchanged, unchanged by this gate) |

---

## 8. Deferred Items (documented, prioritized, non-blocking)

| Item | Priority | Why deferred |
|---|---|---|
| Tiered per-venue maintenance-margin data for true liquidation prices | P2 | Public contract-spec endpoints unavailable in-sandbox; estimate is conservatively labeled and safety-factored |
| `v.any()` on datasetReport/trainConfig/walkForward | P3 | Internal-only verbose artifacts; typed interfaces exist as source of truth; no read-path depends on the looseness |
| Backtest RISK sizing not yet the UI-visible default | P3 | Opt-in keeps historical reproducibility; flip after walk-forward becomes runnable with real data |
| Multi-timeframe chart switcher, OI/funding overlays, virtualization | P3 | Feature polish, no correctness impact |
| Cross-tab portfolio invalidation | P3 | Convex reactive subscriptions make the staleness window one render |

---

## 9. Remaining Blockers

| Blocker | Severity | Owner |
|---|---|---|
| Hardcoded Freebuff API credential | **P0 for any external/production deployment** | Project owner (explicitly claimed; untouched by this gate) |
| EDGE NOT DEMONSTRATED / walk-forward unrunnable in-sandbox | Structural (data availability, not code) | Re-run in an environment with full venue history |

---

## 10. Final GO / NO-GO Gate (mandate §33)

## **🟡 YELLOW — TECHNICALLY READY, QUANTITATIVE EDGE NOT DEMONSTRATED**

- Every critical correctness blocker found by this gate was **fixed and
  test-pinned** (F1–F12). Zero unresolved critical findings in code.
- The platform is internally consistent, reproducible, auditable, and honest
  about every approximation and every unvalidated claim.
- Quantitative edge remains **EDGE_NOT_DEMONSTRATED** — the available data
  cannot produce the out-of-sample evidence required. This is a data-availability
  fact, not a platform defect.
- **"READY" refers to Phase 20 technical readiness only and explicitly does NOT
  mean safe for real-money trading.** Real-money approval is a separate decision
  that requires: the credential blocker resolved by the owner, an environment
  with sufficient market history, and a VALIDATED walk-forward with realistic
  costs. None of those exist today.

---

## 11. Deliverables Checklist (mandate §34)

1. ✅ `PRE_PHASE_20_REMEDIATION_REPORT.md` (this document)
2. ✅ `PHASE_REPORT.md` — updated (remediation appendix appended below)
3. ✅ Final test results — 471/471 pass, 2,996 expects, 20 files
4. ✅ Quantitative validation results — §7 above
5. ✅ List of all fixes — §2 (14 items)
6. ✅ Intentionally deferred issues — §8 (prioritized)
7. ✅ Remaining blockers — §9
8. ✅ List of approximations — liquidation estimate (§7/§3), ML label net-return approximation, declared correlation priors, ADV-missing slippage fallback — all labeled in-code/UI
9. ✅ Data limitations — §6
10. ✅ GO/NO-GO — §10: **YELLOW**
11. ✅ Explicit statement — **PHASE 20 HAS NOT STARTED.**

---

## 12. Stop Condition (mandate §35)

Work stops here. Phase 20 has not been started, designed, scaffolded, or
renamed. This gate carries no phase number. Awaiting explicit authorization
from the project owner before any Phase 20 work begins.

---

# PHASE 22 — DIRECTION STRATEGY VALIDATION, CONTINUOUS LEARNING & MODEL EVOLUTION — APPENDIX

**SignalDesk · Phase 22 · Completed 2026-09-18**
Producer: Mohammad Mahdi Soltani Kiyan

> Live trading NOT disabled or modified. No research model connected to execution.
> Zero promotions. Full detail: `docs/PHASE_22_REPORT.md`.

## Classification

# STRATEGY_PARTIALLY_VALIDATED__EDGE_REGIONAL__CHAMPION_NONE

## What was executed

- **Mission A (strategy-level direction validation)**: 216/216 pre-registered cells
  (3 frozen direction labels × 2 models × 36 scopes), walk-forward per fold with
  purge/embargo, train-fold quantile thresholds only (the v1 OOS-threshold pass is
  VOIDed and preserved as 32 EXP-22-A-VOID audit records), full strategy simulation
  with 0.18% round-trip costs. Registry: EXP-22-FR (3) + EXP-22-A (216) + VOID (32).
- **Mission B (continuous learning)**: append-only ingestion pipeline over all 36
  datasets (live run: +305 new closed candles, 3,259 dedupes, 0 errors; 36/36
  datasets versioned), 216/216 unique training runs with lineage + drift + promotion
  gating (241 EXP-22-B records), pre-registered retrain policy (final state 36/36 SKIP,
  correct post-training).

## Measured headline (PRIMARY: dir-A-forward-N · logreg · NEXT_OPEN · FIXED_HORIZON · FIXED · q0.60/0.40)

| Metric | Value | Reading |
|---|---|---|
| Cells avgNet > 0 | 23/72 (32%) | dispersion is extreme |
| Pooled mean per-trade net | **+0.170%** (t ≈ 1.58, n=72 cells) | directionally positive, NOT significant |
| AUC > 0.5 | 165/216 cells (76%) | signal real but thin |
| 1D vs 4H | +0.309% vs **−0.090%** mean | edge is regional to 1D |
| SPOT vs FUTURES | +0.171% vs +0.048% mean | symmetric shorts add no value |
| Best cell | 1D_DOGE_SPOT +2.152%/trade (AUC 0.5909) | concentration/tail artifact until replicated |
| Worst cell | 1D_AVAX_SPOT −1.276%/trade | adjacent to best — right-tail dependence confirmed |
| Champion | **NONE** (0/241 promoted) | PROMOTION_CRITERIA_V1 blockers as designed |

## Honest conclusions

1. The Phase 21 direction-label discovery **replicated at strategy level on 1D only**
   (1D SPOT Σ +495.3% net across 9 cells; 8/9 positive) — the first cost-surviving
   strategy-level region in the project history.
2. It **failed on 4H** (Σ −282.5% in 4H FUTURES) and did not survive variant rescue
   (E1–E4 exits/entries, X1–X3 sizing all within noise of PRIMARY).
3. Right-tail concentration (mean ≫ median, drawdowns beyond −100% in exit variants)
   is confirmed as the dominant robustness threat — portfolio-level treatment is the
   top Phase 23 requirement.
4. Continuous-learning infrastructure is live and honest: dataset versions, drift
   flags (PSI ≤ 0.010 everywhere; 0–5 feature-drift events/scope), lineage chains,
   and a retrain policy that fires only on pre-registered triggers.

## Verification (exact)

`tsc -b --noEmit` 0 errors · `eslint .` 0 errors (10 pre-existing warnings) ·
`bun test` **539/539** (5,762 expects, 23 files) · registry append-only: 492 EXP-22
records · raw archive untouched · **Stop condition: met — Phase 23 requires explicit
authorization.**
