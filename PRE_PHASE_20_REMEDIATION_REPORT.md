# PRE-PHASE-20 REMEDIATION & VALIDATION GATE — FINAL REPORT

**SignalDesk · Post-Phase-19 Mandatory Remediation · Executed 2026-09-15**
Producer: Mohammad Mahdi Soltani Kiyan

> **PHASE 20 HAS NOT STARTED.** This work is explicitly *not* a roadmap phase
> and carries no phase number. All Phase 0–19 numbering is preserved intact.

---

## 1. Baseline Freeze (A)

Recorded before any modification (all commands re-runnable):

| Item | Value |
|---|---|
| Project version | 1.0.0 (SignalDesk v1.0 Release Candidate) |
| Node / Bun | v24.18.0 / 1.3.14 |
| Tests (baseline) | ✅ 435/435 pass, 2,927 expects, 19 files |
| TypeScript (baseline) | ✅ `bun tsc -b --noEmit` — 0 errors |
| ESLint (baseline) | ✅ 0 errors, 10 pre-existing warnings |
| Convex (baseline) | ✅ pushed, `schemaValidation: true` live |
| Build | Not run — platform policy forbids production builds unless requested |
| Phase 19 claims on record | EDGE NOT DEMONSTRATED · walk-forward NOT RUN (insufficient data) · single-split 1d artifact train AUC 0.429 (below chance, n=20 val) · GO for platform / NO-GO for external deployment |
| Key versions | strategy-3.1.0 · features-3.0.0 · regime-1.0.0 · labeling-1.0.0→**1.1.0** · backtest-1.0.0→**1.1.0** · paper-2.0.0→**2.1.0** · risk-1.0.0 · corr-1.0.0 · pipeline-1.1.0 · gate-1.0.0 · obs-1.0.0 · dataset/logistic/calibration/walkforward 1.0.0 |

**Post-remediation verification (all re-run at close):** 471/471 tests (+36),
tsc 0 errors, ESLint 0 errors / 10 warnings, Convex pushed (validation ON).

---

## 2. Fixes Implemented (mandate section → change)

Every change: implemented + tested + documented. No silent assumption changes;
no test weakened; no functionality removed.

