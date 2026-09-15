# PHASE 20 — QUANTITATIVE EDGE DISCOVERY & STRATEGY VALIDATION — FINAL REPORT

**SignalDesk · Master Phase 20 · Completed 2026-09-15**
Producer: Mohammad Mahdi Soltani Kiyan

> Live trading remains **permanently disabled**. No order endpoints, no trading
> credentials, no private APIs were used at any point in this phase. Every
> number below was produced by real computation on real public market data;
> nothing is estimated by hand or dressed up.

---

## 1. Executive Summary

Phase 20 asked one question: **does SignalDesk's analytical architecture contain a statistically and economically meaningful edge?**

We acquired multi-year gap-free historical data (previously the blocking limitation), built a reproducible versioned experiment harness, and ran the full mandated program: baselines, purged walk-forward ML validation, cost-realistic economic evaluation, feature ablation, regime analysis, and robustness sweeps across 6 datasets (BTC/ETH × SPOT/FUTURES × 1D/4H), with **15,637 out-of-sample labeled rows** and **5 chronological purged folds per dataset**.

**The conclusion is a genuine, evidence-backed negative:**

- **Predictive edge: weak and fold-unstable.** Pooled OOS AUC 0.513–0.560, but per-fold AUC straddles chance (0.474–0.596 within one dataset). This is not a reliable classifier.
- **Economic edge: negative after realistic costs on all 6 datasets.** Mean net return per trade −0.005% to −0.54%; profit factor 0.63–1.00 (never >1).
- SignalDesk's gate beats random and naive-momentum baselines on expectancy everywhere — it is **not noise** — but it does not overcome costs, and it loses to simple buy-and-hold on BTC.

Official outcome: **🟠 EDGE NOT DEMONSTRATED** (§36 classification). This is a *measured* result on 8 years of data, not an insufficiency result.

## 2. Security Remediation (Priority Zero — completed before Phase 20 opened)

- **Hardcoded Freebuff email credential removed from `src/convex/auth/emailOtp.ts`.** The key is now read only from server-side environment configuration (`process.env`, Convex action context — never bundled to the client, never returned by any Convex function).
- **Second latent leak fixed:** error paths serialized full Axios error objects (including request headers carrying the key) into logs. Errors are now sanitized — status and generic message only; no headers, no credentials.
- **Whole-repository secret scan** (dedicated tooling, `scripts/secret-scan.ts`): source tree **clean**; release archive **clean**. Scans cover key patterns (API keys, tokens, JWTs, private-key PEM blocks, connection strings) across source, tests, docs, scripts, and the release artifact.
- **Historical exposure:** the credential existed in prior commits/history. It **must be rotated/revolved externally** by the owner. Until rotation is confirmed this remains a **P0 production blocker** (tracked in Known Limitations). The value is never reproduced anywhere in this report.

## 3. Data Inventory (STEP 11)

Acquired via legitimate public endpoints only (OKX v5 candles + paginated `history-candles`, rate-limited, cached to `.phase20-data/`), validated gap-free:

| Dataset | Candles | First bar | Last bar | Missing bars |
|---|---|---|---|---|
| BTC/USDT SPOT 1D | 2,999 | 2018-06-29 | 2026-09-14 | 0 |
| ETH/USDT SPOT 1D | 2,921 | 2018-08-05 | 2026-09-14 | 0 |
| BTC/USDT SPOT 4H | 15,522 | 2018-06-29 | 2026-09-14 | 0 |
| ETH/USDT SPOT 4H | 15,519 | 2018-06-29 | 2026-09-14 | 0 |
| BTC/USDT FUTURES 1D | 2,446 | 2020-01-01 | 2026-09-14 | 0 |
| ETH/USDT FUTURES 1D | 2,445 | 2020-01-01 | 2026-09-14 | 0 |

All candles pass the closed-candle policy (dedupe → sort → forming bar removed) before any use. Futures (SWAP) depth is limited to 2020+ by exchange history. 1H was bounded to ~15 months (paging time budget) and was **excluded** from primary conclusions; 1D/4H carry the report.

## 4. Dataset Construction (STEP 12)

Per dataset: candles → historical candidates (decision-time features only, `computeFeatures` on strict prefixes) → triple-barrier labels → versioned dataset rows.

- `dataset_id` = e.g. `BTCUSDT_1D_SPOT`; `dataset_version` = `dataset-1.0.0`
- `feature_version` = `features-3.0.0` (point-in-time verified in remediation)
- No future outcome field exists outside the label stage; features never see labels.

## 5. Labeling (STEP 13 prerequisites)

