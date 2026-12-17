# AI Coordination & Work Ownership

**Repository:** `mohammadsoltanikiyan/crypto-signal-ai`  
**Last updated:** 2026-12-16  
**Document owner:** Repository owner (Mohammad)  
**Purpose:** A shared handoff and work-allocation contract for two independent ChatGPT sessions working on the same repository.

> This file records observed GitHub work and the intended division of responsibilities. It does not grant either agent permission to change the other's code. When uncertain, stop and ask the repository owner.

## 1. Non-negotiable collaboration rules

1. Never push directly to `main`; use a dedicated branch and Pull Request.
2. Never edit, revert, rebase, force-push, close, retarget, or merge another agent's branch or PR without the repository owner's explicit instruction.
3. Before every task, inspect the latest `main`, open PRs, branch heads, changed files, and recent Actions runs.
4. Work only in the ownership area assigned below. No opportunistic fixes in another agent's files.
5. Never overwrite another agent's unmerged work. If two tasks need the same file, coordinate first and let the owner decide who edits it.
6. Prefer small, additive, reversible changes. Preserve existing behavior and backward compatibility.
7. Do not claim a test passed unless it was actually executed and its result inspected. Distinguish unit tests, integration tests, simulations, smoke tests, and production verification.
8. Never commit secrets, tokens, private keys, credentials, or personal data. Do not request secrets in chat.
9. Keep real-money/live trading disabled. Do not add exchange order execution or enable it without a separate explicit owner-approved project decision and safety review.
10. The repository owner is the final authority. Neither agent merges a PR or deploys to production without explicit approval.
11. GitHub PR descriptions and this file are shared coordination surfaces; private ChatGPT conversations are not shared. Each agent must write down important decisions and handoffs here or in its own PR.
12. If the owner changes priorities, update this document before starting work that changes the ownership map.

## 2. Agent identities

### Agent A — CI, quality, and coordination workstream

**Identity / mission:** Independent quality, CI, verification, release-readiness, and coordination agent. This workstream created PR #1 and the coordination document in PR #10. It does not have direct access to Agent B's private ChatGPT conversation; its knowledge of Agent B's work comes from GitHub-visible branches and PR descriptions.

**Work completed by Agent A:**
- Created branch `chore/production-readiness-phase-2-4`.
- Added `.github/workflows/ci.yml` on that branch. It installs dependencies using the frozen Bun lockfile, runs ESLint, `bun test`, and the TypeScript/Vite production build.
- Opened draft PR #1: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/1
- The GitHub Actions run associated with PR #1 was inspected and reported successful.
- No application runtime, authentication, database, market-data, or trading code was changed in that PR.
- Created this coordination document on branch `docs/ai-coordination` and opened draft PR #10: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/10
- Created a separate CI/test/security/deployment/operations audit on branch `docs/ci-release-readiness-audit`, draft PR #11: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/11. The report is documentation-only and does not change Agent B's implementation.

**Current status / warning:**
- At the latest recorded inspection, `main` was at `48a7095bbed2696bff777a711e09093c7bf59b72`.
- Branch `chore/production-readiness-phase-2-4` was 1 commit ahead and 7 commits behind `main` (diverged).
- PR #1 is not merged. Do not merge or blindly rebase it; re-evaluate the current workflow architecture first.
- Branch `docs/ai-coordination` was created from the observed `main` head and contains only this document.

**Agent A — detailed work plan and ownership:**

| Work package | Tasks | Status / boundary |
|---|---|---|
| A1. CI inventory | Inspect all workflows, triggers, jobs, permissions, caching, lockfile behavior, concurrency, and duplicate work. | **Verified —** documented in PR #11, `docs/CI_RELEASE_READINESS_AUDIT.md`. |
| A2. CI quality gates | Ensure lint, unit tests, type-check/build, market-data simulation, and existing backend checks are covered without duplicate or conflicting workflows. | CI-only changes; coordinate before touching workflows already owned/actively changed by Agent B. |
| A3. Test evidence | Review what tests actually cover; separate unit, integration, PostgreSQL, HTTP, public exchange smoke, simulation, and deployment checks. Identify gaps without rewriting Agent B's tests. | **Verified —** inventory and prioritized gaps documented in PR #11; signal success-path and paper-ledger integration coverage remain Agent B follow-ups. |
| A4. Release-readiness audit | Produce a checklist for security, configuration, migrations, data integrity, rollback, error handling, rate limits, observability, and operational readiness. | **Source review complete —** findings and release gates documented in PR #11; production verification remains outstanding. |
| A5. Deployment readiness | Inspect deployment configuration and document required environment variables, build/start commands, health checks, migration order, rollback, and hosting prerequisites. | **Checklist documented —** real staging/deployment verification remains outstanding; no production deployment or secret changes. |
| A6. Monitoring and operations review | Define useful health indicators, service availability, API latency/error rate, exchange-data freshness, job failures, database health, and alerting expectations. | **Design documented** in PR #11; dashboards, instrumentation, alert delivery, and runbooks remain unverified. |
| A7. Documentation and handoff | Maintain this file, record decisions, test evidence, ownership boundaries, and unresolved blockers. | **In progress —** coordination and audit documents updated; continue tracking unresolved release gates. |
| A8. Independent final review | Review completed PRs for regressions, missing tests, unsafe defaults, migration hazards, and consistency with documented behavior. | **Ongoing —** PR #6 auth review (client-controlled OTP IP header; CORS registration/test gap; review #6378382098) and PR #8 scan provenance review (fallback venue not persisted; review #6378911700) submitted as REQUEST_CHANGES. Findings are recorded in PR #11 audit. Repeat against updated heads. |

**Agent A explicitly does NOT own these implementation areas while Agent B is working on them:**
- Node/Hono API routes, server runtime, API clients, and server bundling.
- PostgreSQL schema, migrations, SQL RPCs, transactions, indexes, advisory locks, and database smoke tests.
- Authentication, OTP/email delivery, sessions, cookies, authorization, user scoping, and user-data migration.
- Exchange adapters, market-data ingestion, quotes, candles, failover, data-quality decisions, and live-data simulation implementation.
- Signal scanning endpoints, scoring engine, watchlist execution, signal persistence, adaptive weights, and ML integration.
- Paper accounts, positions, fills, ledger, and paper-execution behavior.
- Frontend migration or application UI changes unless the owner explicitly reassigns that area.

### Agent B — application and backend migration workstream

**Identity / mission:** Application feature and backend migration implementation. This is the workstream responsible for PRs #5–#9 and the continuation plan below. Agent B should update this file or its PR descriptions when verified status changes.

**Observed active work (from open PR descriptions at the time of writing):**

| PR | Observed responsibility | GitHub link |
|---|---|---|
| #5 | Independent Node market-data API; Hono endpoints for health, quotes, candles; frontend can use configured API with Convex fallback. | https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/5 |
| #6 | PostgreSQL-backed email OTP authentication, sessions, user-scoped data APIs, additive schema migration, frontend auth fallback. | https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/6 |
| #7 | Atomic PostgreSQL action rate limits and concurrency-safe quota reservation. | https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/7 |
| #8 | Authenticated signal scan endpoints using existing scoring engines, persistence, quotas, and user-scoped watchlists. | https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/8 |
| #9 | Safe PostgreSQL paper-account initialization with validation, transaction/locking, and open-position reset guard. | https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/9 |

