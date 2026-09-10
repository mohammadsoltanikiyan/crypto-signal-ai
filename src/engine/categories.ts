// Category scoring functions shared by the spot and futures engines.
// Each scorer takes a feature snapshot and returns a -100..+100 score plus
// explainability reasons. Pure module — unit-testable, deterministic.
//
// Normalization follows spec §12: values are expressed relative to their own
// recent history (percentages, ratios) rather than raw units or arbitrary
// fixed thresholds wherever possible.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";
import {
  ema,
  macd,
  realizedVolPct,
  atr,
  rsi,
  roc,
  obv,
  volumeRatio,
  vwap,
  marketStructure,
  donchian,
} from "./indicators";
import type { Deriv } from "./derivatives";

export interface CategoryScore {
  category: string;
  score: number; // -100..+100
  reasons: string[];
}

const clamp100 = (x: number): number => Math.max(-100, Math.min(100, x));
const r1 = (x: number): number => Math.round(x * 10) / 10;

// ---------- Shared feature snapshot ----------

export interface BaseFeatures {
  candles: Candle[]; // oldest → newest, closed bars only
  quoteVolume24h: number; // USDT turnover, 0 when unknown
  price: number; // last close
}

export interface DerivativesFeatures {
  fundingPercentile: Deriv<number>; // 0..1
  fundingRatePct: Deriv<number>; // per-interval, in %
  oiChangePct: Deriv<number>; // % over recent history
  takerImbalance: Deriv<number>; // -1..+1
}

/** Feature extraction for the trend family — shared by both engines. */
export function trendFeatures(candles: Candle[]) {
  const closes = candles.map((c) => c.close);
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = closes.length >= 50 ? ema(closes, 50) : [];
  const lastE9 = e9[e9.length - 1];
  const lastE21 = e21[e21.length - 1];
  const lastE50 = e50[e50.length - 1];
  const emaStack: "BULL" | "BEAR" | "MIXED" =
    lastE9 !== undefined &&
    lastE21 !== undefined &&
    lastE9 > lastE21 &&
    (lastE50 === undefined || lastE21 > lastE50)
      ? "BULL"
      : lastE9 !== undefined &&
          lastE21 !== undefined &&
          lastE9 < lastE21 &&
          (lastE50 === undefined || lastE21 < lastE50)
        ? "BEAR"
        : "MIXED";
  const slope =
    e21.length >= 6 && lastE21 ? ((lastE21 - e21[e21.length - 6]) / lastE21) * 100 : 0;
  return { lastClose: closes[closes.length - 1], lastE9, lastE21, lastE50, emaStack, slope };
}

// ---------- TREND ----------
export function scoreTrend(f: BaseFeatures): CategoryScore {
  const reasons: string[] = [];
  const { lastClose, lastE50, emaStack, slope } = trendFeatures(f.candles);
  let score = 0;
  if (emaStack === "BULL") {
    score += 45;
    reasons.push("EMA stack bullish (9>21>50)");
  } else if (emaStack === "BEAR") {
    score -= 45;
    reasons.push("EMA stack bearish (9<21<50)");
  } else {
    reasons.push("EMA stack mixed");
  }
  if (lastE50 !== undefined) {
    const distPct = lastE50 ? ((lastClose - lastE50) / lastE50) * 100 : 0;
    // Normalized distance (spec §12): ±3% from EMA50 saturates the ±20 contribution.
    const contrib = Math.max(-20, Math.min(20, distPct * 6.7));
    score += contrib;
    reasons.push(`Price ${distPct >= 0 ? "+" : ""}${r1(distPct)}% vs EMA50`);
  }
  score += Math.max(-20, Math.min(20, slope * 40));
  if (Math.abs(slope) > 0.1) reasons.push(`EMA21 slope ${slope >= 0 ? "+" : ""}${r1(slope)}%`);
  return { category: "TREND", score: clamp100(score), reasons };
}

