// Terminal derivation helpers — Phase 10 (debt T7: frontend redesign).
//
// Pure, framework-free: grouping signal history into per-scope chronological
// series for sparklines, score→presentation mapping aligned with the engine's
// verdict/gate thresholds, and the signal-detail audit lines that make every
// persisted field human-readable (spec §13 explainability extended to the UI).
//
// No React, no Convex, no network — unit-testable in isolation.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export const TERMINAL_VERSION = "terminal-1.0.0";

/** One point of a per-scope signal history series (chronological). */
export interface SignalHistoryPoint {
  createdAt: number;
  score: number;
  probability: number;
}

export type SignalScopeKey = string; // "SYMBOL|exchange|timeframe|MARKET"

/** Stable scope key for a signal row (legacy rows default to SPOT). */
export function scopeKeyOf(s: {
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType?: string | null;
}): SignalScopeKey {
  return `${s.symbol}|${s.exchange}|${s.timeframe}|${s.marketType ?? "SPOT"}`;
}

/**
 * Group history rows into per-scope series, each sorted ascending by
 * createdAt (stable for ties). Input order is irrelevant; rows map 1:1 —
 * nothing is dropped or deduplicated.
 */
export function groupHistorySeries<T extends { createdAt: number }>(
  rows: readonly T[],
  keyOf: (row: T) => SignalScopeKey,
): Map<SignalScopeKey, T[]> {
  const groups = new Map<SignalScopeKey, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }
  return groups;
}

/** Score → text color class. Thresholds match the engine's ±25 verdict bands. */
export function scoreColorClass(score: number): string {
  if (score >= 25) return "text-gate-pass";
  if (score <= -25) return "text-gate-block";
  return "text-muted-foreground";
}

/** Probability → class: PASS ≥ 50, WARN 35–50, BLOCK < 35 (engine gate bands). */
export function probabilityColorClass(p: number): string {
  if (p >= 50) return "text-gate-pass";
  if (p >= 35) return "text-gate-warn";
  return "text-gate-block";
}

/**
 * Human-readable data-quality summary from the persisted JSON report.
 * Returns null when absent, malformed, or missing the expected shape —
 * a corrupted report must never crash the UI, and absence is stated as
 * absence (no fabricated "GOOD").
 */
export function dataQualitySummary(json: string | null | undefined): string | null {
  if (!json) return null;
  try {
    const r = JSON.parse(json) as {
      quality?: unknown;
      candleCount?: unknown;
      issues?: unknown;
      staleBars?: unknown;
      maxGap?: unknown;
    };
    if (!r || typeof r !== "object" || typeof r.quality !== "string") return null;
    const issues = Array.isArray(r.issues) ? r.issues.length : 0;
    const candles = typeof r.candleCount === "number" ? r.candleCount : "?";
    return `DQ ${r.quality} · ${candles} candles · ${issues} issue${issues === 1 ? "" : "s"} · stale ${r.staleBars ?? 0} bars · max gap ${r.maxGap ?? 0}`;
  } catch {
    return null;
  }
}

/** The explainability-relevant subset of a signal document (pure input). */
export interface SignalAuditInput {
  strategyVersion?: string | null;
  weightVersion?: string | null;
  featureVersion?: string | null;
  regime?: string | null;
  riskVerdict?: string | null;
  riskRejects?: readonly string[] | null;
  liquidationDistancePct?: number | null;
  unavailable?: readonly string[] | null;
  dataQuality?: string | null;
  mlModelVersion?: string | null;
  // Master Phase 13: risk-plan analytics (optional; legacy rows lack them).
  riskVersion?: string | null;
  riskScore?: number | null;
  riskBand?: string | null;
  riskRewardNet?: number | null;
  stopBasis?: string | null;
}

/**
 * Signal-detail audit lines: version chain, regime, risk verdict + reject
 * codes, liquidation distance, data-quality summary, excluded metrics, and
 * ML attribution. Legacy signals (pre-Phase-2..8 rows, no optional fields)
 * produce an empty list — absence is never dressed up.
 */