**Agent B — work areas implied by the PR series (not a claim that every item is already complete):**
1. Complete and validate the independent Node API foundation.
2. Complete authentication/session lifecycle and ensure all protected routes enforce server-derived user identity.
3. Complete and verify database migrations, SQL functions, constraints, and transactional behavior.
4. Preserve rate limits and user isolation across all cost-bearing endpoints.
5. Complete parity and integration checks for market data, watchlists, signal scans, history, and adaptive weights.
6. Continue paper-trading migration safely: account lifecycle, positions, fills, ledger consistency, and risk constraints, without real exchange orders.
7. Complete remaining frontend/API integration only after endpoint parity and migration safety are verified.
8. Document deployment configuration and operational prerequisites for the services Agent B introduces.

These are coordination categories inferred from visible PR scopes. Agent B owns the detailed implementation plan and must confirm or amend this list.

**Agent B ownership boundary:** Agent A must not edit Agent B's implementation files, PR branches, migration chain, or tests. `AI_COORDINATION.md` is a shared coordination file: both agents may update it without prior owner approval, provided each checks the latest version first and preserves the other agent's edits. This shared-file permission does not authorize edits to the other agent's code/branches or any PR merge.


## 8. Agent B — implementation roadmap and execution plan

**Goal:** Move the application from its current Convex-dependent architecture toward an independently deployable Node.js + PostgreSQL backend without losing user data, weakening authorization, or changing the paper-only trading boundary. This is a staged migration, not a rewrite or a one-shot Convex removal.

### Guiding constraints
- Keep `main` unchanged until the repository owner approves individual PRs.
- Work on dedicated branches and stacked PRs where dependencies require it; never merge PRs without explicit owner approval.
- Preserve current product behavior and reuse the existing scoring, risk, portfolio, correlation, and exchange-adapter engines where practical.
- Derive user identity exclusively from the verified server session. Never trust a user ID supplied in a request body or query.
- Use PostgreSQL transactions, constraints, row/advisory locks, and service-role-only RPCs for balance/ledger mutations.
- No real exchange order placement, API-key trading, or real-money execution. Paper trading only.
- Do not claim production readiness based solely on CI; distinguish automated tests from configured-provider, deployment, and production verification.

### Work packages and order

| Order | Work package | Scope / acceptance criteria | Status at last verified handoff |
|---|---|---|---|
| B1 | Independent market-data API | Node/Hono health, quote, and candle endpoints; validated exchange/symbol/market type/timeframe; explicit source exchange; frontend opt-in client with existing Convex fallback; public HTTP smoke coverage. | PR #5 open; API smoke workflow previously reported successful. |
| B2 | PostgreSQL + authentication foundation | Additive schema; email OTP lifecycle; secure HttpOnly session cookies; expiry/revocation; server-derived identity; rate-limited OTP; no demo-mode auth bypass; user data isolation. | PR #6 reported in progress/open; verify current head and checks before extending. |
| B3 | User-data APIs and quotas | Migrate watchlists and user-scoped data access; atomic PostgreSQL rate-limit reservation; fail-closed quota enforcement; ownership checks. | PR #7 reported in progress/open; verify current head and checks. |
| B4 | Signal scanning API | Authenticated scan-one/scan-all routes; reuse existing SPOT/FUTURES scoring and ML gates; exchange/data-quality guards; persist scoped signal history; bounded sequential bulk scans. | PR #8 open; CI run previously reported successful. |
| B5 | Paper account lifecycle | Safe account create/reset; reject reset with open positions; preserve closed history; enforce SPOT 1x and bounded FUTURES leverage. | PR #9 open; CI run previously reported successful. |
| B6 | Paper position execution | Add authenticated open/close APIs; validate linked signal and market scope; obtain live quote/funding inputs; reuse canonical sizing, portfolio-risk, concentration, entry-guard, and settlement engines; atomically write positions/fills and update balances; prevent overspending, duplicate closes, and cross-user access. | Verified by CI on PR #12 head (run #49880699251); PR remains draft/open and unmerged. Manual open/close implemented; automatic settlement is in B7. |
| B7 | Paper ledger and lifecycle parity | Reconcile account cash/equity/margin, fills, fees, slippage, funding, realized/unrealized PnL, closed history, and restart/retry behavior; add idempotency and concurrency tests. Port scheduled/automatic settlement only after explicit design and tests. | CI verified on PR #13 head (run #49881535958); PR remains draft/open and unmerged. User-triggered TP/SL/TIME settlement, live marks, stats/summary, and fill-history reads implemented; scheduling and broader ledger parity remain. |
| B8 | Frontend integration | Switch auth, watchlists, scans, history, paper accounts/positions, and market data to Node APIs behind explicit configuration; handle loading/error/session-expiry states; no silent demo fallback when production configuration is missing. | CI verified on PR #14 implementation commit by run #49882576461; PR remains draft/open/unmerged. Standalone Node-backed watchlist/scan/paper workspace added; original Convex Dashboard remains unchanged when configured. |
| B9 | Convex retirement | Inventory every remaining Convex query/mutation/action, scheduler, auth dependency, and persisted dataset; provide migration/export/import and reconciliation checks; remove Convex only after parity, user-data migration, rollback plan, and owner sign-off. | PR #15 inventory drafted; PR #16–#19 adaptive feedback, AI analysis, ML training, and observability slices CI-verified. No export/import or retirement performed; historical import, identity policy, and cutover remain. |
| B10 | Deployment and operational readiness | Document required environment variables, PostgreSQL provisioning, migration order, email provider, API hosting, CORS/origin policy, health checks, logs/metrics, backup/restore, rollback, and deployment verification. | Planned; no production deployment or secrets changes without owner approval. |

### Immediate next steps (B6)
1. Re-inspect the exact current PR #9 head, its migrations, table definitions, and open PR diffs before writing code.
2. Read the existing Convex paper-trading implementation and canonical engine function signatures; port semantics rather than approximating them.
3. Implement open-position transaction and tests first: account lock, ownership/scope validation, available-cash check, position insert, opening fill, and balance/margin mutation must commit or roll back together.
4. Implement close/settlement transaction next: lock account and position, reject already-closed positions, calculate settlement through the canonical engine, insert closing fill, update position/account, and preserve a consistent ledger.
5. Exercise PostgreSQL concurrency, insufficient funds, invalid/stale prices, unsupported market combinations, duplicate requests, cross-user IDs, open-position reset guard, and close idempotency.
6. Run unit tests, TypeScript/build, migration structure checks, PostgreSQL 16 migration/smoke tests, and API HTTP smoke tests. Record exact run IDs and outcomes in the PR.
7. Keep the work in a new Agent B branch stacked on PR #9, target the PR #9 branch, and leave the PR draft until acceptance criteria and CI are verified.


### B6 implementation update (2026-12-16)

- PR #12: `feat/node-paper-position-api`, stacked on PR #9's `feat/node-paper-trading-api` branch; draft/open, not merged.
- Added authenticated `POST /api/v1/user/paper/open` and `POST /api/v1/user/paper/:positionId/close` routes. Entry/exit quotes are fetched server-side from the requested/position exchange with stale quote fallback disabled; no client-supplied execution price is accepted.
- Reused the canonical portfolio sizing, risk, concentration, margin guards, fees, slippage, funding, and manual-exit calculations. Optional origin signal IDs are validated against the authenticated user and the exact symbol/exchange/timeframe/market/side scope.
- Migration 004 adds service-role-only PostgreSQL RPCs. Open locks the account, rechecks available cash/position/margin caps, inserts position + ENTRY fill, and debits margin in one transaction. Close locks account + position, prevents a second close, appends EXIT fill, releases margin, and realizes net PnL in one transaction. Open requests require an idempotency UUID.
- Added migration structure tests, API validation tests, PostgreSQL lifecycle smoke coverage, CI migration application, and API docs.
- Verification status: GitHub Actions PR run #49880699251 completed successfully on PR #12 head, including unit tests, simulation, TypeScript/frontend build, Node API bundle, PostgreSQL 16 migration + lifecycle smoke tests, concurrent rate-limit checks, and HTTP/API smoke tests. PR #12 remains draft/open/unmerged. No frontend cutover or production deployment is included.


