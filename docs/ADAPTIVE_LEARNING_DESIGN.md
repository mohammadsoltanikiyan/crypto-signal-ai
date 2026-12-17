# Adaptive Learning — First-Principles Design

**Owner:** Agent A  
**Status:** Design proposal; implementation and activation are not authorized by this document alone.  
**Base:** Node.js + PostgreSQL clean-start cutover on `main`  
**Scope:** Adaptive learning from verified, closed paper-trading outcomes only.

## 1. Goals and non-goals

Build a deterministic, bounded, explainable feedback loop that improves future signal-category weighting using only realized outcomes from this user's own closed paper positions.

This work does not:
- import Convex history, legacy adaptive weights, old signal feedback, or trained artifacts;
- learn from open positions, unrealized PnL, unresolved trades, market-only labels, or user-entered win/loss claims;
- train or promote ML models (separate workstream);
- generate AI analysis (separate workstream);
- place real exchange orders or change paper-trading risk gates;
- expose UI controls before end-to-end validation and owner approval.

## 2. Source of truth and eligibility contract

The authoritative outcome source is `paper_positions`, not `signals.feedback`.

A candidate position is eligible only when all conditions hold:
1. `status = 'CLOSED'` and `closed_at` is a positive timestamp.
2. `pnl_quote` is finite (not NULL, NaN, or ±Infinity).
3. `outcome` is one of the persisted close outcomes: `TP`, `SL`, `TIME`, or `MANUAL`.
4. The row is scoped to the authenticated user and a supported market scope.
5. The position has a trustworthy link to its originating signal and a valid category-score snapshot for the same user, symbol, exchange, timeframe, market type, and side.

Classification is deterministic:
- `pnl_quote > 0` → WIN
- `pnl_quote < 0` → LOSS
- `pnl_quote = 0` → NEUTRAL; record the event for audit/idempotency but do not increment win/loss evidence.

Open positions, marks, unrealized PnL, rejected entries, missing/stale quotes, missing candle data, and positions without verifiable signal/category provenance never update weights.

**Provenance risk to resolve before implementation:** signal history is currently bounded and old signal rows may be deleted. A position's `signal_id` alone may therefore not guarantee a durable category snapshot. The implementation must persist an immutable, validated category-score snapshot and signal provenance on the paper position at entry (or use an equally durable append-only source) before relying on it for adaptation. This must be coordinated with the paper-position owner; do not silently infer categories from current market data.

## 3. Data flow

1. Paper position closes through the existing atomic Node/PostgreSQL paper lifecycle.
2. A server-side adaptation processor queries newly closed, eligible positions for the authenticated user. It never accepts a caller-supplied outcome, PnL, user ID, category list, or weight delta.
3. The processor validates the closed position, signal/provenance snapshot, scope, finite values, and close timestamp.
4. It derives WIN/LOSS/NEUTRAL from realized `pnl_quote`, then creates an immutable, idempotent feedback event keyed by `position_id`.
5. It updates only the matching user's scope/category state in a single PostgreSQL transaction, under deterministic advisory locks.
6. It writes an audit event containing the source position, derived outcome, evidence delta, before/after multiplier, algorithm version, and decision reason.
7. Signal scans read only the user's active adaptive state for the exact source exchange and market type. If the state is missing, disabled, stale, malformed, or unavailable, scans use neutral baseline weights.

Processing may be user-triggered initially; it must be safe to retry. A later background worker can call the same idempotent processor without changing the math or trust boundary.

## 4. Proposed storage model

Use new, additive tables rather than reusing the legacy `signals.feedback` writer contract.

### `adaptive_feedback_events` (append-only)
- `id`, `user_id`, `position_id` (unique per user), `signal_id` (nullable only for audited ineligible records if justified), `symbol`, `exchange`, `timeframe`, `market_type`, `side`
- `outcome` (WIN/LOSS/NEUTRAL), `realized_pnl_quote`, `closed_at`, `category_snapshot`, `algorithm_version`, `processed_at`
- Unique constraint on `(user_id, position_id)`; immutable after insert.

### `adaptive_weight_state` (derived, rebuildable)
- `user_id`, `symbol`, `exchange`, `market_type`, `category`
- bounded evidence counters / decayed evidence, `last_event_at`, `version`, `updated_at`
- unique key on full scope plus category; no cross-user/global pooling.

### `adaptive_control_state`
- per-user enabled/disabled kill switch and explicit baseline version;
- disabled by default until acceptance and owner approval;
- reset/rollback returns effective weights to neutral baseline without deleting the immutable event audit.

Exact column types, constraints, indexes, RLS, and service-role RPC contracts will be finalized in the implementation migration after review of current schema and paper-engine contracts.

## 5. Adaptation math and safeguards

The existing pure helper in `src/engine/adaptive.ts` provides a candidate mathematical baseline (time decay, prior shrinkage, evidence ramp, continuous significance gate, bounded multiplier, cooldown, and explainability). It is not accepted automatically: it was designed around manually recorded signal feedback, so its assumptions must be revalidated against closed paper-position outcomes before reuse.

Proposed initial policy:
- neutral prior and multiplier = 1.0;
- evidence is scoped by user + symbol + actual source exchange + market type + category;
- only one event per closed position;
- bounded multiplier range and bounded per-event step, enforced in the pure engine and database contract;
- decay by event age, with explicit versioning;
- minimum data-quality and provenance checks before any event can affect state;
- cooldown is a hold/defer decision, never silent event loss;
- deterministic ordering by `closed_at`, then stable position ID for replay;
- no automatic global pooling and no transfer between SPOT/FUTURES or exchanges;
- kill switch immediately forces neutral weights; rollback can rebuild state from immutable events using a pinned algorithm version.

