# ML Training and AI Analysis — Clean-Start Rebuild Plan

# Current implementation status (main follow-up, 2026-12-17)

This status note supersedes any older phase note below that says an implementation is only on a branch or that research persistence does not exist. The historical notes are retained to preserve the original design decisions.

- The isolated ML research CLI, grounded AI analysis service, AI quality audit, and migration `010_ml_ai_research_storage.sql` are present on main.
- `bun run ml:research` creates a non-promotable `RESEARCH_ONLY` candidate. The current research path supports SPOT only; FUTURES is rejected until historical point-in-time funding and derivatives inputs are available.
- `bun run ai:research-eval` is a separate research CLI. Provider calls require both `AI_RESEARCH_EVAL_ENABLED=true` and `AI_RESEARCH_EVAL_OWNER_APPROVED=true`. These variables must remain unset/false unless separately approved.
- Authenticated read-only research history routes are mounted at `GET /api/v1/research/candidates` and `GET /api/v1/research/ai-runs`. They only read owner-scoped records.
- Candidate and AI-run writes use restricted PostgreSQL RPCs. Migration/CI smoke tests verify append-only behavior, user scope, signal provenance checks, and denial of direct service-role DML.
- The provisional `/api/v1/ml/*`, AI signal-analysis, and adaptive-feedback HTTP routes remain fail-closed with HTTP 410 middleware. The legacy handler source may remain in the repository but is not reachable through the mounted application.
- All three Production decisions remain independently DENIED: ML training/candidate API availability, ML scoring integration, and AI analysis activation.
- No historical Convex data is imported. The primary API is independent of Convex, but PostgreSQL is currently accessed through Supabase PostgREST; self-hosting PostgreSQL is a separate deployment project.
- One-pass rolling quote-volume precomputation is implemented and has a one-million-row correctness/allocation test. PR #45 also replaces repeated prefix candle-validity scans with a cumulative invalid-count array, preserving decision-prefix semantics in linear time. The complete ML pipeline is not yet suitable for one million candles: historical candidate generation and dataset feature extraction still rerun full prefixes and remain approximately quadratic. Incremental replacements require strict parity tests before adoption.
- PR #46 adds `bun run ml:audit-data -- <symbol-file.jsonl> <BASE/USDT> [timeframe] [expected-count]` for offline per-symbol JSONL verification. It checks file/symbol identity, closed-candle validity, exact row count, and gap count without invoking model training or concatenating symbols.
- The first accepted-size corpus is count-verified and uploaded (200,000 rows per symbol), but contains 59 shared missing 15m intervals per symbol across five identical time windows. It is not training-ready until the gap policy is reviewed. PR #50 is merged and adds fail-closed checks in the research engine, storage client, and PostgreSQL migration 011 to prevent training or persisting a candidate from gapped candles. No model was trained on this corpus.

**Status:** Architecture and acceptance contract; runtime remains disabled.
**Data policy:** No historical Convex accounts, signals, adaptive weights, trained artifacts, or AI analyses are imported.
**Trading policy:** Paper-only; model and AI outputs cannot submit or authorize exchange orders.

## ML training

### Objective
Build a reproducible, auditable research pipeline that estimates a calibrated probability for a precisely defined future paper-trade outcome. A model is advisory until it passes independent out-of-sample and walk-forward gates.

### Data contract
- Training rows are derived from public historical candles with exchange, symbol, timeframe, market type, source venue, observation time, and feature/label versions retained.
- Labels use a documented TP/SL/time barrier, fees, slippage, and pessimistic intrabar ordering. The target must be explicit (e.g. net-positive outcome), not a vague "price went up" label.
- Features are calculated only from information available at decision time. Every feature must have a lookback and timestamp contract.
- Train/validation/test splits are chronological. Purging and embargo prevent overlapping label windows from leaking across folds.
- A dataset report records missingness, duplicate timestamps, gaps, stale data, class balance, and source provenance.

### Training and promotion gates
1. Deterministic baseline first; record code, feature, labeling, and configuration versions.
2. Fit scalers, feature selection, calibration, and threshold selection on training data only.
3. Evaluate on untouched chronological validation/test windows and multiple walk-forward folds.
4. Report ROC-AUC, PR-AUC, Brier score, calibration, precision/recall, class balance, and a naive baseline. Metrics must include confidence/sample context.
5. Reject training runs with insufficient data, one-class partitions, leakage, poor calibration, unstable folds, or non-finite artifacts.
6. Store candidate artifacts append-only. A separate owner-controlled promotion step is required before inference can use a model.
7. Inference fails open to the deterministic non-ML signal path if a candidate is missing, stale, incompatible, or not promoted. It must never silently hard-block signals based on an unvalidated model.

The existing ML route, model registry, and engine are not re-enabled by this plan. They require a new implementation review and PostgreSQL 16 integration tests before routing is restored.

## AI analysis

### Role
AI is an explanatory layer, not a market-data source, signal generator, probability estimator, or execution authority. It may explain already-computed deterministic signal facts and point out uncertainty or missing inputs.

### Grounded input contract
- The server constructs a bounded context from a persisted signal snapshot and verified market data.
- The model cannot invent prices, indicators, exchange status, or backtest results.
- Every factual claim must map to a supplied field or be labeled as a hypothesis.
- Analysis is scoped to the authenticated user and exact symbol/source venue/timeframe/market type.
- Prompts and outputs are versioned; provider/model identity and latency are recorded without storing secrets.

