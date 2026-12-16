# AI Coordination & Work Ownership

**Repository:** `mohammadsoltanikiyan/crypto-signal-ai`  
**Last updated:** 2026-12-16  
**Purpose:** Let multiple ChatGPT agents work independently without overwriting, duplicating, or disrupting each other's work.

## 1. Golden rules

1. **Never push directly to `main`.** All changes must be on a dedicated branch and submitted as a Pull Request.
2. **Do not edit, revert, rebase, force-push, close, or merge another agent's branch or PR** unless the repository owner explicitly asks for it.
3. Before starting work, inspect the latest `main`, open PRs, branch heads, and recent Actions runs.
4. Work only inside the scope assigned below. If a task crosses ownership boundaries, stop and coordinate first.
5. Prefer additive changes. Preserve existing behavior and compatibility unless a migration plan explicitly authorizes a change.
6. Never overwrite a file that another agent is actively changing. If ownership is unclear, leave it untouched and ask the repository owner.
7. Do not claim tests passed unless the relevant CI job or local command actually ran and its result was inspected.
8. Do not commit secrets, tokens, private keys, or production credentials. Never enable real-money/live trading as part of routine development.
9. Keep PRs small, independently reviewable, and explicit about dependencies, changed files, tests, and rollout safety.
10. The repository owner is the final decision-maker. No agent may merge a PR without the owner's explicit approval.

## 2. Agent identities and ownership

### Agent A — ChatGPT (this conversation)

**Role:** CI, quality gates, independent release-readiness review, and coordination documentation.

**Work already performed:**
- Created branch `chore/production-readiness-phase-2-4`.
- Added `.github/workflows/ci.yml` to that branch. It installs dependencies with the frozen Bun lockfile and runs ESLint, `bun test`, and the production TypeScript/Vite build.
- Opened draft PR #1: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/1
- The CI run associated with that PR was reported successful after its GitHub Actions result was inspected.
- No application runtime, authentication, database, market-data, or trading code was changed by that CI PR.

**Current status / important caution:**
- At the latest inspection, `main` was at `48a7095bbed2696bff777a711e09093c7bf59b72`.
- The CI branch was **1 commit ahead and 7 commits behind** `main` and had diverged.
- PR #1 is still open and must **not** be merged or blindly rebased. Treat it as a historical proposal until it is safely reconciled with current CI workflows and the repository owner's approval.
- A separate coordination branch, `docs/ai-coordination`, is being used for this document only.

**Assigned scope going forward:**
- Review CI/workflow coverage and quality gates without disrupting other agents' application work.
- Identify duplicate or missing checks and propose a safe, minimal CI integration.
- Review release-readiness and deployment/monitoring gaps as an audit first; do not change application or infrastructure files owned by another agent.
- Keep this document current when the repository owner approves a scope/status update.

**Explicitly out of scope unless reassigned by the owner:**
- Node API implementation, PostgreSQL schema/migrations/RPCs, authentication/session/OTP, user data migration, frontend migration, market-data adapters, signal scans, paper account/position/fill logic, ML/trading engines, and any live trading execution.
- Do not edit files in those areas while another agent is working on them.

### Agent B — Other ChatGPT session (repository owner should confirm identity)

**Role:** Independent application/backend migration work currently represented by the open PR series below. This document does not assume access to that session's private conversation or internal plans.

**Observed active work (from GitHub PR descriptions at the time this file was prepared):**
- PR #5 — independent Node market-data API: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/5
- PR #6 — PostgreSQL-backed email authentication and user-data APIs: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/6
- PR #7 — atomic PostgreSQL action rate limits: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/7
- PR #8 — authenticated signal scans through Node/PostgreSQL: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/8
- PR #9 — safe PostgreSQL paper-account initialization: https://github.com/mohammadsoltanikiyan/crypto-signal-ai/pull/9

**Ownership boundary:** Agent A must not modify the application/backend areas covered by these PRs, their branches, or their dependent migration chain. Agent B should likewise avoid modifying Agent A's coordination documentation or CI-only branch unless explicitly coordinated.

**Important:** PR descriptions indicate a staged dependency chain. Preserve each PR's stated prerequisites and do not merge, retarget, reorder, or squash the chain on behalf of either agent.

## 3. Shared repository snapshot (2026-12-16)

- Default branch: `main`.
- Latest main commit observed: `48a7095bbed2696bff777a711e09093c7bf59b72`.
- Existing main workflow observed: `.github/workflows/live-market-data.yml`, which runs dependency installation, tests, live-data simulation, and build. The inspected version did not include an explicit lint step.
- The CI workflow proposed by Agent A is in PR #1 only; it is not part of `main` unless and until the owner approves and merges it.
- Open PRs #5–#9 describe the active backend migration sequence. Their current status and head commits must be rechecked before any future work; this snapshot is not a live status feed.

## 4. Safe operating procedure for every agent

Before coding:
- Read this file.
- Fetch the latest `main` and inspect open PRs and workflow runs.
- Check whether the target files are already modified in an open PR or another branch.
- Announce the exact file paths and scope in the relevant PR description.
- If ownership conflicts, do not proceed.

During coding:
- Use a new branch from the latest appropriate base.
- Avoid touching files outside the declared scope.
- Do not force-push or rewrite another agent's history.
- Run the relevant tests and report exact commands/results.

Before handing off:
- Open a PR; do not merge it.
- List changed files, behavior changes, test evidence, known limitations, and dependencies.
- State clearly whether CI actually passed.
- Update this document only when the owner approves a coordination/status change.

## 5. Handoff note

This file is a coordination contract, not a technical specification and not authorization to change another agent's work. If the two sessions disagree, pause and ask the repository owner to decide. **Isolation and preservation of existing work take priority over speed.**
