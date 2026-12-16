# CI and Release-Readiness Audit

**Repository:** `mohammadsoltanikiyan/crypto-signal-ai`  
**Audit date:** 2026-12-16  
**Owner:** Agent A — CI, quality, and coordination  
**Scope:** Read-only review of GitHub Actions configuration, visible PR workflow changes, and CI evidence. This document does not certify production readiness.

## Executive summary

The repository has a working baseline workflow on `main` for dependency installation, unit tests, live-market-data simulation, and frontend TypeScript/production build. The baseline does not explicitly run ESLint. Agent B's stacked PR series extends the same workflow with Node API build and smoke checks, PostgreSQL migrations/integration checks, concurrent quota checks, and HTTP smoke tests. The latest inspected PR #9 workflow run completed successfully across all listed steps.

Agent A's separate CI proposal in PR #1 adds ESLint and a conventional quality job, and its GitHub Actions run succeeded. However, PR #1 is based on an older commit and its branch is diverged from current `main`; the proposal also overlaps with the existing workflow's install/test/build responsibilities. It should not be merged as-is without consolidating the workflow design and checking the current PR stack.

## Evidence inspected

- `.github/workflows/live-market-data.yml` on `main` (blob SHA `e45eb99f3787cac7c719c79af1b7c54af78542e0`).
- `.github/workflows/ci.yml` on `chore/production-readiness-phase-2-4` (blob SHA `8b89ff6ab19018a2a35673a672581a3907764ce7`).
- `.github/workflows/live-market-data.yml` on `feat/node-paper-trading-api` (blob SHA `0adb71dd33b57c27f19d9475bee104ba4eeffd34`).
- `package.json` on `main` (blob SHA `67c71a1b507e23de5e1f6d0cf1194c312cadfbb9`).
- PRs #1 and #5–#9 metadata/diffs and changed-file lists.
- PR #1 Actions run `49801790790`: all seven job steps completed successfully, including frozen install, ESLint, Bun tests, and production build.
- PR #9 Actions run `49876786077`: all listed steps completed successfully, including unit tests, market-data simulation, frontend build, Node API bundle build, PostgreSQL 16 migrations/smoke tests, concurrent rate-limit verification, and Node API/HTTP smoke tests.

These results apply only to the exact commits and workflow versions that ran. They are not production deployment verification.

## Findings

### F1 — Baseline CI omits an explicit lint gate

**Observed:** The `main` workflow runs frozen Bun install, `bun test`, `scripts/live-data-simulation.ts`, and `bun run build`. The current `package.json` defines `lint: eslint .`, but the main workflow does not call it.

**Impact:** Lint regressions can pass the baseline CI even though a lint script exists.

**Recommendation:** Add one explicit lint step to the canonical workflow after dependency installation. Keep one authoritative quality pipeline rather than maintaining a second overlapping install/test/build workflow.

**Ownership:** Agent A may propose CI-only changes after Agent B's workflow changes are stable and the owner agrees on consolidation. Agent A must not edit the workflow while it remains actively modified in Agent B's PR stack.

### F2 — Workflow ownership conflict across the active migration stack

**Observed:** Each of PRs #5, #6, #7, #8, and #9 changes `.github/workflows/live-market-data.yml`. The PR descriptions show progressively added API, auth, PostgreSQL, rate-limit, scan, and paper-account checks. The current workflow on `feat/node-paper-trading-api` includes the PostgreSQL 16 service and migration execution, concurrency test, Node API HTTP smoke, and public market-data smoke.

**Impact:** A parallel CI edit risks overwriting or conflicting with checks that Agent B is actively extending. A change made against `main` could also remove checks that exist only in the stacked PR branch.

**Recommendation:** Treat the workflow file as Agent B-owned until the migration PR chain has stabilized or the repository owner explicitly reassigns workflow ownership. Then consolidate and review triggers, jobs, permissions, caching, runtime pinning, and duplication in one coordinated change.

### F3 — Agent A PR #1 is green but stale and overlapping

