# PHASE 20.5 — DATA EXPANSION + EDGE-DEATH DIAGNOSTICS — FINDINGS

**SignalDesk · Phase 20.5 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

> Live trading remains **permanently disabled**. Public endpoints only, no keys,
> no orders. Every number below was computed by the shared, unit-tested engine
> from the immutable archive; nothing is hand-estimated. No edge is claimed
> anywhere in this document.

Companion docs: `docs/PHASE_20_5_BASELINE.md` (what Phase 20 established) and
`PHASE_20_REPORT.md` (Phase 20). History is not rewritten; this document only
records what Phase 20.5 measured.

---

## 1. Data Expansion — archive complete

The §7 weakness "raw data lived in a cache, not an immutable archive" is closed.

| Metric | Phase 20 close | Phase 20.5 close |
|---|---|---|
| Datasets (asset × marketType × tf) | 6 (+1 partial 1H) | **36** (9 assets × SPOT/FUTURES × 1D/4H) |
| Raw candles persisted | ~40k in `.phase20-data/` (cache) | **308,259** in `data/raw/` (immutable archive) |
| Checksums verified | — | **36/36 OK** (`data/manifests/checksums.jsonl`, SHA-256) |
| Time coverage | 2018/2020 → now | 2018 (SPOT) / 2019–2022 (FUTURES, per listing) → now |
| Gaps / malformed bars | 0 | **0 / 0** (recorded per dataset in `data_quality.jsonl`) |

- Universe: BTC, ETH, BNB, SOL, XRP, ADA, DOGE, AVAX, LINK — Tier 1–2 liquid
  majors on OKX; inclusion reasons in `scripts/phase205/data.ts` (§14 note).
- Zero-volume bars exist in early history of ADA/DOGE/LINK SPOT 4H (up to ~957
  bars of 19,018 in LINK) — **recorded, not fabricated** (§27 compliance).
- BNB history starts 2022-12 (OKX listing date) — a listing constraint, not a
  data defect; recorded honestly in the manifest.
- Infrastructure: resumable paginated acquisition, storage guard, append-only
  manifests (`download_manifest.jsonl`, `checksums.jsonl`, `data_quality.jsonl`,
  `research_log.jsonl`), normalization with provenance, raw/processed strictly
  separated. CLI: `bun scripts/phase205/data.ts list|verify|df`.

## 2. Edge-Death Diagnostics — what was run

Mandate §4 required diagnosing WHY the Phase 20 edge dies, separately across
signal quality, costs, churn, and entry/exit structure. New tool:
`scripts/phase205/diagnostics.ts` (pure, deterministic, uses the same engine
and labeling as the platform). Per scope it measures:

- **A. Score buckets** — after-cost expectancy by |decision-time engine score|
  quartile (does the score rank outcomes at all?).
- **B. Cost break-even** — mean net after cost vs the same expectancy with the
  deterministic round trip (fees 8 bps + slippage 10 bps = 18 bps) removed:
  separates *GROSS_NEGATIVE* (signal problem) from *GROSS_POSITIVE_BUT_SUBCOST*
  (cost problem).
- **C. Churn** — trades/year, mean holding, same-side overlap share, and
  cooldown counterfactuals (≥3/5/10-bar entry gaps, label-space selection).
- **D. Entry/exit timing** — MFE/MAE structure: SL-outs whose best excursion
  reached ≥ half the TP distance (right-direction-wrong-exit), winners' MFE
  capture ratio.

**Integrity**: the scored candidate mirror was parity-checked against the
official `historicalCandidates` generator in **all 36 scopes** (candidate index
sequences must match exactly). The pin caught one real defect mid-run — a
tail-bar domain bug in the chunked scanner (an inclusive last-bar bound the
official generator excludes, manifesting on XRP 4H SPOT) — which was fixed
before any affected record was written; every recorded scope passed the mirror
check. Frozen Phase 20 label config reused unchanged (tp 3% / sl 2% / 24 bars,
pessimistic). All 36 scope records appended to
`.phase20-data/registry.jsonl` as `EXP-205-*` (append-only).

**Sample**: 36 scopes, 9,050–18,816 raw bars each; 467–7,510 labeled trades per
scope; **~137,000 labeled trades total**.

## 3. Headline result — where the edge dies

| Verdict (pre-cost expectancy) | Scopes |
|---|---|
| **GROSS_NEGATIVE** — no pre-cost edge at all | **24 / 36** |
| **GROSS_POSITIVE_BUT_SUBCOST** — real but smaller than the 18 bps round trip | **12 / 36** |
| **GROSS_ABOVE_COST** — pre-cost edge exceeds the round trip | **0 / 36** |

