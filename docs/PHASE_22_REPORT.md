# PHASE 22 — DIRECTION STRATEGY VALIDATION, CONTINUOUS LEARNING & MODEL EVOLUTION — FINAL REPORT

**SignalDesk · Phase 22 · Completed 2026-09-18**
Producer: Mohammad Mahdi Soltani Kiyan

> Live trading was NOT disabled by this phase and remains governed by its existing
> production configuration. No research model was connected to execution; no model
> was promoted. Nothing in this phase modifies the Phase 20.5 archive semantics or
> the Phase 21 frozen label definitions (labels referenced by id only, §A1).

---

## 0. Final classification

# STRATEGY_PARTIALLY_VALIDATED__EDGE_REGIONAL__CHAMPION_NONE

This is an honest intermediate classification, defined as:

- The Phase 21 direction-label discovery **replicated at the strategy level** on a
  pre-registered PRIMARY configuration (2/3 of asset-timeframe segments net-positive
  per trade, 62% of PRIMARY cells positive, pooled per-trade net +0.170% with
  t ≈ 1.58 — directionally positive, **not** individually significant at n=72 cells).
- The edge is **regional, not global**: 1D is broadly positive, 4H is on average
  negative; SPOT LONG-only beats FUTURES with symmetric shorts.
- Concentration risk is explicit: the best cell (1D_DOGE_SPOT +2.152%/trade,
  AUC 0.5909) and a few alt-1D cells dominate the aggregate. 1D DOGE AUC 0.59 is a
  two-year-window artifact of one asset's regime — treated as a hypothesis for
  Phase 23 replication, **not** as demonstrated edge.
- **Champion: NONE.** Zero promotions (PROMOTION_CRITERIA_V1 blockers as registered).

## 1. Missions and scope

| Mission | Registered suites | Records | Status |
|---|---|---|---|
| A — strategy-level direction evaluation (§A1–A17) | EXP-22-FR (freeze), EXP-22-A (cells), EXP-22-A-VOID (v1 threshold-leak taint) | 3 + **216** + 32 | ✅ 216/216 cells, all 36 scopes |
| B — continuous ingestion, versioning, retraining, evolution (§B1–B23) | EXP-22-B | **241** | ✅ 216 unique scope×label×model keys + retrain-check/ingestion lineage records |

Registry: `.phase21-data/phase21_registry.jsonl` (append-only) now contains **492
EXP-22 records**. Nothing overwritten; the 32 EXP-22-A-VOID records preserve the
audit trail of the v1 pass whose thresholds were OOS-derived (leakage) — v2 uses
train-fold quantiles only (§A-design, mandate Rule 10).

## 2. Mission A — what was run

- **Design frozen before OOS** (§A1): PRIMARY = dir-A-forward-N · logreg ·
  NEXT_OPEN entry · FIXED_HORIZON exit (5 bars 1D / 12 bars 4H) · FIXED sizing ·
  train-fold quantile thresholds qLong 0.60 / qShort 0.40 · SPOT LONG-only ·
  FUTURES adds symmetric shorts.
- **Grid**: 3 labels (dir-A-forward-N, dir-B-sigma-N, dir-E-sign) × 2 models
  (logreg, gbm) × 36 scopes = **216 cells**, each walk-forward trained per fold
  with purge/embargo (DIRECTION_WF_CONFIG), simulated per fold on its OOS segment,
  pooled for scope metrics. Costs 0.18% round trip (0.04% fee + 0.05% slippage
  one-way each side, Phase 20 framework).
- **Variant ladder** (E1–E4 entries/exits, X1–X3 sizing, Y1–Y2 labels) registered
  alongside PRIMARY as reporting variants (§A12); promotion logic never reads them.

## 3. Mission A — measured results (PRIMARY, 72 scope cells)

### 3.1 Aggregate (per-trade net after 0.18% round trip)

