import type { GroundedAiAnalysis, GroundedSignalContext } from "./ai-analysis";

export interface AiQualityAudit {
  evidenceCount: number;
  invalidReferences: number;
  numericClaims: number;
  unsupportedNumericClaims: number;
  unsupportedClaimRate: number;
  latencyMs: number;
  estimatedCostUsd: number | null;
  stabilityVsPrevious: number | null;
}

function facts(context: GroundedSignalContext): Record<string, unknown> {
  return {
    side: context.side, score: context.score, probability: context.probability,
    observedAt: context.observedAt, price: context.price,
    priceChangePct24h: context.priceChangePct24h, rsi: context.indicators.rsi,
    macdHistogram: context.indicators.macdHistogram, atrPct: context.indicators.atrPct,
    emaStack: context.indicators.emaStack, regime: context.regime,
    "risk.verdict": context.risk.verdict, "risk.stopLoss": context.risk.stopLoss,
    "risk.takeProfit": context.risk.takeProfit, "risk.riskRewardNet": context.risk.riskRewardNet,
    reasons: context.reasons, categoryScores: context.categoryScores,
    "dataQuality.ok": context.dataQuality.ok, "dataQuality.issues": context.dataQuality.issues,
    sourceExchange: context.sourceExchange, preferredExchange: context.preferredExchange,
    timeframe: context.timeframe, marketType: context.marketType,
  };
}

function numericFacts(value: unknown): number[] {
  if (typeof value === "number") return Number.isFinite(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(numericFacts);
  if (value && typeof value === "object") return Object.values(value).flatMap(numericFacts);
  return [];
}

function normalizedTokens(value: string): Set<string> {
  return new Set(value.toLowerCase().match(/[a-z0-9.%-]+/g) ?? []);
}

function similarity(a: GroundedAiAnalysis, b: GroundedAiAnalysis): number {
  const left = normalizedTokens([a.summary, a.uncertainty, ...a.supportingEvidence.map(x => x.field)].join(" "));
  const right = normalizedTokens([b.summary, b.uncertainty, ...b.supportingEvidence.map(x => x.field)].join(" "));
  const union = new Set([...left, ...right]);
  if (!union.size) return 1;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection++;
  return intersection / union.size;
}

/** Deterministic structural/factual audit. It flags unsupported numeric claims; semantic truth still needs human review. */
export function auditGroundedAiOutput(args: {
  context: GroundedSignalContext;
  analysis: GroundedAiAnalysis;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  inputUsdPerMillionTokens?: number;
  outputUsdPerMillionTokens?: number;
  previous?: GroundedAiAnalysis;
}): AiQualityAudit {
  if (!Number.isFinite(args.latencyMs) || args.latencyMs < 0) throw new Error("INVALID_AI_AUDIT_LATENCY");
  const source = facts(args.context);
  const evidence = [...args.analysis.supportingEvidence, ...args.analysis.counterEvidence, ...args.analysis.risks];
  const invalidReferences = evidence.filter(item => !(item.field in source)).length;
  const knownNumbers = numericFacts(source);
  const prose = [
    args.analysis.summary, args.analysis.uncertainty,
    ...evidence.map(item => item.interpretation),
    ...args.analysis.dataQualityCaveats, ...args.analysis.invalidationConditions,
  ].join(" ");
  const claims = prose.match(/(?<![A-Za-z])[-+]?\d+(?:\.\d+)?%?/g) ?? [];
  const numericClaims = claims.length;
  const unsupportedNumericClaims = claims.filter(claim => {
    const n = Number(claim.replace("%", ""));
    return !knownNumbers.some(value => Math.abs(value - n) <= Math.max(1e-8, Math.abs(value) * 1e-6));
  }).length;
  const inputTokens = args.inputTokens;
  const outputTokens = args.outputTokens;
  const ratesProvided = Number.isFinite(args.inputUsdPerMillionTokens) &&
    Number.isFinite(args.outputUsdPerMillionTokens);
  const estimatedCostUsd = Number.isInteger(inputTokens) && Number.isInteger(outputTokens) &&
    inputTokens! >= 0 && outputTokens! >= 0 && ratesProvided
    ? (inputTokens! * args.inputUsdPerMillionTokens! + outputTokens! * args.outputUsdPerMillionTokens!) / 1_000_000
    : null;
  return {
    evidenceCount: evidence.length,
    invalidReferences,
    numericClaims,
    unsupportedNumericClaims,
    unsupportedClaimRate: numericClaims ? unsupportedNumericClaims / numericClaims : 0,
    latencyMs: args.latencyMs,
    estimatedCostUsd,
    stabilityVsPrevious: args.previous ? similarity(args.analysis, args.previous) : null,
  };
}
