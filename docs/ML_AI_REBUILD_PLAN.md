# ML Training and AI Analysis — Clean-Start Rebuild Plan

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
