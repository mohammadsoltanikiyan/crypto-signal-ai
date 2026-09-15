# PHASE 20.5 BASELINE — What Phase 20 Established

*Input to Phase 20.5. Read-only record of Phase 20 outcomes; history is NOT rewritten.*

## 1. What Phase 20 tested

- 6 datasets: BTC/ETH × SPOT/FUTURES × 1D/4H (39,832 candles, 2018→2026 SPOT, 2020→2026 FUTURES, all gap-free, OKX public API only).
- Purged, embargoed, chronological walk-forward (5 folds/dataset; thresholds tuned on validation only; test untouched).
- Triple-barrier labels, FROZEN before evaluation: tp 3% / sl 2% / 24-bar horizon (1D-equivalent), pessimistic intrabar.
- Costs: 4 bps/side fees + 5 bps/side slippage (~0.18% round trip), side-aware funding on futures.
- Sizing: RISK (1% equity risk/trade) — never the legacy fraction model.
- Suites: main, baseline (random/RSI-reversal/EMA-cross/buy&hold), backtest, ablation, regime, robustness. Registry: 120 append-only entries.

## 2. What worked

- **Data acquisition layer** — multi-year gap-free history; the Phase-19 "insufficient data" limitation is closed.
- **Signal ranking vs noise** — the gate beats random and RSI-reversal baselines on after-cost expectancy on 6/6 datasets (−0.047%/trade vs −0.37%/−0.54% on BTC 1D SPOT). Weak but real ranking information exists.
- **STRUCTURE + VOLATILITY features** — the only categories with measurable OOS contribution (drop-STRUCTURE −3.3 AUC pts; drop-VOLATILITY −1.6).
- **Exact net accounting** — verified identity across backtest and paper (gross − fees − funding).

## 3. What failed

- **Economic edge on every dataset**: mean net/trade −0.005%…−0.54%, PF 0.63–1.00 (never >1). BTC 1D backtest: −0.52% total, Sharpe −0.73, turnover 297×.
- **Fold-stable prediction**: pooled AUC 0.513–0.560 but per-fold AUC straddles chance (0.474–0.596) → no VALIDATED model.
- **Regime filtering**: no bucket positive after costs with adequate n.
- **TREND/MOMENTUM categories**: zero incremental OOS contribution (redundant).
- **Cost/robustness stress**: fees ×2, slippage ×3, SL 1%, TP 2%, entry delay +1 bar — all worsen expectancy.

## 4. What was inconclusive

- **TP 5% variant**: +0.125%/trade (n=1,181, one dataset, no fold-stability evidence) — hypothesis only.
- **High thresholds 0.60/0.65**: +0.60/+0.65%/trade but n=55/27 — the fragile-narrow-cell pattern §28 forbids promoting.
- **ETH STRONG_BEAR bucket**: +2.87% mean with n=3 — meaningless sample.
- **1H timeframe**: bounded to ~15 months, excluded from conclusions.

## 5. Current best configuration

Frozen label config (tp 3/sl 2/24 bars, pessimistic), RISK sizing, walk-forward with per-fold validation thresholds, full feature set (features-3.0.0). Best dataset: BTC 1D SPOT (least-negative expectancy, PF 0.962 — still <1).

## 6. Current worst configuration

ETH 1D FUTURES: AUC 0.560 (highest!) yet mean net/trade −0.54%, PF 0.63 — the clearest demonstration that predictive ranking ≠ economic edge under costs.

## 7. Current known weaknesses

1. **Cost dominance**: 0.18% round-trip friction vs ≤0.055% mean gross edge — the binding constraint.
2. **Turnover**: 297× annualized on the 1D backtest; 5,704 trades on BTC 4H OOS.
3. **Asset/timeframe concentration**: 2 assets, 2 timeframes, 1 venue.
4. **No cross-asset/cross-timeframe generalization tests.**
5. **No score-bucket analysis** (does the score actually rank outcomes monotonically?).
6. **No break-even/turnover decomposition** (weak prediction vs good prediction destroyed by churn).
7. **Raw data lived in a cache (`.phase20-data/`), not an immutable archive.**
8. No entry-timing or exit-structure analysis.

## 8. What Phase 20.5 will attempt to improve

1. **Permanent immutable raw archive** (`data/raw/...`, manifests, SHA-256, resumable, gap-honest) — ≥250k raw candles target.
2. **Universe expansion**: 9 assets × SPOT/FUTURES × 1D/4H (Tier 1–2 majors; inclusion reasons recorded).
3. **Diagnose WHY the edge dies**: score buckets, cost break-even, turnover mechanisms (threshold/persistence/cooldown), entry timing.
4. **Feature research**: STRUCTURE/VOLATILITY-first combinations; incremental value only.
5. **Cross-asset / cross-timeframe validation** (train multi-asset → test unseen asset).
6. **ML retraining on expanded data with champion/challenger discipline** — promotion only on OOS + economic + stability gates.
7. Outcome classified honestly as EDGE IMPROVED / UNCHANGED / WORSE / NOT DEMONSTRATED / INSUFFICIENT DATA.

**Classification at Phase 20 close: 🟠 EDGE NOT DEMONSTRATED (measured). Live trading disabled.**