// ---------- MOMENTUM ----------
export function scoreMomentum(f: BaseFeatures): CategoryScore {
  const reasons: string[] = [];
  const closes = f.candles.map((c) => c.close);
  const r = rsi(closes, 14);
  const m = macd(closes).histogram;
  const roc10 = roc(closes, 10);
  let score = 0;
  // Continuous RSI momentum mapping (no cliffs): full edge in the 28–45 /
  // 55–72 bands, linear taper to zero through the exhaustion extremes
  // (15–28, 72–85), and NO edge in deep exhaustion (<15, >85) — a
  // trend-following engine gets no direction from an over-extended move in
  // either direction, and the exhaustion risk is surfaced as a reason.
  if (r > 85 || r < 15) {
    reasons.push(`RSI ${r.toFixed(0)} deep exhaustion — no directional edge`);
  } else if (r >= 72) {
    score += 35 * ((85 - r) / 13);
    reasons.push(`RSI ${r.toFixed(0)} bullish, momentum tapering`);
  } else if (r >= 55) {
    score += 35;
    reasons.push(`RSI ${r.toFixed(0)} bullish momentum`);
  } else if (r > 45) {
    score += (r - 50) * 7; // −35..+35 across the neutral zone
    reasons.push(`RSI ${r.toFixed(0)} neutral momentum`);
  } else if (r >= 28) {
    score -= 35;
    reasons.push(`RSI ${r.toFixed(0)} bearish momentum`);
  } else {
    score -= 35 * ((r - 15) / 13);
    reasons.push(`RSI ${r.toFixed(0)} bearish, momentum tapering`);
  }
  // MACD histogram contribution is magnitude-normalized (spec §12): a
  // near-zero histogram (flat momentum) must NOT register as strongly
  // bearish the way a genuine negative crossover does. ±0.1% of price
  // saturates the ±35 contribution.
  const macdPct = f.price > 0 ? (m / f.price) * 100 : 0;
  const macdContrib = Math.max(-35, Math.min(35, macdPct * 350));
  score += macdContrib;
  if (Math.abs(macdPct) > 0.02) {
    reasons.push(`MACD histogram ${m >= 0 ? "positive" : "negative"} (${macdPct >= 0 ? "+" : ""}${macdPct.toFixed(3)}% of price)`);
  } else {
    reasons.push("MACD histogram neutral");
  }
  // ROC contribution normalized: ±6% over 10 bars saturates ±20.
  score += Math.max(-20, Math.min(20, roc10 * 3.3));
  if (Math.abs(roc10) > 1) reasons.push(`ROC(10) ${roc10 >= 0 ? "+" : ""}${r1(roc10)}%`);
  return { category: "MOMENTUM", score: clamp100(score), reasons };
}

// ---------- VOLATILITY ----------
export function scoreVolatility(f: BaseFeatures): CategoryScore {
  const reasons: string[] = [];
  const highs = f.candles.map((c) => c.high);
  const lows = f.candles.map((c) => c.low);
  const closes = f.candles.map((c) => c.close);
  const a = atr(highs, lows, closes, 14);
  const atrPct = f.price > 0 ? (a / f.price) * 100 : 0;
  const rv = realizedVolPct(closes, 30);
  let score = 0;
  if (atrPct < 0.3) {
    score -= 30;
    reasons.push(`ATR ${r1(atrPct)}% — dead zone`);
  } else if (atrPct <= 3.5) {
    score += 25;
    reasons.push(`ATR ${r1(atrPct)}% — healthy range`);
  } else if (atrPct <= 8) {
    score += 5;
    reasons.push(`ATR ${r1(atrPct)}% — elevated vol`);
  } else {
    score -= 35;
    reasons.push(`ATR ${r1(atrPct)}% — extreme vol, risk off`);
  }
  // Realized-vol regime: extreme RV penalized (both engines, risk filter input).
  if (rv > 120) {
    score -= 20;
    reasons.push(`Realized vol ${r1(rv)}% — regime stress`);
  } else if (rv > 0 && rv < 15) {
    score -= 10;
    reasons.push(`Realized vol ${r1(rv)}% — compression`);
  }
  return { category: "VOLATILITY", score: clamp100(score), reasons };
}

