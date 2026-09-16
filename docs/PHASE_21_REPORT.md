# PHASE 21 — SIGNAL INTELLIGENCE, EDGE RECONSTRUCTION & MODEL TRAINING — FINAL REPORT

**SignalDesk · Phase 21 · Completed 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

> Live trading was NOT disabled by this phase and remains governed by its existing
> production configuration. No research model was connected to execution; no model
> was promoted. Phase 22 has NOT started and awaits explicit authorization.

---

## 0. Final classification (decision framework §Z)

# MODEL_PREDICTIVE_BUT_NOT_TRADABLE

Recorded in the append-only registry as `EXP-21-R-11` (step STEP18, final=true):

| Field | Measured value |
|---|---|
| Pooled ML AUC (OOS, 36 scopes) | **0.5329** · 95% CI **[0.5207, 0.5475]** — entirely above chance |
| Engine score AUC on the same OOF rows | 0.5108 — ML ranks strictly better than the engine score |
| Pooled net expectancy per OOS row | **−0.155%** · 95% CI **[−0.219, −0.101]** — statistically negative |
| Engine scopes positive after costs | 0/36 |
| Champion | **NONE** — no candidate promoted |
| Best challenger | `ml-M3-4H-BTC` → **FRAGILE** (net-positive only in 4H BTC cells; fails cross-asset/cross-timeframe rule) |
| Robustness cell | 4H BTC SPOT+FUT M3: net-positive under **all 6 barrier perturbations** (12/12 cells) — narrow, isolated |
| Live-trading impact | none |

The ranking skill is real (CI excludes 0.5). The economics are negative (CI excludes 0).
Both statements are measured, not asserted; neither hides the other.

---

## 1. What was wrong with the previous signal?

(§EXP-21-A, full detail: `PHASE_21_SIGNAL_AUDIT.md`)

1. **The signal's direction component carries almost no forward information.**
   Engine-score AUC on OOS rows = **0.5108** (n = 45,893 candidate decisions). Chance is 0.5.
2. **The signal was too frequent for its cost budget.** 45,893 candidates across 36 scopes,
   all-throws net = −0.24%/trade; the round-trip cost is 0.18%. Even a *free* strategy
   would be marginal; the signal adds frequency without adding edge.
3. **Thresholds and weights were never validated.** LONG≥+25/SHORT≤−25 and the 4-category
   adaptive weights were chosen before any OOS machinery existed (Phase 0–8 heritage).
4. **Score quartiles were weakly non-monotone**: higher engine score did not consistently
   produce better outcomes — the property a score must have to be rank-usable.

## 2. Which features actually contain useful information?

(§EXP-21-D, full detail: `PHASE_21_FEATURE_ABLATION.md`)

- No feature group dominates; **information is diffuse**. The best single-group AUC
  (VOLATILITY_ONLY 0.5277) is below ALL (0.5297). Removing nothing improves OOS AUC
  except volume: `VOLUME_ONLY` is the weakest group (AUC 0.5025, net −0.314%) and
  volume features are the closest thing to redundant.
- Interpretability (GBM gain, EXP-21-B-37/74/111/148): the top features are
  **realizedVolPct, adx14, atrZ60, atrPct, emaStackSpreadPct, vwapDistPct** — i.e.
  volatility/trend state, *not* oscillators. Importances are flat (max ≈ 0.09 of total
  gain), consistent with no single leak or magic feature.
- Direction labels (§4) shift which features matter — but nothing suggests a hidden
  high-information feature was missed.

## 3. Which features were redundant?

- **Volume group** (volumeRatio30, mfi14, obvFlow10, volZ60): weakest standalone and
  near-zero marginal contribution inside ALL (NO_STRUCTURE ≈ ALL; both beat several
  single groups).
- Multiple near-duplicate volatility features (atrPct / realizedVolPct / bbWidthPct)
  split importance three ways — redundant with each other, not removable by univariate
  correlation alone (they rank high inside the full system, as mandated §C).