### Output and safety
- Structured output: summary, supporting observations, counter-evidence, risks, data-quality caveats, invalidation conditions, and explicit uncertainty.
- Validate output schema and length; treat provider output as untrusted text.
- No autonomous trade, position open/close, account mutation, or model promotion.
- Rate-limit per user; bound token/context size; timeout and fail closed to a clear unavailable response.
- Do not claim real-time insight unless the context includes fresh, timestamped market data.
- Persist only the user's own analysis with explicit retention policy and audit metadata.

## Release sequence
1. Approve data contracts and threat model.
2. Implement isolated pure functions and deterministic unit tests.
3. Add PostgreSQL 16 integration tests and append-only artifact/audit storage.
4. Keep routes disabled while the CI and source review are incomplete.
5. Run shadow evaluation without affecting signals.
6. Obtain explicit owner approval for each independent gate: API availability, model promotion, inference use, and AI provider activation.

No route, UI control, owner gate, or production configuration is activated by this document.


## Phase 1 implementation — isolated research foundation

**Branch:** `feat/isolated-ml-ai-rebuild-phase1` (PR review required; not active on main).

### ML candidate research
- Reuses the deterministic feature/label/logistic pipeline and purged anchored walk-forward evaluator; it does not re-enable the legacy HTTP training route.
- New `bun run ml:research -- BTC/USDT 1h SPOT binance` CLI fetches public historical candles, removes the still-open candle, normalizes venue timestamps, validates OHLCV/time alignment, reports data gaps, and emits a versioned candidate report.
- The candidate is always `RESEARCH_ONLY`; it is not persisted, promoted, read by live scoring, or allowed to authorize trades. Historical FUTURES derivative inputs remain explicitly unavailable in the existing pipeline and are not backfilled with today's values.
- Candidate quality is not inferred from a single split: report includes the validation status, fold-level and pooled walk-forward metrics, and an independent purge/leakage audit.

### Grounded AI analysis
- New server-side service accepts only a bounded persisted-signal snapshot, including preferred and actual source venue, exact timeframe/market type, indicators, reasons, category scores, risk facts, and data-quality caveats.
- Groq is an optional provider behind two independent environment gates: `AI_ANALYSIS_ENABLED=true` AND `AI_ANALYSIS_OWNER_APPROVED=true`. Both default to disabled because unset values do not pass.
- Requests are bounded by an 8-second timeout and structured JSON mode. Output is schema-validated and every evidence/risk observation must reference an allowlisted fact key.
- This phase does not add an HTTP route, UI control, persistence, or provider activation. Existing AI route remains HTTP 410.

### Remaining gates
- Run full CI on the exact branch head.
- Review historical candle source/closure semantics and ML label economics before treating any candidate as meaningful.
- Add an append-only candidate artifact store and owner-controlled promotion audit in a separate reviewed migration before any model registry writes.
- Add AI persistence/retention policy and an authenticated route only after privacy/security review; do not activate the provider by changing env alone without explicit owner approval.
- Keep ML inference, signal-scoring integration, AI route, and all production activation disabled.


## Phase 2 — append-only candidate and analysis audit storage

Migration `010_ml_ai_research_storage.sql` adds two isolated stores:

- `ml_research_candidates`: retains the complete candidate report/artifact with source venue, scope, pipeline/model/feature versions, candle count, dataset rows, and validation status. The RPC rejects non-SPOT candidates, unclosed-candle reports, venue mismatches, missing validation metadata, and any candidate not explicitly marked `RESEARCH_ONLY` with promotion/scoring/trading flags false. The database marks the stored copy as persisted but never promoted.
- `ai_analysis_runs`: append-only per-user explanation runs containing the exact persisted signal snapshot, preferred and actual source venue, provider/model/prompt version, structured analysis, observation time, latency, and creation time. The RPC re-reads the signal under the same user and rejects any mismatch in signal ID, symbol, venue, timeframe, market type, side, score, probability, price, or observation timestamp.

Both tables have RLS enabled. `service_role` has SELECT only and no direct INSERT/UPDATE/DELETE; writes go through service-only security-definer RPCs. User deletion cascades to that user's research/audit rows; signal pruning does not erase the stored AI snapshot. Payload sizes are bounded.

Server-side storage clients are implemented in `server/ml-ai-storage.ts`; they always use the authenticated session user ID and reject promotion or invalid metadata before making a database request. PostgreSQL 16 smoke coverage verifies candidate append, AI provenance verification, rejection of a forged source venue, and absence of direct service-role mutation privileges.

**Still disabled:** no HTTP route or UI is registered for training, model candidate persistence, AI analysis, or analysis persistence. No model is promoted or loaded by active scoring. The AI provider still requires both independent environment gates and an API key. The research CLI emits local JSON; a future authenticated research workflow may call the storage helper after explicit product/API review.


### Signal-grounding correction
- AI context is loaded server-side from the authenticated user's persisted signal row; callers cannot supply arbitrary market facts. Missing source-exchange provenance, malformed data-quality snapshots, or invalid persisted fields fail closed.
- The persisted `probability` field is a heuristic confidence percentage on a 0–100 scale, not a calibrated or ML-derived probability. The AI prompt states this explicitly; the service does not relabel it as predictive probability.
- Evidence items return a field reference plus an interpretation. The application can display the actual stored field value separately rather than trusting the model to repeat numeric values.