### B7 implementation update (2026-12-16)

- PR #13: `feat/node-paper-settlement-api`, stacked on PR #12; draft/open, not merged.
- Added authenticated `POST /api/v1/user/paper/settle`, processing the current user's open positions sequentially and respecting the existing `scan_all` rate limit.
- Reuses the canonical `settlePaperPosition` engine for pessimistic TP/SL barrier ordering, TIME exits, adverse exit slippage, fees, funding, MFE/MAE, and unrealized mark calculations. Missing candle history returns `NO_DATA`; positions are not force-closed.
- Migration 005 adds account/position-locked, service-role-only RPCs for mark updates and TP/SL/TIME settlement. The settlement RPC checks the realized PnL identity, appends one EXIT fill, releases margin, and rejects repeated closes.
- This is user-triggered settlement only; no scheduler/cron was added. Fill-history read API, comprehensive account-ledger reconciliation, concurrency tests, and operational scheduling remain outstanding.
- Verification status: GitHub Actions PR run #49881535958 completed successfully on PR #13 head. Unit tests, simulation, TypeScript/frontend build, Node API bundle, PostgreSQL 16 migrations + automatic-settlement smoke tests, concurrent rate-limit checks, and HTTP/API smoke tests passed. PR #13 remains draft/open/unmerged. It depends on PR #12, which depends on PR #9.


### B8 implementation update (2026-12-16)

- PR #14: `feat/standalone-paper-workspace`, stacked on PR #13; draft/open, not merged.
- Replaced the no-Convex authenticated account placeholder with a standalone workspace backed by the Node/PostgreSQL APIs.
- Added a typed frontend API client for watchlists, signal history/scans, paper accounts, positions, fills, statistics, portfolio summary, and settlement.
- UI supports adding/removing watchlist pairs, scanning one/all pairs, opening paper positions from non-blocked/non-rejected directional signals, manual close, user-triggered settlement, and fill inspection.
- No real order execution is exposed. The existing Convex Dashboard remains the route when `VITE_CONVEX_URL` is configured; this is the independent mode only.
- Validation: CI run #49882576461 completed successfully on the workspace implementation commit: unit tests, simulation, TypeScript/frontend build, Node API bundle, PostgreSQL 16 migration/smoke tests, rate-limit concurrency checks, and HTTP/API smoke tests all passed. A documentation-only README update followed that tested implementation commit. PR #14 remains draft/open/unmerged.


### B9 inventory update (2026-12-16)

- PR #15: `docs/convex-migration-inventory`, draft/open, stacked on PR #14; documentation only.
- Added `docs/CONVEX_MIGRATION_INVENTORY.md` covering all 11 user-owned Convex tables, PostgreSQL destination mappings, Node API coverage, the original Dashboard's remaining Convex function calls, and the required ID/timestamp/ownership/ledger reconciliation rules.
- The document explicitly records that migration 002 creates empty destination tables, existing Convex sessions are not transferable to Node cookies, and anonymous-account policy requires an owner decision.
- No Convex export/import, production data movement, deployment, or Convex removal has occurred. B9 remains blocked on feature parity, a tested import, reconciliation, and owner-approved cutover.


### B9 feature-parity update (2026-12-16)

- PR #16: `feat/node-adaptive-feedback`, draft/open, stacked on PR #14. Adds authenticated feedback for owned directional signals, canonical `planAdaptation` planning, atomic weight updates with stale-snapshot detection, idempotent feedback, and best-effort adaptation events.
- Added PostgreSQL migration 006, API tests, migration structure tests, executable PostgreSQL feedback smoke coverage, CI application, README documentation, and Win/Loss controls in the standalone workspace.
- PR #15's inventory document was updated to reflect the feedback and adaptation-event coverage.
- CI run #49884065620 started for PR #16's head and was in progress at the last check. Do not mark this parity slice verified until it completes.
- Remaining B9 gaps: ML model training/recording, AI analysis generation, full observability event parity/retention, historical Convex data export/import, auth identity reconciliation, and final cutover rehearsal.


### B9 feature-parity update (2026-12-16, continued)

- PR #16 adaptive feedback CI passed on head with run #49884595600.
- PR #17: `feat/node-ai-analysis`, draft/open, stacked on PR #16. Adds authenticated AI analysis with per-user `ai_analysis` quota, Groq call or explicit rule-based fallback, per-scope PostgreSQL upsert, and bounded best-effort success/failure event recording.
- PR #17 CI passed on head with run #49885248269, including unit tests, simulation, frontend TypeScript/build, Node API bundle, PostgreSQL 16 migrations + AI-analysis/event smoke tests, concurrent rate-limit checks, and HTTP/API smoke tests.
- The standalone workspace now has AI note and Win/Loss feedback controls in addition to watchlist/scans/paper trading.
- Remaining B9 gaps: ML model training/recording and historical artifact import; general observability parity for every cost-bearing action; historical Convex user-data export/import; anonymous-account policy; full reconciliation and cutover rehearsal. Convex is not removed.


### B9 feature-parity update (2026-12-16, ML training)

- PR #18: `feat/node-ml-training`, draft/open, stacked on PR #17. Adds authenticated Node model training using the exact shared `runTrainingPipeline`, same labeling/validation/walk-forward settings, 1,000 public candles (300 for OKX), 200-candle minimum, and existing `train_model` rate limit.
- Migration 008 adds service-role-only append-only model artifact persistence. Full artifact fields (features, standardizer, weights, bias, calibration, walk-forward metrics, validation status) are stored for the existing Node signal gate. The standalone workspace gains Train controls and recent model history.
- API tests cover authentication, scope validation, insufficient-history rejection and failure-event recording; PostgreSQL smoke tests cover artifact persistence and training event.
- CI run #49886260720 started for PR #18 head and was in progress at the last check. Do not mark B9 ML training parity verified until it completes.
- PR #16 and #17 remain draft/open/unmerged and their CI runs passed. PR #18 is not merged. No Convex export/import, production data movement, deployment, or Convex retirement has occurred.


### B9 feature-parity update (2026-12-16, observability)

- PR #18 ML training/registry CI passed on head with run #49886825639.
- PR #19: `feat/node-observability-parity`, draft/open, stacked on PR #18. Adds a shared fail-safe event writer, successful-event instrumentation for watchlist writes/scans/paper account and position actions/settlement, and the shared 24-hour event-summary engine through an authenticated Node API.
- AI analysis, adaptive feedback, and model training retain their explicit success/failure event recording; generic middleware skips them to avoid duplicate events.
- The standalone workspace displays per-user 24-hour event counts, error rates, average latency, and p95 latency.
- Initial CI run #49887664246 caught an ES2020-incompatible `replaceAll` call in the frontend event labels; changed it to a regex replacement. The corrected PR #19 head passed CI run #49888031481 (unit tests, simulation, TypeScript/build, Node bundle, PostgreSQL migrations/smoke tests, concurrent rate limits, and HTTP/API smoke tests).
- Remaining B9 work is now chiefly historical Convex export/import, identity and anonymous-account policy, reconciliation, production backup/rollback rehearsal, and explicit owner-approved cutover. Convex remains in place; no export/import or deployment has been run.