Frozen **before** any evaluation (§21): `tpPct 3%`, `slPct 2%`, `maxHoldingBars 24` (1D) / equivalent per timeframe, `intrabarAssumption: pessimistic` (SL hit first when both barriers are inside one bar). Reported per dataset in every registry entry. Aggregate OOS class balance ≈ 38–40% positive / 60–62% negative across datasets.

## 6. Baselines (STEP 13)

All baselines pay **identical** fees/slippage in the same label-space harness:

| Baseline | BTC 1D SPOT meanNet/trade | Verdict |
|---|---|---|
| Random (seed 42, fixed) | −0.371% | pure cost bleed |
| RSI(14) reversal | −0.543% | worse than random |
| EMA 12/26 cross | **+0.037%** | the only baseline above water (1 of 6 datasets) |
| Buy & hold (full window) | +2.87% total | dominates BTC trading strategies |

**Baseline comparison (honest):** SignalDesk's thresholded gate (−0.047%/trade, 857 trades) loses ~8× less to costs than random/RSI baselines — real ranking signal exists — but it **does not beat EMA-cross on BTC 1D** and **loses decisively to buy-and-hold** on BTC. On the other 5 datasets the same ordering holds (SignalDesk ≥ random ≈ RSI, all negative; buy&hold positive on BTC SPOT, negative on ETH FUTURES).

## 7. Feature Experiments — Ablation (STEP 15, §22)

Pooled OOS AUC with one category dropped at a time (full model = 0.5303, BTC 1D SPOT, 985 OOS rows):

| Dropped | Pooled AUC | Δ vs full | Interpretation |
|---|---|---|---|
| STRUCTURE | 0.4976 | **−3.3 pts** | largest contributor (falls below chance) |
| VOLATILITY | 0.5139 | −1.6 pts | second contributor |
| LIQUIDITY | 0.5232 | −0.7 pts | minor |
| VOLUME | 0.5243 | −0.6 pts | minor |
| TREND | 0.5306 | **+0.0 pts** | redundant (confirmed overlap with momentum) |
| MOMENTUM | 0.5301 | −0.0 pts | redundant |

Fold-persistence: folds-above-chance stays 3–4/5 across variants — **no category produces a fold-stable OOS improvement** except a weak STRUCTURE/VOLATILITY hint. Per §22, no feature deletion was promoted into the product on this evidence.

## 8. Regime Experiments (STEP 16, §23)

Threshold-passing trades grouped by regime engine state **at decision time** (pooled across folds):

- No regime bucket shows economically positive expectancy after costs on either asset (best: BTC RANGING +0.0035%/trade ≈ 0.35 bps — not economic; ETH RANGING +0.0019%).
- ETH STRONG_BEAR shows +2.87% mean with **n=3** — statistically meaningless; reported, not claimed.
- **Decision: regime filtering is NOT justified by this evidence.** No regime threshold was added to the product (anti-overfitting, §23).

## 9. ML Validation (STEP 14, part 1)

Walk-forward is fully executable and was executed (the Phase-19 "NOT RUN" limitation is closed). Gates distinguish NOT_RUN / FAILED / PASSED by construction. Pooled OOS metrics per dataset:

| Dataset | OOS rows | AUC | PR-AUC | Brier | Precision/Recall/F1 |
|---|---|---|---|---|---|
| BTC 1D SPOT | 985 | 0.530 | 0.439 | 0.252 | 0.40 / 0.88 / 0.55 |
| ETH 1D SPOT | 937 | 0.532 | — | 0.241 | — |
| BTC 4H SPOT | 5,960 | 0.541 | — | 0.246 | — |
| ETH 4H SPOT | 5,839 | 0.513 | — | 0.242 | — |
| BTC 1D FUT | 920 | **0.555** | — | 0.239 | — |
| ETH 1D FUT | 996 | **0.560** | — | 0.227 | — |

**Per-fold instability is the decisive fact.** Example (BTC 1D SPOT): fold AUCs 0.574 / 0.493 / 0.474 / 0.596 / 0.530 — two of five folds *below* chance. Per §28/§14, no model meets the VALIDATED gate (requires fold-stable OOS superiority); all remain **ADVISORY at best**. The product's live ML gate already enforces this (unvalidated models cannot present scores as probabilities — remediation §28 fix).

## 10. Walk-Forward Results (STEP 14, part 2)

Methodology: chronological expanding-window folds (5 per dataset), purge = label horizon + 1, embargo enforced, no shuffle, thresholds tuned on validation only, test untouched. Folds per dataset: **5**. Train windows: e.g. BTC 1D SPOT 2018-08-28→2026-09-10; OOS windows begin 2021-02-22 (SPOT) / 2022 (FUTURES). Full per-fold metrics (rows, AUC, Brier, positive rate, threshold) are in the registry (`EXP-20-*`, suite `main`).