## 4. Which labels were useful?

(§EXP-21-E, full detail: `PHASE_21_LABEL_RESEARCH.md`) — 6 pre-registered labels × 36
scopes = 216 registered cells, all thresholds frozen before evaluation:

| Label | Definition | AUC | Mean net (OOS) | Positive scopes |
|---|---|---|---|---|
| **A-forward-N** | signed 5/12-bar return > 1.5×costs | 0.5094 | **+0.412%** | **25/36** |
| B-sigma-N | A with σ-scaled threshold | 0.5106 | +0.261% | 21/36 |
| C-barrier-tight | TP 1.5%/SL 1%/16 bars | 0.5411 | −0.342% | 0/36 |
| D-barrier-sigma | TP 2.5σ/SL 1.5σ/16 bars | 0.5136 | −0.088% | 10/36 |
| **E-sign** | signed return > 0 | 0.5072 | +0.384% | 20/36 |
| F-frozen | production TP3%/SL2%/24 bars | 0.5169 | −0.219% | 6/36 |

**The central discovery of Phase 21:** the frozen triple-barrier label family
(C/D/F) is where expectancy goes to die (0/36 positive for tight barriers), while
*simple direction-class* labels show broad post-cost positive OOS net.

**Mandatory honesty caveats:**
- A was 1 of 6 labels; selecting it after seeing results is a **post-hoc selection**
  risk (multiple-comparisons). B and E corroborate the direction family, which is why
  it is reported at all.
- **Mean is right-tail dependent**: A+E median > 0 in only 35/72 scope-label cells —
  a minority of large winners carries the mean. This is a concentration risk, not a
  distribution of steady wins.
- Positive mean net ≠ profitable strategy: no full cost/turnover/funding strategy
  simulation was run on A/E (see §20).

## 5. Which models were trained?

Real, deterministic, seeded implementations (no placeholders) in `scripts/phase21/models.ts`:

| Family | Model | Config |
|---|---|---|
| Linear | Logistic regression (L2, batch GD) | l2=0.01, lr=0.1, 2000 epochs |
| Tree | CART (class-mean leaves) | maxLeaves=12, minLeaf=30 |
| Ensemble | Random forest | 20 trees, feature subsampling 8/27, seeded |
| Boosting | Histogram-style GBM | 60 rounds, lr=0.1, γ=0.5, λ=1, minChildWeight=10 |

## 6. What data did each model train on?

- Source: the immutable Phase 20.5 archive (308,259 raw candles; `data/raw/`, checksum-verified).
- Rows: per-scope **engine-candidate decision sets** (CANDIDATES datasets, 45,893 rows total
  across 36 scopes) with 27 parity-pinned features + frozen Phase 20 labels.
- Training protocol: **anchored, purged walk-forward** per scope — 3 folds, test = last 40%
  of rows, embargo 25 bars (> maxHoldingBars), fold models see TRAIN rows only.
  Chronology never crosses scopes; pooling happens only for aggregate metrics.
- Feature matrix is unit-tested for parity against the production `computeFeatures`
  (32 regression tests; a drift there invalidates everything downstream, so it is pinned).

## 7. What did each model learn?

- **A weak but real ranking of label outcomes** (pooled AUC ≈ 0.533; every model family
  individually above chance on average across scopes). GBM gain concentrates on
  volatility/trend state features; linear coefficients (logreg) are diffuse and small.
- It did **not** learn a profitable trade selector on the frozen label: the same models,
  applied as filters, remain net-negative (§8).
- Train-vs-OOS AUC gap is small (trainAuc ≈ OOS AUC ± 0.01) — the models are *underfitting
  the available signal*, not overfitting it. The signal is simply small.

## 8. What were the walk-forward OOS results?