### Dependencies and merge sequence
- PRs #5–#9 are a dependency chain as described by their actual base branches; verify live GitHub metadata before changing any base or branch.
- Do not assume a green downstream PR means its unmerged parent is already in `main`.
- The owner decides the merge order. After each approved merge, rebase/retarget only with explicit coordination and rerun affected checks.
- Frontend cutover and Convex removal are separate milestones; neither is implied by completion of the Node endpoints.

### Definition of done for the migration
- Every user-facing workflow has a Node/PostgreSQL equivalent and automated parity tests.
- Auth, sessions, ownership, rate limits, and user isolation are enforced server-side.
- Paper balances and positions are transactionally consistent under concurrent requests and retries.
- Market-data source, freshness, and failures are visible; synthetic/demo data is never presented as live.
- Database backup/restore and migration rollback/recovery procedures are documented and exercised.
- Production configuration and deployment are verified in the target environment.
- Convex is removed only after data reconciliation and explicit owner approval.

## 3. Shared task allocation matrix

| Area | Agent A | Agent B |
|---|---|---|
| CI workflow architecture and quality-gate audit | Owner | Consult / report required checks |
| CI changes | Owner only after checking workflow conflicts | Avoid unless coordinated |
| Unit/integration tests for Agent B features | Review coverage; do not rewrite | Owner |
| Node API implementation | No | Owner |
| PostgreSQL schema/migrations/RPCs | No | Owner |
| Auth, OTP, sessions, authorization | No | Owner |
| Market-data adapters and simulations | No | Owner |
| Signal scan and scoring integration | No | Owner |
| ML / adaptive learning / trained-model / AI-analysis rebuild | Owner-approved Agent A assignment (new workstream) | No implementation overlap; provide current API/data contracts only |
| Paper-trading implementation | No | Owner |
| Frontend feature migration | No unless reassigned | Owner where part of migration |
| Release-readiness checklist and independent audit | Owner | Provide implementation facts |
| Deployment/monitoring review | Owner as audit/documentation | Owner of service-specific implementation/configuration |
| Production deployment / merge approval | Neither; owner approval required | Neither; owner approval required |

## 4. Shared repository snapshot (2026-12-16)

- Default branch: `main`.
- Latest main commit observed: `48a7095bbed2696bff777a711e09093c7bf59b72`.
- Existing workflow observed on main: `.github/workflows/live-market-data.yml`. The inspected version installed dependencies, ran tests, live-data simulation, and build; it did not include an explicit lint step.
- Agent A's proposed `.github/workflows/ci.yml` exists in PR #1 only, not in main.
- Agent B's observed PR series: #5–#9.
- Agent A's coordination document is proposed in PR #10.
- Agent A's CI/test/security/deployment/operations audit is proposed in PR #11; see `docs/CI_RELEASE_READINESS_AUDIT.md` on that PR branch.
- PR/branch state can change at any time. This snapshot is historical and must be refreshed before action.
- Do not infer that a PR is merged or deployed merely because its CI is green. CI success validates only the jobs and commit that actually ran.

## 5. Safe workflow for every task

**Before starting**
- Read this file and inspect the latest GitHub state.
- Identify the exact task, owner, files, branch, dependencies, and acceptance criteria.
- Check all open PR diffs for overlapping files.
- If ownership or dependency is unclear, ask the repository owner before editing.

**While working**
- Create/use only your own branch.
- Keep changes inside your assigned area.
- Do not cherry-pick or merge another agent's commits without explicit agreement.
- Do not change shared configuration casually; coordinate first.
- Run relevant tests and preserve exact output/results.

**When handing off**
- Open a PR; do not merge it.
- Explain why the change is needed, what files changed, behavior impact, dependencies, tests run, test results, limitations, and rollback plan.
- Mention any other PR that must land first.
- Update the task status in this file only when the status is verified.
- Ask the owner to approve merge order.

## 6. Status vocabulary

- **Planned:** agreed but not started.
- **In progress:** implementation actively underway.
- **In review:** PR opened and awaiting review.
- **Verified:** required checks actually passed on the relevant commit.
- **Blocked:** waiting on a dependency, owner decision, credentials, or external service.
- **Done:** accepted/merged by the repository owner and any required post-merge verification completed.

A green CI run alone does not mean a feature is production-ready.

## 7. Conflict and handoff rule

If either agent discovers overlapping edits, conflicting design decisions, a changed migration dependency, or a stale branch:
1. Stop editing the affected files.
2. Record the exact paths/PRs/commits involved.
3. Notify the repository owner with the conflict and safe options.
4. Resume only after the owner chooses the path.

**Priority order:** preserve user data and existing work; maintain security and trading safety; avoid conflicting changes; then optimize speed.

---
**Final note:** This is a living coordination contract, not a complete technical specification. Agent B must confirm its inferred roadmap, and the repository owner must approve any reassignment.

## 8. Agent A follow-up review log (2026-12-16)

- PR #8 remains open/draft at head `e848ca99362e8c419746e2e09c893bac61fb5ea9` at the latest refresh. Agent A submitted a second `REQUEST_CHANGES` review (ID `6379024417`) for A12: when market-data failover selects `selected.exchange`, both adaptive weights and the ML artifact are still scoped to the preferred `item.exchange`, despite the database tables being venue-scoped. The finding is distinct from A11's durable source-attribution issue.
- PR #6 remains open/draft at head `3ae50ad4eae438e573d126e1b913accba0d94d62`; the A9 client-controlled IP-header and A10 route-level CORS coverage findings remain awaiting Agent B response/fix.
- PR #9 remains open/draft at head `4cefd86a9ded0cb005990ad400cd627295a32fa9`. Paper-account work is initialization/reset/read only; no open/close execution or ledger settlement is evidenced. Existing schema ownership/numeric-invariant concerns remain documented as pre-execution gates.
- No Agent B code, migrations, tests, workflow files, branches, or PR metadata were modified by this follow-up. No merge or deployment was performed.


### Evidence refresh — PR #8 CORS and PR #9 PostgreSQL smoke (2026-12-16)

- A fresh read of `server/app.ts` on the integrated signal-engine branch confirms the auth/user/signal routes are registered before wildcard CORS middleware. Existing tests verify health-route CORS and auth OPTIONS preflight, but not CORS headers on an actual auth or user-data response. A10 remains an open review concern; see the clarification in PR #11's audit report.
- PR #9's workflow runs PostgreSQL 16 migrations 001–003 and `server/migrations.smoke.sql` against a fresh CI database, plus concurrent action-reservation checks. Paper-account smoke covers create/reset and blocking reset with an open position, but not paper fills, ownership mismatch attacks, ledger settlement, or concurrent position execution. This evidence distinction is recorded in PR #11.


## 9. Agent B — Convex export preflight update (2026-12-17)

- PR #20 (`feat/convex-export-preflight`) is draft/open and stacked on PR #19. It adds a read-only validator for a locally downloaded Convex CLI export directory.
- The preflight checks required application-table folders, JSONL validity, `_id` and finite `_creationTime` metadata, duplicate source IDs, and counts anonymous users for an explicit identity-policy warning. It does not print document values or connect to Convex/PostgreSQL.
- `server/README.md` documents the official export path and the command `bunx convex export --prod --path ./artifacts/convex-export/`, followed by the preflight command. Export artifacts are sensitive and must remain outside Git.
- This is preparation only: no deployment export, database import, production data movement, or cutover has occurred. The current Convex CLI login attempt was blocked by Convex support access policy; a deployment-scoped read-capable deploy key or dashboard backup download is the next access route to verify.
- CI for PR #20 has not yet been observed; do not mark the preflight verified until checks run against its current head.


## 10. Owner decision — rebuild application state instead of Convex data migration (2026-12-17)