| Slice | n | avg>0 | mean AUC | mean avgNet | Σ total net |
|---|---|---|---|---|---|
| All PRIMARY | 72 | 23/72 cells | 0.5165 | **+0.170%** | — |
| — t-statistic (cells as samples) | | | | t ≈ 1.58 (NOT significant) | |
| per model | logreg 58/108 · gbm 56/108 positive | | 0.5150 / 0.5207 | +0.120% / +0.099% | |
| per label | A: 41/72 · B: 36/72 · E: 37/72 positive | | 0.5180 / 0.5172 / 0.5184 | **+0.165% / +0.080% / +0.083%** | |
| per timeframe | 1D: **73/108** positive · 4H: 41/108 | | 0.5217 / 0.5140 | **+0.309% / −0.090%** | +39.6% / −24.3% |
| per market | SPOT: 66/108 · FUTURES: 48/108 positive | | 0.5156 / 0.5201 | **+0.171% / +0.048%** | +22.0% / −6.7% |

### 3.2 Regional structure (PRIMARY per segment)

| Segment | cells avg>0 | Σ total net | best cell |
|---|---|---|---|
| 1D SPOT | 8/9 | **+495.3%** | 1D_DOGE_SPOT +2.152%/trade (n=105, AUC 0.5909) |
| 1D FUTURES | 6/9 | +346.7% | 1D_DOGE_FUTURES +1.675%/trade |
| 4H SPOT | 5/9 | +75.9% | 4H_XRP_SPOT +0.334%/trade |
| 4H FUTURES | 4/9 | **−282.5%** | 4H_ADA_FUTURES +0.315%/trade |

Worst cell: 1D_AVAX_SPOT −1.276%/trade (−113.5% total) — directly adjacent to the
best cell's own asset class; dispersion is extreme (sd 0.644% on mean 0.170%).

### 3.3 Model quality vs tradability

- AUC > 0.5 in 165/216 cells (76%) — consistent with Phase 21's 0.534 pooled AUC;
  the direction signal is real but thin.
- Mean/median divergence persists: several cells with strongly positive means have
  negative medians and max drawdowns beyond −100% (up to −187.76%, E2/E3 exit
  variants on 4H DOGE) — the right-tail concentration flagged in Phase 21 is
  **confirmed at strategy level** and remains the main robustness threat.
- Profit factors cluster 0.9–1.35; only the alt-1D segment exceeds ~1.3.

### 3.4 Honest reading

1. The A-label family's Phase 21 promise **survives first contact with full strategy
   simulation** (costs, NEXT_OPEN execution, fixed horizons) on 1D; it does not on 4H.
2. Aggregate +0.170%/trade is the *mean of cell means*; the t≈1.58 across 72 cells
   is below significance, and cell-level cross-correlation (same 2y window) means
   the effective sample is smaller than 72. **No significance claim is made.**
3. FUTURES shorts did not add value at qShort 0.40 (SPOT-only beats FUTURES);
   symmetric shorting on these labels looks value-destroying in the current window.
4. Exit/entry/sizing variants did not rescue 4H (E1–E4, X1–X3 all within noise of
   PRIMARY per-scope; exact per-variant rows in the registry).

## 4. Mission B — what was built and measured

### 4.1 Continuous ingestion (`scripts/phase22/ingest.ts`, §B1–B8, §B21–B23)

- Pipeline FETCH → VALIDATE → DEDUPE → SORT → CHECKSUM → APPEND → NORMALIZE → DQ;
  only CLOSED candles (confirm=1) persisted; catch-up from last stored candle;
  identity = exchange+marketType+symbol+timeframe+timestamp; duplicates are DEDUP
  events, never double-writes; value changes for an existing timestamp are preserved
  side-by-side as CORRECTIONs (raw stays append-only); every run appends a manifest
  record; dataset version bumps only on content change.
- **Live verification this phase**: `ingest run` over all 36 datasets →
  **+305 new closed candles, 3,259 duplicates correctly skipped, 0 errors, 23.3s**;
  35/36 datasets bumped to dataset-v1.2.0 (one already-correct 1D BTC to v1.3.0
  from its earlier catch-up). `ingest status` lists all 36 with row counts.

### 4.2 Training, lineage, drift, promotion (`scripts/phase22/train.ts`, §B9–B18)

- **216/216 unique scope×label×model training runs** (241 records incl. re-runs
  logged separately; 0 TRAINING_ERROR, 0 INSUFFICIENT_DATA).
- Classification: **183/241 AUC_ABOVE_CHANCE**; pooled mean AUC 1D 0.5226 (n=133),
  4H 0.5134 (n=93) — again thin, positive, timeframe-skewed exactly like Mission A.
- **Drift**: feature-drift flags present in all 36 scopes (0–5 events/scope);
  class-drift PSI ≤ 0.010 everywhere — no scope near the PSI 0.2 alarm bar.