**The edge does not die at settlement or risk management. It is absent at the
signal level in 24 of 36 scopes, and in the remaining 12 it exists but is
strictly smaller than transaction costs.** No scope clears costs. This is the
Phase 20 hypothesis ("cost reduction is the binding constraint") confirmed and
made precise — with the sharpened finding that in 2/3 of scopes even free
trading would not help.

### Scope table (all-candidate label-space expectancy, frozen label config)

| Scope | n | mean net/trade | pre-cost | verdict | score ranks? (Q4 vs Q1) |
|---|---|---|---|---|---|
| BTC 1D SPOT | 1,241 | −0.136% | **+0.044%** | SUBCOST | no |
| BTC 1D FUT | 1,104 | −0.255% | −0.075% | NEG | yes |
| ETH 1D SPOT | 1,182 | −0.311% | −0.131% | NEG | yes |
| ETH 1D FUT | 1,196 | −0.449% | −0.269% | NEG | yes |
| BNB 1D SPOT | 467 | −0.135% | **+0.045%** | SUBCOST | yes |
| BNB 1D FUT | 576 | −0.272% | −0.092% | NEG | yes |
| SOL 1D ×2 | 689/973 | −0.60/−0.60% | NEG | NEG | yes |
| XRP 1D ×2 | 808/1,175 | −0.52/−0.62% | NEG | NEG | no |
| ADA 1D ×2 | 688/1,167 | −0.69/−0.51% | NEG | NEG | no |
| DOGE 1D ×2 | 654/1,105 | −0.61/−0.60% | NEG | NEG | no |
| AVAX 1D ×2 | 560/1,103 | −0.69/−0.48% | NEG | NEG | no |
| LINK 1D ×2 | 980/1,201 | −0.75/−0.67% | NEG | NEG | no |
| **BTC 4H SPOT** | 7,510 | −0.018% | **+0.162%** | SUBCOST | yes |
| **BTC 4H FUT** | 5,440 | −0.016% | **+0.164%** | SUBCOST | yes |
| ETH 4H SPOT | 7,311 | −0.152% | **+0.028%** | SUBCOST | yes |
| ETH 4H FUT | 5,944 | −0.145% | **+0.035%** | SUBCOST | yes |
| BNB 4H SPOT | 2,883 | −0.036% | **+0.144%** | SUBCOST | no |
| BNB 4H FUT | 3,062 | −0.102% | **+0.078%** | SUBCOST | no |
| SOL 4H ×2 | 4,686/5,542 | −0.23/−0.18% | NEG | NEG | yes |
| XRP 4H SPOT / FUT | 5,767/5,893 | −0.25/−0.18% | −0.066% / +0.004% | NEG / SUBCOST | yes / no |
| ADA 4H SPOT / FUT | 4,949/6,206 | −0.21/−0.15% | −0.031% / +0.035% | NEG / SUBCOST | yes / yes |
| DOGE 4H SPOT / FUT | 4,304/5,827 | −0.23/−0.16% | −0.050% / +0.025% | NEG / SUBCOST | yes / yes |
| AVAX 4H ×2 | 4,109/5,903 | −0.26/−0.19% | NEG | NEG | no |
| LINK 4H SPOT / FUT | 5,929/6,451 | −0.19/−0.18% | −0.009% / +0.002% | NEG / SUBCOST | yes / yes |

## 4. Diagnostic details

### 4.1 Score quality (A)

The engine's |score| ranks outcomes in **20 / 36 scopes** (Q4 mean > Q1 mean).
Where it ranks, the gradient is real but small: BTC 4H SPOT quartile means run
−0.081% → −0.138% → +0.050% → **+0.097%** (win rate 41.3% → 46.0%) — the top
score quartile is the *only* bucket whose mean is materially above the pack,
but even Q4 sits below the 0.18% round trip. In 16 scopes (all the non-BNB
alts on 1D, AVAX everywhere) the score does **not** rank outcomes — higher
confidence does not mean better trades there.

### 4.2 Costs (B)

- Pre-cost expectancy is positive in **12/36** scopes (all BTC, all BNB, all
  ETH 4H, and 4 alt-FUTURES 4H scopes) but never exceeds 0.164% against a
  0.18% deterministic round trip — **even the best cell is ~2 bps short**.
- The BTC 4H scopes (±0.16% pre-cost) are an order of magnitude closer to
  viability than the 1D scopes — more trades diluting a mild per-trade signal,
  not a stronger one.

