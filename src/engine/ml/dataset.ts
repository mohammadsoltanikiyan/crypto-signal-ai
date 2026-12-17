// Meta-label dataset + chronological splitting — Phase 6 (spec §14, §15, §17).
//
// DATASET: one row per strategy signal. Features come from `computeFeatures`
// over bars ≤ signalIndex (point-in-time by construction — Phase 3 module).
// The label is the triple-barrier outcome from Phase 5: 1 when the trade's
// net return (after round-trip fees) is positive, else 0. Rows whose features
// or labels cannot be computed are DROPPED, never imputed.
//
// SPLIT (spec §17): chronological only — NEVER shuffled. The validation block
// is the final `validationFraction` of rows by signal order. Because barrier
// labels look forward up to maxHoldingBars+1 bars, training rows whose label
// window overlaps the validation decision region would leak future outcome
// information; they are PURGED. An additional EMBARGO extends the forbidden
// zone backward before the validation start (protects against serial
// dependence between a train label window and early validation decisions).
//
// Threshold selection uses train data only (spec Rule 7); the final test
// evaluation arrives with Phase 7's walk-forward harness.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { FEATURE_NAMES, FEATURE_VERSION, type FeatureSet } from "../features";
import { IncrementalFeatureEngine } from "../incrementalFeatures";
import { labelAt, type LabelSide, type StrategySignal, type TripleBarrierConfig } from "../labeling";
import type { Candle } from "../indicators";

export const DATASET_VERSION = "dataset-1.0.0";

export interface DatasetRow {
  signalIndex: number;
  side: LabelSide;
  /** Decision-time feature values, ordered exactly as FEATURE_NAMES. */
  x: number[];
  /** 1 = net trade return > 0, 0 otherwise. */
  y: 0 | 1;
  netReturnPct: number;
  outcome: string;
  decisionTime: number;
  /** Actual barrier-simulator fills, including adverse slippage. */
  entryIndex?: number;
  entryPrice?: number;
  exitPrice?: number;
  /** Last bar consumed by the label window (purge boundary). */
  exitIndex: number;
}

export interface BuildReport {
  datasetVersion: string;
  featureVersion: string;
  candidates: number;
  built: number;
  droppedNoFeatures: number;
  droppedNoLabel: number;
  droppedNonFinite: number;
  /** Series failed the basic candle-validity floor (DQ is the production gate; this is the offline floor). */
  droppedInvalidCandles: number;
}

export interface Dataset {
  rows: DatasetRow[];
  featureNames: string[];
  report: BuildReport;
}

/**
 * Basic candle-validity floor for the offline dataset path. Production scans
 * run the full Phase 3 DQ gate before any signal exists; this builder
 * consumes raw history, so it must independently refuse to build rows over
 * invalid bars instead of silently computing masked/fallback features.
 */
function candleIsValid(c: Candle): boolean {
  if (![c.open, c.high, c.low, c.close, c.volume].every((v) => Number.isFinite(v))) return false;
  if (c.high < Math.max(c.open, c.close)) return false;
  if (c.low > Math.min(c.open, c.close)) return false;
  if (c.high < c.low) return false;
  if (c.volume < 0) return false;
  return true;
}

/**
 * Build the meta-label dataset. `signals` must be ordered by index ascending;
 * duplicates by index are kept (a LONG and a SHORT decision at the same bar
 * are distinct events, though the current engines never emit both).
 */