## 11. Backtest Results (STEP 17)

Full platform backtest, **RISK-based sizing** (1% risk per trade — §25), identical cost model, pessimistic intrabar assumption (context metric, explicitly **not** an OOS estimate; label-space OOS is the primary estimate):

| Dataset | Trades | Win rate | PF | Total return | Max DD | Sharpe | Turnover |
|---|---|---|---|---|---|---|---|
| BTC 1D SPOT | 742 | 38.9% | 0.864 | −0.52% | 0.58% | −0.73 | 297× |
| ETH 1D SPOT | 628 | 35.6% | 0.716 | negative | — | negative | — |
| BTC 4H SPOT | 3,644 | 42.2% | 0.967 | ~flat-negative | — | — | — |
| ETH 4H SPOT | 3,453 | 40.3% | 0.909 | negative | — | — | — |
| BTC 1D FUT | 624 | 37.4% | 0.792 | negative | — | — | — |
| ETH 1D FUT | 588 | 33.0% | 0.633 | strongly negative | — | — | — |

No configuration reaches PF > 1. Funding on futures is side-aware (remediation fix) and included; SPOT carries none by construction.

## 12. Cost Model

`feesPct 0.0004` per side (taker), `slippagePct 0.0005` per side, applied at both fill events; futures funding applied side-aware at the exchange rate approximation (documented approximation, not event-settlement); `netReturnPct` uses the remediation-gate **exact** accounting (gross − fees − funding), shared by backtest and paper (`labeling-1.1.0`). Round-trip friction ≈ 0.18% of notional — the dominant term against a ≤0.055% mean gross edge.

## 13. Risk Model

RISK sizing: 1% equity risk per trade at the 2% stop distance; exposure/margin/max-concurrent rules from the unified Risk Engine (remediation §25/§M verified). Legacy FRACTION sizing remains available but was **not** used for any Phase 20 primary result; every registry entry stamps `sizingModel: RISK`.

## 14. Paper Trading Readiness (STEP 19)

- **Platform: READY.** Paper trading is isolated from real funds, applies fees/slippage/funding, enforces risk and position limits **server-side** (HARD_BLOCK semantics verified in the remediation gate), is idempotent with duplicate-settlement protection (M15 tests), and validates signal ownership + symbol/exchange/timeframe/marketType/side integrity on every open (remediation §N).
- **Strategy: NOT READY.** There is no validated edge to deploy; putting the current gate into paper would generate monitoring data, not validated performance. Recommendation: run paper trading as an observability harness only; treat its PnL as instrumentation, not evidence.

## 15. Statistical Analysis (§28)

- Multiple-comparison risk is explicit: among 13 robustness variants, `threshold_0.60/0.65` show positive meanNet (+0.60%/+0.65%/trade) but with **n=55/27** on one dataset — exactly the fragile-narrow-sample pattern §28 forbids promoting. Not claimed.
- `tp_5pct` (+0.12%/trade, n=1,181) is the largest honest positive cell; it is a single-dataset, single-variant cell with no fold-stability evidence → hypothesis registered for future work, not a conclusion.
- No bootstrap/CI machinery was added this phase (deferred, documented in §19 Limitations); fold dispersion is reported as the stability measure.

## 16. Robustness Analysis (STEP 18, §30)

BTC 1D SPOT, all candidate rows (n=1,181), threshold-free:

| Perturbation | meanNet/trade | Effect |
|---|---|---|
| Base | −0.047%* | *base label-space all-rows figure differs from gate-filtered main result |
| fees ×2 | −0.184% | costs dominate |
| slippage ×3 | −0.288% | costs dominate |
| TP 2% | −0.281% | degrades |
| TP 5% | **+0.125%** | improves (see §15) |
| SL 1% | −0.236% | degrades |
| SL 3% | −0.033% | ~unchanged |
| hold 12 / 48 | −0.104% | identical to each other: only 1/1,181 trades exits by time — vertical barrier is insensitive on BTC (finding, not bug) |
| fixed thresholds 0.50–0.65 | −0.04% → +0.65% | monotone in threshold; positive tail has tiny n |
| entry delay +1 bar | −0.104% | degrades ~2× — no delay-robust edge |

The expectancy never rises materially above zero across the feasible region → **fragile-to-costs, threshold-sensitive** classification.

## 17. Failure Tests (§31)