**Observed:** PR #1 adds `.github/workflows/ci.yml` with frozen install, ESLint, unit tests, and build. Its Actions run `49801790790` succeeded. The PR head is `3303924de3e4e91e6d0daf1d01ecee8db0eeb7c2`; its base is `975d0a450cbb02810ba96871e1c41f4d85e073ac`. The branch comparison against the inspected `main` reports **1 commit ahead and 7 behind**, status `diverged`. The new workflow duplicates the install/test/build portion of the existing workflow and does not include Agent B's later API/PostgreSQL checks.

**Impact:** Merging it without consolidation can cause duplicate CI runs and an incomplete/fragmented set of required checks.

**Recommendation:** Do not merge or rebase blindly. After Agent B's workflow stack is settled, either port the lint gate into the canonical workflow or replace the separate CI workflow with a coordinated unified design. PR #1 remains open and untouched pending owner direction.

### F4 — Runtime version is not pinned in the inspected workflows

**Observed:** The main workflow and Agent A CI workflow use `oven-sh/setup-bun@v2`; Agent A's workflow does not specify `bun-version`, and the Agent B branch inspected specifies `bun-version: latest`.

**Impact:** A future Bun release can change CI behavior without a repository change, reducing reproducibility.

**Recommendation:** Agree on and pin an explicit Bun version, ideally matching the project's local/lockfile toolchain. Pinning action SHAs instead of mutable major tags can be considered as a separate hardening task.

### F5 — Baseline workflow has limited operational controls

**Observed:** The inspected main workflow declares read-only `contents: read` permissions, which is appropriate for its current jobs. It has no explicit job timeout or concurrency group. Its push trigger names only two historical feature branches; pull requests targeting `main` trigger it broadly.

**Impact:** Redundant runs may consume runner time; hung jobs rely on platform defaults. The narrow push list may not provide branch-push validation for newer work branches (although their pull requests do trigger the workflow).

**Recommendation:** When consolidating, add a reasonable job timeout and a concurrency policy that does not cancel required checks unexpectedly. Review branch push triggers intentionally; preserve PR validation for all intended targets.

### F6 — Latest inspected migration CI has meaningful database coverage, but not deployment proof

**Observed:** PR #9 run `49876786077` passed PostgreSQL 16 migration/smoke checks, concurrent quota reservation verification, Node API/HTTP smoke tests, market-data simulation, and build steps. PR descriptions also state that real Supabase/PostgREST and email-provider end-to-end verification still require configured deployment credentials.

**Impact:** CI gives useful evidence for local/test-service behavior but cannot prove production secrets, provider delivery, CORS/origin configuration, backups, restore, monitoring, or deployment rollback.

**Recommendation:** Keep these as explicit release gates outside ordinary unit CI: configured staging verification, secret/config validation, migration rehearsal, backup/restore test, monitoring/alert check, and rollback exercise. Never put production credentials in CI logs or repository files.

## Current ownership and safe next actions

1. Agent B retains ownership of `.github/workflows/live-market-data.yml` while PRs #5–#9 are actively modifying it.
2. Agent A owns this audit and may maintain CI/release-readiness documentation.
3. Do not merge, rebase, retarget, or close PR #1 or PR #10 without the repository owner's explicit instruction.
4. Once Agent B confirms the migration workflow stack is stable, agree on a single canonical CI workflow and add the missing lint gate without losing PostgreSQL/API/simulation coverage.
5. Before any release, perform a separate staging/deployment readiness review. The green PR #9 run is not a production-readiness certification.

## Explicit limitations

- This is a repository/PR/Actions evidence audit, not a local execution of the project in a clean environment.
- No production environment, Supabase project, email provider, deployment host, secrets, or live user data were accessed.
- No application files or Agent B branches were modified.
- No merge, deployment, secret change, or live trading action was performed.


## Test coverage audit (Agent A3)

**Scope:** Read-only review of the test files and implementation added/changed in the Agent B PR chain as visible on `feat/node-paper-trading-api`. This is a source review, not a new local test execution.

### Inventory observed

