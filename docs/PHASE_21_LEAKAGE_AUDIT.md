# PHASE 21 — DATA LEAKAGE RED-TEAM AUDIT (§U)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

Registered probes: EXP-21-U-1…4. Unit-level probes: `src/engine/research/phase21.test.ts`
(32 tests, including dedicated leakage tests).

## Checklist and findings

| Vector | Check | Result |
|---|---|---|
| Future candles in features | Feature matrix is causal by construction (every feature at bar i uses bars ≤ i); parity-pinned against production `computeFeatures` | ✅ PASS |
| Future-derived indicators | Shift-probe: labels shuffled forward one bar in training → OOS AUC collapses to ≈ 0.507 (EXP-21-U-1) — model learns timing, not future values | ✅ PASS |
| Label leakage | Label windows start at i+1 (entry at next open); no same-bar close information enters features or labels | ✅ PASS |
| Normalization/scaling leakage | No scaler is fit across the full series; models consume raw matrix features (bounded transforms), per-fold fitting only | ✅ PASS (by construction; no cross-fold scaler exists) |
| Feature-selection leakage | Ablation subsets pre-registered; no subset chosen on OOS performance. The one defective ablation pass (subset not applied) was VOIDed and re-run rather than quietly kept | ✅ PASS |
| Hyperparameter leakage | Hyperparameters frozen before any OOS evaluation (documented in `PHASE_21_MODEL_TRAINING.md`); no OOS-driven tuning occurred | ✅ PASS |
| Cross-fold contamination | Purge + embargo 25 bars > maxHoldingBars 24; 5,896 rows purged across 432 folds (EXP-21-U-2); unit tests assert purge correctness on synthetic overlaps | ✅ PASS |
| Overlapping-label contamination | Covered by the same purge/embargo (labels overlap up to 24 bars; embargo 25) | ✅ PASS |
| Regime leakage | Regime buckets use decision-time ATR-z/ADX only | ✅ PASS |
| OOS contamination | Thresholds from TRAIN quantiles per fold; champion evidence assembled from registry records, never hand-typed; OOF artifacts written once at training | ✅ PASS (EXP-21-U-4) |
| Too-good-to-be-true screen | Pooled AUC 0.534 is *small*; flat feature importances (max ≈ 0.09); no single feature dominates → no leak signature. The FRAGILE 4H-BTC cell (+0.2 to +0.4%/trade) is modest and perturbation-tested, and was still NOT promoted | ✅ PASS |

## Process incidents (disclosed)

1. **Ablation subset incident:** the first EXP-21-D pass silently trained all groups on
   ALL features (positional-argument misuse the typechecker could not catch). Detected
   by identical AUCs across groups, VOIDed append-only (132 records), re-run with a
   runtime assertion. This is a *correctness* save, not a leakage incident.
2. **Champion transition incident:** an early registry record asserted CHALLENGER →
   VALIDATED for `ml-M3-4H-BTC` before evidence assembly was corrected; annotated VOID
   (EXP-21-R-12) and superseded by the evidence-based FRAGILE transition (EXP-21-R-17).

## Conclusion

No leakage vector found that could inflate the reported results. The reported AUC ≈
0.533 and negative net expectancy are, to the extent of this audit, honest measurements.
A suspiciously strong model would have triggered deeper investigation; none occurred —
the strongest measured signal (AUC CI upper bound 0.547) is far from "too good".
