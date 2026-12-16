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

### Agent A — ChatGPT in this conversation

**Identity / mission:** Independent quality, CI, verification, release-readiness, and coordination agent. I do not have direct access to Agent B's private ChatGPT conversation or intentions; my knowledge of its work comes from GitHub-visible branches and PR descriptions.

**Work completed by Agent A:**
- Created branch `chore/production-readiness-phase-2-4`.
- Added `.github/workflows/ci.yml` on that branch. It installs dependencies using the frozen Bun lockfile, runs ESLint, `bun test`, and the TypeScript/Vite production build.
- Opened draft PR #1: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/1
- The GitHub Actions run associated with PR #1 was inspected and reported successful.
- No application runtime, authentication, database, market-data, or trading code was changed in that PR.
- Created this coordination document on branch `docs/ai-coordination` and opened draft PR #10: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/10

**Current status / warning:**
- At the latest recorded inspection, `main` was at `48a7095bbed2696bff777a711e09093c7bf59b72`.
- Branch `chore/production-readiness-phase-2-4` was 1 commit ahead and 7 commits behind `main` (diverged).
- PR #1 is not merged. Do not merge or blindly rebase it; re-evaluate the current workflow architecture first.
- Branch `docs/ai-coordination` was created from the observed `main` head and contains only this document.

**Agent A — detailed work plan and ownership:**

| Work package | Tasks | Status / boundary |
|---|---|---|
| A1. CI inventory | Inspect all workflows, triggers, jobs, permissions, caching, lockfile behavior, concurrency, and duplicate work. | Planned; read-only audit first. |
| A2. CI quality gates | Ensure lint, unit tests, type-check/build, market-data simulation, and existing backend checks are covered without duplicate or conflicting workflows. | CI-only changes; coordinate before touching workflows already owned/actively changed by Agent B. |
| A3. Test evidence | Review what tests actually cover; separate unit, integration, PostgreSQL, HTTP, public exchange smoke, simulation, and deployment checks. Identify gaps without rewriting Agent B's tests. | Audit/report first; test infrastructure only in Agent A-owned files after coordination. |
| A4. Release-readiness audit | Produce a checklist for security, configuration, migrations, data integrity, rollback, error handling, rate limits, observability, and operational readiness. | Documentation/review only unless owner assigns implementation. |
| A5. Deployment readiness | Inspect deployment configuration and document required environment variables, build/start commands, health checks, migration order, rollback, and hosting prerequisites. | No production deployment, secret changes, or edits to Agent B's server/deployment files without approval. |
| A6. Monitoring and operations review | Define useful health indicators, service availability, API latency/error rate, exchange-data freshness, job failures, database health, and alerting expectations. | Design/recommendations first; do not instrument Agent B's code without agreement. |
| A7. Documentation and handoff | Maintain this file, record decisions, test evidence, ownership boundaries, and unresolved blockers. | Owned by Agent A, with changes reflecting both agents' agreed status. |
| A8. Independent final review | Review completed PRs for regressions, missing tests, unsafe defaults, migration hazards, and consistency with documented behavior. | Review only; do not modify the author's branch. |

**Agent A explicitly does NOT own these implementation areas while Agent B is working on them:**
- Node/Hono API routes, server runtime, API clients, and server bundling.
- PostgreSQL schema, migrations, SQL RPCs, transactions, indexes, advisory locks, and database smoke tests.
- Authentication, OTP/email delivery, sessions, cookies, authorization, user scoping, and user-data migration.
- Exchange adapters, market-data ingestion, quotes, candles, failover, data-quality decisions, and live-data simulation implementation.
- Signal scanning endpoints, scoring engine, watchlist execution, signal persistence, adaptive weights, and ML integration.
- Paper accounts, positions, fills, ledger, and paper-execution behavior.
- Frontend migration or application UI changes unless the owner explicitly reassigns that area.

### Agent B — the other ChatGPT session

**Identity / mission:** Application feature and backend migration implementation, based on the GitHub-visible work below. Agent B should update this file or its PR descriptions if its actual plan differs.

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

**Agent B ownership boundary:** Agent A must not edit Agent B's implementation files, PR branches, migration chain, or tests. Agent B should not modify Agent A's coordination file or CI-only branch unless explicitly agreed. Both agents may read each other's work for review.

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
| ML/trading application logic | No | Owner |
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