# Research evaluation and activation governance

## Stage 1 — Economic ML evaluation

The economic evaluator consumes only trades emitted by a walk-forward/out-of-sample fold.
Every trade carries its training cutoff and validation interval. Training must end strictly
before validation begins; entry and exit must both be inside that validation interval.
Overlapping positions are rejected to avoid accidental compounding of simultaneous exposure.

Returns are directional (LONG/SHORT), compounded against starting equity, and charged
round-trip fees and slippage (both configured per side). Reports include gross/net return,
fee and slippage drag, maximum peak-to-trough drawdown, profit factor, and BULL/BEAR/NEUTRAL
subsets. No profitability claim is valid without real, timestamped OOS predictions and
market prices. Missing data must not be replaced with synthetic performance.

## Stage 2 — AI quality evaluation

The deterministic audit checks evidence-field references against the persisted signal schema,
flags numeric claims not present in the signal facts, records latency, estimates provider cost
when token counts and pricing are supplied, and compares repeated outputs with a token-set
similarity score. This is a screening metric, not proof of semantic truth: human review is
still required for qualitative interpretations and fabricated non-numeric statements.

## Stage 3 — Independent research workbench

The workbench is read-only and scoped to the authenticated user. It may display persisted
research candidates, walk-forward summaries, AI audit records, and model/prompt versions.
It must not expose write, promotion, scoring, or live-trading controls. Research records
must never be queried by the live signal scoring path.

## Stage 4 — Three independent activation decisions

All decisions default to DENIED and are deliberately independent:

1. **ML training API availability** — whether model-training and candidate-generation API endpoints may be exposed. Read-only research history remains separate.
2. **ML scoring integration** — whether a separately reviewed ML artifact may influence signal scoring.
3. **AI analysis activation** — whether the AI provider may be called and its output shown.

Granting one decision never grants either of the others. Each requires explicit owner approval,
a documented change, tests, and a separate review. Until then, all three remain DENIED.
No secret, deployment variable, or model artifact alone constitutes approval.

## Current approval state

| Decision | State |
|---|---|
| ML training / candidate-generation API availability | DENIED |
| ML scoring integration | DENIED |
| AI analysis activation | DENIED |

The authenticated read-only research-history endpoints are available for viewing existing records; they do not train models or generate/persist candidates. The ML training and candidate-generation API remains DENIED.

The research-only AI evaluation CLI uses its own two-key gate (`AI_RESEARCH_EVAL_ENABLED` and `AI_RESEARCH_EVAL_OWNER_APPROVED`). It is not the production AI-analysis API and cannot affect signal scoring or trading.

This document is a governance record, not a production activation switch.


## Research-only execution

- `bun run ml:research BTC/USDT 1h SPOT binance` runs the isolated candidate evaluator and prints its report.
- Add `--persist` to save the candidate into the signed-in owner's research history through the restricted database RPC.
- `bun run ai:research-eval <signal-uuid>` loads the signal snapshot from the database, or pass a validated `signal-context.json`. An optional previous-analysis JSON file enables a manual stability comparison. The runner calls the provider only when both `AI_RESEARCH_EVAL_ENABLED=true` and `AI_RESEARCH_EVAL_OWNER_APPROVED=true`.
- Add `--persist` to save the AI audit and analysis run to the owner's research history. When no previous-analysis file is supplied, the runner compares against the latest saved run for that signal.
- Both persistence options require server-side `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `RESEARCH_OWNER_USER_ID`. Never place the service-role key in browser code or commit it to the repository.
- These local research commands do not expose training/AI HTTP endpoints, modify production activation flags, or connect candidates to scoring/trading.