| Test area | Observed coverage | Assessment |
|---|---|---|
| API routing / market validation | Health, invalid exchange/symbol, unsupported futures venue/timeframe, JSON 404, CORS/preflight/cache behavior, cross-origin scan rejection, unauthenticated scan paths. | Good negative-path baseline; does not prove a successful authenticated scan. |
| Authentication | Missing configuration, origin rejection, email/OTP validation, issue/verify/session cookie, current-user lookup, logout/revocation. | Useful lifecycle coverage; provider delivery and real database behavior still require staging verification. |
| User data | Session requirement, user filters, bounded pagination, watchlist validation/create/duplicate/delete, paper-account creation/reset guard, paper-position reads. | Meaningful API-level isolation checks using mocked fetch; not a substitute for PostgreSQL integration and cross-user adversarial tests. |
| Rate limiting | Correct RPC payload, denial, fail-closed behavior, network sanitization, malformed response/timestamp. | Good client contract coverage; concurrent atomic behavior is separately exercised by CI SQL smoke test. |
| Migrations | Static assertions for RLS, service-only grants, OTP limits, table presence, quota policies, watchlist RPC, paper reset guard. | Useful schema contract checks; static string assertions do not prove all SQL semantics or upgrade behavior. |
| Signal scanning | Route auth/origin/error behavior; implementation reuses SPOT/FUTURES engines, data-quality checks, ML gate, adaptive weights, persistence. | Largest visible test gap: no dedicated tests in the PR #8 server signal implementation for a successful scan, failover, data-quality rejection, model selection/gating, persistence, or scan-all partial failures. |
| Paper trading | Account initialization and reset guard plus read/list tests. | The observed scope is account lifecycle/read paths; it does not demonstrate open/close execution, fills, settlement, ledger consistency, or idempotent concurrent execution. |

### Specific coverage gaps to close

**A3-1 — Signal scan success-path integration (high priority)**  
Add deterministic tests with mocked exchange adapters and database calls that verify:
- a valid authenticated SPOT scan and a valid FUTURES scan;
- user watchlist ownership is enforced before scanning;
- preferred-exchange failure and documented fallback selection, including the actual `source_exchange` recorded;
- invalid/stale ticker and candle-quality rejection stop persistence;
- ML artifact missing/invalid/not-validated behavior follows the intended advisory/hard-block policy;
- adaptive weights and model queries are scoped to the authenticated user and exact market scope;
- signal persistence failure returns a safe error and does not report a successful persisted scan;
- signal history pruning is scoped to the same user/symbol/exchange/timeframe/market type.

**A3-2 — Bulk scan behavior (high priority)**  
Test empty watchlists, maximum watchlist size, quota denial, quota-store outage (fail closed), per-item failure handling, sequential/bounded execution, response summary correctness, and whether partial success is intentionally persisted/reported.

**A3-3 — Paper execution lifecycle (critical before enabling any paper execution UI)**  
The current PR #9 evidence covers safe account initialization, not trade execution. Before open/close endpoints are considered complete, require PostgreSQL-backed tests for atomic position + fill + balance changes, insufficient funds/margin, duplicate request/idempotency, concurrent opens/closes, close-twice rejection, fee/slippage/funding calculations, SPOT/FUTURES constraints, account/position cross-user isolation, and rollback on any failed ledger write. Keep this paper-only; no real exchange order execution.

**A3-4 — Database integration and migration upgrade safety (high priority)**  
Static migration assertions should be supplemented with:
- applying migrations to an empty PostgreSQL database;
- upgrading from the previous supported schema snapshot with representative legacy rows;
- checking foreign keys, unique constraints, indexes, RLS behavior, grants, and RPC execute permissions through actual database queries;
- negative tests proving anon/authenticated roles cannot read or mutate service-only tables/RPCs;
- repeatability/recovery behavior when a migration fails midway (document whether migrations are transactional and how to recover).

**A3-5 — Authentication security edge cases (medium/high priority)**  
Add coverage for expired/replayed OTPs, attempt exhaustion, OTP replacement, session expiry/revocation, malformed/duplicate cookies, token hashing (raw token never persisted), cookie Secure/SameSite behavior under production configuration, and concurrent OTP/session operations. Validate actual email-provider request behavior only in a controlled staging environment.

**A3-6 — API resilience and contract coverage (medium priority)**  
Test malformed JSON and oversized bodies, database 4xx/5xx/timeouts, upstream exchange timeout/rate limit/malformed payload, unexpected response shapes, request cancellation/timeouts, and safe JSON errors without leaking credentials, SQL details, or provider responses.

### A3 conclusion

