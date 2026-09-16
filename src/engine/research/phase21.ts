// Phase 21 — SIGNAL INTELLIGENCE, EDGE RECONSTRUCTION & MODEL TRAINING
// Research library (spec A–R of the Phase 21 mandate).
//
// WHAT THIS MODULE IS:
//   The deterministic substrate for Phase 21 experiments, built ON TOP of the
//   immutable Phase 20.5 archive (data/raw → data/normalized) and the FROZEN
//   Phase 20 label config. It provides:
//     1. A parity-pinned per-bar FEATURE MATRIX (19 engine features recomputed
//        incrementally to be bit-comparable with computeFeatures, plus 6 new
//        research features — clearly namespaced and versioned).
//     2. Side-aware triple-barrier LABELS per bar, delegating barrier math to
//        the shared labeling.ts helpers so labels can never diverge from the
//        official trade simulator.
//     3. Dataset row construction (engine candidates + every-bar scopes).
//     4. A generic purged anchored WALK-FORWARD harness (any model factory).
//     5. OOF trading evaluation (quantile thresholds, net per-trade stats).
//     6. Champion/Challenger registry STATUS TRANSITIONS (pure rules).
//
// LEAKAGE DOCTRINE (mandate §U):
//   • Features use bars ≤ i only. The matrix is built incrementally over the
//     full history, mirroring exactly what computeFeatures sees on
//     candles.slice(0, i+1) — the same point-in-time guarantee.
//   • Labels use future bars BY DEFINITION and are never features.
//   • Walk-forward folds are chronological, expanding-window, PURGED (train
//     rows whose label window reaches the test decision region are dropped)
//     plus EMBARGO (extra bars). No shuffling anywhere.
//   • Thresholds (score quantiles) are computed on TRAIN rows of each fold.
//
// NOTHING IN THIS FILE CLAIMS EDGE. It only measures, honestly.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "../indicators";
import {
  checkBarrier,
  entryFill,
  exitFill,
  type LabelSide,
  type TripleBarrierConfig,
} from "../labeling";

// ---------------------------------------------------------------------------
// Versions (spec V — reproducibility chain)
// ---------------------------------------------------------------------------

export const PHASE21_VERSION = "phase21-research-1.0.0";
export const FEATURE_MATRIX_VERSION = "feature-matrix-1.0.0";
export const PHASE21_LABEL_VERSION = "phase21-label-1.0.0";
export const RESEARCH_WF_VERSION = "research-walkforward-1.0.0";
export const PHASE21_REGISTRY_VERSION = "phase21-registry-1.0.0";

export const ASSETS = ["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"] as const;
export type Asset = (typeof ASSETS)[number];
export type MarketKind = "SPOT" | "FUTURES";
export type Timeframe = "1D" | "4H";

/** Bump when the new research features change definition (never the engine 19). */
export const NEW_FEATURE_NAMES = [
  "ret1Log",
  "ret3Log",
  "ret5Log",
  "atrZ60",
  "volZ60",
  "hlRangePct",
  "closeLocationValue",
  "gapPct",
] as const;
export type NewFeatureName = (typeof NEW_FEATURE_NAMES)[number];

/** Full matrix = 19 engine features (exact order of FEATURE_NAMES) + research features. */
export const ENGINE_FEATURE_NAMES = [
  "emaStackSpreadPct",
  "emaSlopePct",
  "adx14",
  "diSpread",
  "rsi14",
  "macdHistPct",
  "roc10Pct",
  "stochK14",
  "atrPct",
  "bbWidthPct",
  "bbPosZ",
  "realizedVolPct",
  "volumeRatio30",
  "mfi14",
  "obvFlow10",
  "vwapDistPct",
  "structureBias",
  "rangePosPct",
  "breakoutFlag",
] as const;

export const MATRIX_FEATURE_NAMES: string[] = [...ENGINE_FEATURE_NAMES, ...NEW_FEATURE_NAMES];
export const MATRIX_DIM = MATRIX_FEATURE_NAMES.length;

/** Feature → category map for ablation studies (mandate §D). */
export const FEATURE_CATEGORY: Record<string, string> = {
  emaStackSpreadPct: "TREND",
  emaSlopePct: "TREND",
  adx14: "TREND",
  diSpread: "TREND",
  rsi14: "MOMENTUM",
  macdHistPct: "MOMENTUM",
  roc10Pct: "MOMENTUM",
  stochK14: "MOMENTUM",
  atrPct: "VOLATILITY",
  bbWidthPct: "VOLATILITY",
  bbPosZ: "VOLATILITY",
  realizedVolPct: "VOLATILITY",
  volumeRatio30: "VOLUME",
  mfi14: "VOLUME",
  obvFlow10: "VOLUME",
  vwapDistPct: "LIQUIDITY",
  structureBias: "STRUCTURE",
  rangePosPct: "STRUCTURE",
  breakoutFlag: "STRUCTURE",
  ret1Log: "TREND",
  ret3Log: "TREND",
  ret5Log: "TREND",
  atrZ60: "VOLATILITY",
  volZ60: "VOLUME",
  hlRangePct: "PRICE_ACTION",
  closeLocationValue: "PRICE_ACTION",
  gapPct: "PRICE_ACTION",
};

export const FEATURE_CATEGORIES = [
  "TREND",
  "MOMENTUM",
  "VOLATILITY",
  "VOLUME",
  "STRUCTURE",
  "LIQUIDITY",
  "PRICE_ACTION",
] as const;

/** First bar with every matrix feature defined (max lookback = atrZ60/volZ60 need 61). */
export const MATRIX_WARMUP = 61;

// ---------------------------------------------------------------------------
// Deterministic RNG (mulberry32) — the ONLY randomness source; seeded.
// ---------------------------------------------------------------------------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Feature matrix — incremental mirror of computeFeatures (features-3.0.0)
// ---------------------------------------------------------------------------

export interface FeatureMatrix {
  featureMatrixVersion: string;
  /** Open time of each bar (ms). */
  t: number[];
  /** rows[j] = feature vector for bar j (decision time), length MATRIX_DIM. */
  rows: number[][];
  /** Index of first row with all features defined (= MATRIX_WARMUP). */
  firstComplete: number;
}