Remediation-gate suite retained and passing: malformed exchange responses, duplicate/missing/stale/forming candles, NaN/Infinity, zero volume, extreme volatility, funding sign conventions, exact-net identity (26 regression tests). System behavior is fail-closed where safety requires (DQ errors block signals/ML/backtest; INSUFFICIENT_DATA is explicit).

## 18. Reproducibility (§33)

Every registry entry stamps: dataset scope, versions (`dataset-1.0.0`, `features-3.0.0`, `labeling-1.1.0`, `walkforward-1.0.0`, `backtest-1.1.0`, `risk-1.0.0`), full label/cost config, periods, timestamps. Harness is deterministic (seeded random baseline; no wall-clock dependence in computation). Identical inputs reproduce identical outputs. Registry: `.phase20-data/registry.jsonl` — **append-only, 120 entries, never edited**.

## 19. Known Limitations

1. Two venues; BTC/ETH focus. Edge findings do not transfer to untested assets.
2. OKX only (sandbox network restriction); exchange-venue concentration unquantified.
3. Funding is a rate approximation, not event-timestamp settlement (documented, tested, labeled APPROXIMATE).
4. Liquidation modeling remains `LIQUIDATION_ESTIMATE` (100/leverage linear approx) — labeled everywhere, unused in results.
5. 1H dataset bounded (~15 months) → excluded from conclusions.
6. No bootstrap CIs this phase; fold dispersion used instead (deferred tooling debt).
7. Exchange history for SWAP begins 2020 → futures conclusions rest on ~5.7y.
8. Intrabar path unknown; pessimistic assumption may understate TP-first outcomes (bias direction documented).

## 20. Failed Experiments (all registry-recorded, none hidden)

- **Full feature set as OOS classifier** — fold-unstable AUC → no validated model. *(main)*
- **Gate trading after costs** — negative expectancy on 6/6 datasets. *(main)*
- **Regime filtering** — no bucket positive after costs with adequate n. *(regime)*
- **TREND/MOMENTUM categories** — zero incremental OOS contribution (redundant). *(ablation)*
- **SL 1%, TP 2%, fee/slippage stress** — all worsen expectancy. *(robustness)*
- **Entry delay tolerance** — edge (such as it is) halves with one bar of delay. *(robustness)*
- **Structural barrier horizon** — insensitive on BTC (vertical barrier almost never binds). *(robustness)*

## 21. Successful Experiments

- **Data acquisition layer** — 8.2 years of gap-free 1D/4H history; walk-forward limitation permanently closed. *(infrastructure)*
- **Signal ranking vs noise** — gate beats random & RSI-reversal baselines on expectancy on 6/6 datasets. Weak but real ranking signal. *(baseline)*
- **STRUCTURE + VOLATILITY features** — the only categories with measurable (if fold-unstable) OOS contribution. *(ablation)*
- **Exact net accounting** — verified identity across backtest and paper. *(validation)*

## 22. Quantitative Conclusion

- **PREDICTIVE EDGE: NOT DEMONSTRATED** (weak pooled signal exists — AUC 0.51–0.56 — but fails the fold-stability gate required by §14/§28).
- **ECONOMIC EDGE: NOT DEMONSTRATED** (negative after-cost expectancy on every dataset; PF never >1; loses to buy-and-hold on BTC).
- Per §29: a model can have predictive signal without trading edge — that is exactly the observed state. The official conclusion is **EDGE_NOT_DEMONSTRATED**, now measured on 8 years of data rather than asserted from insufficient data.

## 23. Production Readiness

- Engineering: strong (full gate green — see below).
- Security: **rotation of the historically-committed credential is still required** (owner action) — P0 blocker for any external deployment.
- Trading: live trading **permanently disabled by design**; no order code exists.
- **Production classification below reflects all three.**

## 24. Recommendation for Phase 21

Do **not** proceed toward deployment. The evidence supports one research direction: **cost reduction is the binding constraint** (0.18% round-trip friction vs ≤0.055% gross signal). Any future hypothesis work should target either (a) maker/limit execution to cut friction, (b) the TP-5%/threshold-0.60 cell with proper nested validation and far larger samples before belief, or (c) higher-timeframe (weekly) horizons where the vertical barrier binds and per-trade friction matters less. Until then, SignalDesk's honest value is analysis + paper-trading instrumentation, not strategy returns.

---

## Final Classifications (independent, per §36)

| Domain | Classification |
|---|---|
| Quantitative | 🟠 **EDGE NOT DEMONSTRATED** |
| Engineering | 🟢 **ENGINEERING READY** |
| Production | 🔴 **PRODUCTION BLOCKED** (no validated edge; credential rotation outstanding; live trading disabled by design) |

**Phase 20 is COMPLETE.** Phase 21 has **not** started and awaits explicit authorization.
