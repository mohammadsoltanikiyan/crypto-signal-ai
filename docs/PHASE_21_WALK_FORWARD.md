# PHASE 21 — WALK-FORWARD VALIDATION (§H, §G)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

## Design (frozen)

- **Anchored walk-forward, per scope** — chronology never crosses assets/scopes;
  pooling is only for aggregate metrics and is always labeled "pooled".
- 3 folds per scope; test region = last 40% of each scope's candidate rows,
  split into 3 consecutive blocks (oldest→newest). Training is anchored: fold k
  trains on everything before its test block (subject to purge).
- **Purge**: any train row whose label window (exitIndex) reaches the test block
  start is dropped. **Embargo**: 25 bars before each test block excluded on top of
  purge (maxHoldingBars 24 + 1 → no label window can span the boundary).
- Thresholds from TRAIN quantiles per fold (no OOS consultation). Seed 42.

Leakage red-team result (EXP-21-U): shift-probe AUC ≈ 0.507 (no future-information
exploitable), 5,896 rows purged across 432 folds (12 folds with zero purge — short
scopes at fold 1, expected), OOS isolation covered. Full audit: `PHASE_21_LEAKAGE_AUDIT.md`.

## Results — aggregate (frozen label, 144 experiments)

| Quantity | Value |
|---|---|
| Pooled OOS AUC (logreg) | **0.534** · 95% CI [0.522, 0.547] |
| Pooled OOS AUC (engine score, same rows) | 0.511 |
| Pooled net/trade (logreg q0.15) | −0.228% · CI [−0.219, −0.101] (per-row stat) |
| Engine-candidate baseline (same rows, all-throw) | −0.10% to −0.24% depending on scope mix |
| Scopes with positive ML net | 12/36 (none CI-positive individually) |

## Fold-level honesty (no cherry-picking)

Fold AUCs range ≈ **0.48–0.58**. Several individual folds fall below chance — expected
at fold sample sizes (1D scopes have ~150–200 OOS rows per fold). The CI above is over
the pooled OOS distribution; fold-to-fold variance was examined (EXP-21-S) and is
material: ranking skill is present in aggregate, but no fold is a stand-alone proof.

Per-scope/per-fold records are in `.phase21-data/phase21_registry.jsonl`
(suite `EXP-21-B`, 148 records incl. 4 interpretability). Representative scopes:

| Scope | logreg OOS AUC | net/trade | baseline |
|---|---|---|---|
| 4H_BTC_SPOT | ≈0.554 | +0.21% | −0.04% |
| 4H_BTC_FUTURES | ≈0.554 | +0.13% | −0.10% |
| 1D_BTC_SPOT | ≈0.543 | −0.03% | −0.19% |
| 1D_BTC_FUTURES | ≈0.564 | −0.20% | −0.33% |
| 4H_ETH_SPOT | ≈0.54 | −0.1% | −0.2% |
| alt 4H scopes (ADA/DOGE/AVAX/LINK) | 0.50–0.53 | ≤ 0 | ≤ 0 |

Pattern: ML most improves exactly where the engine was least bad (BTC, 4H) and cannot
rescue alt-asset or 1D scopes.

## Purge/embargo accounting (measured)

Total purged rows: 5,896 across 432 folds (36 scopes × 3 folds × 4 model runs share
the same fold structure). Zero-purge folds: 12 (first folds of short 1D scopes where
no train label window reached the boundary — correct, not a bug).

## Conclusion

Walk-forward validation executed at full scope coverage with purge+embargo. It
establishes predictive skill (CI above chance) and simultaneously negative economics
(CI below zero). Both survive the fold-level variance. Per mandate §Z:
**MODEL_PREDICTIVE_BUT_NOT_TRADABLE**.