The precise constants (half-life, prior strength, evidence ramp, significance threshold, maximum step, cooldown, multiplier bounds) are configuration/versioned design decisions. They must be justified by deterministic simulations and sensitivity tests, not tuned against the same outcomes used to claim performance.

## 6. API contract (proposed)

A new authenticated Node API surface will:
- expose current user's adaptive status and scoped effective weights;
- request processing of eligible closed paper outcomes (bounded batch size);
- expose an audit/history view for the user's own processed events;
- allow an owner-approved per-user kill-switch/reset-to-baseline operation.

The server derives identity exclusively from the verified HttpOnly session. No endpoint accepts user ID, outcome, PnL, category evidence, or arbitrary weight values from the client. All database mutations use service-role-only, security-definer RPCs with fixed `search_path`, strict validation, RLS on tables, and revoked direct table access. Requests are rate-limited and idempotent.

**Routing coordination required:** `server/app.ts` is explicitly outside Agent A's ownership boundary, and Agent B owns the existing backend routing/retirement work. Before adding a route mount or changing a shared signal/paper route, coordinate the exact file and branch with the repository owner and Agent B. This design PR therefore does not modify route registration.

## 7. Security and threat model

| Threat | Required control |
|---|---|
| Client forges win/loss or PnL | Derive exclusively from persisted closed paper position |
| User submits another user's position ID | Query and mutate with server-derived user ID; composite ownership checks |
| Duplicate/replayed requests | Unique `(user_id, position_id)`, transaction locks, idempotent response |
| Concurrent processors | Advisory locks in stable key order; row locks; atomic event + state write |
| Open/unresolved trade leakage | Require CLOSED status and finite realized PnL; never use mark/unrealized fields |
| Deleted or mismatched signal provenance | Durable entry-time snapshot; exact scope matching; fail closed |
| Cross-venue or cross-market contamination | Full-scope keys include user, symbol, source exchange, market type, category |
| Unbounded weight drift | Neutral baseline, per-event step cap, multiplier bounds, bounded evidence, replay |
| Poisoned/low-quality outcomes | Paper-only verified close lifecycle; no manual labels; anomaly checks and audit |
| Database compromise via RPC misuse | Service-role-only functions, strict inputs, fixed search path, least privilege |
| Silent model/risk bypass | Adaptive layer changes category weights only; cannot alter signal gates, risk checks, sizing, or execution rules |

## 8. Failure behavior and observability

- If auth, database, provenance, or event processing is unavailable, return a stable error and do not partially update state.
- Event insert, weight-state update, and audit write must commit or roll back atomically (audit delivery may not be silently dropped).
- A duplicate position returns the prior processing result and causes no second update.
- A stale state version causes a bounded retry/re-read, never last-write-wins overwrite.
- Missing provenance or unsupported outcome is recorded as ineligible where safe, with a reason; it never becomes a loss by default.
- Record counts processed/ignored/duplicate/failed, processing duration, algorithm version, and scoped failure reason without logging secrets or unnecessary market/user data.

## 9. Validation and acceptance plan

Before enabling adaptation:
1. Pure unit tests: neutral prior; positive/negative/zero PnL; decay; shrinkage; bounds; maximum single-event step; cooldown; deterministic replay; malformed values.
2. PostgreSQL migration tests: constraints, indexes, RLS, revoked grants, service-role-only RPCs, immutable events.
3. Lifecycle integration tests: TP/SL/TIME/MANUAL closes; open-position rejection; no-data and mark-only exclusion; missing signal/snapshot exclusion.
4. Security tests: cross-user IDs, forged body fields, mismatched signal scope, source-exchange mismatch, replay and duplicate delivery.
5. Concurrency tests: simultaneous processing of the same position and different positions in the same scope; exactly-once evidence effect.
6. Rebuild tests: recompute state from immutable events in deterministic order and match stored state; kill-switch and rollback return neutral baseline.
7. Regression tests: existing signal scan and paper risk gates remain unchanged; adaptive state cannot bypass deterministic gates.
8. Full repository CI on the exact PR head, plus PostgreSQL 16 smoke/integration tests.

Initial rollout is disabled-by-default and shadow-only: compute and audit proposed multipliers without changing signal scores. After sufficient verified paper outcomes and owner review, a separate explicit approval is required to allow bounded adaptive weights into scoring. UI remains hidden/unavailable until end-to-end acceptance and owner approval.

## 10. Rollout and rollback

- Phase A: schema + pure engine + shadow event processing; no scoring effect.
- Phase B: deterministic replay and offline simulation against chronological closed-paper outcomes.
- Phase C: opt-in, per-user activation only after explicit owner approval; kill switch defaults to neutral immediately.
- Rollback: disable adaptation, force multiplier 1.0, preserve immutable feedback events, and rebuild derived state from a pinned algorithm version. No paper positions, fills, balances, or signal records are rewritten.

## 11. Ownership and file boundaries

Agent A owns the new adaptive-learning design, pure adaptive math, additive adaptive-specific migrations/RPCs, and new isolated tests/modules after this design is accepted.

Agent B retains ownership of exchange adapters, Convex retirement, paper execution/settlement implementation, and existing shared routing files. Any need to add entry-time provenance to paper positions or mount a new API route must be coordinated before editing the shared files.

No UI, live-trading, deployment, merge, or production activation is included.
