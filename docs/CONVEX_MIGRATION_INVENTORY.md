# Convex Migration Inventory and Cutover Plan

**Snapshot date:** 2026-12-16  
**Purpose:** Record the remaining Convex dependencies and define a safe, verifiable path to PostgreSQL. This is an inventory and plan, not authorization to migrate production data, switch production traffic, or remove Convex.

## Current repository and PR state

The migration is being developed as stacked, unmerged PRs. At this snapshot:

| PR | Scope | State | Dependency |
|---|---|---|---|
| #5 | Independent Node market-data API | Open, not merged | `main` |
| #6 | PostgreSQL + email OTP auth | Draft/open, not merged | #5 |
| #7 | User data APIs and quotas | Draft/open, not merged | #6 |
| #8 | Node signal scan engine/API | Draft/open, not merged | #7 |
| #9 | Paper account initialization | Draft/open, not merged | #8 |
| #12 | Paper open/manual-close API | Draft/open, CI passed | #9 |
| #13 | Paper settlement, marks, stats/summary/fills | Draft/open, CI passed | #12 |
| #14 | Standalone Node-backed workspace | Draft/open, CI passed on implementation commit | #13 |
| #16 | Adaptive feedback and weight updates | Draft/open, CI passed | #14 |
| #17 | Node AI analysis and event recording | Draft/open, CI passed | #16 |
| #18 | Node ML model training/registry | Draft/open, CI passed | #17 |
| #19 | Node action observability and event summaries | Draft/open, CI pending | #18 |

PR #10 is the shared coordination document; PR #11 is the independent CI/release-readiness audit. No PR in this chain is merged. A green check validates only the commit and checks that actually ran.

## Convex schema inventory

The application schema currently defines these user-owned tables:

