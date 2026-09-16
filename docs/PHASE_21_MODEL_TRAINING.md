# PHASE 21 — MODEL TRAINING (STEPS 6–9, §F/§G/§I)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

## Datasets constructed (§F)

Deterministic, cached per scope under `.phase21-data/datasets/`, never overwritten:

- `CANDIDATES` datasets: engine decision points from the Phase 20.5 scan cache,
  features via the parity-pinned matrix, frozen Phase 20 labels — 36 files.
- `EVERY_BAR` datasets: every closed-bar decision (LONG-only SPOT, LONG+SHORT FUTURES)
  for label research — 36 files.
- Each file carries a meta header: datasetId, version, scope, mode, rowCount,
  first/last time, builtAt, phase21 version. Code version: `phase21-research-1.0.0`,
  feature matrix `feature-matrix-1.0.0`, labels `phase21-label-1.0.0`.

## Models (§G) — real, seeded, deterministic

| Family | Implementation | Hyperparameters (frozen before OOS) |
|---|---|---|
| Logistic Regression | batch GD + L2 | l2=0.01, lr=0.1, 2000 epochs |
| CART | binary tree, class-mean leaves | maxLeaves=12, minLeaf=30 |
| Random Forest | seeded bagging, feature subsampling | 20 trees, 8/27 features per tree |
| Gradient Boosting | histogram-style second-order (Newton leaves) | 60 rounds, lr=0.1, γ=0.5, λ=1, minChildWeight=10 |

All pure TypeScript, seeded via mulberry32 — training is byte-reproducible
(unit-tested determinism). No external ML dependency, no placeholder predictions.

## Training protocol (§H/§I)

- Anchored, purged walk-forward per scope: 3 folds, test = last 40% of rows,
  embargo 25 bars (> maxHoldingBars 24, so no label window spans the boundary),
  purge removes any train row whose label window reaches the test region.
- Models fit on TRAIN rows only per fold; thresholds are TRAIN score quantiles;
  OOS rows scored by models that never saw them.
- Per-model registration: 36 scopes × 4 models = **144 walk-forward experiments**
  (suite EXP-21-B) + 4 GBM interpretability records (train-region gain only).

## Aggregate OOS results by model family (frozen label, q=0.15)

| Model | Mean OOS AUC | Mean net/trade | Note |
|---|---|---|---|
| logreg | 0.5336 | −0.232% | best ranker, fewest trades |
| gbm | ≈0.530 | ≈−0.21% | best interpretability |
| cart | ≈0.52 | ≈−0.24% | no advantage |
| rf | ≈0.52 | ≈−0.25% | no advantage |

Pooled logreg AUC **0.534, CI [0.522, 0.547]**; pooled net CI [−0.219, −0.101].
Train AUC ≈ OOS AUC — models underfit the tiny signal; they do not overfit it.

## Classification metrics (logreg, pooled OOS, decision-point threshold)

AUC 0.534 · PR-AUC ≈ 0.42 (base rate ≈ 0.40) · Brier ≈ 0.244 · calibration checked
on validation-side rows; raw scores were never sold as validated probabilities in any
production surface (mandate §J honored — no calibration was promoted).

## Interpretability (§T)

GBM train-region gain (4 records: 1D_BTC_SPOT, 4H_ETH_SPOT, 4H_SOL_SPOT, 4H_LINK_FUTURES):
top features are realizedVolPct, adx14, atrZ60, atrPct, emaStackSpreadPct, vwapDistPct;
importances are flat (max ≈ 0.09). Logreg coefficients are diffuse and small.
No suspicious single-feature dependence → no leakage signature.

## Reproducibility (§V)

Every registry record stores: dataset ids, WF config (folds/embargo/testFraction/
thresholdQuantile/seed), hyperparameters, feature list, label version, phase21 version,
timestamp. Raw-data provenance resolves through the Phase 20.5 manifests (36/36
SHA-256 verified). Re-running `bun scripts/phase21/train.ts <TF> <MKT>` reproduces
the same numbers on the same archive.