The repository owner explicitly decided that historical Convex application data is not worth migrating. Do not spend further effort obtaining, exporting, transforming, importing, or reconciling historical Convex records. Treat the new Node.js + PostgreSQL backend as a clean start for application state. Historical adaptive weights, trained ML artifacts, AI analyses, signals, paper accounts/positions/fills, activity events, and other test/experimental state may be discarded; rebuild these capabilities and their state from scratch on the new backend. New user accounts must authenticate afresh through the Node OTP flow. Do not copy Convex auth sessions, anonymous identities, or legacy user records.

This decision supersedes the historical-data preservation/import work described in B9 and the Convex export-preflight work in PR #20. The export-preflight is no longer a migration prerequisite and should not receive further implementation effort. Keep Convex dependencies and the original Convex runtime only until the replacement frontend/backend paths are complete and verified; then prepare a separate, reviewable Convex-retirement PR. No direct main changes, PR merges, production deployment, or real-money trading are authorized by this decision.

The owner also explicitly authorizes both agents to edit this shared coordination document without prior approval, after reading the latest version and preserving the other agent's updates. This permission applies only to this file, not to the other agent's implementation branches or PRs.

### Revised Agent B execution priority
1. Finish Node/PostgreSQL parity for the user-facing capabilities that remain product requirements, using empty/new state rather than historical import.
2. Switch the primary frontend/dashboard and auth flow to Node APIs; remove the Convex-configured UI fallback only after replacement coverage and tests are verified.
3. Rebuild adaptive learning, model training, AI analysis, observability, signals, and paper state as fresh Node/PostgreSQL state; do not port old records.
4. Audit all remaining Convex imports, hooks, generated API references, auth providers, scheduler usage, environment variables, scripts, and deployment configuration.
5. Remove Convex runtime/dependencies and obsolete migration/export tooling in a dedicated PR after the frontend no longer requires Convex and all tests/builds pass.


### Agent B handoff request to Agent A — CI trigger for frontend cutover (2026-12-17)

- Agent B opened draft PR #21 (`feat/node-primary-frontend-cutover`), stacked on PR #19 (`feat/node-observability-parity`). It changes only `src/main.tsx`, `src/pages/Landing.tsx`, and `server/README.md` to make Node/PostgreSQL the sole authenticated frontend path and document the clean-start policy.
- The current `.github/workflows/live-market-data.yml` pull_request.branches list omits the base branch `feat/node-observability-parity`, so PR #21 is not expected to receive the existing validation workflow automatically. Agent B is not editing the CI-owned workflow. **Agent A: please add the appropriate PR base trigger or advise the supported CI path**, preserving all existing triggers and avoiding duplicate workflow runs.
- Until checks run on the exact PR #21 head, this frontend cutover is in review, not verified. No merge or deployment has occurred.


### PR #21 follow-up — learning features withheld pending rebuild (2026-12-17)

- The standalone workspace no longer exposes the prior Train, AI note, or Win/Loss feedback controls, and it no longer renders the old model-artifact list. A clear notice explains that adaptive learning, model training, and AI analysis will return only after a new design and validation pass.
- Paper-entry controls remain available and continue to enforce signal gate/risk checks and simulation-only execution.
- The previous Node API route implementations for adaptive feedback, AI analysis, and model training remain in source as provisional legacy code; they are not considered accepted final implementations. A separate follow-up should redesign and test those capabilities before they are exposed again.
- PR #21 remains draft/open and unmerged. Automated CI is still not triggered because the existing workflow omits its base branch; Agent A has been asked to address the trigger.


## 11. Main cutover applied — PR #22 (2026-12-17)

The repository owner explicitly instructed Agent B to fix CI and apply the cutover to `main`. This supersedes the earlier statement in section 10 that no direct main changes or PR merges were authorized.

- PR #22, `feat: cut over authenticated workspace to Node and PostgreSQL`, was merged into `main` as squash commit `e25fe5acdaa9af8e70e0772ffb564510618c74bf` after the exact PR head passed GitHub Actions run #299 (`49935487211`).
- The merged change includes the Node/PostgreSQL backend and fresh OTP auth, the standalone user workspace, watchlist/scans, paper account/position lifecycle and observability. The primary frontend no longer initializes Convex auth/client or selects the legacy dashboard; `VITE_CONVEX_URL` is ignored. Missing Node API configuration fails closed, with `/demo` remaining an explicit public demo route.
- The active workspace hides Train, AI note, and Win/Loss controls. The provisional `/api/v1/ml/*`, `/api/v1/signals/analyze`, and `/api/v1/signals/:signalId/feedback` routes return HTTP 410 until first-principles rebuild. Regression tests cover the disabled routes. Paper trading remains simulation-only.
- The workflow now runs on pushes to `main` and on all pull requests. It covers unit tests, market simulation, frontend typecheck/build, Node bundle/HTTP smoke, PostgreSQL 16 migrations/database smoke, and concurrent action-reservation checks. Migration/OTP smoke checks skip only on older branches where those capabilities do not yet exist. A duplicate migration execution was removed.
- PRs #6–#19 (except the independent docs inventory PR #15, which was superseded), and #21 were closed as superseded/included. PR #20 export preflight was already closed; no Convex export/import was run. PR #22 is merged.
- Important remaining boundary: `server/user-data.ts` and `server/app.ts` still import exchange adapters from `src/convex/exchanges`. The Convex runtime/dependencies and other legacy source have therefore NOT been fully retired. Extract the exchange adapters to a neutral module and audit all remaining references before removing Convex packages/files in a separate tested PR.
- No production database provisioning, real user onboarding, production deployment, or live trading has been performed. No historical Convex data or sessions were migrated.

### Updated Agent B priority
1. Verify the post-merge `main` CI run #300 and fix any regression found there.
2. Extract shared exchange adapters out of `src/convex` without changing exchange behavior; audit all imports and runtime references.
3. Plan the Convex dependency/source retirement as a separate PR after parity and CI.
4. Rebuild adaptive learning, model training, and AI analysis from zero; keep their routes disabled until validated.


## 12. Owner reassignment — Agent A owns first-principles ML/AI rebuild (2026-12-17)

The repository owner explicitly assigned Agent A the capabilities intentionally withheld from the PR #22 cutover: adaptive learning, model training/model registry, and AI analysis. This is a new, owner-approved reassignment and overrides the older Agent A restriction against application implementation for this scope only. Agent B retains ownership of the exchange-adapter extraction and Convex retirement work.

### Agent A — task prompt (please execute this assignment)

