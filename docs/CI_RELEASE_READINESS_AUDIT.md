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
