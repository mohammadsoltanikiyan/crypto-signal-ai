# Closed-Paper Adaptive Learning Rebuild

**Status:** Phase 1 provenance capture plus Phase 2 gated processor implementation. Scoring integration and activation remain intentionally disabled.
**Runtime:** Node.js + PostgreSQL clean-start architecture.
**Activation:** Globally disabled; no API or UI can enable it.

## Trust boundary

The only outcome source is a paper position that transitions from `OPEN` to `CLOSED` inside PostgreSQL. The database derives WIN/LOSS/NEUTRAL from finite realized `pnl_quote`; no client-supplied outcome, PnL, category list, or user ID is accepted.

A category snapshot is captured before a paper position is inserted. It is eligible only when the linked signal matches the same user, symbol, preferred exchange, actual source exchange, timeframe, market type, and side. If the market-data failover venue differs from the paper position venue, the snapshot is deliberately omitted. The paper execution venue must not be silently relabeled to make provenance appear valid.

The snapshot is immutable. A closed-position transition creates one immutable event keyed by `(user_id, position_id)`. Event facts have no cascading foreign key to operational signal/position rows, so deleting or pruning those rows cannot erase the audit.

## Directional outcome semantics

Category scores are signed contributions to directional signal selection. For a category score:
- positive score supports LONG;
- negative score supports SHORT.

For a WIN, a category is reinforced only when its signed contribution aligned with the trade side. For a LOSS, that same aligned contribution is penalized. Opposing contributions invert that interpretation. This avoids the SHORT-loss inversion in which a negative score was accidentally rewarded for a losing SHORT.

Any eventual processor must persist the category score, trade side, realized outcome, and effective category outcome for audit. Zero-PnL closes are NEUTRAL and never change evidence.

## Scope and safeguards for Phase 2

Any future derived weight key must include user, symbol, actual source exchange, timeframe, market type, and category. No cross-user, cross-symbol, cross-venue, cross-timeframe, or SPOT/FUTURES pooling is allowed by default.

Before activation, the processor must have:
- deterministic ordering and idempotent event handling;
- transaction/advisory locks for concurrent processors;
- a neutral prior, bounded multiplier, and bounded per-event step;
- evidence ramp and decay with versioned constants;
- cooldown as a deferred/held event, never dropped evidence;
- before/after multiplier, effective outcome, algorithm version, and reason in an append-only audit;
- PostgreSQL 16 integration tests for LONG/SHORT × WIN/LOSS, neutral PnL, missing/mismatched provenance, duplicate closes, concurrent processing, and user isolation;
- a server-wide owner-controlled gate and a separate per-user opt-in.

Migration 009 does not delete or rewrite the legacy `adaptive_weights` table. It creates separate clean-start tables and an immutable evidence ledger. The owner gate is inserted as false and no route is provided to turn it on.

## Phase 2 processor contract

The migration includes a service-role-only processor, but the application does not expose a route or UI for it. It requires both the database-wide owner gate and a per-user opt-in row. Both default to false; no API can modify the owner gate.

For each signed category contribution, alignment is computed from category score and trade side:
- score > 0 aligns with LONG;
- score < 0 aligns with SHORT.

A winning trade reinforces aligned categories and penalizes opposing categories; a losing trade does the reverse. This makes SHORT losses symmetric with LONG losses and avoids rewarding a negative contribution that supported a losing SHORT.

The deterministic first version:
- decays stored evidence with a 14-day half-life;
- shrinks the win rate toward a 0.5 prior with five pseudo-observations;
- ramps the effect by n/(n+8);
- targets a multiplier in [0.5, 1.5];
- caps each update to ±0.05 from the prior multiplier;
- defers the whole event for 60 seconds if any category scope is cooling down, so no partial category updates occur;
- records before/after counts, multipliers, effective outcome, signed score, reason, and algorithm version in an append-only audit.

The processor keys state by user + symbol + actual source exchange + timeframe + market type + category, locks per user and per row, and processes events in deterministic close-time/position order. PostgreSQL smoke tests exercise LONG WIN and SHORT LOSS direction, owner-gate rejection, idempotency, and immutable snapshots/events/audits.

This is not yet a production learning feature: no scoring reader consumes the new state, no UI/API exposes it, and the owner gate remains false. Do not activate or wire it into signal scoring until further validation and explicit owner approval.

## Phase 1/2 implementation boundary

Migration `009_closed_paper_adaptive.sql`:
- records the actual market-data source exchange on new signals;
- captures a verified entry-time category snapshot;
- protects the snapshot and event ledger from mutation;
- records one realized closed-paper event;
- stores separate processing state and scoped derived-weight tables for a future processor;
- leaves both global and user activation disabled.

These phases do not change signal scoring or existing adaptive-weight reads, ML inference, AI analysis, paper risk, or real trading. They do not import historical Convex data.
