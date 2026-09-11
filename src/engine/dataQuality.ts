// Data-quality layer (spec §36) — validates raw candles BEFORE the feature
// engine touches them. A signal must not be generated from obviously invalid
// market data, so the scan pipeline consults this report first.
//
// Pure module — no network, no clock reads except through the injected `nowMs`
// argument — deterministic and unit-testable.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import { stdev } from "./indicators";

/** Candle interval in milliseconds per app timeframe (kline open-time spacing). */
export const TF_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

export type DqSeverity = "info" | "warn" | "error";

export interface DqIssue {
  code: string;
  severity: DqSeverity;
  message: string;
  /** Indices (into the input array) of the candles involved, where applicable. */
  indices?: number[];
}

export interface DataQualityReport {
  ok: boolean; // false → engine MUST refuse to generate a signal
  quality: "GOOD" | "DEGRADED" | "BAD";
  candleCount: number;
  issues: DqIssue[];
  /** Max consecutive missing-candle gap found (0 = none). */
  maxGap: number;
  /** Staleness of the newest candle in bars (0 = current bar). */
  staleBars: number;
}

const CANDLE_MIN_COUNT = 40;

/**
 * Full integrity check over an ordered candle series (oldest → newest).
 *
 * `timeUnit` matters: Binance/Bybit/OKX stamp klines in milliseconds, KuCoin in
 * seconds — the staleness and gap checks must know which.
 * `nowMs` is injected so results are reproducible in tests (no Date.now()).
 */