- **Lineage**: every run carries buildLineage (dataset version, parent model,
  feature-matrix version, code version phase22-research-1.0.0); re-trains inherit
  parent chains, nothing silently replaces anything.
- **Promotion: 0/241.** PROMOTION_CRITERIA_V1 blockers fire as designed (no
  pre-registered replication on new data; regional-not-global evidence; drawdown
  guards). **Champion remains NONE** (mandate Rules 11/17).
- **Retrain policy** (RETRAIN_POLICY_V1, pre-registered `retrainDecision()`):
  final check = 36/36 SKIP (no scope has ≥60 new candles / ≥180 bars since train —
  correct: models were just trained), with the two policy paths RETRAIN_NOW /
  RETRAIN_OK exercised live during execution as scopes completed.

## 5. Data rules compliance

- Raw archive append-only; no candle fabricated, interpolated, overwritten, or
  deleted; corrections preserved side-by-side (§B5).
- Features/labels per fold from past bars only; per-fold thresholds from TRAIN
  quantiles only; chronological walk-forward with purge/embargo; no OOS-derived
  selection anywhere in v2 (the v1 taint is explicitly VOIDed, not hidden).
- No tuning against final OOS; PRIMARY was pre-registered; no Champion was selected
  on a lucky cell; gross never called profit — GROSS/COST/NET separated in every
  registry record.
- Live trading untouched; nothing research-side connected to execution.

## 6. Limitations

1. **Window concentration**: all cells share the same ~2-year OOS window; cross-cell
   correlation shrinks effective significance; the 1D alt-coin tail (esp. DOGE)
   dominates aggregate positives.
2. **4H negative**: the PRIMARY edge does not transfer to 4H under these costs;
   fixed-horizon exits may be mismatched to 4H cadence — tested (E3/E4), not rescued.
3. **FUTURES shorts negative**: qShort 0.40 symmetric shorts destroy value here;
   funding was modeled only as the fixed cost budget (no per-bar funding series),
   so futures economics are approximate upward (documented cost assumption).
4. Ingestion reach is bounded by OKX public endpoint depth (e.g. BNB 1D 1,365 rows);
   dataset versioning tracks what exists, it cannot create deeper history.
5. Variant-ladder reporting (A5 sweep) is observational only; any Phase 23 use of it
   requires fresh pre-registration.

## 7. Reproduction

```
bun scripts/phase22/strategy.ts freeze            # A1 label freeze (idempotent)
bun scripts/phase22/strategy.ts scope <TF> <MKT> [deadlineSec]   # resumable cells
bun scripts/phase22/strategy.ts summary           # aggregate tables (§3.1)
bun scripts/phase22/ingest.ts run | status        # continuous ingestion + versions
bun scripts/phase22/train.ts run <TF> <MKT> [SYM] [deadlineSec] | all | retrain-check | report
```

All results derive from `data/raw/okx/**` (append-only) via the same walk-forward
harness as Mission A; registry records carry every config, result, and classification.

## 8. Verification (exact results)

| Check | Command | Result |
|---|---|---|
| TypeScript | `bun tsc -b --noEmit` | ✅ 0 errors |
| ESLint | `bun eslint .` | ✅ 0 errors (10 pre-existing warnings) |
| Unit tests | `bun test` | ✅ **539/539** pass (503 Phase 21 baseline + 36 Phase 22 research tests), 5,762 expects, 23 files |
| Mission A registry | append-only JSONL | ✅ 216/216 EXP-22-A cells + 3 EXP-22-FR + 32 EXP-22-A-VOID (audit trail) |
| Mission B registry | append-only JSONL | ✅ 241 EXP-22-B records, 216/216 unique keys, 0 training errors, 0 promotions |
| Retrain policy | `train.ts retrain-check` | ✅ 36/36 SKIP (correct post-training state) |
| Ingestion | `ingest.ts run` | ✅ +305 new closed candles, 0 errors, 3,259 dedupes; 36/36 datasets versioned |
| Archive integrity | Phase 20.5 manifests | ✅ raw archive append-only, untouched semantics |

**Stop condition: met.** Phase 22 ends here. No model is promoted, nothing is
connected to live execution, and Phase 23 (pre-registered replication on new data +
portfolio-level tail-risk treatment) does not start without explicit authorization.