The PR chain has a solid growing set of unit and smoke checks, and the latest inspected PR #9 workflow passed its configured CI steps. The most important missing evidence is not another generic build job: it is deterministic successful-path and failure-path integration coverage for the signal engine/API, followed by full paper position execution/ledger tests before that functionality is treated as complete. The test recommendations above are assigned to Agent B's feature ownership; Agent A records and tracks them but does not edit Agent B's tests or implementation.



## Security and deployment review (Agent A4/A5 — source-level findings)

**Scope:** Review of the visible Node API auth implementation, server environment example, and PostgreSQL migrations on `feat/node-paper-trading-api`. No live Supabase project, email provider, reverse proxy, or deployment host was accessed.

### Positive controls observed

- Server configuration fails closed when required database/email credentials or independent OTP/session secrets are missing; both HMAC secrets must be at least 32 characters.
- The configured database URL is restricted to HTTPS, with localhost exceptions for development.
- OTP and session values are stored as HMAC hashes; the browser receives a random session token, not the database hash.
- Session cookies are HttpOnly, SameSite=Lax, Path=/, and gain Secure when `NODE_ENV=production`.
- OTP issuance has database-side email/IP request windows and advisory locks; verification is row-locked and capped at five attempts.
- Auth and application tables have RLS enabled, direct anon/authenticated access revoked, and privileged RPC execution granted to service_role only.
- The service role key is kept in server-side environment variables, not a Vite-prefixed client variable.
- Authenticated API responses are marked no-store, and mutation routes reject a mismatched supplied Origin.

### Findings and release gates

**A4-1 — Trusted client IP contract must be enforced at the edge (high priority).**  
The OTP route reads `x-signaldesk-client-ip` directly and hashes it for the database IP rate limit. This is safe only if the public reverse proxy/load balancer strips any client-supplied copy and writes the canonical client IP itself. If arbitrary clients can supply this header unchanged, they can rotate spoofed values and weaken the IP-based OTP quota. Before deployment, configure and verify the edge to overwrite this header; add an integration test that proves the origin cannot control the trusted value. Alternatively, derive the address only from a documented trusted-proxy chain.

**A4-2 — External HTTP calls have no explicit timeout/abort budget (medium priority).**  
The inspected auth RPC, session lookup, logout, and email-provider fetch calls do not set an explicit request timeout. A stalled provider/database connection can hold API requests and consume server capacity. Add bounded timeouts and safe cancellation/error mapping in the service implementation; keep this with Agent B's server ownership.

**A4-3 — Production cookie behavior needs an environment-level test (medium priority).**  
The Secure attribute depends on `NODE_ENV === "production"`. Verify the production host actually sets this variable, terminates TLS correctly, and preserves Set-Cookie headers. Add tests for both production and development cookie serialization, including logout clearing behavior.

**A4-4 — Origin/CORS and proxy topology need a deployment contract (high priority).**  
`WEB_ORIGIN` is a single configured origin, while cookie-authenticated requests depend on credentialed CORS and SameSite behavior. Document exact frontend origin(s), API origin, TLS termination, trusted proxy headers, allowed methods/headers, and any preview-domain policy. Verify preflight and credentialed requests from the deployed frontend, not only localhost.

**A4-5 — Session lifecycle and operational cleanup need verification (medium priority).**  
Sessions have a 30-day expiry and expired sessions are cleaned during OTP issuance. Confirm whether a scheduled cleanup is needed at expected scale, whether users need explicit global logout/session revocation, and whether a shorter/rotating session policy is appropriate. Do not change TTL without product-owner approval.

**A4-6 — Migration rollback is not an automatic release capability (high priority).**  
The inspected migrations are wrapped in transactions, which helps atomic application, but there are no corresponding down migrations or verified backup/restore procedure in the reviewed scope. Document forward-fix policy, pre-migration backup, restore rehearsal, and recovery steps. Never assume a SQL migration can safely be reversed after user data has been written.