export function checkCandleQuality(
  candles: Candle[],
  timeframe: string,
  timeUnit: "ms" | "s",
  nowMs: number,
): DataQualityReport {
  const issues: DqIssue[] = [];
  const tf = TF_MS[timeframe] ?? 0;
  const unit = timeUnit === "ms" ? 1 : 1000;

  // ---- Hard validity: finite numbers and non-degenerate OHLC ----
  const invalid: number[] = [];
  const degenerate: number[] = [];
  candles.forEach((c, i) => {
    if (![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite)) {
      invalid.push(i);
    } else if (c.high < c.low || c.close > c.high || c.close < c.low || c.open > c.high || c.open < c.low) {
      degenerate.push(i);
    }
  });
  if (invalid.length) {
    issues.push({
      code: "INVALID_CANDLE",
      severity: "error",
      message: `${invalid.length} candle(s) contain non-finite values`,
      indices: invalid.slice(0, 10),
    });
  }
  if (degenerate.length) {
    issues.push({
      code: "DEGENERATE_OHLC",
      severity: "error",
      message: `${degenerate.length} candle(s) violate OHLC invariants (high < low or close outside range)`,
      indices: degenerate.slice(0, 10),
    });
  }

  // ---- Ordering: non-decreasing timestamps ----
  const outOfOrder: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].time < candles[i - 1].time) outOfOrder.push(i);
  }
  if (outOfOrder.length) {
    issues.push({
      code: "TIMESTAMP_OUT_OF_ORDER",
      severity: "error",
      message: `${outOfOrder.length} candle(s) out of chronological order`,
      indices: outOfOrder.slice(0, 10),
    });
  }

  // ---- Duplicates: same open-time appearing twice ----
  const dupes: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].time === candles[i - 1].time) dupes.push(i);
  }
  if (dupes.length) {
    issues.push({
      code: "DUPLICATE_CANDLE",
      severity: "error",
      message: `${dupes.length} duplicate candle timestamp(s)`,
      indices: dupes.slice(0, 10),
    });
  }

  // ---- Partial final candle: newest bar still forming (heuristic — the last
  // candle's range must not exceed the max range of the prior 50 bars by a
  // large factor; a half-formed bar has a truncated range). Conservative: only
  // flags when the excess is extreme, because genuine volatility spikes can
  // legitimately produce outsized bars. ----
  const last = candles[candles.length - 1];
  if (candles.length >= 51 && last) {
    let maxPriorRange = 0;
    for (let i = candles.length - 51; i < candles.length - 1; i++) {
      const r = candles[i].high - candles[i].low;
      if (r > maxPriorRange) maxPriorRange = r;
    }
    const lastRange = last.high - last.low;
    if (maxPriorRange > 0 && lastRange > maxPriorRange * 4) {
      issues.push({
        code: "PARTIAL_FINAL_CANDLE",
        severity: "warn",
        message: "Final candle range is >4x the max of the prior 50 — may be a partially formed bar",
      });
    }
  }

  // ---- Volume sanity: zero-volume and abnormal last-bar volume ----
  const zeroVol: number[] = [];
  candles.forEach((c, i) => {
    if (c.volume === 0) zeroVol.push(i);
  });
  if (zeroVol.length) {
    issues.push({
      code: "ZERO_VOLUME",
      severity: "warn",
      message: `${zeroVol.length} zero-volume candle(s) (illiquid pair or feed artifact)`,
      indices: zeroVol.slice(0, 10),
    });
  }

  const vols = candles.map((c) => c.volume).filter((v) => v > 0);
  if (candles.length >= 51 && vols.length >= 50) {
    const prior = vols.slice(-51, -1);
    const mean = prior.reduce((a, b) => a + b, 0) / prior.length;
    const sd = stdev(prior);
    if (mean > 0 && sd > 0 && (vols[vols.length - 1] - mean) / sd > 6) {
      issues.push({
        code: "ABNORMAL_VOLUME",
        severity: "warn",
        message: "Last candle volume is >6σ above the trailing 50-bar mean",
      });
    }
  }

  // ---- Staleness: newest candle older than 2 interval widths from now ----
  // (The newest kline is usually the still-forming bar, so its open time is
  // normally within one interval of now.)
  let staleBars = 0;
  let maxGap = 0;
  if (tf > 0 && candles.length > 0) {
    const newestOpenMs = candles[candles.length - 1].time * unit;
    const age = nowMs - newestOpenMs;
    if (age > tf * 2) {
      staleBars = Math.floor(age / tf);
      issues.push({
        code: "STALE_CANDLES",
        severity: "error",
        message: `Newest candle is ~${staleBars} bars old (exceeds 2-bar staleness limit)`,
      });
    }

    // ---- Gaps: consecutive candles missing between the newest and oldest ----
    let run = 0;
    for (let i = 1; i < candles.length; i++) {
      const d = (candles[i].time - candles[i - 1].time) * unit;
      if (d > tf * 1.5) {
        run += Math.floor(d / tf) - 1;
        maxGap = Math.max(maxGap, Math.floor(d / tf) - 1);
      }
    }
    if (maxGap > 0) {
      issues.push({
        code: "MISSING_CANDLES",
        severity: maxGap >= 3 ? "error" : "warn",
        message: `${maxGap} missing candle(s) detected (largest gap)`,
      });
    }
  } else if (tf === 0) {
    issues.push({
      code: "UNKNOWN_TIMEFRAME",
      severity: "warn",
      message: `Timeframe "${timeframe}" not in TF table — gap/staleness checks skipped`,
    });
  }

  // ---- Minimum count ----
  if (candles.length < CANDLE_MIN_COUNT) {
    issues.push({
      code: "INSUFFICIENT_CANDLES",
      severity: "error",
      message: `Only ${candles.length} candles available; ≥ ${CANDLE_MIN_COUNT} required`,
    });
  }

  const blocking = issues.some((i) => i.severity === "error");
  const warns = issues.filter((i) => i.severity === "warn").length;
  const quality: DataQualityReport["quality"] = blocking
    ? "BAD"
    : warns > 0
      ? "DEGRADED"
      : "GOOD";

  return {
    ok: !blocking,
    quality,
    candleCount: candles.length,
    issues,
    maxGap,
    staleBars,
  };
}
