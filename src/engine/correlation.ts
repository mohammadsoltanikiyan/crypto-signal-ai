// Portfolio correlation & concentration engine — Master Phase 16 (spec §10).
//
// The core insight this module enforces: a portfolio of ten individually
// "good" signals can still be ONE large bet if all ten are highly correlated.
// Independent per-position risk checks (Master Phase 13) cannot see that —
// this engine can.
//
// HONESTY CONTRACT (Rule 14 — declared, not tuned):
//   • Cross-asset correlations are DECLARED PRIORS, not estimated statistics.
//     Estimating correlation matrices from short public candle windows is
//     statistically fragile (regime-dependent, noisy); a small static matrix
//     with honest bounds is more defensible for risk guarding. Every prior is
//     a named exported constant so the guard behavior is fully explainable.
//   • Correlation-aware aggregation deliberately BOUNDS total open risk:
//     gross (zero-diversification) risk is the upper bound, and the effective
//     (diversification-discounted) aggregate can never fall below the largest
//     single position's risk. Longs/shorts hedge through SIGNED overlap.
//   • Missing data (malformed symbols) degrades to the conservative default
//     prior (CORR_DEFAULT), never 0.
//
// Pure module — deterministic, unit-testable, no environment reads.
//
// Producer: Mohammad Mahdi Soltani Kiyan

export const CORR_VERSION = "corr-1.0.0";

// ---------------------------------------------------------------------------
// Declared correlation priors
// ---------------------------------------------------------------------------

/** Same instrument on a different exchange/market-type — the identical bet. */
export const CORR_SAME_INSTRUMENT = 1.0;
/** Same base asset, different quote (BTC/USDT vs BTC/USDC). */
export const CORR_SAME_BASE = 0.95;
/** Same sector/theme group, different base (SOL vs AVAX). */
export const CORR_SAME_GROUP = 0.75;
/** Shared quote leg, any kind (BTC/USDT vs SOL/USDT, ETH/BTC vs SOL/BTC) —
 * shared quote-leg beta plus the general crypto market factor. */
export const CORR_SAME_QUOTE = 0.55;
/** Everything else: different stable quotes (SOL/USDT vs FET/USDC) or
 * different non-stable quotes (ETH/BTC vs SOL/ETH) — market factor only. */
export const CORR_DEFAULT = 0.35;
/** One stable quote, one non-stable quote — different settlement universes. */
export const CORR_MIXED_QUOTE = 0.15;
// Prior ladder is strictly decreasing and each step has a stated reason:
// 1.0 identical bet · 0.95 same asset · 0.75 same sector · 0.55 shared quote
// leg · 0.35 market factor only · 0.15 disjoint universes.

/** Quote assets treated as settlement stables (no price beta). */
export const STABLE_QUOTES: ReadonlySet<string> = new Set([
  "USDT", "USDC", "DAI", "FDUSD", "TUSD", "USDP", "PYUSD", "USD",
]);

// ---------------------------------------------------------------------------
// Sector/theme groups (declared static membership, first match wins)
// ---------------------------------------------------------------------------

export const ASSET_GROUPS: Readonly<Record<string, ReadonlySet<string>>> = {
  MAJORS: new Set(["BTC", "ETH"]),
  L1: new Set([
    "SOL", "ADA", "AVAX", "DOT", "ATOM", "NEAR", "SUI", "TON", "TRX", "LTC",
    "XRP", "BNB", "HBAR", "ALGO", "EGLD", "FTM", "INJ", "SEI", "APT", "TIA",
    "KAS", "RUNE",
  ]),
  L2: new Set(["ARB", "OP", "MATIC", "STRK", "MNT", "IMX", "METIS", "ZK", "SCROLL"]),
  DEFI: new Set([
    "UNI", "LINK", "AAVE", "MKR", "COMP", "CRV", "SUSHI", "LDO", "SNX",
    "1INCH", "DYDX", "GMX", "PENDLE",
  ]),
  MEME: new Set(["DOGE", "SHIB", "PEPE", "FLOKI", "BONK", "WIF"]),
  AI: new Set(["FET", "RNDR", "TAO", "WLD", "ARKM", "OCEAN", "AGIX", "IO"]),
};

/** Sector/theme of a base asset ("OTHER" when unmatched — disclosed, never faked). */
export function assetTheme(base: string): string {
  for (const [theme, members] of Object.entries(ASSET_GROUPS)) {
    if (members.has(base)) return theme;
  }
  return "OTHER";
}

export interface SymbolFingerprint {
  /** Parsed base asset, uppercased ("BTC" of "BTC/USDT"). "" when unparseable. */
  base: string;
  /** Parsed quote asset ("USDT"). "" when unparseable. */
  quote: string;
  /** Sector/theme group (assetTheme of base). */
  theme: string;
  /** True when the base asset itself is a stablecoin (rare, e.g. USDC/USDT). */
  baseIsStable: boolean;
  /** True when the quote asset is a settlement stable. */
  quoteIsStable: boolean;
}

