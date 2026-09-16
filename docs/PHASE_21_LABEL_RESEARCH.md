# PHASE 21 — LABEL RESEARCH (STEP 5, §E)

**SignalDesk · Phase 21 · 2026-09-16**
Producer: Mohammad Mahdi Soltani Kiyan

> 216 registered cells (6 pre-registered labels × 36 scopes), evaluated on the
> EVERY_BAR datasets (both sides for FUTURES) with **one frozen logreg configuration**
> and **one frozen threshold quantile (0.15)** chosen before any evaluation — never
> tuned per scope, never tuned on OOS (mandate §E, Rules 7/9).

## Label definitions (pre-registered, leakage-audited)

| ID | Definition | Horizon | Threshold | Embargo |
|---|---|---|---|---|
| A-forward-N | signed net return > 1.5× round-trip costs | 5 bars (1D) / 12 bars (4H) | fixed | 13 bars |
| B-sigma-N | signed net return > 0.25σ_N + 1.5×costs | same | fixed | 13 bars |
| C-barrier-tight | TP 1.5% / SL 1% / 16 bars, pessimistic | 16 bars | barrier | 17 bars |
| D-barrier-sigma | TP 2.5σ / SL 1.5σ / 16 bars | 16 bars | barrier | 17 bars |
| E-sign | signed net return > 0 | 5/12 bars | none | 13 bars |
| F-frozen | production TP 3% / SL 2% / 24 bars (reference) | 24 bars | barrier | 25 bars |

All labels use only bars at i+1 or later (direction-mirrored entry at next open,
exit fills through `entryFill`/`exitFill` — same cost math as the frozen label).
Every label's reason for existence: A/E test whether *direction* is learnable without
barrier artifacts; B/D test volatility-scaling; C tests a tighter barrier geometry;
F is the production reference.

## Results (pooled OOS, logreg, q=0.15 — per-scope records in registry)

| Label | Mean AUC | Mean net/trade | Positive scopes | Median>0 cells |
|---|---|---|---|---|
| **A-forward-N** | 0.5094 | **+0.412%** | **25/36** | — |
| B-sigma-N | 0.5106 | +0.261% | 21/36 | — |
| C-barrier-tight | 0.5411 | −0.342% | **0/36** | — |
| D-barrier-sigma | 0.5136 | −0.088% | 10/36 | — |
| **E-sign** | 0.5072 | +0.384% | 20/36 | — |
| F-frozen | 0.5169 | −0.219% | 6/36 | — |

Best/worst cells (A): best 1D_DOGE_SPOT +2.82%, worst 1D_AVAX_SPOT −2.18%.

## Findings

1. **The frozen barrier-label family is where expectancy dies.** C (tight barriers)
   is 0/36 positive; F (production) 6/36; D 10/36. With barriers, models rank
   *barrier outcomes* better (C's AUC 0.5411 is the highest!) and still lose money —
   the barrier geometry consumes the edge in adverse-excursion costs.
2. **Simple direction-class labels show broad post-cost positive OOS net** — the first
   representation in the project with this property (A: 25/36 scopes, +0.41%/trade
   mean). B corroborates with a volatility-scaled threshold; E with no threshold.
3. **AUC and net decouple.** Direction labels have *lower* AUC than barrier labels but
   positive net; barrier labels rank well and lose. With no barriers and no threshold,
   there is no fixed loss geometry for a weak ranking to fight against — the label
   itself, not the model, determines most of the economics.

## Honesty caveats (mandatory)

- **Post-hoc selection risk:** A is the best of 6 pre-registered labels. The direction
  *family* (A/B/E) is corroborated internally, but A's specific superiority must be
  treated as a hypothesis until pre-registered replication on new data (§20 of the
  main report).
- **Right-tail dependence:** A+E medians are positive in only 35/72 scope-label cells.
  A minority of large winners carries the mean. Mean positive net ≠ steady income;
  concentration risk must be addressed at portfolio level (Phase 16 machinery).
- **No full strategy simulation was run on A/E** — no turnover, funding, position
  lifecycle, or drawdown accounting. These numbers are per-labeled-decision, not a
  tradable strategy result. Nothing here is an edge claim (Edge NOT Demonstrated
  remains the project classification; this changes the *next experiment*, not the verdict).
- LOW_VOL regime samples were insufficient to bucket (INSUFFICIENT_DATA, honestly
  reported rather than zero-filled).