(§EXP-21-B; full detail: `PHASE_21_WALK_FORWARD.md`) — 144 registered experiments
(36 scopes × 4 models), plus 4 interpretability records:

- Pooled OOS AUC (best family, logreg): **0.534** — CI [0.522, 0.547].
- Pooled OOS net per trade (logreg, train-selected q=0.15 thresholds): **−0.14%/trade**
  vs engine-candidate baseline −0.10%/trade on the same rows → ML ranks better and
  trades worse, because it selects *different* (not better-surviving) trades.
- Fold-level results are reported in full in `PHASE_21_WALK_FORWARD.md` — no fold was
  cherry-picked; the aggregate hides nothing (fold AUCs range ≈ 0.48–0.58; several
  individual folds are below chance, which is expected noise at fold sample sizes).

## 9. Did ML outperform the existing Signal Engine?

**Predictively: yes.** AUC 0.533 vs engine score 0.511 on identical OOS rows.
**Economically: no.** Net expectancy remained negative in every integration mode tested.

## 10. Did ML improve predictive quality?

Yes — measured and CI-supported (§0 table). The improvement is small (≈ 0.02 AUC) but
consistent across model families and scopes.

## 11. Did ML improve net trading performance after costs?

**No.** Every integration mode produced aggregate negative net expectancy:

| Mode (q = threshold quantile) | Positive scopes | Mean net/trade | Trades |
|---|---|---|---|
| M2 ML-only q0.15 | 10/36 | −0.232% | 8,009 |
| M3 signal+ML-confirm q0.10 | **14/36** | −0.215% | 5,441 |
| M3 q0.15 | 12/36 | −0.228% | 7,938 |
| M3 q0.20 | 9/36 | −0.224% | 10,468 |
| M3 q0.25 | 9/36 | −0.214% | 12,949 |
| M6 regime+signal+ML q0.15 | 13/36 | −0.248% | 7,953 |

## 12. Did any improvement survive across assets?

**No.** Cross-asset integration results failed; the only net-positive cells are
BTC-concentrated (4H BTC SPOT/FUT). No non-BTC asset produced a robust net-positive cell.

## 13. Did any improvement survive across timeframes?

**No.** 4H BTC is net-positive under perturbation; 1D BTC is mixed/borderline and
1D FUTURES is negative under all 6 perturbations (§EXP-21-P). The same logic does not
transfer down the timeframe.

## 14. Did any improvement survive across regimes?

**No.** All four populated regime buckets are net-negative on OOS rows
(TRENDING −0.164%, RANGING −0.026%, NEUTRAL −0.330%, HIGH_VOL −0.149% per row;
LOW_VOL had insufficient samples to bucket). No regime filter is justified.

## 15. Was the improvement statistically credible?

The **predictive** improvement is credible (AUC CI [0.522, 0.547], excludes 0.5).
The **economic** improvement does not exist (net CI [−0.219, −0.101], excludes 0).
Bootstrap CIs computed over OOF rows with temporal-correlation caution noted
(§EXP-21-S; rows are overlapping-label, so CIs are likely *narrower* than the truth —
the sign conclusions survive this because both ends are far from the boundary).

## 16. Was the improvement robust?

Only in a **narrow, isolated cell**: 4H BTC (SPOT+FUT, M3) survives all 6 barrier
perturbations (12/12 net-positive cells, +0.12%…+0.41%/trade). By mandate §P, a narrow
isolated positive cell is **FRAGILE** — registered as such (`ml-M3-4H-BTC → FRAGILE`,
EXP-21-R-10/17). It does not survive cross-asset, cross-timeframe, or cost-stress.

## 17. What is the Champion?

**NONE.** No candidate was promoted to VALIDATED. The production engine remains the
production engine, unchanged. (One erroneous CHALLENGER→VALIDATED transition record,
EXP-21-R-9, was explicitly annotated VOID — EXP-21-R-12 — and superseded by the
evidence-based FRAGILE transition, EXP-21-R-17.)

