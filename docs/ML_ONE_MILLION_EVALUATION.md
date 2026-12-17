# One-million-candle ML research evaluation

**Status:** completed, research-only.  
**Dataset:** Binance Spot, 15-minute candles, five symbols, 200,000 rows per symbol.  
**Artifact:** `binance-spot-15m-five-symbol-one-million-candles` (source collection run `50062601492`).  
**Evaluation run:** `50071812751`.  
**Report artifact:** `one-million-candle-ml-evaluation`.

## Data integrity and gap policy

- Input: exactly 1,000,000 closed candles across BTC/USDT, ETH/USDT, BNB/USDT, SOL/USDT, and XRP/USDT.
- Each symbol contains 200,000 rows.
- Each symbol has 59 missing 15-minute intervals. The missing intervals occur in four common gap boundaries, yielding five contiguous segments per symbol.
- Total evaluated: 25 independent contiguous segments.
- No synthetic candles were inserted. No feature, label, train/validation split, or walk-forward fold crossed a gap.
- All 25 segment runs completed; zero segment failures.
- Each segment was trained/evaluated separately. No cross-segment pooling was performed.

## Streaming engine implementation

- Added `IncrementalFeatureEngine`: streaming EMA, RSI, MACD, ATR, ADX/DI, rolling volatility/volume/VWAP/Bollinger, OBV flow, Donchian, and confirmed-swing state.
- Added a streaming historical candidate scorer for the pipeline's supported historical scope. Historical futures derivatives remain unavailable and contribute neutral zero, matching the legacy isolated research path.
- Replaced repeated full-prefix scans in `historicalCandidates` with a single pass.
- Replaced repeated feature recomputation in `buildDataset` with one chronological incremental pass and point-in-time snapshots.
- `reset()` is required at every symbol/timeframe/gap boundary.

## Equivalence and CI

- Incremental feature vectors compared against legacy `computeFeatures(candles.slice(0, i + 1))` on every bar of deterministic 800-bar fixtures, including reset behavior.
- Historical candidate indices/sides compared against legacy full-prefix Spot and Futures scans on deterministic 900-bar fixtures.
- Dataset row features compared against the legacy feature calculation at each decision index.
- Latest CI: 704 tests passed, 0 failed; TypeScript project build and Vite production build succeeded.

## One-million-candle results

| Measure | Result |
| --- | ---: |
| Input candles | 1,000,000 |
| Symbols | 5 |
| Independent contiguous segments | 25 |
| Segment failures | 0 |
| Dataset rows built | 306,103 |
| Walk-forward OOF rows | 229,587 |
| Walk-forward leakage-free segments | 25 / 25 |
| OOS trades evaluated after costs | 20,253 |
| Segments with positive net OOS return | 1 / 25 |
| Segments with negative net OOS return | 24 / 25 |
| Mean segment validation ROC-AUC | 0.4873 |
| Median segment validation ROC-AUC | 0.5029 |
| Mean segment walk-forward ROC-AUC | 0.4974 |
| Median segment walk-forward ROC-AUC | 0.4999 |

The measured OOS evidence does **not** establish a reliable predictive edge. Mean validation and walk-forward AUC are approximately 0.5, and 24 of 25 independent segments had negative net OOS returns after fees and slippage. Results are not pooled across gaps or symbols to hide weak segments.

## Decision and safety

- ML model promotion: **DENIED**.
- ML scoring integration: **DENIED**.
- AI analysis activation: **DENIED**.
- Production signal authority: **DENIED**.
- No model from this evaluation is persisted, promoted, or connected to live signal scoring.
- This is a completed research evaluation, not evidence that the current strategy is profitable.