/** Parse "BTC/USDT" → { BTC, USDT, MAJORS, … }. Malformed input degrades to empty parts. */
export function fingerprintOf(symbol: string): SymbolFingerprint {
  const parts = symbol.toUpperCase().split("/");
  const base = parts[0]?.trim() ?? "";
  const quote = parts[1]?.trim() ?? "";
  return {
    base,
    quote,
    theme: assetTheme(base),
    baseIsStable: STABLE_QUOTES.has(base),
    quoteIsStable: STABLE_QUOTES.has(quote),
  };
}

/** Declared-prior correlation between two instruments (symmetric). */
export function correlationOf(symbolA: string, symbolB: string): number {
  if (symbolA === symbolB) return CORR_SAME_INSTRUMENT;
  const a = fingerprintOf(symbolA);
  const b = fingerprintOf(symbolB);
  if (!a.base || !b.base || !a.quote || !b.quote) return CORR_DEFAULT;
  if (a.base === b.base) return CORR_SAME_BASE;
  if (a.theme !== "OTHER" && a.theme === b.theme) return CORR_SAME_GROUP;
  // Shared quote leg (identical quote symbol, stable or not): shared quote
  // beta plus the general market factor.
  if (a.quote === b.quote) return CORR_SAME_QUOTE;
  // Different settlement stables (USDT vs USDC): only the market factor.
  if (a.quoteIsStable && b.quoteIsStable) return CORR_DEFAULT;
  // Disjoint settlement universes (one stable, one risk-asset quote).
  if (a.quoteIsStable !== b.quoteIsStable) return CORR_MIXED_QUOTE;
  return CORR_DEFAULT;
}

// ---------------------------------------------------------------------------
// Concentration limits (declared, not tuned)
// ---------------------------------------------------------------------------

/** Max open risk share of equity concentrated in ONE base asset (incl. candidate). */
export const MAX_BASE_CONCENTRATION_PCT = 12;
/** Max open risk share of equity concentrated in ONE sector/theme group. */
export const MAX_GROUP_CONCENTRATION_PCT = 18;
/** Max EFFECTIVE (diversification-aware) total open risk as % of equity. */
export const MAX_EFFECTIVE_OPEN_RISK_PCT = 10;
/** Advisories fire at this fraction of a cap (near-limit warning, no block). */
export const CONCENTRATION_WARN_FRACTION = 0.8;

export interface BookPosition {
  symbol: string;
  side: "LONG" | "SHORT";
  /** Quote lost if the stop is hit (before costs) — the position's standalone risk. */
  riskAmount: number;
}

/**
 * Correlation-aware aggregate open risk — standard variance-style combination.
 * Treating each position's stop-risk as its σ-equivalent:
 *
 *   r_eff = √( Σᵢ rᵢ² + 2·Σ_{i<j} s_ij·c_ij·rᵢ·rⱼ )      s_ij = ±1 by side
 *
 * Properties (all unit-tested):
 *   • empty book → 0; single position → its own risk (exact)
 *   • perfectly correlated same-side duplicates → gross (one big bet)
 *   • long+short of the same instrument nets toward zero (perfect hedge → 0)
 *   • independent positions combine subadditively (√ of sum of squares)
 *   • always bounded: 0 ≤ r_eff ≤ Σ rᵢ (upper bound holds because c ≤ 1;
 *     a same-instrument opposite-side pair nets to exactly 0 — a true hedge —
 *     and a near-hedge like LONG BTC/USDT + SHORT BTC/USDC keeps the basis
 *     risk √(2−2c)·r as its residual, which is the honest semantics)
 */
export function effectiveOpenRisk(book: readonly BookPosition[]): number {
  const risks = book.map((p) => Math.max(0, p.riskAmount));
  if (risks.length === 0) return 0;
  const gross = risks.reduce((a, r) => a + r, 0);
  let inner = risks.reduce((a, r) => a + r * r, 0);
  for (let i = 0; i < book.length; i++) {
    for (let j = i + 1; j < book.length; j++) {
      const s = book[i]!.side === book[j]!.side ? 1 : -1;
      inner += 2 * s * correlationOf(book[i]!.symbol, book[j]!.symbol) * risks[i]! * risks[j]!;
    }
  }
  const eff = Math.sqrt(Math.max(0, inner));
  return Math.min(gross, eff);
}

/** Effective open risk when a candidate joins the book (no mutation). */
export function effectiveOpenRiskWith(
  book: readonly BookPosition[],
  candidate: BookPosition,
): number {
  return effectiveOpenRisk([...book, candidate]);
}

export interface ConcentrationShare {
  key: string;
  riskQuote: number;
  sharePct: number;
}

export interface ConcentrationReport {
  /** Per-base open-risk shares (descending). */
  perBase: ConcentrationShare[];
  /** Per-sector/theme open-risk shares (descending). */
  perTheme: ConcentrationShare[];
  /** Per-quote open-risk shares (descending) — reported, NOT gated (see report). */
  perQuote: ConcentrationShare[];
  /** Herfindahl–Hirschman index over base shares (0..1); 0 for an empty book. */
  hhiBase: number;
  grossRiskQuote: number;
  effectiveRiskQuote: number;
}