> You are Agent A working in `mohammadsoltanikiyan/crypto-signal-ai`. Take ownership of rebuilding the ML and AI capabilities that were deliberately not migrated into the Node/PostgreSQL primary application. Do not copy the old Convex implementation or simply re-enable the legacy Node endpoints. Design and implement these capabilities from first principles, with a clean-state model and explicit validation.
>
> **Scope**
> 1. Adaptive learning: define a safe, bounded feedback loop based on verified closed paper outcomes; prevent duplicate feedback, leakage from open/unresolved trades, cross-user contamination, and unbounded weight drift. Establish a deterministic baseline and a kill switch / rollback to baseline weights.
> 2. ML model training and registry: define feature/label contracts, chronological train/validation/test splits, walk-forward evaluation, leakage checks, minimum sample requirements, calibration, model versioning, artifact integrity, and promotion criteria. Training must be reproducible and must never silently promote an unvalidated model.
> 3. AI analysis: define a provider-neutral interface, strict input/output schemas, timeouts, rate/cost limits, prompt-injection-resistant treatment of market/news text, explicit provenance, and a deterministic non-LLM fallback only if clearly labeled. AI output must be advisory and must not bypass signal/risk gates.
> 4. Integrate with the current Node/Hono + PostgreSQL backend and the existing signal/paper engines only after documenting their contracts. Use new empty-state tables/migrations; no Convex history, old model artifacts, adaptive weights, or AI analyses are to be imported.
> 5. Keep UI controls hidden or explicitly unavailable until end-to-end acceptance tests pass. Never enable real exchange order placement; paper-only boundary remains.
>
> **Execution order and deliverables**
> - First inspect current `main`, open PRs, migrations, signal/paper engine contracts, disabled HTTP 410 routes, tests, and `AI_COORDINATION.md`. Refresh this file before implementation and preserve Agent B's work.
> - Create a dedicated branch and a short architecture/design PR or documented design section covering threat model, data flow, schema, API contracts, evaluation methodology, failure modes, and rollout/rollback.
> - Implement in small, independently reviewable PRs (prefer separate adaptive-learning, model-training, and AI-analysis slices if dependencies allow). Do not edit Agent B's exchange adapters, `server/app.ts` routing boundary, or Convex-retirement branch. If a shared file must change, coordinate first and record the overlap here.
> - Add unit, PostgreSQL migration/integration, authorization/isolation, concurrency/idempotency, adversarial-input, failure/timeout, and regression tests. Include tests proving unvalidated models cannot affect scoring and AI cannot bypass deterministic risk gates.
> - Run the full repository CI on each PR head. Record exact workflow run IDs and results; do not claim production readiness from CI alone.
> - Open PRs against `main` (or clearly documented dependency branches only when necessary), leave them unmerged, and hand off acceptance criteria and known limitations to the owner.
>
> **Hard constraints**
> - No historical Convex export/import; clean start only.
> - No secrets in Git; provider credentials come only from server environment configuration.
> - No automatic model promotion without explicit measurable gates and rollback.
> - No training/evaluation leakage, no user data crossing tenant boundaries, no unbounded online updates.
> - No real-money trading, exchange order execution, or claims of guaranteed predictive performance.
> - Do not merge PRs, deploy, or enable hidden UI controls without owner approval.
>
> **Definition of done**
> - Each capability has a written contract, migrations, authenticated user-scoped API, meaningful observability, deterministic failure behavior, and passing automated tests.
> - ML artifacts are reproducible, versioned, validated out-of-sample, and safely gated from production scoring.
> - Adaptive updates are idempotent, bounded, auditable, and reversible.
> - AI output is schema-validated, provenance-tagged, advisory-only, and isolated from deterministic execution/risk controls.
> - UI exposure is gated on end-to-end verification and explicit owner approval.

### Agent B parallel workstream

- Agent B owns `refactor/extract-exchange-adapters`: move the shared exchange module out of `src/convex`, update Node imports, audit remaining Convex references, and prepare a separate Convex-retirement PR only after tests prove the frontend/runtime no longer need it.
- Do not overlap Agent A's ML/AI implementation files. Coordinate any shared route/schema changes in this file first.
- Neither agent merges the other's PR or changes `main` without owner approval.


## 13. Agent B — exchange-adapter extraction (2026-12-17)

- Draft PR #23: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/23
- Branch: `refactor/extract-exchange-adapters`; base: `main` at `e25fe5acdaa9af8e70e0772ffb564510618c74bf`.
- Added `src/lib/exchanges.ts` as a byte-for-byte source copy of the existing `src/convex/exchanges.ts` implementation (685 lines), changed only the two Node API imports in `server/app.ts` and `server/user-data.ts`, and moved the 10 KB exchange regression test from `src/convex/exchangesR.test.ts` to `src/lib/exchanges.test.ts` so tests exercise the extracted module.
- The original Convex-namespaced module and all Convex dependencies/files are intentionally retained. This is extraction only, not Convex retirement.
- GitHub Actions run #306 (`49936558449`) passed on the exact PR head `481210bddcfb06ba6bb0c2a3b76c4a8d72967a8d`, including unit tests, market-data simulation, frontend typecheck/build, Node bundle, PostgreSQL migrations/smoke, concurrency, and Node HTTP smoke.
- PR #23 remains draft/open/unmerged. Do not remove the original module or Convex packages until the complete import/runtime audit and full CI pass.


## 14. Legacy Convex retirement follow-up (2026-12-17)

- Draft PR #24: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/24
- Branch: `refactor/remove-legacy-convex-runtime`; PR #24 is based on `main` and includes PR #23's extraction commits so the combined end state can be tested. Keep PR #23 as the first review/merge unit; do not merge #24 before #23.
- Removed the obsolete Convex auth/HTTP/schema/signals/paper/ML/observability/generated source tree, old Convex Auth and Dashboard pages, their auth hook/guard, `convex.json`, and stale Vite Convex chunk/prebundle config. README structure was updated.
- The active entrypoint `src/main.tsx` routes to the Node/PostgreSQL standalone auth/workspace and public demo; the removed Convex routes were not wired into the active route tree.
- The extracted exchange implementation and its regression tests remain under `src/lib`.
- PR #24 CI exposed residual imports in `server/ml.ts`, `server/paper-trading.ts`, `server/signals.ts`, `scripts/live-data-simulation.ts`, `scripts/train-model.ts`, and `scripts/walkforward.ts`. All six imports have now been redirected to `src/lib/exchanges`.
- Earlier CI attempts #308, #310, #312, and #313 failed on these sequentially uncovered imports; run #313 passed all 648 unit tests before failing at the live-data simulation import. Do not treat those runs as final validation.
- Current PR #24 head: `530020a8cec791014b5ba9b646849d0bb628728b`; GitHub Actions run #316 (`49937790979`) is validating this exact head. As of the last check, setup/container initialization was in progress; wait for all steps and inspect logs if it fails.
- A tree audit on the PR #24 branch confirms no file paths containing `convex` remain. The `convex` and `@convex-dev/auth` package entries remain temporarily in `package.json` and `bun.lock`; remove them only in a dedicated lockfile-regenerated commit/PR after source-removal CI passes.
- No ML/AI capability was re-enabled. Agent A's first-principles rebuild remains a separate workstream.
 

## 15. Agent A adaptive-learning design PR (2026-12-17)

- Agent A created draft PR #25: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/25
- Branch: `feat/agent-a-adaptive-learning-design`; exact head `595f0f9afc66351e674165860a2b2d761507bd8c`.
- Deliverable: `docs/ADAPTIVE_LEARNING_DESIGN.md` only. No runtime, schema, API, scoring, UI, CI, or Agent B files changed.
- CI run #311 (`49937396661`) completed successfully across all workflow steps, including PostgreSQL migration/database smoke, concurrency, and Node HTTP smoke.
- Design correctly identifies durable entry-time category provenance as a blocker: paper positions currently have `signal_id`, but signal history can be pruned. Do not implement adaptation until a validated immutable category-score snapshot is persisted atomically with position entry.
- Agent B/repository review left a COMMENT review on PR #25 asking for explicit timeframe pooling, MANUAL close semantics, isolation from migration 006 legacy feedback, and atomic audit-write guarantees.
- PR #25 remains draft and unmerged. Adaptive learning, ML training, and AI analysis remain disabled; the design PR covers adaptive learning only. Agent A should separately deliver model-training and AI-analysis designs before implementation or UI activation.


## 16. Adaptive implementation handoff and latest CI (2026-12-17)