| Convex table | PostgreSQL destination | Current Node coverage | Remaining gap |
|---|---|---|---|
| `users` plus Convex Auth tables | `signaldesk_users`, `signaldesk_email_codes`, `signaldesk_sessions` | Email OTP login, session lookup/logout, standalone frontend auth | Existing account import, email verification/profile mapping, anonymous-account policy, forced re-authentication |
| `watchlist` | `watchlist` | List/add/remove; standalone UI | Historical ID mapping and import |
| `signals` | `signals` | Scan-one/scan-all, signal history/read, user-scoped win/loss feedback with canonical adaptive planning (PR #16) | Historical ID mapping and any remaining feedback/UI parity checks |
| `adaptiveWeights` | `adaptive_weights` | Read for scans; PR #16 adds atomic feedback-driven category updates using `planAdaptation` | Historical ID mapping, long-run parity, and model/retraining workflows |
| `mlModels` | `ml_models` | Read latest model for signal gate/list; PR #18 adds shared-pipeline training and append-only artifact writes (CI passed) | Historical artifact import and long-run parity validation |
| `paperAccounts` | `paper_accounts` | Create/reset and read | Full account/equity reconciliation and imported account history |
| `paperPositions` | `paper_positions` | Read, open, manual close, TP/SL/TIME settlement, mark update | Historical import, scheduler cadence, exhaustive parity for every legacy field |
| `paperFills` | `paper_fills` | Entry/exit write and per-position read | Historical import and full ledger reconciliation |
| `actionLog` | `action_log` | Atomic Node rate-limit reservations | Historical audit-log import and retention parity |
| `systemEvents` | `system_events` | PR #16 adaptation events; PR #17 AI-analysis success/failure events; PR #18 training events; PR #19 adds generic watchlist/scan/paper action events and shared 24h summaries (CI pending) | Historical event import and full production observability/retention parity |
| `aiAnalyses` | `ai_analyses` | Read history plus Groq/rule-based analysis generation and per-scope upsert (PR #17) | Historical import and long-term parity validation |

The PostgreSQL destinations are additive. Migration 002 creates empty user-data tables; it does not export or import existing Convex records.

## Frontend dependency inventory

The original `src/pages/Dashboard.tsx` still calls the following Convex functions:

- ML: `ml.listModels`, `ml.trainMetaModel`.
- Observability: `observability.getEventSummary`, `observability.listRecentEvents`.
- Paper: `paper.closePaperPosition`, `paper.getPaperAccount`, `paper.getPaperStats`, `paper.getPortfolioSummary`, `paper.listPaperPositions`, `paper.openPaperPosition`, `paper.resetPaperAccount`, `paper.settlePaperPositions`.
- Signals and research: `signals.addWatchlist`, `signals.analyzeWithAI`, `signals.getAdaptiveStats`, `signals.getCandlesAction`, `signals.getLiveQuotesAction`, `signals.giveFeedback`, `signals.listAnalyses`, `signals.listSignalHistory`, `signals.listSignals`, `signals.listWatchlist`, `signals.removeWatchlist`, `signals.runScanAction`, `signals.scanAllAction`.

PR #14 adds a separate Node-backed workspace used when `VITE_CONVEX_URL` is absent and `VITE_SIGNALDESK_API_URL` is configured. It does not replace the original Dashboard when Convex is configured. Do not remove the Convex provider or original route until every listed operation has a tested Node equivalent and the owner approves cutover.

## Data migration requirements

### Identity and references
- Convex document IDs are strings; PostgreSQL primary keys are UUIDs. Import must maintain an explicit mapping from every source ID to its destination UUID.
- Use each destination table's `legacy_convex_id` column (where defined) as an idempotency key. Verify column coverage before writing the importer; never assume every table already has it.
- Resolve foreign keys only through the completed ID map. In particular, paper positions must map their account and signal references to the correct user-owned destination rows.
- Preserve user ownership exactly. Reject orphan records, cross-user references, duplicate source IDs, and unresolved foreign keys instead of silently dropping them.

### Time and numeric fidelity
- Convex timestamps are millisecond numbers. PostgreSQL `*_at` columns intentionally use BIGINT; do not convert them to seconds or timezone-bearing timestamps during import.
- Preserve decimal quote amounts, quantities, fees, funding, PnL, stop/target prices, leverage, and margin without rounding beyond the source's actual stored precision.
- Preserve enum strings and version/provenance fields. Unknown values must be reported for explicit handling, not coerced to defaults.

### Authentication cutover
- Do not copy Convex session tokens into the Node session table. Node uses separately hashed HttpOnly session tokens; existing users must complete the Node email-OTP flow to establish a new session.
- Define how anonymous Convex users are handled before importing or retiring them. Do not silently convert anonymous identities into verified email accounts or merge them by guesswork.
- Map profiles and verified email state carefully; never import raw OTP values or session secrets.

### Paper-ledger reconciliation
For every user and market type, reconcile:
- paper account count, starting equity, cash quote, leverage cap and reset history;
- open and closed position counts, IDs, scope, side, entry/exit prices, quantity, notional, margin, fees, funding and realized/unrealized PnL;
- fill count and each ENTRY/EXIT fill's timestamp, price, quantity, fee, slippage, funding and outcome;
- sum of realized position PnL against the account cash movement, accounting for reserved/released margin;
- open-position state and mark values at the cutover snapshot.

Do not infer balances from position history if the source account snapshot is available. If a reconciliation difference exists, block cutover and produce a per-user/per-market report.

## Required import process

1. **Preflight:** inventory source table counts, schema versions, user counts, per-table indexes, scheduler state, and all outstanding Convex writes. Confirm destination migrations and constraints on an isolated PostgreSQL 16 database.
2. **Consistent snapshot:** pause or fence source writes for the migration window; export a consistent Convex snapshot. Record the snapshot timestamp and source counts.
3. **Transform:** validate the export, create the Convex-ID-to-UUID map, preserve millisecond timestamps, normalize only documented fields, and produce a rejected-record report.
4. **Import in dependency order:** users first; then watchlists/signals and related data; then adaptive weights/models/analyses/events/action logs; then paper accounts; finally paper positions and fills. Keep imports restartable and idempotent.
5. **Validate:** compare counts, ownership, foreign keys, time ranges, unique constraints, paper balances, open positions, closed PnL, and fills. Run application API smoke tests against the imported database.
6. **Cutover rehearsal:** on a non-production copy, exercise sign-in/OTP, watchlist CRUD, scan-one/scan-all, paper open/close/settle, stats, summaries, and fill history. Verify rollback to the untouched source snapshot.
7. **Owner-approved production cutover:** only after a successful rehearsal, a documented maintenance window, backups, rollback owner, and explicit repository-owner approval. Require users to re-authenticate through Node OTP.
8. **Post-cutover observation:** compare API errors, event rates, account balances, scan results, and paper fills. Keep Convex data read-only and available for rollback until the owner signs off.

## Exit criteria before Convex retirement

- Every frontend Convex operation has a Node equivalent or an explicitly removed product feature approved by the owner.
- All user data is imported and reconciled; there are no unresolved source IDs or orphan foreign keys.
- Auth, sessions, user isolation, rate limits, audit/observability, ML, AI analysis, and paper ledger parity are verified.
- Automated tests cover retry/concurrency behavior and the import is restartable.
- Backup/restore and rollback are rehearsed.
- Production API/database/email configuration is verified in the target environment.
- The owner explicitly approves the production cutover and later Convex removal.

**Current decision:** Convex remains required for the original Dashboard and several workflows. No export/import has been run, no production data has been copied, and no Convex dependency should be removed.
