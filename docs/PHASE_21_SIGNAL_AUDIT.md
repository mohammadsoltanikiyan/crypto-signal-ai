# PHASE 21 — CURRENT SIGNAL ENGINE AUDIT (STEPS 1–3)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

> Audit only — production logic was NOT modified. This document is the explicit
> baseline representation required by mandate §A, plus the measured STEP-3 benchmark.

## 1. Static audit — how the current signal is built

**Score flow** (production path, unchanged in Phase 21):

```
candles → indicators → 4 category scores (TREND, MOMENTUM, VOLATILITY, VOLUME)
        → adaptive per-category weights (0.5×–1.5×, min 5 feedback samples)
        → blended score −100..+100
        → side: LONG ≥ +25 · SHORT ≤ −25 · NEUTRAL otherwise
        → probability (heuristic blend of |score| + feedback win-rate prior — NOT a trained probability)
        → gate: NEUTRAL→BLOCK · <35 BLOCK · <50 WARN · else PASS
```

**Features influencing the score**, by category (engine `categories.ts` / `features.ts`):

| Category | Features |
|---|---|
| TREND | EMA(9/21/50) stack spread, EMA slope, ADX(14), DI spread, ret1/3/5 |
| MOMENTUM | RSI(14), MACD hist, ROC(10), StochK(14) |
| VOLATILITY | ATR(14)%, BB width, BB z-position, realized vol, ATR z-60 |
| VOLUME | volume ratio(30), MFI(14), OBV flow(10) |
| STRUCTURE | structure bias (swing points), range position, breakout flag |
| PRICE_ACTION/LIQUIDITY | hl range, close location value, gap, VWAP distance |

**Spot vs Futures:** shared feature extraction and categories; Futures adds SHORT
candidates, funding/OI context in settlement, leverage/liquidation-estimate fields,
and direction-specific cost treatment. Signal construction itself is the same scorer.

**Regime influence:** the regime engine labels TRENDING/RANGING/HIGH_VOL/LOW_VOL/NEUTRAL
and is surfaced to the UI/gate, but it does **not** gate signal emission — it is context,
not a filter (relevant to §L findings).

## 2. Structural observations (pre-measurement)

- Thresholds (±25 side, 35/50 gate) and weights were fixed before any OOS machinery
  existed; nothing in the pipeline ever validated them against outcomes.
- The "probability" is a heuristic blend — uncalibrated, never labeled P(WIN) in UI
  (Phase 20 remediation), but also never rank-validated until this phase.
- Signal frequency is a design constant (candidate generation), not an outcome of any
  edge budget: nothing ties #candidates to the 0.18% round-trip cost.
- Redundancy candidates: three correlated volatility measures; four volume features.

## 3. Measured STEP-3 benchmark (EXP-21-A, 37 records, 36 scopes deduped)

Through the official backtester path, all 36 scopes:

| Metric | Value |
|---|---|
| Candidate decisions (all scopes) | 45,893 |
| Engine-score AUC on OOS-labeled candidate rows | **0.5108** |
| All-throw net per trade (candidates, frozen label) | **−0.24%** avg (weighted) |
| Scopes positive after costs | **0/36** |
| Best scope (pre-cost, Phase 20.5 record) | BTC 4H +0.162% vs 0.18% round trip |

Score-quartile conditioning (decision-time scores, OOS rows): weak and non-monotone —
higher score does not consistently mean better outcome; only the extreme quartile
behaves distinguishably from chance.

## 4. Baseline representation for Phase 21

- `signaldesk-engine-baseline` registered as RESEARCH → REJECTED candidate
  (net expectancy ≤ 0 in all 36 scopes — it cannot be promoted as-is).
- Frozen label: TP 3% / SL 2% / 24 bars, pessimistic intrabar, fees 4 bps + slippage 5 bps
  (from Phase 20, unchanged).
- Frozen WF protocol: anchored, 3 folds, test = last 40%, embargo 25 bars, seed 42.

## 5. Answers to the §A checklist

- Too frequent? **Yes** relative to its information content (AUC 0.511 vs 0.18% costs).
- Timing the problem? Partially — Phase 20.5 showed exit capture ≈74%; entry timing
  variants were re-tested in Phase 20.5 M-entry research with no rescue.
- Direction the problem? **Yes — primary.** Score barely ranks outcomes.
- Exit timing the problem? No (capture 74%, MFE/MAE diagnostics).
- Regime selection the problem? Regime info exists but is not used as a filter;
  when tested as one (§L/§N M6) it did not produce positive expectancy.
- Redundant features? Volume group (confirmed by ablation, §EXP-21-D).
- Useful features? Volatility/trend state (GBM gain); nothing dominant.