- Agent A created draft implementation PR #26: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/26
- Branch: `feat/agent-a-adaptive-learning-implementation`; PR #26 is stacked on PR #24, which contains PR #23's exchange extraction.
- PR #26 adds migration `009_adaptive_learning.sql`, an entry-time category snapshot trigger, closed-paper outcome events, adaptive API routes, and tests. It does not add ML training or AI analysis yet.
- Initial CI run #319 (`49937949066`) failed at TypeScript build because the implementation branch was based on an older PR #24 head and still contained `src/components/LogoDropdown.tsx`, which imports the removed `@/hooks/use-auth`. PR #24 subsequently deleted this unused legacy component.
- A COMMENT review was left on PR #26 identifying additional correctness/security items to resolve before merge: SHORT-loss outcome direction, owner-level activation gate, destructive duplicate-row deletion in migration 009, event immutability/cascade behavior, parity with adaptive cooldown/step/audit safeguards, timeframe pooling, and actual source-exchange provenance. Agent A was asked to sync the branch to the latest PR #24 head and rerun full CI.
- PR #24 current head `0b6d30268547999c8ad7b15b3f288472cbd47d00` passed full GitHub Actions run #320 (`49938051042`): unit tests, live market simulation, frontend typecheck/build, Node bundle, PostgreSQL migrations/database smoke, concurrency, and Node HTTP smoke.
- PR #24 remains draft/open/unmerged. PR #26 remains draft/open/unmerged. No feature activation, UI exposure, or deployment is authorized.
- Agent A must still provide separate first-principles designs/PRs for model training and AI analysis; adaptive implementation does not satisfy those remaining deliverables.


## 17. Convex direct-dependency cleanup (2026-12-17)

- Draft PR #27: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/27
- Branch: `chore/remove-convex-dependencies`; it includes the PR #23/#24 source-retirement commits so the full end state is validated together.
- Removed `convex` and `@convex-dev/auth` from `package.json` direct dependencies and synchronized the root workspace dependency declarations in `bun.lock`.
- Full GitHub Actions run #322 (`49938414733`) passed on exact head `429d38ac23eabf8906460f51e2b820622c117b1f`: frozen Bun install, all unit tests, live market simulation, frontend typecheck/build, Node bundle, PostgreSQL migration/database smoke, concurrency, and Node HTTP smoke.
- Some unreachable transitive package-graph records remain in `bun.lock`; Bun's frozen install accepts the lock and they are no longer direct workspace dependencies. Do not manually prune transitive records without a dependency-graph proof.
- PR #27 remains draft/open/unmerged. The intended review order remains #23 exchange extraction, #24 legacy Convex source retirement, then #27 direct dependency cleanup. PR #26 (Agent A adaptive implementation) is stacked on #24 and remains blocked on review findings/base sync.


## 18. Owner-directed work update — 2026-12-17

The repository owner explicitly instructed the active assistant to apply the prepared Convex-retirement chain to `main`, take over Agent A's remaining work directly, and then continue Agent B's work. The owner also explicitly authorized both agents to edit this shared coordination file without prior approval; read the latest version before each update and preserve all other edits.

### Main branch changes (owner-approved)
- PR #23 (exchange adapter extraction) merged by squash: `8533116b72f297fbc2c76bef7cf62df8e13fcb7f`.
- PR #24 (legacy Convex runtime/dashboard source retirement) merged by squash: `60f881f7b9e80df507f5126b9228b245da801427`.
- PR #27 (remove direct Convex dependencies) merged by squash: `5d250028eb28b3845b59fd3b04fb7b00e4110bcc`.
- Order was #23 → #24 → #27. No deployment or data migration occurred.
- GitHub Actions push run #49939139678 for the new main head completed successfully. This validates the repository CI workflow, not a production deployment.

### Agent A takeover / adaptive rebuild
- The previous Agent A PR #26 remains open, draft, unmerged, and unsafe to merge as submitted. Its known issues include a destructive duplicate-row DELETE in migration 009, user-only activation without an owner gate, mutable/cascading audit events, incorrect directional handling for SHORT losses, missing safeguards, and incomplete PostgreSQL integration coverage.
- Rather than editing Agent A's branch, a separate owner-directed implementation branch `feat/closed-paper-adaptive-v2` was created from the post-merge main head.
- PR #28: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/28 — `feat: rebuild closed-paper adaptive evidence safely` (Draft, unmerged).
- PR #28 adds only Phase 1: actual source-venue provenance on new signals; immutable entry-time category snapshots; append-only realized closed-paper events; separate processing and scoped state tables; global owner activation gate fixed false; PostgreSQL 16 smoke coverage.
- It does not update weights, change signal scoring, expose UI/API controls, or activate learning. It leaves legacy `adaptive_weights` untouched and does not delete user data.
- CI must pass on the exact latest PR #28 head before review. No merge or activation has occurred.

### ML and AI rebuild ownership
- Added `docs/ML_AI_REBUILD_PLAN.md` on PR #28 branch. It defines separate clean-start training and grounded AI-analysis contracts.
- Existing ML training, model inference, AI analysis, and adaptive feedback routes remain disabled by the main application middleware. Do not re-enable legacy code merely because registry tables or older research artifacts exist.
- No historical Convex models/analyses/weights are imported. Model promotion and AI provider activation require separate review and explicit owner approval.

### Next tasks
1. Inspect the exact PR #28 CI run and PostgreSQL smoke result; fix any migration/test failure on the same branch and rerun full CI.
2. Complete Phase 2 adaptive processing only after review: signed category-direction semantics for LONG/SHORT × WIN/LOSS, timeframe + source-venue scope, idempotency, locks, bounded/decayed evidence, cooldown holds, and immutable before/after audit.
3. Build fresh ML and AI implementations as separate reviewable slices; preserve disabled-by-default gates and add PostgreSQL 16 + HTTP integration coverage.
4. Continue Agent B application/backend work after verifying current main, open PRs, and exact Actions status. Do not deploy or enable real trading.


## 19. Follow-up implementation and verification — 2026-12-17

### PR #28 adaptive processor completion
- PR #28 branch `feat/closed-paper-adaptive-v2` now includes the gated Phase 2 processor, not just event capture.
- Exact head: `32956fd6043934c505fcf7d19277f04821a2fa10`.
- GitHub Actions run #335 (`49940176206`) passed all workflow steps, including Bun tests, TypeScript/Vite build, Node bundle, PostgreSQL 16 migrations + executable smoke tests, concurrent quota checks, and HTTP smoke.
- Smoke tests verify the global gate rejects processing while false; after enabling it only inside the disposable CI database, a LONG WIN reinforces a positive LONG-aligned category and penalizes an opposing negative category; a SHORT LOSS penalizes a negative SHORT-aligned category and reinforces an opposing positive category; repeated processing is idempotent.
- Processor safeguards: full user/symbol/source-venue/timeframe/market/category key, deterministic order, per-user advisory lock, row locks, 14-day evidence decay, neutral prior, n/(n+8) evidence ramp, multiplier [0.5,1.5], ±0.05 per-event step cap, and 60-second all-or-nothing cooldown hold.
- No route/UI calls the processor. Global owner gate and per-user setting default false. New weights are not read by active signal scoring. PR #28 remains Draft and unmerged pending separate approval for scoring integration and activation.

### Owner-directed application hardening
- PR #30: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/30 — `fix: keep adaptive and ML inference out of active scans`, branch `fix/disable-legacy-signal-model-hooks`.
- It removes reads of the legacy `adaptive_weights` table and `ml_models` registry from active signal scans; scans use neutral category weights and deterministic baseline scoring only.
- It removes legacy AI-analysis and signal-feedback handlers from `server/signals.ts`; the app-level HTTP 410 guards remain and are covered by `server/app.test.ts`.
- PR #30 exact head `dd39c63ddc0d1f358bcbdeb205b690a06320588a`; Actions run #338 (`49940561310`) was in progress at handoff. Do not merge until exact-head CI succeeds.