**A5-1 — Deployment configuration checklist (not yet verified in a real environment).**  
Before staging/production, provision and verify:
- Node.js runtime compatible with the bundled API and pinned Bun build toolchain;
- PostgreSQL/Supabase URL and server-only service role key;
- independent high-entropy `AUTH_OTP_SECRET` and `AUTH_SESSION_SECRET`;
- email-provider API key and verified sender/delivery path;
- `WEB_ORIGIN`, `API_HOST`, `API_PORT`, `NODE_ENV=production`, and TLS/proxy configuration;
- migration execution order (001 auth, 002 user data, 003 paper account) against a backup;
- `/health` readiness check, process restart policy, request logs without tokens/OTP/secrets, and error monitoring;
- database backup/restore rehearsal and rollback/forward-fix runbook.

### A4/A5 status

Source-level review is complete for the inspected files. Deployment readiness remains **not verified** until the trusted-proxy IP contract, timeout handling, production cookie/CORS behavior, migration recovery, and staging provider/database checks are demonstrated. Agent A records these release gates; implementation changes to Agent B's auth/server/migration files remain Agent B-owned.


## Monitoring and operations design (Agent A6)

This section defines an initial observability contract. It is a design recommendation, not evidence that metrics, dashboards, or alerts are already deployed.

### Service health

| Signal | What to record | Alert intent |
|---|---|---|
| API availability | `/health` success rate and process restarts | Alert on sustained health-check failure or restart loops. |
| Request latency | Per-route p50/p95/p99 latency, excluding sensitive query/body data | Alert on sustained p95/p99 regression against a baseline agreed in staging. |
| HTTP errors | Counts/rates for 4xx and 5xx by route and sanitized error code | Alert on sustained 5xx spikes; track expected 401/400 separately to avoid noisy alerts. |
| Dependency latency | PostgreSQL/PostgREST, email provider, and exchange adapter duration | Alert on dependency timeouts and sustained latency increases. |
| Dependency failures | Sanitized status/error categories; never log auth headers or provider response secrets | Alert on repeated database/email/upstream failures. |

### Market-data quality

- Quote freshness age by exchange, symbol class, and SPOT/FUTURES.
- Candle fetch success, empty response, malformed OHLCV, duplicate/gap count, and quality rejection reason.
- Preferred exchange vs actual source exchange; failover frequency and no-source failures.
- Exchange rate-limit responses, timeout counts, and retry counts.
- Never label fallback/synthetic/stale data as live; preserve source and observation timestamps in logs/metrics.

### Signal and quota operations

- Scan-one and scan-all request counts, duration, success/partial-failure/failure counts.
- Quota accepted/denied counts by action kind, without exposing user identifiers in metric labels.
- Data-quality rejections, missing adaptive weights/model artifacts, ML validation status, and storage failures.
- Persisted signal counts and history-pruning failures.
- Alert on repeated quota-store/database failures or sudden scan error-rate increases.

### Authentication and security operations

- OTP requests accepted/denied, email delivery failures, OTP verification failures/attempt exhaustion, session lookup failures, logout failures.
- Track suspicious request bursts using trusted edge-derived client metadata; do not trust arbitrary forwarded headers.
- Never log OTP codes, raw session tokens, cookies, service-role keys, HMAC secrets, email API keys, or full authorization headers.
- Keep user-level identifiers out of high-cardinality metric labels; use restricted audit logs only where justified and with retention controls.

### PostgreSQL and paper-account integrity

- Database availability/latency, connection saturation, slow queries, migration version, and failed RPC counts.
- Counts of open positions, failed paper mutations, duplicate/idempotency rejections, and ledger reconciliation differences.
- Periodically reconcile account cash/equity/margin against fills and positions once execution endpoints exist.
- Alert on any invariant mismatch; do not auto-correct balances without an auditable reconciliation procedure.

### Operational runbooks required before production

1. API unavailable / restart loop.
2. Database unavailable or migration failure.
3. Email OTP delivery outage and recovery.
4. Exchange outage, stale market data, or repeated failover.
5. Signal scan degradation and quota-store outage.
6. Suspected credential exposure or session compromise.
7. Paper-ledger inconsistency and safe trading freeze (paper only).
8. Backup restore and forward-fix migration recovery.

**Alert thresholds:** Establish numerical thresholds from staging load tests and observed normal traffic. Do not copy arbitrary thresholds into production without a baseline. Each alert must have an owner, severity, runbook, and tested notification route.

