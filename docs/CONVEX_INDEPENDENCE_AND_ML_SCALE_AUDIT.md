# Convex independence and large-scale ML audit

**Audited base:** `876d523438591d51b39f299b88c0d8de7b5e57af`  
**Follow-up status:** 2026-12-17  
**Repository tree inspected:** 742 tracked paths; no `convex/` or `src/convex/` directory.

## 1. Backend independence

- The active frontend entry point uses `VITE_SIGNALDESK_API_URL` and the Node API. It does not initialize a Convex client or use `VITE_CONVEX_URL` as a fallback.
- The package manifest has no `convex` or `@convex-dev/*` dependency. The source-tree scan in CI also passes the architecture independence audit.
- The primary API runtime is Node's native HTTP server with Hono routing. Authentication and application data are persisted through PostgreSQL's PostgREST interface.
- **Important boundary:** the current database endpoint and service-role credential are Supabase-managed. This is independent of Convex, but not a fully self-hosted PostgreSQL deployment. A self-hosted database target would require a separately reviewed database adapter/configuration and deployment migration.
- SQL retains a `legacy_convex_id` compatibility/provenance column; this is not a Convex runtime dependency.
- Historical Convex accounts, identities, sessions, signals, adaptive weights, model artifacts, and AI analyses are not migrated. New accounts and application state start empty.

### Verified integration evidence

The successful main-branch CI run `50059672880` completed all of the following:
- Bun unit tests and live-market simulation.
- TypeScript/frontend production build and Node API bundle build.
- PostgreSQL 16 fresh-database execution of migrations `001` through `010`.
- PostgreSQL migration/smoke coverage for authentication, user data, paper positions/settlement, AI events, ML registry, closed-paper adaptive evidence, append-only ML candidates, and grounded AI runs.
- Concurrent PostgreSQL action reservation check (6 accepted, 2 denied).
- Node API/HTTP smoke tests.

This proves the migration chain and smoke behavior against the CI PostgreSQL 16 service. It does **not** prove that the configured production Supabase project is reachable, backed up, or deployed correctly.

## 2. ML / AI route and governance state

- `server/app.ts` registers a fail-closed HTTP 410 middleware before mounting the provisional `/api/v1/ml/*` routes. The old `server/ml.ts` training handler remains in source but is not reachable through the mounted app.
- AI signal analysis and adaptive-feedback HTTP routes are also held at HTTP 410.
- Authenticated read-only research history endpoints exist at `/api/v1/research/candidates` and `/api/v1/research/ai-runs`; they do not train models, promote artifacts, or feed live scoring.
- The ML research CLI emits a `RESEARCH_ONLY` candidate. Current research validation explicitly blocks FUTURES until point-in-time historical funding and derivatives inputs are available.
- The AI research CLI is separate from the production route and requires both `AI_RESEARCH_EVAL_ENABLED=true` and `AI_RESEARCH_EVAL_OWNER_APPROVED=true`. These gates must not be enabled as part of this audit.
- Migration `010` adds owner-scoped append-only candidate and grounded-AI-run storage. CI verifies provenance rejection and denies direct service-role DML on the research audit tables.
- All three independent production approvals remain **DENIED**: ML training/candidate API availability, ML scoring integration, and AI analysis activation.

## 3. Large-scale ML performance

### Completed optimization

- Quote-volume calculation now has a one-pass rolling implementation in `buildQuoteVolume24hSeries`.
- Equivalence tests compare it with the original calculation at every index on a smaller sample.
- A one-million-row allocation/tail-correctness test exists for this rolling series.

### Blocking bottleneck

The full ML pipeline is **not yet safe to run on one million candles**:

1. `historicalCandidates` slices the full candle prefix and reruns the complete SPOT/FUTURES signal engine for every bar.
2. `buildDataset` still slices the decision prefix and calls `computeFeatures` for every candidate. PR #45 removed the separate repeated prefix-validity scan by precomputing cumulative invalid-candle counts once; it did not remove the repeated feature calculation.

The two remaining full-prefix computations are still approximately quadratic in history length and can dominate runtime and memory at scale. The redundant validity pass is now linear and no longer adds a second quadratic scan. The rolling quote-volume optimization does not remove these two bottlenecks.

Do not replace them with a truncated lookback or approximate sampling without parity evidence. EMA seeding, Wilder RSI, MACD alignment, ATR, market structure, risk calculations, and feature semantics must remain equivalent to the reference implementation. The next implementation should introduce point-in-time incremental state and compare every emitted candidate/feature vector against the current prefix implementation over deterministic fixtures, edge cases, and multiple regimes before switching the research path.

## 4. One-million-candle collection evidence

Workflow run `50059672786` completed the network fetch for all five symbols but failed the exact-count gate:
- BTC/USDT: 199,941 (59 gaps)
- ETH/USDT: 199,941 (59 gaps)
- BNB/USDT: 199,941 (59 gaps)
- SOL/USDT: 199,941 (59 gaps)
- XRP/USDT: 199,941 (59 gaps)
- Total: **999,705 / 1,000,000**.

The collector had treated a short historical page as end-of-history. No artifact was uploaded; this corpus is not accepted. PR #43 is now merged with regression coverage and a fresh collection run is in progress (run `50062601492`); acceptance still waits for the manifest and uploaded artifact.

PR #43 (`Fix historical Binance pagination when pages contain candle gaps`) over-fetches one additional page, continues until an empty page, normalizes closed candles, and retains the latest exact target count without fabricating missing observations. Its regression test initially failed TypeScript compilation because `Array.at` is outside the configured target library. That compatibility issue was fixed in commit `74e4c8df38b985579673df8025ee764bab420397`. PR #43 was merged after its complete CI passed (unit tests, architecture audit, TypeScript build, API bundle, PostgreSQL 16 migrations/smoke, concurrency, and HTTP smoke). A fresh collection run is triggered by the merge; exact manifest verification and artifact upload are still pending.

Even after exact count is recovered, the manifest's gap counts must be reviewed. Exact row count is necessary, not sufficient, for accepting the research corpus.

## 5. Acceptance gates / next actions

1. Require PR #43's complete CI (unit tests, architecture audit, TypeScript build, API bundle, PostgreSQL 16 migrations/smoke, concurrency, and HTTP smoke) to pass.
2. Rerun collection and accept only an uploaded artifact whose manifest verifies exactly 200,000 closed candles per symbol, five isolated symbol files, no duplicate/out-of-order/malformed bars, and explicitly reviewed gap counts.
3. Build incremental candidate generation and feature extraction with strict parity against the prefix reference implementation.
4. Use `bun run ml:audit-data -- <symbol-file.jsonl> <BASE/USDT> [timeframe] [expected-count]` once the artifact is available. Invoke it separately for each symbol; it verifies the expected count and reports gaps without combining markets or running the quadratic trainer.
5. Benchmark and validate the full research pipeline on the accepted one-million-candle corpus, keeping each symbol isolated.
6. Keep ML/AI production approvals DENIED until separate owner decisions and documented reviews.
7. If “fully independent” means no managed Supabase dependency either, scope and test a separate self-hosted PostgreSQL deployment before claiming that broader independence.

**No model promotion, ML scoring activation, AI production activation, or real-money execution is authorized by this audit.**