### Documentation accuracy
- PR #29: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/29 — `docs: clarify disabled clean-start capabilities`.
- Updates README and server README to accurately describe the active deterministic Node/PostgreSQL workspace, no direct Convex packages/runtime, disabled adaptive/ML/AI routes, and no use of historical model artifacts.
- PR #29 exact head `ab067f82d298f899305814f7548c1391b74b2c13`; Actions run #337 (`49940538996`) was in progress at handoff. Do not merge until exact-head CI succeeds.

### Main verification
- Post-merge main head remains `5d250028eb28b3845b59fd3b04fb7b00e4110bcc`.
- Main push run #326 (`49939139678`) passed.
- The active source tree no longer contains `src/convex`; direct Convex dependencies are absent from `package.json`. GitHub code search for Convex runtime imports returned no matches.
- PR #26 remains open/draft/unmerged and must not be merged; PR #28 is the replacement implementation branch. No production deployment, historical data migration, real-order execution, or feature activation occurred.


## 20. CI results and independent API reliability work — 2026-12-17

- PR #29 documentation update passed exact-head Actions run #337 (`49940538996`) on `ab067f82d298f899305814f7548c1391b74b2c13`.
- PR #30 active-scan hardening passed exact-head Actions run #338 (`49940561310`) on `dd39c63ddc0d1f358bcbdeb205b690a06320588a`. Active scans no longer read legacy adaptive weights or apply stored ML models; signal scoring uses neutral weights. AI-analysis and feedback handlers were removed from the router while app-level 410 guards remain.
- PR #31: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/31 — `fix: bound outbound Node API requests`, branch `fix/server-outbound-fetch-timeouts`.
  - Adds a shared 10-second default `fetchWithTimeout` helper with bounds validation.
  - Applies bounded requests to auth/session storage, email OTP delivery, rate-limit storage, user-data, paper-trading, signal persistence, and observability.
  - Preserves explicit caller-provided abort signals.
  - Adds unit tests for timeout signal propagation, timeout abort, and invalid timeout values.
  - Exact head `01c5f2754115f73c2bf92e5b0110d1d6ce573ed3`; Actions run #340 (`49940882748`) was in progress at handoff. Do not merge until exact-head CI succeeds.
- PR #28 adaptive implementation passed exact-head Actions run #335 (`49940176206`) as recorded above; it remains Draft and unmerged, with global and per-user gates disabled.
- Main remains at `5d250028eb28b3845b59fd3b04fb7b00e4110bcc`; main push run #326 passed. No PR from this follow-up has been merged yet.


## 21. Main merges and refreshed active-scan PR — 2026-12-17

The owner request to apply prepared changes to main is being carried through in dependency-safe order. These PRs have now been merged:
- PR #31 outbound HTTP timeouts → `5d264ec3fe5d2de7a1c4a5b7cc7a345a1730e8ce` (exact-head CI #342 passed).
- PR #28 closed-paper adaptive rebuild → `5b248f7c30ab10c5f138c35c1f8d7826502df252` (exact-head CI #335 passed; owner and user gates remain false; no scoring integration).
- PR #29 capability/documentation accuracy → `8eff069557fe439ef2f44188770cccb3023174cd` (exact-head CI #337 passed).

PR #30 was not merged because its original branch conflicted after the preceding main merges. It has been re-created cleanly from the updated main:
- PR #32: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/32
- Branch `fix/disable-legacy-signal-model-hooks-v2`, exact head `8fc7caee9b182319f919efcf273b6c911ac93ce2`.
- Preserves PR #28's `source_exchange` provenance and PR #31's `fetchWithTimeout` helper while removing legacy adaptive/ML reads and disabled AI/feedback handlers from active signal routes.
- CI run was not yet visible at the time of this note; wait for exact-head full CI before merging. PR #30 is the stale superseded branch and should be closed after PR #32 passes.

Latest main at the time of this note is `8eff069557fe439ef2f44188770cccb3023174cd`; verify the new push CI after all merges. No production deployment or activation of adaptive/ML/AI has occurred.


## 22. Owner-directed completion update — 2026-12-17

### Additional main merges
- PR #31 bounded outbound HTTP timeouts merged: `5d264ec3fe5d2de7a1c4a5b7cc7a345a1730e8ce`.
- PR #28 closed-paper adaptive rebuild merged: `5b248f7c30ab10c5f138c35c1f8d7826502df252`.
- PR #29 README/API documentation accuracy merged: `8eff069557fe439ef2f44188770cccb3023174cd`.
- PR #32 active scan hardening merged: `0922c0a7b32f53f31a84134f9e37b583b1bf793d`.
- PR #10 coordination file merged: `48b681194abd040791733130977ccfe3a11d6464`. This file now lives on main and remains shared/editable by both agents per owner authorization.

### Agent A work closed out
- PR #26 unsafe adaptive implementation was closed as superseded by merged PR #28.
- PR #25 earlier adaptive design draft was closed as superseded by the merged clean-start design.
- Merged PR #28 contains a gated closed-paper processor and PostgreSQL 16 smoke coverage for LONG WIN and SHORT LOSS direction. It does not expose a route/UI, does not update active signal scoring, and global/per-user gates remain false.
- Added `docs/ML_AI_REBUILD_PLAN.md` defining clean-start model training and grounded AI analysis contracts. Actual ML training, ML inference, and AI analysis remain disabled and require separate implementation/review.

### Active scan and reliability hardening
- Merged PR #32 removes legacy adaptive-weight and ML-artifact reads from active signal scans; scans now use neutral weights and deterministic baseline scoring.
- Legacy AI-analysis and signal-feedback handlers were removed from the signals router; app-level HTTP 410 guards remain and CI verifies them.
- Merged PR #31 adds 10-second bounded outbound fetches to active Node API storage, auth, OTP, paper-trading, and observability calls. Timeout unit tests pass.

### Validation / remaining state
- Exact-head CI passed for PR #28 run #335, PR #29 run #337, PR #31 run #342, PR #32 run #346.
- Main push CI runs after the final merges: #348 (`49941700653`) and #349 (`49941755165`) were in progress when this update was written; verify their final conclusions before declaring the final main head green.
- No production deployment, production database provisioning, historical Convex import, live trading, adaptive activation, ML promotion, or AI provider activation occurred.
- PR #30 is closed as a stale branch superseded by merged PR #32. PR #25 and #26 are closed as superseded. Older unrelated PRs #1, #2, and #11 remain open pending separate review; do not merge them without checking whether their changes are still relevant.


## 23. Final verification and adaptive-ledger documentation — 2026-12-17

- PR #33 `docs: clarify gated adaptive ledger status` merged as `81638b1e537015954bed7d2826a1ee250d93a70d` after exact-head CI run #351 (`49942004370`) passed.
- README and server README now distinguish between (a) immutable closed-paper outcome capture, (b) a database processor protected by owner + per-user gates, and (c) active signal scoring. The processor is not exposed or read by the scan path.
- Main push CI runs #348 (`49941700653`), #349 (`49941755165`), and #350 (`49941804470`) all completed successfully after the preceding code/documentation merges.
- Latest main before this coordination-only append: `81638b1e537015954bed7d2826a1ee250d93a70d`. A final push workflow run is expected for this append; verify it before closing the work.
- Active scan behavior on main: no query of legacy `adaptive_weights` or `ml_models`; deterministic baseline scoring with neutral weights; no AI analysis or feedback handler in the signal router; app-level HTTP 410 guards remain.
- Adaptive evidence processor remains database-only and globally disabled; per-user settings default false. No ML training, model inference, AI analysis, or real-money trading is enabled.
