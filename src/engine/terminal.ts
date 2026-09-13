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
    lines.push(`liquidation distance ${s.liquidationDistancePct.toFixed(1)}%`);
  }
  const dq = dataQualitySummary(s.dataQuality);
  if (dq) lines.push(dq);
  if (s.unavailable && s.unavailable.length > 0) {
    lines.push(`data excluded: ${s.unavailable.join("; ")}`);
  }
  if (s.mlModelVersion) lines.push(`ML-gated by ${s.mlModelVersion}`);
  return lines;
}