// ---------- VOLUME ----------
export function scoreVolume(f: BaseFeatures): CategoryScore {
  const reasons: string[] = [];
  const volumes = f.candles.map((c) => c.volume);
  const vr = volumeRatio(volumes, 30);
  let score = 0;
  if (vr > 1.5) {
    score += 30;
    reasons.push(`Volume ${r1(vr)}x average`);
  } else if (vr > 1.1) {
    score += 15;
    reasons.push(`Volume ${r1(vr)}x average`);
  } else if (vr < 0.5) {
    score -= 20;
    reasons.push(`Volume ${r1(vr)}x average — thin`);
  }
  if (f.quoteVolume24h > 10_000_000) {
    score += 15;
    reasons.push("24h quote volume > $10M");
  } else if (f.quoteVolume24h > 0 && f.quoteVolume24h < 1_000_000) {
    score -= 25;
    reasons.push("24h quote volume < $1M — illiquid");
  } else if (f.quoteVolume24h === 0) {
    reasons.push("24h quote volume unavailable");
  }
  // OBV slope direction over the last 10 closed bars (point-in-time safe).
  const o = obv(f.candles.map((c) => c.close), volumes);
  if (o.length >= 11) {
    const diff = o[o.length - 1] - o[o.length - 11];
    const scale = Math.max(1, Math.abs(o[o.length - 1]));
    const norm = (diff / scale) * 100;
    score += Math.max(-15, Math.min(15, norm * 3));
    if (Math.abs(norm) > 1) reasons.push(`OBV ${diff >= 0 ? "rising" : "falling"} over 10 bars`);
  }
  return { category: "VOLUME", score: clamp100(score), reasons };
}

// ---------- STRUCTURE ----------
export function scoreStructure(f: BaseFeatures): CategoryScore {
  const reasons: string[] = [];
  const ms = marketStructure(f.candles, 3, 3);
  let score = 0;
  if (ms === "UP") {
    score += 45;
    reasons.push("Structure: higher highs + higher lows");
  } else if (ms === "DOWN") {
    score -= 45;
    reasons.push("Structure: lower highs + lower lows");
  } else if (ms === "RANGE") {
    reasons.push("Structure: ranging");
  } else {
    reasons.push("Structure: insufficient swing history");
    return { category: "STRUCTURE", score: 0, reasons };
  }
  const dc = donchian(f.candles, 20);
  if (dc && f.price > 0) {
    const range = dc.high - dc.low;
    if (range > 0) {
      // Position within the 20-bar channel, -1..+1 → ±25 contribution.
      const pos = ((f.price - dc.low) / range) * 2 - 1;
      score += pos * 25;
      const atrAbs = atr(
        f.candles.map((c) => c.high),
        f.candles.map((c) => c.low),
        f.candles.map((c) => c.close),
        14,
      );
      const distTopAtr = atrAbs > 0 ? (dc.high - f.price) / atrAbs : 0;
      if (pos > 0.85 && distTopAtr < 0.5) {
        reasons.push("Pressing 20-bar range high (<0.5 ATR from top)");
        if (ms === "UP") score += 15; // breakout continuation context
      }
      if (pos < -0.85) reasons.push("Pressing 20-bar range low");
    }
  }
  return { category: "STRUCTURE", score: clamp100(score), reasons };
}

// ---------- LIQUIDITY (spot) ----------
export function scoreLiquidity(f: BaseFeatures): CategoryScore {
  const reasons: string[] = [];
  let score = 0;
  const vw = vwap(f.candles, 30);
  if (vw !== null && f.price > 0) {
    const distPct = ((f.price - vw) / vw) * 100;
    // Trading above VWAP with room = healthy; stretched far above = exhaustion risk.
    if (distPct > 0 && distPct <= 2.5) {
      score += 25;
      reasons.push(`Price +${r1(distPct)}% above rolling VWAP`);
    } else if (distPct < 0 && distPct >= -2.5) {
      score -= 25;
      reasons.push(`Price ${r1(distPct)}% below rolling VWAP`);
    } else if (Math.abs(distPct) > 6) {
      score -= 15;
      reasons.push(`Price stretched ${r1(distPct)}% from VWAP — mean-reversion risk`);
    }
  } else {
    reasons.push("VWAP unavailable (zero volume history)");
  }
  if (f.quoteVolume24h >= 50_000_000) {
    score += 20;
    reasons.push("Deep 24h liquidity (>$50M)");
  } else if (f.quoteVolume24h > 0 && f.quoteVolume24h < 2_000_000) {
    score -= 25;
    reasons.push("Thin 24h liquidity (<$2M) — slippage risk");
  }
  return { category: "LIQUIDITY", score: clamp100(score), reasons };
}