### 4.3 Churn (C)

- Mean **481 trades/year/scope**; mean holding **7.4 bars** (BTC 4H SPOT);
  same-side overlap while a prior label window is open: **88.5%** of entries —
  the strategy re-fires continuously in one direction.
- **Cooldown counterfactuals do not rescue it**: enforcing ≥3/5/10-bar gaps
  improves the mean in only 20/20/22 of 36 scopes and produces **zero positive
  cells** (0/108). Filtering frequency cannot convert a sub-cost signal into a
  profitable one. BTC 4H SPOT gap-5: −0.044%/trade at n=1,780 (vs −0.018% base).

### 4.4 Entry/exit structure (D)

- Mean MFE 2.36% vs mean MAE 2.06% (BTC 4H SPOT) — favorable excursions exceed
  adverse ones. The raw material for profit exists.
- **25.9%** of BTC 4H SPOT stop-outs had already traveled ≥ half the TP
  distance (36-scope mean 43.5%): stop placement/sequence, not direction, is a
  real secondary leak — but closing it entirely (assuming every such trade
  becomes a win) still cannot bridge an 18 bps cost gap on a 1–5 bps gross
  edge.
- Winners' MFE-capture ratio 0.735 (BTC 4H SPOT; 0.597 mean) — the fixed TP
  captures most of what winners offer; exit placement is **not** the primary
  problem.

## 5. What this means (and what it does not)

**It means:**
1. The Phase 20 classification **EDGE NOT DEMONSTRATED** stands, now with the
   mechanism identified: *signal shortfall + cost wall*, not settlement or
   risk-engine behavior.
2. The only research directions with any measured support are the BTC/BNB 4H
   scopes (~16 bps pre-cost, score-ranked, top-quartile filtering worth ~18 bps
   of mean improvement in-sample) — and even those remain below costs before
   any out-of-sample discipline is applied.
3. Turnover is a symptom, not the disease: cutting trade frequency 2–7× leaves
   every scope negative.

**It does NOT mean:**
- Any configuration tested is profitable — none is (0/36 after costs, 0/36
  pre-cost-above-costs, 0/108 cooldown cells positive).
- The score can be trusted as a probability anywhere (Phase 20 §28/§14 gate
  unchanged: no fold-stable validation exists).
- Any promotion into the product is justified. **Nothing was promoted.**

## 6. Registered experiments

All appended to `.phase20-data/registry.jsonl` (append-only, never edited):
- `EXP-205-*` suite `phase205-diagnostics`: **36 scope records** (18 × 1D,
  18 × 4H), one per scope, no duplicates.
- Versions: dataset-1.0.0 · features-3.0.0 · labeling-1.1.0 · phase "20.5".
- Every record carries full config, scope, n, and the raw diagnostic block
  (score buckets, cost break-even, churn, entry timing).

## 7. Limitations (explicit)

1. **Single venue (OKX)** and 9 major assets; findings do not transfer to
   untested venues/assets.
2. Label-space diagnostics, not portfolio simulations: cooldown counterfactuals
   are selection filters on labels (documented in-record); no position sizing,
   margin, or concurrency constraints are modeled here (the platform backtester
   covers that separately in Phase 20's records).
3. Intrabar path unknown; pessimistic assumption (SL first) may understate
   TP-first outcomes (bias direction documented in Phase 20 §19).
4. Funding on FUTURES labels is the declared 0.01%/8h prior (event-level
   settlement not modeled) — APPROXIMATE, as labeled in Phase 20.
5. Zero-volume early-history bars (ADA/DOGE/LINK SPOT 4H) were retained as
   recorded; they can only *degrade* measured expectancy there, never inflate it.
6. The pre-cost figure adds back deterministic fees+slippage only; it is not a
   claim that free trading was simulated.

## 8. Classification

| Domain | Classification |
|---|---|
| Data expansion | 🟢 **COMPLETE** — 308,259 raw candles, 36/36 datasets, checksummed, gap-honest |
| Edge diagnosis | 🟢 **COMPLETE** — mechanism identified and quantified across 36 scopes |
| Quantitative edge | 🟠 **EDGE NOT DEMONSTRATED** (unchanged from Phase 20, now mechanistically explained) |
| Production | 🔴 **PRODUCTION BLOCKED** (no validated edge; credential rotation outstanding; live trading disabled by design) |

**Phase 20.5 is COMPLETE.** Phase 21 has **not** started and awaits explicit
authorization. The honest value of SignalDesk remains analysis + paper-trading
instrumentation — not strategy returns.
