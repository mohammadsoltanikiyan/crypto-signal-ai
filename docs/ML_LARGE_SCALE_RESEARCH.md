# Large-scale multi-symbol ML research data

## Default corpus

The default research corpus target is **1,000,000 closed 15-minute Binance SPOT candles in total**, distributed evenly across five established, highly liquid USDT markets:

- BTC/USDT — 200,000 candles
- ETH/USDT — 200,000 candles
- BNB/USDT — 200,000 candles
- SOL/USDT — 200,000 candles
- XRP/USDT — 200,000 candles

At 15-minute resolution, 200,000 candles represent approximately 5.7 years per market, subject to listing history and available exchange data. The collector requests closed candles only and fails rather than claiming completion when any symbol's history is insufficient or the aggregate target is not met.

Each symbol is fetched, audited, and stored separately. Do not concatenate different symbols into a single chronological candle array: timestamps overlap, price scales differ, and cross-symbol concatenation would create false market transitions and invalid labels.

## Collection

Run from the repository root with defaults:

```bash
bun run ml:collect
```

The equivalent explicit command is:

```bash
bun run ml:collect -- 1000000 15m
```

A custom five-symbol USDT universe is also supported:

```bash
bun run ml:collect -- 1000000 15m BTC/USDT,ETH/USDT,SOL/USDT,ADA/USDT,LINK/USDT
```

The collector requires exactly five unique USDT symbols. The target count is the aggregate across all five symbols and is distributed as evenly as possible; for the default one-million target, that is exactly 200,000 per symbol.

The collector uses Binance's public SPOT klines endpoint with bounded pages of at most 1,000 bars. It does not use API keys and does not change the live scan fetch path. The collector stores JSONL files and a manifest under `data/ml-research/`; these raw research files are local artifacts and must not be committed to the application repository.

The manifest records the requested and collected counts per symbol, the source, timeframe, file name, first/last timestamps, and candle-integrity audit. A short history or failed page is an error; the collector must not claim that the one-million target was reached unless the aggregate count matches exactly.

## Research isolation and current limitation

This command is a **data collection stage**, not a claim that the current training pipeline can already train on one million bars. The existing `ml:research` command still accepts one symbol and the historical candidate / feature pipeline needs a separate large-scale performance pass before the entire corpus is used for model fitting. Do not run a million-row corpus through the current prefix-based training path until that optimization and its equivalence tests are complete.

The next engineering stage is to add a per-symbol batch research runner and replace repeated full-prefix work with point-in-time incremental or bounded rolling computations, while proving that feature and signal outputs remain equivalent to the existing reference implementation. Per-symbol chronological splits, purging, embargo, walk-forward folds, and economic evaluation must remain isolated. No model is promoted and no production ML/AI permission is changed by data collection.