**A6 status:** Monitoring requirements and operational runbook inventory documented. Instrumentation, dashboards, alert delivery, and on-call response are not yet verified.


## Independent application review (Agent A8 — review-only observations)

This review reads Agent B's current visible implementation without modifying it.

### R1 — Paper-trading relational integrity needs stronger database guarantees before execution endpoints

The inspected schema gives `paper_positions.user_id` and `paper_positions.account_id` separate foreign keys, and similarly gives `paper_fills.user_id`, `position_id`, and `account_id` separate foreign keys. Those constraints prove that each referenced row exists, but do not by themselves prove that the position's user owns its account, or that a fill's account is the same account that owns its position.

**Required before B6/B7 is complete:** consider composite unique keys and composite foreign keys that bind (user_id, account_id) and (account_id, position_id), or enforce equivalent invariants inside tightly scoped transactional RPCs with explicit row locks and adversarial PostgreSQL tests. Add negative tests attempting mismatched user/account/position combinations. This is a defense-in-depth recommendation, not a claim that an unauthenticated caller can currently write these tables; direct anon/authenticated table access is revoked and the service role is server-only.

### R2 — Numeric ledger constraints should be explicit before paper execution

The inspected table definitions declare several financial quantities as non-null `double precision` but do not consistently show database CHECK constraints for positive prices/quantities, nonnegative fees/margins, finite values, and coherent open/closed state fields.

**Required before B6/B7 is complete:** add database-level checks (including rejection of NaN and infinities where applicable), validate market-specific leverage/margin rules in the transaction, and test that invalid rows cannot be inserted even if application validation is bypassed. Use a single agreed precision/rounding strategy for ledger calculations; do not rely on floating-point behavior without documented tolerances.

### R3 — Signal scan implementation needs explicit successful-path evidence

The current signal route has a successful scan implementation, including source fallback, data-quality validation, SPOT/FUTURES engine dispatch, user model application, persistence, and history pruning. The visible route tests cover access/origin/error behavior but do not exercise this complete path. The scan-all route also catches per-item failures and returns a summary; tests should verify that contract and its interaction with quotas.

### R4 — Operational error detail is intentionally sanitized but needs restricted diagnostics

The bulk scan loop returns a generic per-item error and does not preserve a structured failure category in the response. This is safer for clients, but operators need restricted, redacted diagnostic events to distinguish exchange outage, data-quality rejection, missing model, quota failure, and storage failure. Add correlation/request IDs and structured categories without logging user secrets, cookies, OTPs, or raw provider payloads.

### A8 status

Review-only observations are recorded for Agent B's next implementation stages. No Agent B files, tests, migration branches, or PRs were modified.


## Follow-up review — PR #6 authentication head (2026-12-16)

**Reviewed head:** `3ae50ad4eae438e573d126e1b913accba0d94d62` on `feat/postgres-auth-foundation`. This is a source-level review of the current PR head; no Agent B files were changed.

### A9 — OTP IP quota uses a client-supplied header

**Observed:** `server/auth.ts` derives the IP quota hash from `c.req.header("x-signaldesk-client-ip")`. The PR documentation says the API derives the address from the TCP peer and ignores client-supplied forwarding headers. Those statements do not match the implementation.

**Impact:** Unless a trusted ingress is guaranteed to remove any incoming copy and overwrite this exact custom header, a caller can select arbitrary values and evade per-IP OTP request limits. The application code shown does not enforce that proxy contract itself.

**Required follow-up:** Derive the address from the actual peer at a trusted boundary, or document and enforce a narrowly scoped proxy contract; add a test proving an arbitrary client-provided header cannot alter the rate-limit identity. Do not treat the current README statement as verified.

### A10 — CORS middleware is mounted after auth/user routes

**Observed:** `server/app.ts` mounts `authRoutes` and `userDataRoutes` before registering the wildcard `cors()` middleware. Auth/user handlers return responses directly. The added CORS test checks `/health`, not an actual auth/user route or preflight path.

**Impact:** The tests do not establish that credentialed CORS headers and preflight handling are applied to the routes that need them; registration order may leave those responses without CORS middleware.

**Required follow-up:** Register CORS before mounting auth/user routes and test real auth/user responses plus OPTIONS preflights, including `Access-Control-Allow-Credentials` and the configured origin.

