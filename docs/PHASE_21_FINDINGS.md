# PHASE 21 — FINDINGS

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

> Live trading remains governed by its existing production configuration; no research
> model was connected to execution; nothing was promoted. Phase 22 NOT started.

## Classification

# MODEL_PREDICTIVE_BUT_NOT_TRADABLE

## The three decisive measured results

1. **The ML ranking skill is real.** Pooled OOS AUC **0.534** (95% CI [0.522, 0.547])
   across 36 scopes vs the engine score's 0.511 on the same rows — every model family
   (logreg, CART, RF, GBM) ranks the frozen label outcomes better than chance and
   better than the production score.

2. **The economics are negative.** Pooled net expectancy **−0.155%/row**
   (95% CI [−0.219, −0.101]); every integration mode negative (best: M3 q0.10 at
   −0.215%/trade, 14/36 scopes positive); all four populated regime buckets negative;
   engine baseline 0/36 positive scopes.

3. **The label, not the model, is the main bottleneck.** With the frozen triple-barrier
   label, *nothing* is net-positive (tight barriers: 0/36 scopes). With simple
   direction-class labels, the same models produce **broad post-cost positive OOS net**
   (A: +0.41%/trade, 25/36 scopes) — the first cost-surviving family in the project.
   Caveats: post-hoc selection risk (best of 6 pre-registered labels), right-tail
   dependence (median>0 in only 35/72 cells), and no full strategy simulation yet.

## Robustness

Only one configuration survives perturbation: **4H BTC (SPOT+FUT, M3-confirm)** —
net-positive under all 6 barrier perturbations (12/12 cells, +0.12…+0.41%/trade).
It fails breadth (cross-asset, cross-timeframe) and is classified **FRAGILE** per
mandate §P. Champion: **NONE**.

## What failed and why (short form)

- Frozen barrier labels consume the edge in adverse-excursion geometry.
- The 0.18% round trip against a ~0.5 bps/bar raw edge is the binding constraint for
  high-frequency candidate streams; sparser thresholds reduce trades but not their
  distribution.
- Regime gating, market segmentation, and deeper models all fail to produce aggregate
  positive net on the frozen label.

## Recommended next research direction (Phase 22, NOT authorized by this document)

Strategy-level evaluation of the direction-label family (turnover, funding, position
lifecycle, drawdown, portfolio constraints), then pre-registered replication before
any promotion consideration. Detail: `PHASE_21_REPORT.md` §20.

## Artifact map

| Document | Content |
|---|---|
| `PHASE_21_REPORT.md` | Master report — 20 mandate answers, verification, classification |
| `PHASE_21_SIGNAL_AUDIT.md` | §A signal audit + STEP-3 baseline benchmark |
| `PHASE_21_FEATURE_ABLATION.md` | §D 720-cell ablation (incl. VOID incident) |
| `PHASE_21_LABEL_RESEARCH.md` | §E 216-cell label research |
| `PHASE_21_MODEL_TRAINING.md` | §F/§G/§I datasets, models, protocol |
| `PHASE_21_WALK_FORWARD.md` | §H fold-level validation |
| `PHASE_21_COST_ANALYSIS.md` | §O costs and break-even |
| `PHASE_21_REGIME_ANALYSIS.md` | §L regime buckets |
| `PHASE_21_MODEL_COMPARISON.md` | §S head-to-head |
| `PHASE_21_LEAKAGE_AUDIT.md` | §U red-team audit |

Machine-readable evidence: `.phase21-data/phase21_registry.jsonl`
(1,652 records: 1,388 valid EXP-21 records + 132 explicit VOID records +
final-classification/audit records, append-only), `.phase21-data/oof/*.jsonl`
(per-scope OOS predictions), `.phase21-data/datasets/*.jsonl` (cached per-scope
datasets with meta headers).