// ---------- FUNDING (futures) ----------
export function scoreFunding(d: DerivativesFeatures): CategoryScore {
  const reasons: string[] = [];
  let score = 0;
  if (d.fundingRatePct.status === "AVAILABLE") {
    const fr = d.fundingRatePct.value;
    // Extreme funding = crowded side. Positive funding: longs pay shorts.
    if (fr > 0.05) {
      score -= 30;
      reasons.push(`Funding ${r1(fr)}% — crowded longs paying up`);
    } else if (fr < -0.05) {
      score += 30;
      reasons.push(`Funding ${r1(fr)}% — shorts paying, crowded short side`);
    }
  }
  if (d.fundingPercentile.status === "AVAILABLE") {
    const p = d.fundingPercentile.value;
    // Historical normalization (spec §12): extreme percentile vs own history.
    if (p > 0.95) {
      score -= 25;
      reasons.push(`Funding at ${(p * 100).toFixed(0)}th percentile — historically extreme`);
    } else if (p < 0.05) {
      score += 25;
      reasons.push(`Funding at ${(p * 100).toFixed(0)}th percentile — historically depressed`);
    }
  }
  if (score === 0) {
    reasons.push(
      d.fundingPercentile.status === "UNAVAILABLE"
        ? `Funding neutral/unavailable: ${d.fundingPercentile.reason}`
        : "Funding within normal range",
    );
  }
  return { category: "FUNDING", score: clamp100(score), reasons };
}

// ---------- OPEN_INTEREST (futures) ----------
// OI is NOT direction-invariant (spec §7). Standard OI/price analysis:
//   price↑ + OI↑ = new longs, trend confirmation   → bullish
//   price↓ + OI↑ = new shorts pressing, confirmation → bearish
//   OI falling     = positions closing, move loses participation → half weight
// The `trendBias` (−1..+1) comes from the engine's price-derived trend
// categories, so OI can never drag a clear downtrend back toward NEUTRAL.
export function scoreOpenInterest(d: DerivativesFeatures, trendBias: number): CategoryScore {
  const reasons: string[] = [];
  let score = 0;
  if (d.oiChangePct.status === "AVAILABLE") {
    const chg = d.oiChangePct.value;
    // Contribution normalized: ±4% OI change saturates ±40, scaled by the
    // price trend bias and halved when OI is falling (unwinding, not conviction).
    const magnitude = Math.max(0, Math.min(40, Math.abs(chg) * 10));
    const persistence = chg >= 0 ? 1 : 0.5;
    score += Math.sign(trendBias) * magnitude * persistence;
    const dirWord = chg >= 0 ? "rising" : "falling";
    const conf = trendBias >= 0 ? "uptrend" : "downtrend";
    reasons.push(`OI ${dirWord} ${r1(chg)}% — ${chg >= 0 ? "confirms" : "weakens"} the ${conf}`);
  } else {
    reasons.push(`OI unavailable: ${d.oiChangePct.reason}`);
  }
  return { category: "OPEN_INTEREST", score: clamp100(score), reasons };
}

// ---------- POSITIONING (futures) ----------
export function scorePositioning(d: DerivativesFeatures): CategoryScore {
  const reasons: string[] = [];
  let score = 0;
  if (d.takerImbalance.status === "AVAILABLE") {
    const ti = d.takerImbalance.value;
    // Taker flow: aggressive buying vs selling. ±0.2 saturates ±45.
    score += Math.max(-45, Math.min(45, ti * 225));
    reasons.push(`Taker flow ${ti >= 0 ? "+" : ""}${(ti * 100).toFixed(0)}% buy-side`);
  } else {
    reasons.push(`Positioning unavailable: ${d.takerImbalance.reason}`);
  }
  return { category: "POSITIONING", score: clamp100(score), reasons };
}