export function signalAuditLines(s: SignalAuditInput): string[] {
  const lines: string[] = [];
  const versions = [s.strategyVersion, s.weightVersion, s.featureVersion].filter(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  if (versions.length > 0) lines.push(`versions ${versions.join(" · ")}`);
  if (s.regime) lines.push(`regime ${s.regime.replace(/_/g, " ")}`);
  if (s.riskVerdict) {
    lines.push(
      s.riskRejects && s.riskRejects.length > 0
        ? `risk ${s.riskVerdict} — rejects: ${s.riskRejects.join(", ")}`
        : `risk ${s.riskVerdict}`,
    );
  }
  // Master Phase 13: plan analytics + explainable risk score.
  if (s.riskBand) {
    const scoreTxt = s.riskScore != null ? ` ${s.riskScore.toFixed(0)}/100` : "";
    lines.push(`risk quality ${s.riskBand}${scoreTxt}`);
  }
  if (s.riskRewardNet != null) {
    lines.push(`net R:R ${s.riskRewardNet.toFixed(2)} (after fees + slippage)`);
  }
  if (s.stopBasis) {
    lines.push(`stop anchored on ${s.stopBasis}`);
  }
  if (s.liquidationDistancePct != null) {
    // LIQUIDATION_ESTIMATE semantics (Pre-Phase-20 L): never bare fake precision.
    lines.push(`liquidation estimate ${s.liquidationDistancePct.toFixed(1)}% (~1/leverage, approximate — true venue distance is shorter)`);
  }
  const dq = dataQualitySummary(s.dataQuality);
  if (dq) lines.push(dq);
  if (s.unavailable && s.unavailable.length > 0) {
    lines.push(`data excluded: ${s.unavailable.join("; ")}`);
  }
  if (s.mlModelVersion) lines.push(`ML-gated by ${s.mlModelVersion}`);
  return lines;
}

// ---------------------------------------------------------------------------
// Master Phase 17 — signal WHY/WHY-NOT derivation, ranking, chart helpers
// ---------------------------------------------------------------------------

/** Category chip of a persisted signal (defensive shape for legacy rows). */
export interface SignalCategoryInput {
  category: string;
  score: number;
}

/** Pure input view of the fields the WHY derivation reads. */
export interface SignalWhyInput {
  side: "LONG" | "SHORT" | "NEUTRAL" | "HOLD" | "EXIT";
  gate: "PASS" | "WARN" | "BLOCK";
  score: number;
  probability: number;
  categoryScores?: readonly SignalCategoryInput[] | null;
  emaStack?: "BULL" | "BEAR" | "MIXED" | null;
  rsi?: number | null;
  atrPct?: number | null;
  regime?: string | null;
  dataQuality?: string | null;
  riskVerdict?: "APPROVED" | "REJECTED" | null;
  riskRejects?: readonly string[] | null;
  riskRewardNet?: number | null;
  riskBand?: string | null;
  mlModelVersion?: string | null;
}

export interface SignalWhy {
  /** Primary verdict in plain language. */
  headline: string;
  /** Evidence that SUPPORTS the engine's direction (LONG evidence on LONG, etc.). */
  supports: string[];
  /** Evidence that CONTRADICTS the engine's direction. */
  contradicts: string[];
  /** Why the gate passed/warned/blocked — the gate semantics, not a hidden number. */
  gateReason: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  TREND: "trend",
  MOMENTUM: "momentum",
  VOLATILITY: "volatility",
  VOLUME: "volume/flow",
  FUNDING: "funding",
  OPEN_INTEREST: "open interest",
  POSITIONING: "positioning",
};

function label(category: string): string {
  return CATEGORY_LABELS[category] ?? category.toLowerCase();
}

/** RSI interpretation string (shared by supports/contradicts). */
function rsiView(rsi: number): string {
  if (rsi >= 70) return `RSI ${rsi.toFixed(0)} — overbought`;
  if (rsi >= 55) return `RSI ${rsi.toFixed(0)} — bullish momentum`;
  if (rsi <= 30) return `RSI ${rsi.toFixed(0)} — oversold`;
  if (rsi <= 45) return `RSI ${rsi.toFixed(0)} — bearish momentum`;
  return `RSI ${rsi.toFixed(0)} — neutral`;
}

/**
 * Derive the WHY view of a signal: what supports the direction, what
 * contradicts it, and why the gate landed where it did. Deterministic and
 * honest — only persisted fields are read, and every statement is traceable
 * to one. A NEUTRAL/HOLD/EXIT side explains why NO trade is suggested.
 */
export function signalWhy(s: SignalWhyInput): SignalWhy {
  const cats = s.categoryScores ?? [];
  const bull = cats.filter((c) => c.score > 0).map((c) => ({ ...c, view: `+${c.score.toFixed(0)}` }));
  const bear = cats.filter((c) => c.score < 0).map((c) => ({ ...c, view: c.score.toFixed(0) }));
  const fmt = (list: typeof bull) => list.map((c) => `${label(c.category)} ${c.view}`).join(", ");

  const bullTxt = bull.length ? fmt(bull) : null;
  const bearTxt = bear.length ? fmt(bear) : null;

  const supports: string[] = [];
  const contradicts: string[] = [];

  if (s.side === "LONG" || s.side === "SHORT") {
    const dirWord = s.side === "LONG" ? "Bullish" : "Bearish";
    if (bullTxt && s.side === "LONG") supports.push(`${dirWord} categories: ${bullTxt}`);
    if (bearTxt && s.side === "SHORT") supports.push(`${dirWord} categories: ${bearTxt}`);
    if (bullTxt && s.side === "SHORT") contradicts.push(`Bullish categories still positive: ${bullTxt}`);
    if (bearTxt && s.side === "LONG") contradicts.push(`Bearish categories still negative: ${bearTxt}`);
    if (s.emaStack === "BULL") {
      (s.side === "LONG" ? supports : contradicts).push("EMA stack bullish (9>21>50)");
    } else if (s.emaStack === "BEAR") {
      (s.side === "SHORT" ? supports : contradicts).push("EMA stack bearish (9<21<50)");
    } else if (s.emaStack === "MIXED") {
      contradicts.push("EMA stack mixed — trend confirmation incomplete");
    }
    if (s.rsi != null) {
      const view = rsiView(s.rsi);
      const rsiBull = s.rsi >= 55 && s.rsi < 70;
      const rsiBear = s.rsi <= 45 && s.rsi > 30;
      if (s.side === "LONG" && (rsiBull || s.rsi <= 30)) supports.push(view);
      else if (s.side === "SHORT" && (rsiBear || s.rsi >= 70)) supports.push(view);
      else if ((s.side === "LONG" && s.rsi >= 70) || (s.side === "SHORT" && s.rsi <= 30)) {
        contradicts.push(`${view} — entry into an extended move`);
      } else contradicts.push(view);
    }
  } else {
    if (bullTxt) contradicts.push(`Bullish pressure present: ${bullTxt}`);
    if (bearTxt) contradicts.push(`Bearish pressure present: ${bearTxt}`);
    supports.push("No directional consensus — the engine deliberately suggests NO trade");
  }

  const directional = s.side === "LONG" || s.side === "SHORT";
  if (s.regime) {
    const regimeWord = s.regime.replace(/_/g, " ").toLowerCase();
    if (directional) {
      const regimeAgrees =
        s.side === "SHORT"
          ? regimeWord.includes("bear") || regimeWord.includes("down")
          : regimeWord.includes("bull") || regimeWord.includes("up");
      if (regimeAgrees) supports.push(`Regime agrees: ${regimeWord}`);
      else contradicts.push(`Regime disagrees: ${regimeWord}`);
    } else {
      contradicts.push(`Regime ${regimeWord} — directional regime, but no consensus to trade`);
    }
  }
  if (s.rsi != null && !directional) {
    contradicts.push(rsiView(s.rsi));
  }
  if (s.atrPct != null) {
    if (s.atrPct > 6) {
      contradicts.push(`ATR ${s.atrPct.toFixed(2)}% — abnormal volatility`);
    } else if (directional) {
      supports.push(`ATR ${s.atrPct.toFixed(2)}% — volatility within normal bounds`);
    }
  }
  if (directional && s.riskVerdict === "REJECTED") {
    contradicts.push(
      `Risk engine REJECTED the plan${s.riskRejects?.length ? ` (${s.riskRejects.join(", ")})` : ""}`,
    );
  }
  if (directional && s.riskRewardNet != null) {
    (s.riskRewardNet >= 1.2 ? supports : contradicts).push(
      `Net R:R ${s.riskRewardNet.toFixed(2)} after costs ${s.riskRewardNet >= 1.2 ? "clears the 1.2 floor" : "is below the 1.2 floor"}`,
    );
  }

  const attribution = s.mlModelVersion
    ? `ML-gated by ${s.mlModelVersion}`
    : "no validated model for this scope — the heuristic stands";
  let gateReason: string;
  if (s.gate === "BLOCK") {
    gateReason =
      !directional
        ? `Blocked: no directional consensus to trade (${attribution})`
        : `Blocked: win probability ${s.probability.toFixed(0)}% is below the 35% hard floor — heuristic gate, not an ML probability (${attribution})`;
  } else if (s.gate === "WARN") {
    gateReason = `Warned: win probability ${s.probability.toFixed(0)}% sits in the 35–50% band — tradeable but low conviction (${attribution})`;
  } else {
    gateReason = `Passed: win probability ${s.probability.toFixed(0)}% clears the 50% conviction bar (${attribution})`;
  }

  const headline =
    s.side === "LONG"
      ? "LONG — bullish consensus across scored categories"
      : s.side === "SHORT"
        ? "SHORT — bearish consensus across scored categories"
        : "NO TRADE — the engine found no directional consensus";

  return { headline, supports, contradicts, gateReason };
}

// --------------------------- Signal ranking ---------------------------

export type SignalSortKey = "NEWEST" | "SCORE" | "RQS" | "RR";

export const SIGNAL_SORT_OPTIONS: readonly { key: SignalSortKey; label: string }[] = [
  { key: "NEWEST", label: "Newest scan" },
  { key: "SCORE", label: "Score magnitude" },
  { key: "RQS", label: "Risk quality (RQS)" },
  { key: "RR", label: "Net R:R" },
];

/**
 * Sort watchlist rows by their latest signal. Non-directional or missing
 * signals sort by their natural fallback so nothing is ever dropped.
 * Deterministic: ties fall back to the item's position in the input.
 */
export function sortWatchlistBySignals<T, S extends { score: number; riskScore?: number | null; riskRewardNet?: number | null }>(
  items: readonly T[],
  signalOf: (item: T) => S | undefined,
  key: SignalSortKey,
): T[] {
  const metric = (item: T): number => {
    const s = signalOf(item);
    if (!s) return -Infinity;
    switch (key) {
      case "SCORE":
        return Math.abs(s.score);
      case "RQS":
        return s.riskScore ?? -1;
      case "RR":
        return s.riskRewardNet ?? -1;
      default:
        return 0; // NEWEST keeps input order (watchlist insertion order)
    }
  };
  return items
    .map((item, i) => ({ item, i, m: metric(item) }))
    .sort((a, b) => (b.m - a.m) || a.i - b.i)
    .map((x) => x.item);
}

// --------------------------- Chart scaling ---------------------------

/** Candle view for the terminal chart (pure input). */
export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ChartScale {
  min: number;
  max: number;
  /** y(price) for the plot area height `h` (top = max). */
  y: (price: number) => number;
  /** x(barIndex) across `w`. */
  x: (index: number) => number;
  /** Bandwidth per bar (for candle body widths). */
  band: number;
}

/**
 * Linear price scale covering the candle range, the EMA/VWAP overlays, and
 * any marked levels (SL/TP) within a small padding. Invalid/absent inputs
 * degrade to the candle range alone — never NaN.
 */
export function chartScale(
  candles: readonly ChartCandle[],
  overlays: readonly (number | null)[],
  levels: readonly number[],
  w: number,
  h: number,
): ChartScale | null {
  if (candles.length === 0 || !(w > 0) || !(h > 0)) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const c of candles) {
    if (Number.isFinite(c.low) && c.low < min) min = c.low;
    if (Number.isFinite(c.high) && c.high > max) max = c.high;
  }
  for (const o of overlays) {
    if (o != null && Number.isFinite(o)) {
      if (o < min) min = o;
      if (o > max) max = o;
    }
  }
  // Levels only widen the range when they sit near the action (≤ 15% away);
  // a distant TP must not squash the candles into noise.
  const mid = (min + max) / 2;
  const span0 = Math.max(max - min, 1e-9);
  for (const l of levels) {
    if (Number.isFinite(l) && Math.abs(l - mid) <= span0 * 0.75) {
      if (l < min) min = l;
      if (l > max) max = l;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (max - min < 1e-9) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.05;
  min -= pad;
  max += pad;
  const band = w / candles.length;
  return {
    min,
    max,
    y: (price) => h - ((price - min) / (max - min)) * h,
    x: (index) => index * band + band / 2,
    band,
  };
}
