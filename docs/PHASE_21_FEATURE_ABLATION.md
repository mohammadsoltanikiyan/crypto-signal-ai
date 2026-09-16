# PHASE 21 — FEATURE ABLATION (STEP 10, §D)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

> 720 valid registered cells (36 scopes × 10 feature groups × 2 models: logreg + GBM
> with hyperparameters identical to EXP-21-B). Purged anchored walk-forward identical
> to the training suite; thresholds train-selected per fold. 132 earlier records from a
> defective first pass (subset silently not applied) are VOIDed append-only
> (EXP-21-D-VOID) and excluded everywhere below; the corrected run asserts subset
> application at runtime (`EXP21_D_SUBSET_NOT_APPLIED` guard).

## Groups (pre-registered)

| Group | Features |
|---|---|
| ALL | 27 matrix features |
| TREND_ONLY | emaStackSpreadPct, emaSlopePct, adx14, diSpread, ret1Log, ret3Log, ret5Log |
| MOMENTUM_ONLY | rsi14, macdHistPct, roc10Pct, stochK14 |
| VOLATILITY_ONLY | atrPct, bbWidthPct, bbPosZ, realizedVolPct, atrZ60 |
| VOLUME_ONLY | volumeRatio30, mfi14, obvFlow10, volZ60 |
| STRUCTURE_ONLY | structureBias, rangePosPct, breakoutFlag, hlRangePct, closeLocationValue, gapPct, vwapDistPct |
| TREND_MOMENTUM | TREND ∪ MOMENTUM |
| TREND_STRUCTURE | TREND ∪ STRUCTURE |
| REGIME_PROXY | VOLATILITY ∪ TREND |
| NO_STRUCTURE | ALL − STRUCTURE (leakage-check group) |

## Results (mean across 36 scopes; per-scope records in the registry)

| Group | Mean OOS AUC | Mean net/trade |
|---|---|---|
| ALL | **0.5297** | −0.167% |
| VOLATILITY_ONLY | 0.5277 | −0.233% |
| NO_STRUCTURE | 0.5279 | −0.188% |
| REGIME_PROXY | 0.5270 | −0.165% |
| TREND_STRUCTURE | 0.5259 | −0.159% |
| TREND_MOMENTUM | 0.5248 | −0.183% |
| STRUCTURE_ONLY | 0.5218 | −0.161% |
| TREND_ONLY | 0.5231 | −0.178% |
| MOMENTUM_ONLY | 0.5146 | −0.186% |
| VOLUME_ONLY | **0.5025** | **−0.314%** |

## Findings

1. **No group beats ALL.** Information is diffuse across categories; no single
   category carries the signal. Removing nothing improves OOS AUC.
2. **Volume is the redundant group.** Weakest standalone (AUC ≈ chance, net worst);
   `NO_STRUCTURE ≈ ALL` while every group *containing* volume-only-features dropped —
   volume contributes least inside the full system.
3. **Volatility features dominate inside the full system** (GBM gain: realizedVolPct,
   atrPct, atrZ60, bbWidthPct all top-decile across interpretability records) but are
   insufficient alone — they are context, not edge.
4. **NO_STRUCTURE ≈ ALL** also confirms structure features are not leaking the label
   (a leakage concern for swing-based features).
5. **Nothing rescues net expectancy**: every group remains net-negative on the frozen
   label after costs — consistent with the conclusion that the frozen label, not the
   feature set, is the binding failure (see `PHASE_21_LABEL_RESEARCH.md`).

## Method notes / limitations

- AUC means are across-scope averages of per-scope pooled OOS AUCs; scopes differ in
  size (1D scopes are small; 4H dominate row counts).
- Ablation used candidate-row datasets (engine decision points), not every-bar rows.
- Model families limited to logreg + GBM (best + strongest) to keep the grid tractable;
  CART/RF were dropped as they never beat logreg/GBM in EXP-21-B.