const fin = (x: number, fallback: number): number => (Number.isFinite(x) ? x : fallback);

/**
 * Build the full per-bar feature matrix over an ordered candle series.
 *
 * Parity contract: for every bar i, rows[i][0..18] equals
 * computeFeatures(candles.slice(0, i+1)).values[engineFeature] within 1e-9
 * (verified by compareFeatureMatrixToEngine — pinned in tests). The engine
 * always scores the FULL history prefix, so incremental state seeded at bar 0
 * reproduces its values exactly.
 *
 * New research features (indices 19+) are point-in-time by construction:
 * trailing returns, trailing z-scores of ATR/volume, bar range, close
 * location, and the overnight gap — all functions of bars ≤ i.
 */
export function buildFeatureMatrix(candles: Candle[]): FeatureMatrix {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const vols = candles.map((c) => c.volume);

  // --- incremental EMA state (engine seeds EMA with the SMA of the first
  // `period` bars of the FULL series; the prefix starts at bar 0 too) ---
  const ema = (period: number): { at: (number | undefined)[]; k: number } => {
    const k = 2 / (period + 1);
    const out: (number | undefined)[] = new Array(n).fill(undefined);
    if (n >= period) {
      let s = 0;
      for (let i = 0; i < period; i++) s += closes[i]!;
      let prev = s / period;
      out[period - 1] = prev;
      for (let i = period; i < n; i++) {
        prev = closes[i]! * k + prev * (1 - k);
        out[i] = prev;
      }
    }
    return { at: out, k };
  };
  const e9 = ema(9).at;
  const e21 = ema(21).at;
  const e50 = ema(50).at;

  // --- Wilder RSI(14) state ---
  const rsiOut = new Array<number>(n).fill(50);
  {
    let avgG = 0;
    let avgL = 0;
    let seeded = false;
    for (let i = 1; i < n; i++) {
      const d = closes[i]! - closes[i - 1]!;
      if (!seeded) {
        if (d >= 0) avgG += d;
        else avgL -= d;
        if (i === 14) {
          avgG /= 14;
          avgL /= 14;
          seeded = true;
        }
      } else {
        avgG = (avgG * 13 + Math.max(d, 0)) / 14;
        avgL = (avgL * 13 + Math.max(-d, 0)) / 14;
      }
      if (seeded && i >= 14) {
        rsiOut[i] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL);
      }
    }
  }

  // --- Wilder ATR(14) state (trs from bar 1; value defined from bar 14) ---
  const atrOut = new Array<number>(n).fill(0);
  {
    let a = 0;
    let trCount = 0;
    let seeded = false;
    for (let i = 1; i < n; i++) {
      const tr = Math.max(
        highs[i]! - lows[i]!,
        Math.abs(highs[i]! - closes[i - 1]!),
        Math.abs(lows[i]! - closes[i - 1]!),
      );
      if (!seeded) {
        a += tr;
        trCount++;
        if (trCount === 14) {
          a /= 14;
          seeded = true;
          atrOut[i] = a;
        }
      } else {
        a = (a * 13 + tr) / 14;
        atrOut[i] = a;
      }
    }
  }

  // --- ADX(14)/DI state (engine: zeros until n >= 29) ---
  const adxOut = new Array<number>(n).fill(0);
  const diP = new Array<number>(n).fill(0);
  const diM = new Array<number>(n).fill(0);
  {
    let smTR = 0;
    let smP = 0;
    let smM = 0;
    let dxCount = 0;
    let adx = 0;
    let trDone = false;
    for (let i = 1; i < n; i++) {
      const up = highs[i]! - highs[i - 1]!;
      const down = lows[i - 1]! - lows[i]!;
      const pDM = up > down && up > 0 ? up : 0;
      const mDM = down > up && down > 0 ? down : 0;
      const tr = Math.max(
        highs[i]! - lows[i]!,
        Math.abs(highs[i]! - closes[i - 1]!),
        Math.abs(lows[i]! - closes[i - 1]!),
      );
      if (!trDone) {
        smTR += tr;
        smP += pDM;
        smM += mDM;
        if (i === 14) trDone = true;
      } else {
        smTR = smTR - smTR / 14 + tr;
        smP = smP - smP / 14 + pDM;
        smM = smM - smM / 14 + mDM;
      }
      if (trDone) {
        const dp = smTR > 0 ? (100 * smP) / smTR : 0;
        const dm = smTR > 0 ? (100 * smM) / smTR : 0;
        const dx = dp + dm > 0 ? (100 * Math.abs(dp - dm)) / (dp + dm) : 0;
        if (dxCount < 14) {
          adx += dx;
          dxCount++;
          if (dxCount === 14) {
            adx /= 14;
            if (i + 1 >= 29) {
              adxOut[i] = adx;
              diP[i] = dp;
              diM[i] = dm;
            }
          }
        } else {
          adx = (adx * 13 + dx) / 14;
          if (i + 1 >= 29) {
            adxOut[i] = adx;
            diP[i] = dp;
            diM[i] = dm;
          }
        }
      }
    }
  }

  // --- MACD histogram — engine seeds EMA12/EMA26 with the SMA of the first
  // period closes (ema() in indicators.ts), so the incremental state must too.
  // Defined identically to the engine from bar 33 (signal EMA seeded at the
  // 9th macdLine value); bars 25–32 carry the raw line in the engine (its
  // no-signal fallback) but are below every research domain start anyway.
  const macdHist = new Array<number>(n).fill(0);
  {
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    const k9 = 2 / 10;
    let f12: number | undefined;
    let s26: number | undefined;
    let lineSeed = 0;
    let sig: number | undefined;
    let lineCount = 0;
    for (let i = 0; i < n; i++) {
      if (i === 11) {
        let s = 0;
        for (let q = 0; q <= 11; q++) s += closes[q]!;
        f12 = s / 12;
      } else if (i > 11 && f12 !== undefined) {
        f12 = closes[i]! * k12 + f12 * (1 - k12);
      }
      if (i === 25) {
        let s = 0;
        for (let q = 0; q <= 25; q++) s += closes[q]!;
        s26 = s / 26;
      } else if (i > 25 && s26 !== undefined) {
        s26 = closes[i]! * k26 + s26 * (1 - k26);
      }
      if (i >= 25 && f12 !== undefined && s26 !== undefined) {
        const line = f12 - s26;
        lineCount++;
        if (lineCount <= 9) {
          lineSeed += line;
          if (lineCount === 9) sig = lineSeed / 9;
        } else if (sig !== undefined) {
          sig = line * k9 + sig * (1 - k9);
        }
        if (sig !== undefined) macdHist[i] = fin(line - sig, 0);
      }
    }
  }

  // --- Rolling window aggregates ---
  const bbMid = new Array<number>(n).fill(0);
  const bbSd = new Array<number>(n).fill(0);
  const rvOut = new Array<number>(n).fill(0);
  {
    let sum20 = 0;
    let sumSq20 = 0;
    let sumLog = 0;
    let sumSqLog = 0;
    for (let i = 0; i < n; i++) {
      sum20 += closes[i]!;
      sumSq20 += closes[i]! * closes[i]!;
      if (i >= 20) {
        sum20 -= closes[i - 20]!;
        sumSq20 -= closes[i - 20]! * closes[i - 20]!;
      }
      if (i >= 19) {
        const mid = sum20 / 20;
        const variance = sumSq20 / 20 - mid * mid;
        bbMid[i] = mid;
        bbSd[i] = Math.sqrt(Math.max(0, variance));
      }
      // Evict the return leaving the 30-return window BEFORE computing, so
      // the window holds exactly log-returns r(i-29..i) at evaluation time.
      if (i >= 31 && closes[i - 30]! > 0 && closes[i - 31]! > 0) {
        const rOld = Math.log(closes[i - 30]! / closes[i - 31]!);
        sumLog -= rOld;
        sumSqLog -= rOld * rOld;
      }
      if (i >= 1 && closes[i - 1]! > 0 && closes[i]! > 0) {
        const r = Math.log(closes[i]! / closes[i - 1]!);
        sumLog += r;
        sumSqLog += r * r;
      }
      if (i >= 30) {
        const m = sumLog / 30;
        const variance = sumSqLog / 30 - m * m;
        rvOut[i] = Math.sqrt(Math.max(0, variance)) * Math.sqrt(30) * 100;
      }
    }
  }

  const volRatio = new Array<number>(n).fill(1);
  {
    let sum30 = 0;
    for (let i = 0; i < n; i++) {
      if (i >= 31) {
        // prior 30 bars: i-30 .. i-1
        sum30 += vols[i - 1]!;
        sum30 -= vols[i - 31]!;
        volRatio[i] = sum30 > 0 ? vols[i]! / (sum30 / 30) : 1;
      } else if (i === 30) {
        for (let j = 0; j < 30; j++) sum30 += vols[j]!;
        volRatio[i] = sum30 > 0 ? vols[i]! / (sum30 / 30) : 1;
      }
    }
  }

  // MFI(14): pos/neg money flows over bars i-14..i (tp change vs bar i-15).
  const mfiOut = new Array<number>(n).fill(50);
  {
    const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
    const posFlow = new Array<number>(n).fill(0);
    const negFlow = new Array<number>(n).fill(0);
    for (let i = 1; i < n; i++) {
      const flow = tp[i]! * vols[i]!;
      if (tp[i]! > tp[i - 1]!) posFlow[i] = flow;
      else if (tp[i]! < tp[i - 1]!) negFlow[i] = flow;
    }
    let posSum = 0;
    let negSum = 0;
    for (let i = 0; i < n; i++) {
      posSum += posFlow[i]!;
      negSum += negFlow[i]!;
      // Engine window: money flows at bars (i-13 .. i) — 14 flows, each vs its
      // prior bar (engine requires n >= period+1; identical boundary here).
      if (i >= 15) {
        posSum -= posFlow[i - 14]!;
        negSum -= negFlow[i - 14]!;
      }
      if (i >= 14) {
        mfiOut[i] = posSum + negSum > 0 ? (100 * posSum) / (posSum + negSum) : 50;
      }
    }
  }

  // OBV + flow over 10 bars
  const obvOut = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const prev = obvOut[i - 1]!;
    obvOut[i] =
      closes[i]! > closes[i - 1]!
        ? prev + vols[i]!
        : closes[i]! < closes[i - 1]!
          ? prev - vols[i]!
          : prev;
  }

  // VWAP over last 30 bars (rolling sums)
  const vwapOut = new Array<number>(n).fill(0);
  {
    let pv = 0;
    let vol = 0;
    for (let i = 0; i < n; i++) {
      const typical = (highs[i]! + lows[i]! + closes[i]!) / 3;
      pv += typical * vols[i]!;
      vol += vols[i]!;
      if (i >= 30) {
        const j = i - 30;
        const tj = (highs[j]! + lows[j]! + closes[j]!) / 3;
        pv -= tj * vols[j]!;
        vol -= vols[j]!;
      }
      vwapOut[i] = vol > 0 ? pv / vol : 0;
    }
  }

  // Confirmed swing points (left=3, right=3) — a bar j is confirmable once
  // bar j+3 exists; engine evaluates over candles[0..i] so bars up to i-3.
  const structureBias = new Array<number>(n).fill(0);
  const rangePos = new Array<number>(n).fill(0);
  const breakoutFlag = new Array<number>(n).fill(0);
  {
    const swingHighs: number[] = []; // prices, in order
    const swingLows: number[] = [];
    for (let i = 0; i < n; i++) {
      // bar i-3 becomes confirmable when i is reached (right window closed)
      const j = i - 3;
      if (j >= 3) {
        let isHigh = true;
        let isLow = true;
        for (let q = j - 3; q <= j + 3; q++) {
          if (q === j) continue;
          if (highs[q]! >= highs[j]!) isHigh = false;
          if (lows[q]! <= lows[j]!) isLow = false;
        }
        if (isHigh) swingHighs.push(highs[j]!);
        else if (isLow) swingLows.push(lows[j]!);
      }
      if (swingHighs.length >= 2 && swingLows.length >= 2) {
        const hh = swingHighs[swingHighs.length - 1]! > swingHighs[swingHighs.length - 2]!;
        const hl = swingLows[swingLows.length - 1]! > swingLows[swingLows.length - 2]!;
        const lh = swingHighs[swingHighs.length - 1]! < swingHighs[swingHighs.length - 2]!;
        const ll = swingLows[swingLows.length - 1]! < swingLows[swingLows.length - 2]!;
        if (hh && hl) structureBias[i] = 1;
        else if (lh && ll) structureBias[i] = -1;
      }
      // Donchian over bars i-20..i-1 (prior window, excludes current)
      let hi = -Infinity;
      let lo = Infinity;
      if (i >= 1) {
        const from = Math.max(0, i - 20);
        for (let q = from; q <= i - 1; q++) {
          if (highs[q]! > hi) hi = highs[q]!;
          if (lows[q]! < lo) lo = lows[q]!;
        }
      }
      if (Number.isFinite(hi) && Number.isFinite(lo) && hi > lo) {
        rangePos[i] = fin(((closes[i]! - lo) / (hi - lo) - 0.5) * 200, 0);
        breakoutFlag[i] = closes[i]! > hi ? 1 : closes[i]! < lo ? -1 : 0;
      }
    }
  }

  // --- assemble rows ---
  const rows: number[][] = [];
  const atrZArr = new Array<number>(n).fill(0);
  const volZArr = new Array<number>(n).fill(0);
  // trailing 60-bar z-scores need the per-bar series first
  {
    let sumA = 0;
    let sqA = 0;
    let sumV = 0;
    let sqV = 0;
    for (let i = 0; i < n; i++) {
      sumA += atrOut[i]!;
      sqA += atrOut[i]! * atrOut[i]!;
      sumV += volRatio[i]!;
      sqV += volRatio[i]! * volRatio[i]!;
      if (i >= 60) {
        sumA -= atrOut[i - 60]!;
        sqA -= atrOut[i - 60]! * atrOut[i - 60]!;
        sumV -= volRatio[i - 60]!;
        sqV -= volRatio[i - 60]! * volRatio[i - 60]!;
      }
      if (i >= 61) {
        const c = 60;
        const mA = sumA / c;
        const sdA = Math.sqrt(Math.max(0, sqA / c - mA * mA));
        const mV = sumV / c;
        const sdV = Math.sqrt(Math.max(0, sqV / c - mV * mV));
        atrZArr[i] = sdA > 1e-12 ? (atrOut[i]! - mA) / sdA : 0;
        volZArr[i] = sdV > 1e-12 ? (volRatio[i]! - mV) / sdV : 0;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const price = closes[i]!;
    const e9l = e9[i];
    const e21l = e21[i];
    const e50l = e50[i];
    const e21Prev = i >= 5 ? e21[i - 5] : undefined;
    const emaStackSpreadPct =
      e9l !== undefined && e50l !== undefined && price > 0 ? fin(((e9l - e50l) / price) * 100, 0) : 0;
    const emaSlopePct =
      e21l !== undefined && e21Prev !== undefined && e21Prev !== 0
        ? fin(((e21l - e21Prev) / Math.abs(e21Prev)) * 100, 0)
        : 0;
    const atrPct = price > 0 ? (atrOut[i]! / price) * 100 : 0;

    // research features
    const lg = (h: number): number =>
      i >= h && closes[i - h]! > 0 && price > 0 ? Math.log(price / closes[i - h]!) : 0;
    const ret1Log = lg(1);
    const ret3Log = lg(3);
    const ret5Log = lg(5);
    const hlRangePct = price > 0 ? ((highs[i]! - lows[i]!) / price) * 100 : 0;
    const range = highs[i]! - lows[i]!;
    const closeLocationValue = range > 0 ? (2 * price - highs[i]! - lows[i]!) / range : 0;
    const gapPct = i >= 1 && closes[i - 1]! > 0 ? ((candles[i]!.open - closes[i - 1]!) / closes[i - 1]!) * 100 : 0;

    rows.push([
      emaStackSpreadPct,
      emaSlopePct,
      adxOut[i]!,
      fin(diP[i]! - diM[i]!, 0),
      rsiOut[i]!,
      price > 0 ? fin((macdHist[i]! / price) * 100, 0) : 0,
      (() => {
        if (i < 10) return 0;
        const prev = closes[i - 10]!;
        return prev === 0 ? 0 : ((price - prev) / Math.abs(prev)) * 100;
      })(),
      (() => {
        if (i < 13) return 50;
        let hh = -Infinity;
        let ll = Infinity;
        for (let q = i - 13; q <= i; q++) {
          if (highs[q]! > hh) hh = highs[q]!;
          if (lows[q]! < ll) ll = lows[q]!;
        }
        return hh <= ll ? 50 : ((price - ll) / (hh - ll)) * 100;
      })(),
      atrPct,
      i >= 19 && bbMid[i]! !== 0 ? ((4 * bbSd[i]!) / bbMid[i]!) * 100 : 0,
      i >= 19 && bbSd[i]! > 0 ? fin((price - bbMid[i]!) / (2 * bbSd[i]!), 0) : 0,
      rvOut[i]!,
      volRatio[i]!,
      mfiOut[i]!,
      (() => {
        const flowVol = vols.slice(Math.max(0, i - 9), i + 1).reduce((a, b) => a + b, 0);
        const prevObv = i >= 10 ? obvOut[i - 10]! : 0;
        return flowVol > 0 ? fin((obvOut[i]! - prevObv) / flowVol, 0) : 0;
      })(),
      (() => {
        const vw = vwapOut[i]!;
        return vw > 0 ? fin(((price - vw) / vw) * 100, 0) : 0;
      })(),
      structureBias[i]!,
      rangePos[i]!,
      breakoutFlag[i]!,
      ret1Log,
      ret3Log,
      ret5Log,
      fin(atrZArr[i]!, 0),
      fin(volZArr[i]!, 0),
      hlRangePct,
      fin(closeLocationValue, 0),
      fin(gapPct, 0),
    ]);
  }

  // Guard: NaN/Infinity can never leave the matrix.
  for (const row of rows) {
    for (let j = 0; j < row.length; j++) if (!Number.isFinite(row[j]!)) row[j] = 0;
  }

  return {
    featureMatrixVersion: FEATURE_MATRIX_VERSION,
    t: candles.map((c) => c.time),
    rows,
    firstComplete: Math.min(MATRIX_WARMUP, Math.max(0, n)),
  };
}

// ---------------------------------------------------------------------------
// Labels — side-aware triple-barrier per bar (shares labeling.ts math)
// ---------------------------------------------------------------------------

export interface BarLabel {
  y: 0 | 1;
  /** Net per-unit return (gross − 2 × fees), same semantic as BarrierLabel.netReturnPct. */
  ret: number;
  outcome: "TP" | "SL" | "TIME";
  mfePct: number;
  maePct: number;
  barsHeld: number;
  /** Last bar consumed by the label window (purge boundary). */
  exitIndex: number;
  entryIndex: number;
}

/**
 * Label the trade decided at bar `i` with `side` under the FROZEN Phase 20
 * barrier config. Delegates fill/barrier math to labeling.ts (entryFill /
 * exitFill / checkBarrier) so the label simulator and the official trade
 * simulator cannot diverge. Returns null when there is no next bar to fill.
 */
export function labelBar(
  candles: Candle[],
  i: number,
  side: LabelSide,
  cfg: TripleBarrierConfig,
): BarLabel | null {
  const entryIndex = i + 1;
  if (entryIndex >= candles.length) return null;
  const entryBar = candles[entryIndex]!;
  if (!Number.isFinite(entryBar.open) || entryBar.open <= 0) return null;
  const pessimistic = (cfg.intrabarAssumption ?? "pessimistic") === "pessimistic";
  const fill = entryFill(side, entryBar.open, cfg.slippagePct);
  const dir = side === "LONG" ? 1 : -1;
  const tp = fill * (1 + dir * cfg.tpPct);
  const sl = fill * (1 - dir * cfg.slPct);
  const lastBar = Math.min(entryIndex + cfg.maxHoldingBars - 1, candles.length - 1);

  let outcome: BarLabel["outcome"] = "TIME";
  let exitIndex = -1;
  let rawExit = NaN;
  let mfe = 0;
  let mae = 0;
  for (let j = entryIndex; j <= lastBar; j++) {
    const bar = candles[j]!;
    const fav = side === "LONG" ? bar.high / fill - 1 : 1 - bar.low / fill;
    const adv = side === "LONG" ? 1 - bar.low / fill : bar.high / fill - 1;
    if (fav > mfe) mfe = fav;
    if (adv > mae) mae = adv;
    const touch = checkBarrier(side, tp, sl, bar, pessimistic);
    if (touch) {
      outcome = touch;
      exitIndex = j;
      rawExit = touch === "TP" ? tp : sl;
      break;
    }
  }
  if (exitIndex < 0) {
    exitIndex = lastBar;
    rawExit = candles[lastBar]!.close;
  }
  const xf = exitFill(side, rawExit, cfg.slippagePct);
  const gross = side === "LONG" ? xf / fill - 1 : 1 - xf / fill;
  const ret = gross - 2 * cfg.feesPct;
  return {
    y: ret > 0 ? 1 : 0,
    ret,
    outcome,
    mfePct: Math.max(0, mfe),
    maePct: Math.max(0, mae),
    barsHeld: exitIndex - entryIndex + 1,
    exitIndex,
    entryIndex,
  };
}

// ---------------------------------------------------------------------------
// Datasets
// ---------------------------------------------------------------------------

/** A Phase 21 dataset row: decision at bar `i` of `scope`, features + label. */
export interface R21Row {
  scope: string;
  symbol: string;
  tf: Timeframe;
  marketType: MarketKind;
  /** Decision bar index within the scope's candle series. */
  i: number;
  t: number;
  side: LabelSide;
  y: 0 | 1;
  ret: number;
  outcome: string;
  mfePct: number;
  maePct: number;
  exitIndex: number;
  /** Engine score at decision time (scan-cache), null for non-candidate rows. */
  engineScore: number | null;
  x: number[];
}

export interface CandidateSource {
  /** index → engine score, from the Phase 20.5 scan cache (side lives in row). */
  scores: Map<number, { side: LabelSide; score: number }>;
}

export interface ScopeSpec {
  symbol: string;
  tf: Timeframe;
  marketType: MarketKind;
}

export function scopeId(s: ScopeSpec): string {
  return `${s.tf}_${s.symbol}_${s.marketType}`;
}

/**
 * Build rows for one scope.
 *
 * mode "CANDIDATES": one row per engine candidate (from the scan cache) — the
 *   official Phase 20/20.5 decision set.
 * mode "EVERY_BAR": one row per bar (i ≥ warmup, side LONG) — the expanded
 *   decision space for edge reconstruction (mandate §B). For FUTURES scopes a
 *   mirrored SHORT row is emitted per bar (side symmetry), doubling rows.
 */
export function buildScopeRows(
  candles: Candle[],
  matrix: FeatureMatrix,
  spec: ScopeSpec,
  cfg: TripleBarrierConfig,
  mode: "CANDIDATES" | "EVERY_BAR",
  candidates?: CandidateSource,
): R21Row[] {
  const out: R21Row[] = [];
  const sid = scopeId(spec);
  if (mode === "CANDIDATES") {
    if (!candidates) throw new Error("CANDIDATES mode requires the scan-cache source");
    const idxs = [...candidates.scores.keys()].sort((a, b) => a - b);
    for (const i of idxs) {
      const c = candidates.scores.get(i)!;
      const label = labelBar(candles, i, c.side, cfg);
      if (!label) continue;
      if (i < matrix.rows.length === false) continue;
      out.push({
        scope: sid,
        symbol: spec.symbol,
        tf: spec.tf,
        marketType: spec.marketType,
        i,
        t: matrix.t[i] ?? candles[i]!.time,
        side: c.side,
        y: label.y,
        ret: label.ret,
        outcome: label.outcome,
        mfePct: label.mfePct,
        maePct: label.maePct,
        exitIndex: label.exitIndex,
        engineScore: c.score,
        x: matrix.rows[i]!,
      });
    }
    return out;
  }

  const start = matrix.firstComplete;
  for (let i = start; i < candles.length - 1; i++) {
    const sides: LabelSide[] = spec.marketType === "FUTURES" ? ["LONG", "SHORT"] : ["LONG"];
    for (const side of sides) {
      const label = labelBar(candles, i, side, cfg);
      if (!label) continue;
      out.push({
        scope: sid,
        symbol: spec.symbol,
        tf: spec.tf,
        marketType: spec.marketType,
        i,
        t: matrix.t[i]!,
        side,
        y: label.y,
        ret: label.ret,
        outcome: label.outcome,
        mfePct: label.mfePct,
        maePct: label.maePct,
        exitIndex: label.exitIndex,
        engineScore: null,
        x: matrix.rows[i]!,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Generic purged anchored walk-forward (any model factory)
// ---------------------------------------------------------------------------

export interface ResearchModel {
  name: string;
  /** True when predict() returns a calibrated 0..1 probability (Brier applies). */
  probabilistic: boolean;
  /** Monotone score — any scale (probabilities for probabilistic models). */
  predict(x: number[]): number;
}

export type ModelFactory = (
  X: number[][],
  y: number[],
  featureNames: string[],
  seed: number,
) => ResearchModel;

export interface WFConfig21 {
  nFolds: number;
  /** Extra bars excluded from training before each test block (on top of purge). */
  embargoBars: number;
  /** Fraction of rows reserved for the rolling test region. Default 0.4. */
  testFraction?: number;
  /** Quantile for the long/short score thresholds, per fold train rows. Default 0.15. */
  thresholdQuantile?: number;
  /** Seed for any stochastic model — recorded, deterministic. */
  seed?: number;
  /** Features to restrict the model to (ablation). Default: all. */
  featureSubset?: string[];
}

export interface FoldResult21 {
  fold: number;
  trainRows: number;
  purgedRows: number;
  testRows: number;
  testStartTime: number;
  testEndTime: number;
  thresholdLong: number;
  thresholdShort: number;
  /** Fold-local test AUC (diagnostics). */
  testAuc: number | null;
  /** Phase 22 §A5: TRAIN-score quantiles per fold (strategy thresholds — never OOS-derived). */
  trainQuantiles?: Record<string, number>;
}

export interface OofRecord {
  scope: string;
  symbol: string;
  tf: Timeframe;
  marketType: MarketKind;
  side: LabelSide;
  i: number;
  t: number;
  y: 0 | 1;
  ret: number;
  score: number;
  fold: number;
  engineScore: number | null;
}

export interface WFResult21 {
  walkforwardVersion: string;
  config: WFConfig21;
  featureNames: string[];
  folds: FoldResult21[];
  oof: OofRecord[];
  pooledAuc: number | null;
  pooledPrAuc: number | null;
  pooledBrier: number | null;
  trainAuc: number | null;
  purgeSummary: { fold: number; purged: number }[];
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! * (1 - (pos - lo)) + sorted[hi]! * (pos - lo);
}

export function quantile(values: number[], q: number): number {
  return quantileSorted([...values].sort((a, b) => a - b), q);
}

export function rocAucLocal(y: number[], scores: number[]): number | null {
  const n = y.length;
  if (n === 0) return null;
  const pos = y.filter((v) => v === 1).length;
  const neg = n - pos;
  if (pos === 0 || neg === 0) return null;
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => a.s - b.s);
  const ranks = new Array<number>(n).fill(0);
  let k = 0;
  while (k < n) {
    let j = k;
    while (j + 1 < n && order[j + 1]!.s === order[k]!.s) j++;
    const mid = (k + j + 2) / 2;
    for (let q = k; q <= j; q++) ranks[order[q]!.i] = mid;
    k = j + 1;
  }
  let rankSumPos = 0;
  for (let idx = 0; idx < n; idx++) if (y[idx] === 1) rankSumPos += ranks[idx]!;
  return (rankSumPos - (pos * (pos + 1)) / 2) / (pos * neg);
}

export function prAucLocal(y: number[], scores: number[]): number | null {
  const n = y.length;
  if (n === 0) return null;
  const totalPos = y.filter((v) => v === 1).length;
  if (totalPos === 0) return null;
  const order = scores.map((s, i) => ({ s, y: y[i]! })).sort((a, b) => b.s - a.s);
  let tp = 0;
  let fp = 0;
  let ap = 0;
  let prevRecall = 0;
  for (const { y: yy } of order) {
    if (yy === 1) {
      tp++;
      const recall = tp / totalPos;
      const precision = tp / (tp + fp);
      ap += precision * (recall - prevRecall);
      prevRecall = recall;
    } else {
      fp++;
    }
  }
  return ap;
}

export function brierLocal(y: number[], probs: number[]): number | null {
  if (y.length === 0 || y.length !== probs.length) return null;
  let s = 0;
  for (let i = 0; i < y.length; i++) s += (probs[i]! - y[i]!) ** 2;
  return s / y.length;
}

/**
 * Run purged anchored walk-forward over chronologically ordered rows.
 *
 * Layout: the LAST `testFraction` of rows (by order) is the rolling test
 * region, cut into nFolds consecutive blocks. Fold k trains on ALL rows
 * before its test block (anchored expanding window) after PURGE + EMBARGO:
 * any train row whose label window (exitIndex) reaches
 * testStartIndex − embargoBars is removed. Model factory receives TRAIN rows
 * only. Score thresholds are per-fold TRAIN score quantiles. Test rows are
 * scored OUT-OF-FOLD and pooled.
 *
 * Throws RESEARCH_WF_INSUFFICIENT_* when the data cannot support the folds —
 * never degrades silently.
 */
export function runWalkForward21(
  rows: ReadonlyArray<R21Row>,
  cfg: WFConfig21,
  factory: ModelFactory,
  featureNames: string[] = MATRIX_FEATURE_NAMES,
): WFResult21 {
  if (cfg.nFolds < 2) throw new Error("RESEARCH_WF_INVALID: nFolds must be >= 2");
  const n = rows.length;
  const testFraction = Math.min(0.6, Math.max(0.1, cfg.testFraction ?? 0.4));
  const testRowsTotal = Math.floor(n * testFraction);
  const blockSize = Math.floor(testRowsTotal / cfg.nFolds);
  if (blockSize < 5) {
    throw new Error(
      `RESEARCH_WF_INSUFFICIENT_DATA: ${n} rows cannot support ${cfg.nFolds} folds (block ${blockSize} < 5)`,
    );
  }
  const testStartRow = n - testRowsTotal;
  if (testStartRow < 30) {
    throw new Error(`RESEARCH_WF_INSUFFICIENT_DATA: initial train window ${testStartRow} < 30`);
  }
  const keepIdx = cfg.featureSubset
    ? cfg.featureSubset.map((name) => featureNames.indexOf(name)).filter((j) => j >= 0)
    : featureNames.map((_, j) => j);
  if (keepIdx.length === 0) throw new Error("RESEARCH_WF_INVALID: empty feature subset");

  const folds: FoldResult21[] = [];
  const oof: OofRecord[] = [];
  const purgeSummary: { fold: number; purged: number }[] = [];
  const allScores: number[] = [];
  const allY: number[] = [];
  const allProbs: number[] = [];
  const trainScores: number[] = [];
  const trainY: number[] = [];

  for (let k = 0; k < cfg.nFolds; k++) {
    const from = testStartRow + k * blockSize;
    const to = k === cfg.nFolds - 1 ? n : from + blockSize;
    const test = rows.slice(from, to);
    if (test.length === 0) throw new Error(`RESEARCH_WF_INSUFFICIENT_DATA: fold ${k} empty`);
    const testStartIndex = test[0]!.i;
    const forbiddenFrom = testStartIndex - Math.max(0, cfg.embargoBars);

    const train: R21Row[] = [];
    let purged = 0;
    for (let r = 0; r < from; r++) {
      const row = rows[r]!;
      if (row.exitIndex >= forbiddenFrom) {
        purged++;
        continue;
      }
      train.push(row);
    }
    if (train.length < 30) {
      throw new Error(
        `RESEARCH_WF_INSUFFICIENT_DATA: fold ${k} has ${train.length} train rows after purge`,
      );
    }
    purgeSummary.push({ fold: k, purged });

    const X = train.map((r) => keepIdx.map((j) => r.x[j]!));
    const y = train.map((r) => r.y as number);
    const model = factory(X, y, keepIdx.map((j) => featureNames[j]!), cfg.seed ?? 42);

    // Fold-local train scores → thresholds (train only, spec Rule 7).
    const foldTrainScores = X.map((x) => model.predict(x));
    const q = Math.min(0.45, Math.max(0.02, cfg.thresholdQuantile ?? 0.15));
    const sortedTrain = [...foldTrainScores].sort((a, b) => a - b);
    const thrLong = quantileSorted(sortedTrain, 1 - q);
    const thrShort = quantileSorted(sortedTrain, q);
    // Phase 22 §A5: train-side quantiles at the pre-registered strategy grid.
    const trainQuantiles: Record<string, number> = {};
    for (const p of [0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75]) {
      trainQuantiles[String(p)] = quantileSorted(sortedTrain, p);
    }
    for (let idx = 0; idx < foldTrainScores.length; idx++) {
      trainScores.push(foldTrainScores[idx]!);
      trainY.push(y[idx]!);
    }

    const foldY: number[] = [];
    const foldScores: number[] = [];
    for (const row of test) {
      const score = model.predict(keepIdx.map((j) => row.x[j]!));
      oof.push({
        scope: row.scope,
        symbol: row.symbol,
        tf: row.tf,
        marketType: row.marketType,
        side: row.side,
        i: row.i,
        t: row.t,
        y: row.y,
        ret: row.ret,
        score,
        fold: k,
        engineScore: row.engineScore,
      });
      foldY.push(row.y as number);
      foldScores.push(score);
      allScores.push(score);
      allY.push(row.y as number);
      if (model.probabilistic) {
        allProbs.push(Math.min(1, Math.max(0, score)));
      }
    }

    folds.push({
      fold: k,
      trainRows: train.length,
      purgedRows: purged,
      testRows: test.length,
      testStartTime: test[0]!.t,
      testEndTime: test[test.length - 1]!.t,
      thresholdLong: thrLong,
      thresholdShort: thrShort,
      testAuc: rocAucLocal(foldY, foldScores),
      trainQuantiles,
    });
  }

  const pooledAuc = rocAucLocal(allY, allScores);
  return {
    walkforwardVersion: RESEARCH_WF_VERSION,
    config: cfg,
    featureNames: keepIdx.map((j) => featureNames[j]!),
    folds,
    oof,
    pooledAuc,
    pooledPrAuc: prAucLocal(allY, allScores),
    pooledBrier: model2Brier(allY, allProbs),
    trainAuc: rocAucLocal(trainY, trainScores),
    purgeSummary,
  };
}

function model2Brier(allY: number[], allProbs: number[]): number | null {
  if (allProbs.length === allY.length && allProbs.length > 0) return brierLocal(allY, allProbs);
  return null;
}

// ---------------------------------------------------------------------------
// OOF trading evaluation (net, cost-aware — mandate §O)
// ---------------------------------------------------------------------------

export interface TradeStats21 {
  label: string;
  longTrades: number;
  shortTrades: number;
  trades: number;
  /** Mean net per-trade return in percent (gross − 2×fees). */
  avgNetPct: number;
  winRate: number;
  /** Sum of avgNetPct across trades (per-trade compounding NOT assumed). */
  totalPct: number;
  profitFactor: number | null;
  medianNetPct: number;
  /** Round-trip cost this evaluation is net of. */
  roundTripCostPct: number;
}

/**
 * Evaluate a threshold policy on pooled OOF rows: LONG when score ≥ hi,
 * SHORT when score ≤ lo (futures scopes only have SHORT rows where emitted).
 * Costs are already inside ret (labels are net of 2×fees); the round-trip
 * figure is reported for break-even context.
 */
export function oofTradeStats(
  oof: ReadonlyArray<OofRecord>,
  thresholds: ReadonlyArray<{ hi: number; lo: number }>,
  roundTripCostPct: number,
  label: string,
): TradeStats21 {
  let longTrades = 0;
  let shortTrades = 0;
  let sum = 0;
  const rets: number[] = [];
  let grossWin = 0;
  let grossLoss = 0;
  for (let k = 0; k < oof.length; k++) {
    const r = oof[k]!;
    const th = thresholds[Math.min(k, thresholds.length - 1)] ??
      thresholds[thresholds.length - 1]!;
    const th2 = thresholds[r.fold] ?? th;
    void th;
    const take = r.side === "LONG" ? r.score >= th2.hi : r.score <= th2.lo;
    if (!take) continue;
    if (r.side === "LONG") longTrades++;
    else shortTrades++;
    sum += r.ret * 100;
    rets.push(r.ret * 100);
    if (r.ret > 0) grossWin += r.ret;
    else grossLoss += -r.ret;
  }
  rets.sort((a, b) => a - b);
  const trades = rets.length;
  return {
    label,
    longTrades,
    shortTrades,
    trades,
    avgNetPct: trades > 0 ? sum / trades : 0,
    winRate: trades > 0 ? rets.filter((v) => v > 0).length / trades : 0,
    totalPct: sum,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? null : 0,
    medianNetPct: trades > 0 ? quantileSorted(rets, 0.5) : 0,
    roundTripCostPct,
  };
}

/** All-throws baseline: average ret across every OOF row (no selection). */
export function oofBaselineStats(oof: ReadonlyArray<OofRecord>): { n: number; avgNetPct: number; winRate: number } {
  if (oof.length === 0) return { n: 0, avgNetPct: 0, winRate: 0 };
  const sum = oof.reduce((a, r) => a + r.ret, 0);
  return {
    n: oof.length,
    avgNetPct: (sum / oof.length) * 100,
    winRate: oof.filter((r) => r.ret > 0).length / oof.length,
  };
}

// ---------------------------------------------------------------------------
// Champion / Challenger registry — pure status-transition rules (mandate §R)
// ---------------------------------------------------------------------------

export const PHASE21_STATUSES = [
  "RESEARCH",
  "CANDIDATE",
  "CHALLENGER",
  "VALIDATED",
  "REJECTED",
  "FRAGILE",
] as const;
export type Phase21Status = (typeof PHASE21_STATUSES)[number];

/**
 * Allowed transitions. Promotion to VALIDATED requires the evidence checklist
 * to be supplied (never implied by a prior status); anything else is a
 * registry error. This is the anti-inflation gate: a candidate cannot silently
 * become VALIDATED.
 */
const ALLOWED_TRANSITIONS: Record<Phase21Status, Phase21Status[]> = {
  RESEARCH: ["CANDIDATE", "REJECTED", "FRAGILE", "CHALLENGER"],
  CANDIDATE: ["CHALLENGER", "REJECTED", "FRAGILE"],
  CHALLENGER: ["VALIDATED", "REJECTED", "FRAGILE", "CANDIDATE"],
  VALIDATED: ["FRAGILE", "REJECTED"], // demotion allowed; no silent upgrades from here
  REJECTED: ["RESEARCH"], // a rejected idea may be re-researched on new evidence
  FRAGILE: ["RESEARCH", "REJECTED"],
};

export function canTransition(from: Phase21Status, to: Phase21Status): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: Phase21Status, to: Phase21Status): void {
  if (!canTransition(from, to)) {
    throw new Error(`REGISTRY_INVALID_TRANSITION: ${from} → ${to} is not allowed`);
  }
}

/** Evidence checklist required before any CHALLENGER → VALIDATED promotion. */
export interface ValidationEvidence {
  pooledAuc: number | null;
  oofRows: number;
  netAfterCostPct: number;
  scopesPositive: number;
  scopesTested: number;
  leakAuditClean: boolean;
  robustnessCellsPositive: number;
  robustnessCellsTested: number;
}

export const VALIDATED_MIN_AUC = 0.55;
export const VALIDATED_MIN_OOF = 500;

/**
 * Evaluate the promotion checklist. Returns the blocking reasons — empty only
 * when promotion is mathematically permitted. NEVER call this with fabricated
 * numbers; the caller passes measured values.
 */
export function promotionBlockers(e: ValidationEvidence): string[] {
  const blockers: string[] = [];
  if (e.pooledAuc === null || e.pooledAuc < VALIDATED_MIN_AUC)
    blockers.push(`AUC ${e.pooledAuc?.toFixed(3) ?? "null"} < ${VALIDATED_MIN_AUC}`);
  if (e.oofRows < VALIDATED_MIN_OOF) blockers.push(`OOF rows ${e.oofRows} < ${VALIDATED_MIN_OOF}`);
  if (e.netAfterCostPct <= 0) blockers.push("net expectancy after costs ≤ 0");
  if (e.scopesPositive <= e.scopesTested / 2)
    blockers.push(`positive scopes ${e.scopesPositive}/${e.scopesTested} ≤ half`);
  if (!e.leakAuditClean) blockers.push("leakage audit not clean");
  if (e.robustnessCellsPositive < Math.ceil(e.robustnessCellsTested * 0.6))
    blockers.push(
      `robustness ${e.robustnessCellsPositive}/${e.robustnessCellsTested} < 60% of cells positive`,
    );
  return blockers;
}
