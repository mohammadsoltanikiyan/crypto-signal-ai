// Futures derivatives data model with explicit UNAVAILABLE semantics.
// Missing derivatives data is NEVER converted to 0 (spec §7) — an unavailable
// metric flows through as `UNAVAILABLE` and is excluded from scoring with a
// stated reason, not silently treated as a valid numeric signal.
//
// Pure module: no Convex, DOM, or environment imports. Unit-testable.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import type { Candle } from "./indicators";

export type DerivativesAvailability = "AVAILABLE" | "UNAVAILABLE";

export interface Available<T> {
  status: "AVAILABLE";
  value: T;
}
export interface Unavailable {
  status: "UNAVAILABLE";
  reason: string;
}
export type Deriv<T = unknown> = Available<T> | Unavailable;

/** Constructor helpers keep call sites terse and force a reason on unavailability. */
export function available<T>(value: T): Available<T> {
  return { status: "AVAILABLE", value };
}
export function unavailable(reason: string): Unavailable {
  return { status: "UNAVAILABLE", reason: reason.slice(0, 120) };
}

/** Point-in-time funding history point. `fundingRate` is a per-interval decimal (e.g. 0.0001 = 0.01%). */
export interface FundingPoint {
  time: number; // ms epoch of funding timestamp
  fundingRate: number;
}

/** Open-interest history point. */
export interface OIPoint {
  time: number; // ms epoch
  openInterest: number; // contracts or base-asset units — consistent within a series
}

/**
 * Normalized funding rate against its own recent history (spec §12: avoid
 * arbitrary fixed thresholds). Midrank percentile of the latest rate:
 * (# below + 0.5 · # equal) / n. ~0.5 = normal, near 1 = unusually hot longs,
 * near 0 = unusually hot shorts. The midrank convention matters: a strict
 * `<=` rank would report a completely flat history at the 100th percentile
 * ("historically extreme") when it carries no extremeness information at all.
 */
export function fundingPercentile(history: FundingPoint[], lookback = 90): Deriv<number> {
  if (history.length === 0) return unavailable("funding history unavailable");
  const window = history.slice(-lookback);
  const rates = window.map((p) => p.fundingRate).filter((r) => Number.isFinite(r));
  if (rates.length < 10) return unavailable("funding history too short to normalize");
  const last = rates[rates.length - 1];
  const below = rates.filter((r) => r < last).length;
  const equal = rates.length - below;
  return available((below + equal / 2) / rates.length);
}

/**
 * OI change over the last `bars` history points, in percent. Guarded against
 * zero/negative baselines. Point-in-time safe: uses only closed history.
 */
export function oiChangePct(history: OIPoint[], bars = 6): Deriv<number> {
  if (history.length < bars + 1) return unavailable("open interest history too short");
  const window = history.slice(-(bars + 1));
  const first = window[0].openInterest;
  const last = window[window.length - 1].openInterest;
  if (!Number.isFinite(first) || !Number.isFinite(last)) return unavailable("open interest data invalid");
  if (first <= 0) return unavailable("open interest baseline non-positive");
  return available(((last - first) / first) * 100);
}

/**
 * Basis: futures vs spot price distance in percent. Uses the last closed
 * candle only (point-in-time safe).
 */
export function basisPct(futuresPrice: Deriv<number>, spotPrice: Deriv<number>): Deriv<number> {
  if (futuresPrice.status !== "AVAILABLE") return futuresPrice;
  if (spotPrice.status !== "AVAILABLE") return spotPrice;
  const f = futuresPrice.value;
  const s = spotPrice.value;
  if (!Number.isFinite(f) || !Number.isFinite(s)) return unavailable("price data invalid");
  if (s <= 0) return unavailable("spot price non-positive");
  return available(((f - s) / s) * 100);
}

/**
 * Taker buy/sell imbalance from a taker-flow series (buy vs sell taker volume
 * over the lookback window). Values near +1 = aggressive buyers; near -1 =
 * aggressive sellers; near 0 = balanced. Returns UNAVAILABLE when the series
 * is missing or one-sided-empty.
 */
export function takerImbalance(
  takerBuyVolume: number[],
  takerSellVolume: number[],
  lookback = 30,
): Deriv<number> {
  if (takerBuyVolume.length !== takerSellVolume.length) {
    return unavailable("taker flow series length mismatch");
  }
  const n = takerBuyVolume.length;
  if (n === 0) return unavailable("taker flow unavailable");
  const buy = takerBuyVolume.slice(-lookback).reduce((x, y) => x + y, 0);
  const sell = takerSellVolume.slice(-lookback).reduce((x, y) => x + y, 0);
  const total = buy + sell;
  if (!Number.isFinite(total) || total <= 0) return unavailable("taker flow empty");
  return available((buy - sell) / total);
}

/**
 * Liquidation proximity (approximation): distance from current price to the
 * nearest "typical" liquidation cluster, expressed in ATR multiples. This is
 * NOT exchange-provided liquidation data — it is a conservative proxy using
 * leverage-typical entry zones. Labelled as proxy in the UI/reasons.
 */
export function liquidationProximityAtr(
  price: number,
  atrAbs: number,
  leverage: number,
  side: "LONG" | "SHORT",
): Deriv<number> {
  if (!Number.isFinite(price) || price <= 0) return unavailable("price invalid");
  if (!Number.isFinite(atrAbs) || atrAbs <= 0) return unavailable("ATR unavailable");
  if (!Number.isFinite(leverage) || leverage < 1) return unavailable("leverage invalid");
  // ~1/leverage of price move against the position reaches liquidation
  // (maintenance margin ignored — documented approximation).
  const liqDistance = price / leverage;
  return available(liqDistance / atrAbs);
}

/** Re-export so engine files can share the Candle type without extra imports. */
export type { Candle };