**Review action:** Agent A submitted a `REQUEST_CHANGES` review on PR #6 with inline comments anchored to `server/auth.ts` and `server/app.ts`. Review ID: `6378382098`.


## Follow-up review — PR #8 signal-scan provenance (2026-12-16)

**Reviewed head:** `e848ca99362e8c419746e2e09c893bac61fb5ea9` on `feat/node-signal-scan-engine`.

### A11 — Fallback venue is not durably recorded with the signal

**Observed:** `executeScan()` can select a fallback venue (`selected.exchange`) when the preferred exchange fails. However, `persistSignal()` writes `exchange: item.exchange` (the preferred venue) into the `signals` row. The actual `sourceExchange` is only appended to the immediate response after the database insert; it is not persisted or exposed by the history read path.

**Impact:** A signal calculated using one exchange's candles/ticker can later appear in persisted history as if it were calculated using the preferred exchange. This weakens auditability and can contaminate exchange-specific analytics or downstream training/evaluation.

**Required follow-up:** Persist the actual source venue in a dedicated field (with migration and read-path support), or make the stored venue unambiguously represent the actual source. Add an integration test that forces preferred-venue failure and verifies the persisted source attribution. Until this is durable, do not present a fallback-derived signal as sourced from the preferred venue.

**Review action:** Agent A submitted a `REQUEST_CHANGES` review on PR #8 (review ID `6378911700`), with an inline comment on `server/signals.ts` at the persisted `exchange` field.


## Follow-up review — PR #8 failover model/weight scope (2026-12-16)

**Reviewed head:** `e848ca99362e8c419746e2e09c893bac61fb5ea9` on `feat/node-signal-scan-engine`.

### A12 — Venue-specific adaptive weights and ML model are loaded for the preferred venue after data failover

**Observed:** `executeScan()` selects `selected.exchange` and computes features/results from that venue's candles. However, adaptive weights are loaded using `item.exchange` (the preferred venue), and `applyUserModel()` queries `ml_models` using `exchange: eq.${item.exchange}`. The `adaptive_weights` and `ml_models` tables are explicitly exchange-scoped. Thus a fallback scan can apply adaptation and an ML artifact associated with a different venue than the data used to produce the signal.

**Impact:** Venue-specific weights and a model trained on the preferred exchange may be applied to fallback-exchange data without an explicit compatibility contract. This can silently change score/gate behavior and undermines reproducibility. It is separate from A11: A11 concerns durable source attribution; A12 concerns which venue-scoped scoring artifacts are actually applied.

**Required follow-up:** Define failover semantics. Either load the weights/model for the actual source venue (and key bulk-scan weight snapshots by source venue), or suppress venue-specific adaptation/ML on cross-venue fallback and clearly mark the result. Add a successful fallback integration test proving the data venue, adaptive-weight scope, model scope, and persisted source attribution agree.

**Review action:** Agent A submitted an additional `REQUEST_CHANGES` review on PR #8, review ID `6379024417`, with an inline comment on `server/signals.ts` at the ML model exchange filter.


### A10 verification update — integrated signal-engine branch

A fresh inspection of `server/app.ts` on `feat/node-signal-scan-engine` (the current integrated branch used by PR #8) confirms that auth, user-data, and signal routes are mounted before the wildcard CORS middleware. The pre-route middleware sets cache/origin policy but does not add CORS response headers. The current `server/app.test.ts` still checks CORS on `/health` (registered after CORS) and an auth `OPTIONS` preflight, but does not assert CORS headers on an actual auth or user-data response. This preserves A10 as an unresolved route-response coverage concern; no claim is made that every browser flow is broken without a route-level test.

### PostgreSQL evidence clarification — PR #9

The PR #9 workflow does execute PostgreSQL 16 migrations `001_auth.sql`, `002_user_data.sql`, `003_paper_account.sql`, and `server/migrations.smoke.sql` against a fresh CI database, followed by concurrent action-reservation checks. This is stronger than static SQL contract tests alone. However, the paper-account smoke currently exercises create/reset and refusal to reset with an open position; it does not exercise paper fills, position ownership mismatch attempts, ledger settlement, or concurrent account/position mutations. The report's broader execution/ledger gaps remain valid.
