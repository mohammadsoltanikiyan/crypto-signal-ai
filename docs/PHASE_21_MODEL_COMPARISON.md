# PHASE 21 — MODEL COMPARISON: CURRENT SIGNAL vs ML (§S)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

All rows: identical OOS rows (36 scopes, candidate decision points, frozen label,
identical purged walk-forward protocol, identical 0.18% round-trip cost model).
Apples-to-apples by construction — same rows, same folds, same thresholds policy.

## Head-to-head

| Candidate | OOS AUC (same rows) | Net/trade | Positive scopes | Turnover | Status |
|---|---|---|---|---|---|
| **CURRENT SIGNAL** (engine score threshold) | 0.511 | −0.10% to −0.24% (scope mix) | 0/36 | 45,893 decisions | production |
| **BEST SIMPLE BASELINE** (all-throw at engine candidates) | — | −0.24% (weighted) | 0/36 | 45,893 | reference |
| **BEST ML** (logreg M2 q0.15) | **0.534** | −0.232% | 10/36 | 8,009 | REJECTED |
| **BEST ML-ASSISTED** (M3 confirm q0.10) | 0.532 | −0.215% | 14/36 | 5,441 | REJECTED (sub-cost) |

## Reading the table correctly

- ML wins on **predictive metrics** (AUC +0.023 over the engine score, CI-separated
  from chance and from the engine's 0.511).
- ML *does not* win on **net trading performance** — its mean net is comparable-or-worse
  than the engine baseline on the same rows, because its selected trades are a
  different, not better-surviving, subset.
- **Stability:** engine baseline is uniformly negative (0/36); ML is occasionally
  positive (10–14/36) but never with a CI-separated positive expectancy and never
  outside BTC/4H concentration.
- **Cross-asset:** no configuration positive across assets. **Cross-timeframe:**
  4H > 1D everywhere. **Regime:** all buckets negative (see regime analysis).
- The only configuration that is net-positive under perturbation — 4H BTC M3
  (12/12 barrier-perturbation cells) — fails breadth and is classified **FRAGILE**.

## Simple non-ML challengers (§B coverage note)

Trend-only, momentum-only, volatility-only, structure-heavy and regime-aware
constructions were evaluated through the ablation suite (EXP-21-D, 10 groups) rather
than as separate hand-built signals; none beat ALL features and none was net-positive.
A separate MA-crossover family was not added: the ablation's TREND_ONLY result bounds
what a pure trend construction could achieve on these datasets, and EXP-21-B's
per-family results already bracket the simple-model space. This is disclosed as a
coverage boundary, not an exhaustive claim.

## Verdict

No candidate — ML or non-ML — demonstrated positive net expectancy after costs at
aggregate breadth. Classification stands: **MODEL_PREDICTIVE_BUT_NOT_TRADABLE**,
with the direction-label family (`PHASE_21_LABEL_RESEARCH.md`) as the designated
Phase 22 research direction.
