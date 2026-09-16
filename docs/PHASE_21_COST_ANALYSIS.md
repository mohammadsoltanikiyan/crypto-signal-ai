# PHASE 21 — COST-AWARE EVALUATION (§O)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

## Cost model (unchanged from Phase 20/20.5 — no silent changes)

| Component | Value |
|---|---|
| Taker fee (one-way) | 0.04% |
| Slippage (one-way, against position) | 0.05% |
| **Round trip** | **0.18%** |
| Funding | not in the frozen label (spot-style fee-only approximation, documented in Phase 20 remediation F6) |
| Intrabar assumption | pessimistic (both barriers touched → SL wins) |

All labels are **net of 2×fees** by construction; slippage is embedded in fills
(`entryFill`/`exitFill`). GROSS/COST/NET are reported separately in the registry's
Phase 20.5 diagnostics; Phase 21 reuses the identical accounting.

## Break-even requirement (measured)

Minimum gross edge to survive costs ≈ **0.18%/trade** (round trip) — equivalently,
at the observed candidate frequency (45,893 decisions / 36 scopes), the average
candidate must be worth 18 bps before costs. Phase 20.5 measured the best cells at
≈16 bps pre-cost (BTC 4H). Phase 21's ML ranking did not close that gap on the
frozen label: the *selection* improved (AUC 0.511 → 0.534) but selected trades still
average **−0.23%/trade net** (M2/M3 aggregates).

## Mode-by-mode net accounting (all OOS, identical cost model)

| Mode | Mean net/trade | Positive scopes | Trades | vs baseline |
|---|---|---|---|---|
| M2 ML-only q0.15 | −0.232% | 10/36 | 8,009 | improves most scopes, never profitably |
| M3 signal+ML q0.10 | −0.215% | 14/36 | 5,441 | best mode; lowest churn |
| M3 q0.15 | −0.228% | 12/36 | 7,938 | |
| M3 q0.20 | −0.224% | 9/36 | 10,468 | higher q = more trades, not more edge |
| M3 q0.25 | −0.214% | 9/36 | 12,949 | |
| M6 regime+signal+ML q0.15 | −0.248% | 13/36 | 7,953 | regime gate adds cost, not edge |

**Turnover observation:** the threshold sweep shows the failure is not churn alone —
even the sparsest configuration (M3 q0.10, 5,441 trades) is negative. Fewer trades of
the same distribution do not become profitable.

## Label-family cost context (from §E)

Direction labels (A/E) show **post-cost** positive means (+0.41%/+0.38%) — i.e. after
the same 0.18% round trip. This is the first cost-surviving family observed, but see
the caveats in `PHASE_21_LABEL_RESEARCH.md` (post-hoc selection risk, tail dependence,
no full strategy simulation). No profitability claim is made.

## Funding note

FUTURES scopes in this phase inherit the frozen label's fee-only cost approximation;
funding-aware evaluation remains a Phase 22 item if direction-label strategies advance.
This is disclosed, not hidden.
