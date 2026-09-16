# PHASE 21 — REGIME ANALYSIS (STEP 11, §L)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

## Method

OOS rows from the integration suite (M3, q=0.15) bucketed by a pre-registered regime
rule computed from decision-time features only (no future information):

```
HIGH_VOL: atrZ60 ≥ +1 · LOW_VOL: atrZ60 ≤ −1
TRENDING: adx14 ≥ 25 · RANGING: adx14 < 20 · NEUTRAL: otherwise
```

Buckets are evaluated on the same pooled OOS rows; sample sizes are reported and
LOW_VOL was **not** reported as a result because it had insufficient samples
(INSUFFICIENT_DATA — explicitly disclosed, not zero-filled).

## Results (M3-mode OOS rows, frozen label)

| Bucket | n | AUC | Net per row | Win rate |
|---|---|---|---|---|
| TRENDING | 21,482 | 0.5399 | −0.149% | 0.397 |
| HIGH_VOL | 4,774 | 0.5454 | −0.330% | 0.363 |
| RANGING | 6,571 | 0.5157 | −0.026% | 0.422 |
| NEUTRAL | 12,992 | 0.5254 | −0.164% | 0.395 |
| LOW_VOL | — | — | **INSUFFICIENT_DATA** | — |

## Findings

1. **Every populated bucket is net-negative.** No regime filter can be justified from
   this evidence (mandate §L: do not create a filter because one historical bucket
   looks good — none does).
2. Predictive skill is *highest* where economics are *worst* (HIGH_VOL: best AUC 0.545,
   worst net −0.33%) — the models rank volatility-driven barrier outcomes well while
   those outcomes cost the most to trade. Consistent with the label-family finding.
3. RANGING is the least-bad bucket economically but is not positive — and the gap to
   other buckets is within noise at these sample sizes. **No regime-aware configuration
   was promoted** (M6 integration also failed: −0.248% mean net, §EXP-21-N).
4. This analysis uses the *frozen* label. If direction-label strategies advance in
   Phase 22, regime interaction must be re-tested there — regime conclusions do not
   automatically transfer across label families.

## Limitations

- Two regime variables (ATR-z, ADX) with arbitrary-but-frozen cutpoints; other
  regime definitions exist and were not tested.
- Bucket counts are temporally clustered (vol regimes cluster in time); effective
  sample sizes are smaller than nominal n. CI-level claims deliberately not made
  per bucket.