export function buildDataset(
  candles: Candle[],
  signals: ReadonlyArray<StrategySignal>,
  cfg: TripleBarrierConfig,
): Dataset {
  const report: BuildReport = {
    datasetVersion: DATASET_VERSION,
    featureVersion: FEATURE_VERSION,
    candidates: signals.length,
    built: 0,
    droppedNoFeatures: 0,
    droppedNoLabel: 0,
    droppedNonFinite: 0,
    droppedInvalidCandles: 0,
  };
  const rows: DatasetRow[] = [];
  // Prefix counts preserve the old per-decision validity semantics without
  // rescanning every historical prefix (which added another O(N²) pass).
  const invalidPrefixCount = new Uint32Array(candles.length + 1);
  for (let i = 0; i < candles.length; i++) {
    invalidPrefixCount[i + 1] = invalidPrefixCount[i]! + (candleIsValid(candles[i]!) ? 0 : 1);
  }

  // Build point-in-time feature snapshots in one chronological pass. The
  // incremental state preserves the legacy seeds and rolling-window semantics,
  // replacing one full-history recomputation per candidate with O(N) work.
  const requested = new Set<number>();
  for (const sig of signals) {
    if (Number.isInteger(sig.index) && sig.index >= 0 && sig.index < candles.length) requested.add(sig.index);
  }
  const featureByIndex = new Map<number, FeatureSet | null>();
  const engine = new IncrementalFeatureEngine();
  let poisonedByInvalidCandle = false;
  let maxRequested = -1;
  for (const index of requested) if (index > maxRequested) maxRequested = index;
  for (let i = 0; i <= maxRequested; i++) {
    if (!candleIsValid(candles[i]!)) {
      poisonedByInvalidCandle = true;
      continue;
    }
    const snapshot = poisonedByInvalidCandle ? null : engine.push(candles[i]!);
    if (requested.has(i)) featureByIndex.set(i, snapshot);
  }

  for (const sig of signals) {
    // Match Array.slice(0, sig.index + 1) semantics, including out-of-range
    // indices, while checking the prefix in O(1).
    const rawEnd = sig.index + 1;
    const prefixEnd = rawEnd < 0
      ? Math.max(0, candles.length + rawEnd)
      : Math.min(candles.length, rawEnd);
    if (invalidPrefixCount[prefixEnd]! > 0) {
      report.droppedInvalidCandles++;
      continue;
    }
    const features: FeatureSet | null = featureByIndex.get(sig.index) ?? null;
    if (!features) {
      report.droppedNoFeatures++;
      continue;
    }
    const label = labelAt(candles, sig.index, sig.side, cfg);
    if (!label) {
      report.droppedNoLabel++;
      continue;
    }
    const x = FEATURE_NAMES.map((name) => features.values[name]);
    if (x.some((v) => !Number.isFinite(v))) {
      report.droppedNonFinite++;
      continue;
    }
    rows.push({
      signalIndex: sig.index,
      side: sig.side,
      x,
      y: label.netReturnPct > 0 ? 1 : 0,
      netReturnPct: label.netReturnPct,
      outcome: label.outcome,
      decisionTime: candles[sig.index]!.time,
      entryIndex: label.entryIndex,
      entryPrice: label.entryPrice,
      exitPrice: label.exitPrice,
      exitIndex: label.exitIndex,
    });
    report.built++;
  }

  return { rows, featureNames: [...FEATURE_NAMES], report };
}

export interface SplitConfig {
  /** Fraction of rows (by chronological order) reserved for validation. */
  validationFraction: number;
  /** Extra bars excluded from training before the validation start. */
  embargoBars: number;
}

export interface ChronologicalSplit {
  train: DatasetRow[];
  validation: DatasetRow[];
  /** First validation signal index. */
  validationStartIndex: number;
  purgedTrainRows: number;
}

/**
 * Chronological train/validation split with purge + embargo.
 * Returns null when either side ends up empty — the caller must surface that
 * as INSUFFICIENT_DATA rather than train on a degenerate split.
 */
export function chronologicalSplit(
  rows: ReadonlyArray<DatasetRow>,
  cfg: SplitConfig,
): ChronologicalSplit | null {
  if (rows.length < 10) return null;
  const frac = Math.min(0.5, Math.max(0.1, cfg.validationFraction));
  const splitRowIdx = Math.floor(rows.length * (1 - frac));
  if (splitRowIdx <= 0 || splitRowIdx >= rows.length) return null;

  const validationStartIndex = rows[splitRowIdx]!.signalIndex;
  const forbiddenFrom = validationStartIndex - Math.max(0, cfg.embargoBars);

  const train: DatasetRow[] = [];
  let purged = 0;
  for (let i = 0; i < splitRowIdx; i++) {
    const row = rows[i]!;
    // Purge + embargo: drop train rows whose label window reaches into the
    // forbidden zone (validation decisions minus embargo bars).
    if (row.exitIndex >= forbiddenFrom) {
      purged++;
      continue;
    }
    train.push(row);
  }
  const validation = rows.slice(splitRowIdx);
  if (train.length === 0 || validation.length === 0) return null;
  return { train, validation, validationStartIndex, purgedTrainRows: purged };
}