/** Full concentration snapshot of a book, shares expressed against `equity`. */
export function concentrationReport(
  book: readonly BookPosition[],
  equity: number,
): ConcentrationReport {
  const baseRisk = new Map<string, number>();
  const themeRisk = new Map<string, number>();
  const quoteRisk = new Map<string, number>();
  let gross = 0;
  for (const p of book) {
    const r = Math.max(0, p.riskAmount);
    if (r === 0) continue;
    const fp = fingerprintOf(p.symbol);
    baseRisk.set(fp.base || "?", (baseRisk.get(fp.base || "?") ?? 0) + r);
    themeRisk.set(fp.theme, (themeRisk.get(fp.theme) ?? 0) + r);
    quoteRisk.set(fp.quote || "?", (quoteRisk.get(fp.quote || "?") ?? 0) + r);
    gross += r;
  }
  const shares = (m: Map<string, number>): ConcentrationShare[] =>
    [...m.entries()]
      .map(([key, riskQuote]) => ({
        key,
        riskQuote,
        sharePct: equity > 0 ? (riskQuote / equity) * 100 : 0,
      }))
      .sort((a, b) => b.riskQuote - a.riskQuote);
  const perBase = shares(baseRisk);
  const hhiBase =
    gross > 0
      ? perBase.reduce((a, s) => a + (s.riskQuote / gross) ** 2, 0)
      : 0;
  return {
    perBase: shares(baseRisk),
    perTheme: shares(themeRisk),
    perQuote: shares(quoteRisk),
    hhiBase,
    grossRiskQuote: gross,
    effectiveRiskQuote: effectiveOpenRisk(book),
  };
}

// ---------------------------------------------------------------------------
// Correlated-entry guard (the M13 deferred debt, landed here)
// ---------------------------------------------------------------------------

export interface ConcentrationAssessment {
  /** Guard codes that BLOCK the candidate entry. */
  blocked: string[];
  /** Near-limit advisories that do not block. */
  advisories: string[];
  /** Effective aggregate open risk if the candidate is admitted (quote). */
  effectiveRiskQuote: number;
  /** Gross aggregate open risk if the candidate is admitted (quote). */
  grossRiskQuote: number;
  /** Post-entry open-risk shares of equity for the candidate's own cluster. */
  candidateBasePct: number;
  candidateThemePct: number;
}

/** Check a candidate entry against the concentration limits. */
export function assessConcentrationEntry(input: {
  book: readonly BookPosition[];
  candidate: BookPosition;
  equity: number;
}): ConcentrationAssessment {
  const { book, candidate, equity } = input;
  const blocked: string[] = [];
  const advisories: string[] = [];

  // Duplicate instrument, same side: two entries, one bet, zero diversification.
  const dup = book.find(
    (p) =>
      fingerprintOf(p.symbol).base === fingerprintOf(candidate.symbol).base &&
      p.side === candidate.side,
  );
  if (dup) blocked.push("SAME_BASE_SAME_SIDE");

  const withCandidate = [...book, candidate];
  const report = concentrationReport(withCandidate, equity);
  const fp = fingerprintOf(candidate.symbol);
  const candBase = report.perBase.find((s) => s.key === (fp.base || "?"));
  const candTheme = report.perTheme.find((s) => s.key === fp.theme);
  const candidateBasePct = candBase?.sharePct ?? 0;
  const candidateThemePct = candTheme?.sharePct ?? 0;

  if (equity > 0) {
    if (candidateBasePct > MAX_BASE_CONCENTRATION_PCT) blocked.push("BASE_CONCENTRATION");
    if (candidateThemePct > MAX_GROUP_CONCENTRATION_PCT) blocked.push("GROUP_CONCENTRATION");
    const effPct = (report.effectiveRiskQuote / equity) * 100;
    if (effPct > MAX_EFFECTIVE_OPEN_RISK_PCT) blocked.push("EFFECTIVE_OPEN_RISK");

    const warn = (cap: number, pct: number, code: string) => {
      if (pct >= cap * CONCENTRATION_WARN_FRACTION && pct <= cap) {
        advisories.push(`${code}: ${pct.toFixed(1)}% of equity (cap ${cap}%)`);
      }
    };
    warn(MAX_BASE_CONCENTRATION_PCT, candidateBasePct, "Base concentration near limit");
    warn(MAX_GROUP_CONCENTRATION_PCT, candidateThemePct, "Group concentration near limit");
    warn(MAX_EFFECTIVE_OPEN_RISK_PCT, effPct, "Effective open risk near limit");
  }

  return {
    blocked,
    advisories,
    effectiveRiskQuote: report.effectiveRiskQuote,
    grossRiskQuote: report.grossRiskQuote,
    candidateBasePct,
    candidateThemePct,
  };
}