## 18. What are the Challengers?

| Candidate | Status | Basis |
|---|---|---|
| `ml-M3-4H-BTC` | **FRAGILE** | 12/12 perturbation cells positive, 4H BTC only; fails breadth |
| `ml-logreg-M3-confirm` | REJECTED | net CI upper bound < 0; positive scopes ≤ half |
| `ml-logreg-M2-only` | REJECTED | net CI upper bound < 0 |
| `ml-filter-M4` | REJECTED | positive cells 48/144 ≤ half |
| `signaldesk-engine-baseline` | REJECTED (as production-candidate) | net ≤ 0 in all 36 scopes |

## 19. What failed and why?

- **The frozen barrier-label representation fails first** (C: 0/36 scopes positive).
  Tight asymmetric barriers on noisy 4H/1D crypto turns every model into a
  net-loss machine regardless of ranking skill.
- **Costs remain unbeatable for high-frequency candidate streams** — the 0.18% round
  trip against a ~0.5 bps/bar raw edge is the binding constraint (§EXP-21-A/B).
- **Segmentation does not rescue it** (per-scope models ≈ pooled models; no scope's
  model becomes net-positive broadly).
- **Regime gating does not rescue it** (§14).
- An early ablation batch (132 records) trained on the wrong feature domain
  (`featureSubset` silently ignored) — detected via identical AUCs across groups,
  VOIDed explicitly (EXP-21-D-VOID), corrected, and re-run with a hard assertion
  (`EXP21_D_SUBSET_NOT_APPLIED`). Recorded here because honesty about process failures
  is part of this phase's mandate.

## 20. What should happen in Phase 22?

(Recommendation only — Phase 22 is NOT authorized to start by this document.)

1. **Re-label, don't re-model first**: the direction-label family (A/B/E) is the first
   representation in the project's history with broad post-cost positive OOS net.
   A full strategy-level evaluation (turnover, funding, position lifecycle, drawdown)
   on direction labels is the single highest-value experiment.
2. If (1) survives: promotion-grade walk-forward with more folds, longer OOS, and
   pre-registered thresholds — treating A-selection as unproven until a *pre-registered*
   replication on new data passes.
3. Address the mean/median divergence (tail concentration) explicitly — e.g. exposure
   caps or portfolio-level (Phase 16) constraints.
4. Only then revisit integration modes (M3 remains the least-bad architecture).
5. Do not connect anything to live execution without the Phase 13/20 authorization gates.

---

## Verification (STEP 20, exact results)

| Check | Command | Result |
|---|---|---|
| TypeScript | `bun tsc -b --noEmit` | ✅ 0 errors |
| ESLint | `bun eslint scripts/phase21/ src/engine/research/` | ✅ 0 errors |
| Unit tests | `bun test` | ✅ **503/503** pass (471 baseline + 32 new research tests), 5,623 expects, 21 files |
| Research library tests | `bun test src/engine/research/phase21.test.ts` | ✅ 32/32 (feature parity, purge/embargo, determinism, leakage probes, registry rules) |
| Registry integrity | append-only JSONL | ✅ 1,652 records: **1,388 valid EXP-21 records** + 132 explicit VOID records + final-classification/audit records |
| Archive integrity | Phase 20.5 manifests | ✅ 36/36 datasets, SHA-256 verified, untouched |

Experiment suites registered (append-only, `.phase21-data/phase21_registry.jsonl`):
EXP-21-A (37) · EXP-21-B (148, incl. 4 interpretability) · EXP-21-D (852 = 720 valid + 132 VOIDed) ·
EXP-21-E (216) · EXP-21-L (4) · EXP-21-N (216) · EXP-21-P (24) · EXP-21-R (17) · EXP-21-S (2) · EXP-21-U (4).

**Stop condition: met.** Phase 21 ends here. Phase 22 does not start without explicit authorization.