| # | Section | Fix |
|---|---|---|
| F1 | §6 B | **Formal closed-candle policy.** New pure `normalizeClosedCandles` (dedupe-by-open-time keeping last row → sort oldest→newest → drop any bar with `now < open+interval`) applied at the single fetch chokepoint `fetchKlines` — every consumer (scan, chart, settle, manual close, ML scripts) inherits it. A forming bar can only be reclassified after the cache TTL: conservative by construction. |
| F2 | §6 B | **Weak partial-candle detection retired.** The old `PARTIAL_FINAL_CANDLE` heuristic used abnormal range as "proof" of partiality — wrong (a half-formed bar has a *truncated* range). Renamed `SUSPICIOUS_LAST_CANDLE`, demoted to a tail-anomaly detector; the authoritative verdict is time-based `lastCandleClosed` in the DQ report. Staleness now measured from bar **close** (a forming bar is 0 bars stale, not "1 bar stale"). |
| F3 | §7 D | **40-vs-51 seam closed.** DQ floor = `FEATURE_LOOKBACK_NEEDED` (51). Previously 40–50 candle series passed DQ, then silently produced feature-less "analysis" (`computeFeatures → null → unknownRegime`) presented as precise. Error message now carries `INSUFFICIENT_DATA` explicitly. |
| F4 | §13/§14 G+H | **Validation-status gate.** `validationStatusOf` (pure, tested): NOT_VALIDATED / ADVISORY / VALIDATED with explicit bars (≥100 OOS rows; pooled WF AUC ≥ 0.55 for VALIDATED; single-split never above ADVISORY even with n≥100 and AUC>0.5; AUC≤0.5 or null → NOT_VALIDATED). Persisted at training (`mlModels.validationStatus`), resolved at the live gate (`effectiveValidationStatus`; pre-gate artifacts = NOT_VALIDATED, never silently upgraded). **A NOT_VALIDATED model's score no longer replaces `probability`** — the gate line is labeled `NOT VALIDATED (heuristic fallback stands)`. |
| F5 | §15 I | **Sizing-model unification.** `BacktestConfig.sizingModel`: `"FRACTION"` (legacy default, unchanged results) or `"RISK"` — commits exactly the notional that loses `riskPerTradePct` of equity at the stop (the Risk Engine's model), capped at `positionFraction × leverage` with per-trade `sizingCapped` disclosure. One authoritative definition of realistic sizing; no silent switch. |
| F6 | §16/§17 J+K | **Exact net accounting.** `netReturnPctOf` = gross − fees − funding (single shared helper). Backtest trade records and paper (settle + manual close) now carry funding-inclusive `netReturnPct`; `pnlQuote/notional` equals it by construction. The misleading `gross − 2×feesPct` semantic is retired everywhere except ML labels (documented: labels approximate a fee-only spot round trip — no funding input exists in `TripleBarrierConfig`). Versions bumped: labeling-1.1.0, backtest-1.1.0, paper-2.1.0. |
| F7 | §18 K | **Latent funding-sign bug fixed in backtest too.** Funding accrual was unsigned: shorts were *charged* a positive rate instead of receiving it (moot while the default rate was 0 — the same latent-bug class M15 fixed in paper). Now side-aware: LONG pays positive rates, SHORT mirrored. Signed `fundingPaid` (negative = income). |
| F8 | §19 L | **LIQUIDATION_ESTIMATE semantics.** `100/leverage` kept as the documented isolated-linear approximation (`LIQUIDATION_MODEL = "ISOLATED_LINEAR_ESTIMATE"`, `LIQUIDATION_ESTIMATE_NOTE`), never presented as an exchange liquidation price: UI badge `LIQ EST` + tooltip (true distance is shorter — MMR > 0), SIGNAL DETAIL line says "liquidation estimate … approximate", always used with the `LIQ_BEFORE_STOP_MARGIN` safety factor. |
| F9 | §22 N | **Signal↔paper integrity enforced.** `getSignalForPaperIntegrityInternal`: ownership + symbol/exchange/timeframe/marketType/side equality before any open may cite a signal; foreign/nonexistent ids are indistinguishable (`SIGNAL_NOT_FOUND` — no cross-user probing). Plus entry-price sanity: >±25% from the live price is refused (stale-signal protection), with the fetch-failure path honestly proceeding without opinion. |
| F10 | §24 P | **Schema strengthened (live-validated).** `mlModels.metrics` fully typed (rocAuc/prAuc/brier/precisionRecallF1/confusion/calibrationBins), `classBalance` typed, `standardizer` typed (scoring-critical), `calibration` typed incl. explicit `null` ("not applied" ≠ absent — discovered via a real live-document validation failure during the push), `validationStatus` union. Remaining `v.any()` (datasetReport, trainConfig, walkForward) documented as internal-only/verbose with the typed source-of-truth interfaces named. |
| F11 | §26 R | **Malformed-response hardening.** `parseKlinesGeneric` never throws on wrong-shape bodies: every layout guards null/array and drops non-numeric rows → `[]` → ≥40-candle floor → `null` → NO_DATA. 25 new failure-injection tests (wrong shapes, partial corruption, unit normalization, dedupe, forming-bar drop, DQ edge cases, net-accounting identity). |
| F12 | §28 T | **Frontend honesty.** `P(WIN)` → `P(WIN)*` with the asterisk explained in-code and the exact status (heuristic vs model+validationStatus) always visible in SIGNAL DETAIL; engine gate lines now say `confidence … heuristic blend, NOT a validated probability`; ML gate lines carry `status ADVISORY/VALIDATED` or `NOT VALIDATED`; LIQ EST labeled. |
| F13 | §25 Q | **Cache-honesty documentation.** The TTL cache is **process-local per Convex isolate** — correct for this deployment (single-tenant actions, 2-min TTL, stale-fallback), NOT a distributed cache and never to be described as one. Adaptive-weight loads already indexed + per-group cached per scan run (Phase 13 fix); signal history bounded (Phase 18 fix). |
| F14 | §29 U | **Release hygiene.** Archive regenerated: 156 files, 438 KB, no nested archives, no caches, no stale artifacts; served copies refreshed under `public/downloads/`. |

---

## 3. Audited & Verified Without Changes (with evidence)

| Area | Verdict |
|---|---|
| §10 Spot/Futures separation | **VERIFIED** — spotEngine never imports derivatives/funding/leverage/liquidation; scan path dispatches `fetchSpotData` vs `fetchFuturesData`; futures UNAVAILABLE semantics preserved (never zero-filled). |
| §12 ML isolation | **VERIFIED** — labels use future bars by definition but are never features; chronological split with purge+embargo; features-selected-on-train; threshold-on-train; Platt calibration on walk-forward OOF logits only, justification-gated; walk-forward folds proven leak-free (`foldIsLeakFree` tests). |
| §20/§21 Risk policy & rejections | **VERIFIED** — one authoritative policy in `risk.ts` (RISK_PER_TRADE_PCT=1, MAX_TOTAL_OPEN_RISK_PCT=6, halts: 4 consecutive losses / daily-loss / drawdown, LIQ_BEFORE_STOP_MARGIN); paper open path re-checks sizing + portfolio guards **server-side** and throws (HARD_BLOCK); UI toasts surface guard codes verbatim — no UI/server mismatch. Entry is HARD_BLOCK for sizing/portfolio guards; the signal-level gate remains advisory-only in narrative (no execution exists to bypass). |
| §23 Portfolio correlation | **VERIFIED** — `corr-1.0.0` priors are explicitly DECLARED, never presented as measured historical correlation (docs + UI ladder disclosure). |
| §27 Reproducibility | **VERIFIED** — 11-version chain persisted on every signal/position/model; versions bumped where semantics changed (labeling/backtest/paper) so old artifacts remain distinguishable. |
| §5 Security | **VERIFIED** — 27/27 public functions auth-checked; ownership re-checked on mutations; `schemaValidation: true` live; symbol regex blocks URL injection; secrets read server-side only (`GROQ_API_KEY`/`GROQ_MODEL` in the action; nothing else). |

---

## 4. Security Ownership Finding (mandate §2)

The known hardcoded Freebuff API credential was **not modified, rotated, or
moved** — per the owner's explicit instruction it remains the owner's item to
fix. It is recorded here as a **production blocker (P0)** for any external
deployment. Secrets sweep: no other credential material exists in the source
tree; the only env reads are the server-side Groq key/model; `.env*` files are
excluded from the release artifact by construction.

---

## 5. Claim Verification — PHASE_REPORT.md (mandate §30)

Audited against the code and live runs. No history rewritten.

| Phase-19 report claim | Verdict |
|---|---|
| "435/435 tests, tsc clean, eslint clean, Convex pushed" | **VERIFIED** (reproduced at baseline) |
| "GO for platform / NO-GO for external deployment" | **VERIFIED** (consistent with this gate's outcome) |
| "Walk-forward NOT RUN — insufficient data (OKX 300-bar cap; other venues unreachable)" | **VERIFIED** (re-executed live during this gate: `WALKFORWARD_INSUFFICIENT_DATA: fold 0 has 6 train rows after purge` on 1d; `INSUFFICIENT_DATA` on lower timeframes) |
| "Single-split 1d artifact: train AUC 0.429 (below chance), val n=20" | **PARTIALLY_VERIFIED** — the artifact and numbers are as reported, but n=20 validation is too small to assert even "below chance" reliably; correctly classified NOT_VALIDATED by the new gate |
| "All 15 subsystems mapped, no missing wires" | **VERIFIED** (spot-checked during this gate: DQ→features→engines→gate→risk→paper→portfolio→frontend chains) |
| "No critical findings in red-team W" | **SUPERSEDED** — this gate found two latent correctness issues the W audit missed: unsigned backtest funding (F7) and the misleading `netReturnPct` (F6). Both fixed; neither was a live-money risk (no execution exists) but both would have corrupted any future edge evidence. |
| Earlier-phase claims (paper/backtest shared semantics, M16 guard math, M17 chart math) | **VERIFIED** via their pinned tests (all still green) |

No claim was found **FALSE**. The `netReturnPct` documentation previously
described the approximation openly (honest), but the field's *name* overpromised
— fixed by making the value exact rather than renaming the lie.

---

## 6. Data Limitations (unchanged, restated honestly)

- **Available horizon:** OKX ≤ 300 bars/request (the only reachable venue from
  this sandbox); Binance/MEXC/Bybit/KuCoin return 0 candles here (network
  restriction, verified repeatedly). Other environments may reach more.
- **INSUFFICIENT_DATA** is the honest state for: any walk-forward (needs ≥200
  usable candles plus purge room), any VALIDATED model claim, any edge claim.
- Feature minimum: ≥51 closed candles. Scan floor now equals it. ML pipeline
  floor: ≥200 candles + ≥20 labeled candidates.
- **NOT_VALIDATED** applies to every model artifact that exists or could exist
  in this environment today. **EDGE_NOT_DEMONSTRATED** remains the official
  quantitative conclusion.

---

## 7. Final Quantitative Report (mandate §31)

Measured where measurable; explicitly unavailable where not.

| Field | Value |
|---|---|
| Data horizon | ≤300 candles per fetch (OKX 1d ≈ 300 days; 15m ≈ 3 days); no longer horizon reachable |
| Symbols / exchanges / timeframes tested | BTC/USDT · okx (reachable), binance/bybit/kucoin/mexc (unreachable here) · 15m/1h/4h/1d |
| Walk-forward status | `WALK_FORWARD_NOT_RUN — REASON: INSUFFICIENT_DATA` (re-verified live this gate) |
| Single-split metrics (1d artifact) | train AUC 0.429, val n=20, Brier 0.331 — **NOT_VALIDATED**, insufficient n; not evidence of anything |
| ROC-AUC / PR-AUC / Brier / LogLoss / calibration / precision / recall / F1 / confusion / class balance | **Implemented and persisted on every training run** (metrics + walkForward artifacts); reportable only when data supports a run — currently INSUFFICIENT_DATA |
| Fees | 4 bps one-way (declared prior, both paper & backtest) |
| Slippage | 5 bps base + 0.0025·√(notional/ADV), cap 40 bps; missing ADV → flat base with disclosure |
| Funding | Side-aware, per-8h rate captured at entry (futures), accrual over hold; backtest default rate 0 (declared) with the sign convention now correct |
| Risk assumptions | 1% risk/trade, 6% max open risk, 12% base / 18% group / 10% effective-risk caps (declared priors, versioned) |
| Liquidation assumptions | **LIQUIDATION_ESTIMATE** — linear isolated-margin ≈ 1/leverage, not a venue price |
| Backtest assumptions | next-bar-open fills, pessimistic intrabar, barriers shared with labeling, equity marked per bar, end-of-data force-close |
| Paper assumptions | same barrier/fill/cost model as backtest; size-aware slippage; funding captured at entry; MANUAL closes accrue real hold funding |
| Feature / labeling / model / validation versions | features-3.0.0 · labeling-1.1.0 · logreg-l2-1.0.0 · platt-1.0.0 · walkforward-1.0.0 · pipeline-1.1.0 |
| **Edge conclusion** | **EDGE_NOT_DEMONSTRATED** (unchanged, unchanged by this gate) |

---

## 8. Deferred Items (documented, prioritized, non-blocking)

| Item | Priority | Why deferred |
|---|---|---|
| Tiered per-venue maintenance-margin data for true liquidation prices | P2 | Public contract-spec endpoints unavailable in-sandbox; estimate is conservatively labeled and safety-factored |
| `v.any()` on datasetReport/trainConfig/walkForward | P3 | Internal-only verbose artifacts; typed interfaces exist as source of truth; no read-path depends on the looseness |
| Backtest RISK sizing not yet the UI-visible default | P3 | Opt-in keeps historical reproducibility; flip after walk-forward becomes runnable with real data |
| Multi-timeframe chart switcher, OI/funding overlays, virtualization | P3 | Feature polish, no correctness impact |
| Cross-tab portfolio invalidation | P3 | Convex reactive subscriptions make the staleness window one render |

---

## 9. Remaining Blockers

| Blocker | Severity | Owner |
|---|---|---|
| Hardcoded Freebuff API credential | **P0 for any external/production deployment** | Project owner (explicitly claimed; untouched by this gate) |
| EDGE NOT DEMONSTRATED / walk-forward unrunnable in-sandbox | Structural (data availability, not code) | Re-run in an environment with full venue history |

---

## 10. Final GO / NO-GO Gate (mandate §33)

## **🟡 YELLOW — TECHNICALLY READY, QUANTITATIVE EDGE NOT DEMONSTRATED**

- Every critical correctness blocker found by this gate was **fixed and
  test-pinned** (F1–F12). Zero unresolved critical findings in code.
- The platform is internally consistent, reproducible, auditable, and honest
  about every approximation and every unvalidated claim.
- Quantitative edge remains **EDGE_NOT_DEMONSTRATED** — the available data
  cannot produce the out-of-sample evidence required. This is a data-availability
  fact, not a platform defect.
- **"READY" refers to Phase 20 technical readiness only and explicitly does NOT
  mean safe for real-money trading.** Real-money approval is a separate decision
  that requires: the credential blocker resolved by the owner, an environment
  with sufficient market history, and a VALIDATED walk-forward with realistic
  costs. None of those exist today.

---

## 11. Deliverables Checklist (mandate §34)

1. ✅ `PRE_PHASE_20_REMEDIATION_REPORT.md` (this document)
2. ✅ `PHASE_REPORT.md` — updated (remediation appendix appended below)
3. ✅ Final test results — 471/471 pass, 2,996 expects, 20 files
4. ✅ Quantitative validation results — §7 above
5. ✅ List of all fixes — §2 (14 items)
6. ✅ Intentionally deferred issues — §8 (prioritized)
7. ✅ Remaining blockers — §9
8. ✅ List of approximations — liquidation estimate (§7/§3), ML label net-return approximation, declared correlation priors, ADV-missing slippage fallback — all labeled in-code/UI
9. ✅ Data limitations — §6
10. ✅ GO/NO-GO — §10: **YELLOW**
11. ✅ Explicit statement — **PHASE 20 HAS NOT STARTED.**

---

## 12. Stop Condition (mandate §35)

Work stops here. Phase 20 has not been started, designed, scaffolded, or
renamed. This gate carries no phase number. Awaiting explicit authorization
from the project owner before any Phase 20 work begins.
