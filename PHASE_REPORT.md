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
