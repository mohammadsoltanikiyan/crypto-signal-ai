# Large-scale multi-symbol ML research data

## Scope

The research corpus target is **1,000,000 closed 15-minute SPOT candles in total**,
distributed across independent USDT symbols. The default universe is BTC, ETH,
BNB, SOL, XRP, ADA, DOGE, TRX, LINK, and AVAX. With ten symbols, the default
request is 100,000 candles per symbol (about 2.85 years per market).

Each symbol is fetched, audited, and stored separately. Do not concatenate
different symbols into a single chronological candle array: timestamps overlap,
price scales differ, and cross-symbol concatenation would create false market
transitions and invalid labels.

## Collection

Run from the repository root:

```bash
bun run ml:collect -- 1000000 15m
```

Optional explicit universe:

```bash
bun run ml:collect -- 1000000 15m BTC/USDT,ETH/USDT,SOL/USDT
```

The collector uses Binance's public SPOT klines endpoint with bounded pages of
at most 1,000 bars. It does not use API keys and does not change the live scan
fetch path. The collector stores JSONL files and a manifest under
`data/ml-research/`; these raw research files are local artifacts and must not
be committed to the application repository.

The manifest records the requested and collected counts per symbol, the source,
timeframe, file name, first/last timestamps, and candle-integrity audit. A short
history or failed page is an error; the collector must not claim that the
one-million target was reached unless the aggregate count matches exactly.

## Research isolation and current limitation

This command is a **data collection stage**, not a claim that the current
training pipeline can already train on one million bars. The existing
`ml:research` command still accepts one symbol and the historical candidate /
feature pipeline needs a separate large-scale performance pass before the
entire corpus is used for model fitting. Do not run a million-row corpus
through the current prefix-based training path until that optimization and
its equivalence tests are complete.

The next engineering stage is to add a per-symbol batch research runner and
replace repeated full-prefix work with point-in-time incremental or bounded
rolling computations, while proving that feature and signal outputs remain
equivalent to the existing reference implementation. Per-symbol chronological
splits, purging, embargo, walk-forward folds, and economic evaluation must
remain isolated. No model is promoted and no production ML/AI permission is
changed by data collection.
