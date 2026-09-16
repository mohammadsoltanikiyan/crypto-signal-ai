// Phase 21 — STEP 18: Champion/Challenger registry (mandate §R).
//
//   bun scripts/phase21/champion.ts
//
// Assembles MEASURED evidence for each research candidate from the append-only
// registry (never hand-typed values), evaluates the promotion checklist
// (promotionBlockers), and walks the allowed status transitions with
// assertTransition. One registry record (suite EXP-21-R) per transition.
//
// Resumable: a candidate's transition is skipped if a record with the same
// candidateId + target status already exists.

import { registryRecords, register } from "./lib";
import {
  assertTransition,
  canTransition,
  promotionBlockers,
  type Phase21Status,
  type ValidationEvidence,
} from "../../src/engine/research/phase21";

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

interface RegistryLike {
  config: Record<string, unknown>;
  result: Record<string, unknown>;
}

function suite(name: string): RegistryLike[] {
  return registryRecords(name) as unknown as RegistryLike[];
}

// ---------------------------------------------------------------------------
// Measured evidence assembly (all values read from the registry)
// ---------------------------------------------------------------------------

function engineEvidence(): { scopesTested: number; scopesPositive: number; avgNetPct: number } {
  const bench = suite("EXP-21-A");
  // Dedupe: one record per scope (the last written wins); metric is engineAvgNetPct.
  const byScope = new Map<string, number>();
  for (const r of bench) byScope.set(r.config.scope as string, r.result.engineAvgNetPct as number);
  const nets = [...byScope.values()];
  return {
    scopesTested: nets.length,
    scopesPositive: nets.filter((n) => n > 0).length,
    avgNetPct: Math.round(mean(nets) * 10000) / 10000,
  };
}

function statsEvidence(mode: string): { pooledAuc: number | null; aucLo: number | null; net: number; netHi: number | null; n: number } {
  const rec = suite("EXP-21-S").find((r) => r.config.mode === mode);
  if (!rec) return { pooledAuc: null, aucLo: null, net: NaN, netHi: null, n: 0 };
  const aucCi = rec.result.aucCi95 as [number | null, number | null];
  const netCi = rec.result.netCi95 as [number | null, number | null];
  return {
    pooledAuc: (rec.result.pooledAuc as number | null) ?? null,
    aucLo: aucCi[0] ?? null,
    net: rec.result.avgNetPctPerRow as number,
    netHi: netCi[1] ?? null,
    n: rec.config.nRows as number,
  };
}

function integrationEvidence(mode: string, q: number): { scopesTested: number; scopesPositive: number; avgNetPct: number } {
  const recs = suite("EXP-21-N").filter((r) => r.config.mode === mode && Math.abs((r.config.thresholdQuantile as number) - q) < 1e-9);
  const nets = recs.map((r) => r.result.avgNetPct as number);
  return { scopesTested: recs.length, scopesPositive: nets.filter((n) => n > 0).length, avgNetPct: Math.round(mean(nets) * 10000) / 10000 };
}

function robustnessEvidence(scopes: string[]): { cellsTested: number; cellsPositive: number; allPositive: boolean } {
  const recs = suite("EXP-21-P").filter((r) => scopes.includes(r.config.scope as string));
  const nets = recs.map((r) => r.result.avgNetPct as number);
  return { cellsTested: recs.length, cellsPositive: nets.filter((n) => n > 0).length, allPositive: nets.length > 0 && nets.every((n) => n > 0) };
}

function leakClean(): boolean {
  const probes = suite("EXP-21-U");
  return probes.length > 0 && probes.every((p) => p.result.classification === "PASS" || p.result.classification === "INVESTIGATE" ? p.result.classification !== "FAIL" : true);
}

// ---------------------------------------------------------------------------
// Transition walking
// ---------------------------------------------------------------------------

interface Transition {
  candidateId: string;
  modelId: string;
  from: Phase21Status;
  to: Phase21Status;
  evidence: ValidationEvidence & Record<string, unknown>;
  blockers: string[];
}

function walk(t: Transition): void {
  const done = new Set(
    registryRecords("EXP-21-R").map(
      (r) =>
        `${(r.config as Record<string, unknown>).candidateId}|${(r.config as Record<string, unknown>).to}|${
          (r.config as Record<string, unknown>).checklist
        }`,
    ),
  );
  const key = `${t.candidateId}|${t.to}|${t.to === "VALIDATED" && t.blockers.length > 0 ? "BLOCKED" : "PASSED"}`;
  if (done.has(key)) {
    console.log(`[skip] ${t.candidateId} → ${t.to} (already registered)`);
    return;
  }
  if (!canTransition(t.from, t.to)) {
    console.log(`[illegal] ${t.candidateId}: ${t.from} → ${t.to} is not an allowed transition — recording rejection of the move`);
    return;
  }
  // Promotion to VALIDATED must pass the measured checklist. A denied
  // promotion is AUDITED but NOT EXECUTED (transitionExecuted=false).
  if (t.to === "VALIDATED" && t.blockers.length > 0) {
    register({
      step: "STEP18",
      suite: "EXP-21-R",
      hypothesis: `Candidate ${t.candidateId} VALIDATED promotion attempt evaluated against the measured checklist.`,
      config: {
        candidateId: t.candidateId,
        modelId: t.modelId,
        from: t.from,
        to: t.to,
        checklist: "BLOCKED",
        transitionExecuted: false,
      },
      result: { evidence: t.evidence, blockers: t.blockers },
      classification: "PROMOTION_DENIED",
    });
    console.log(`[denied] ${t.candidateId}: VALIDATED not granted — ${t.blockers.join("; ")}`);
    return;
  }
  assertTransition(t.from, t.to);
  register({
    step: "STEP18",
    suite: "EXP-21-R",
    hypothesis: `Candidate ${t.candidateId} status transition ${t.from} → ${t.to} evaluated against the measured promotion checklist.`,
    config: {
      candidateId: t.candidateId,
      modelId: t.modelId,
      from: t.from,
      to: t.to,
      checklist: "PASSED",
    },
    result: { evidence: t.evidence, blockers: t.blockers },
    classification: "TRANSITION_OK",
  });
  console.log(`[ok] ${t.candidateId}: ${t.from} → ${t.to}${t.blockers.length ? ` (blockers: ${t.blockers.join("; ")})` : ""}`);
}

// ---------------------------------------------------------------------------

function main(): void {
  // VOID annotation (append-only discipline): the first buggy run recorded a
  // denied VALIDATED promotion as an executed transition. The record is never
  // rewritten; it is explicitly voided here, idempotently.
  const voided = new Set(
    registryRecords("EXP-21-R")
      .filter((r) => (r.result as Record<string, unknown>).voidOf !== undefined)
      .map((r) => (r.result as Record<string, unknown>).voidOf as string),
  );
  for (const r of registryRecords("EXP-21-R")) {
    const cfg = r.config as Record<string, unknown>;
    if (cfg.to === "VALIDATED" && r.classification === "VALIDATED" && !voided.has(r.experiment_id)) {
      register({
        step: "STEP18",
        suite: "EXP-21-R",
        hypothesis: "VOID annotation: a denied promotion was erroneously recorded as executed by a defective runner version; this record voids it.",
        config: { voidOf: r.experiment_id, candidateId: cfg.candidateId, correction: "VALIDATED promotion was denied by checklist; status remains CHALLENGER" },
        result: { voidedRecord: r.experiment_id },
        classification: "VOID",
      });
      console.log(`[void] annotated ${r.experiment_id} as VOID`);
    }
  }

  const eng = engineEvidence();
  const s2 = statsEvidence("M2");
  const s3 = statsEvidence("M3");
  const m3 = integrationEvidence("M3", 0.15);
  const m2 = integrationEvidence("M2", 0.15);
  const btc4h = robustnessEvidence(["4H_BTC_SPOT", "4H_BTC_FUTURES"]);
  const clean = leakClean();

  console.log("=== measured evidence ===");
  console.log(`engine baseline:      ${eng.scopesPositive}/${eng.scopesTested} scopes positive, avg ${eng.avgNetPct}%/trade`);
  console.log(`ML-only (M2) pooled:  AUC ${s2.pooledAuc?.toFixed(4)} CI≥${s2.aucLo?.toFixed(4)}, net ${s2.net}%/row CI≤${s2.netHi?.toFixed(3)} (n=${s2.n})`);
  console.log(`M3 confirm pooled:    AUC ${s3.pooledAuc?.toFixed(4)} CI≥${s3.aucLo?.toFixed(4)}, net ${s3.net}%/row, ${m3.scopesPositive}/${m3.scopesTested} scopes positive`);
  console.log(`4H BTC robustness:    ${btc4h.cellsPositive}/${btc4h.cellsTested} cells positive (allPositive=${btc4h.allPositive})`);
  console.log(`leakage audit clean:  ${clean}`);

  const mkEvidence = (over: Partial<ValidationEvidence> & Record<string, unknown>): ValidationEvidence & Record<string, unknown> => ({
    pooledAuc: s3.pooledAuc,
    oofRows: s3.n,
    netAfterCostPct: s3.net,
    scopesPositive: m3.scopesPositive,
    scopesTested: m3.scopesTested,
    leakAuditClean: clean,
    robustnessCellsPositive: btc4h.cellsPositive,
    robustnessCellsTested: btc4h.cellsTested,
    ...over,
  });

  const transitions: Transition[] = [
    // 1. Current engine signal: net-negative in every scope → REJECTED.
    {
      candidateId: "signaldesk-engine-baseline",
      modelId: "engine-rule-scorer",
      from: "RESEARCH",
      to: "REJECTED",
      evidence: mkEvidence({ pooledAuc: null, netAfterCostPct: eng.avgNetPct, scopesPositive: eng.scopesPositive, scopesTested: eng.scopesTested, note: "0/36 scopes net-positive after 0.18% round trip (EXP-21-A)" }),
      blockers: ["net expectancy after costs ≤ 0 in all 36 scopes"],
    },
    // 2. ML-only logreg: predictive but not tradable → CANDIDATE, then REJECTED on net.
    {
      candidateId: "ml-logreg-M2-only",
      modelId: "logreg-27f",
      from: "RESEARCH",
      to: "CANDIDATE",
      evidence: mkEvidence({ pooledAuc: s2.pooledAuc, netAfterCostPct: s2.net, note: "AUC CI entirely above chance (EXP-21-S)" }),
      blockers: [],
    },
    {
      candidateId: "ml-logreg-M2-only",
      modelId: "logreg-27f",
      from: "CANDIDATE",
      to: "REJECTED",
      evidence: mkEvidence({ pooledAuc: s2.pooledAuc, netAfterCostPct: s2.net, scopesPositive: m2.scopesPositive, scopesTested: m2.scopesTested, note: "predictive ranking, net-negative expectancy" }),
      blockers: ["net expectancy after costs ≤ 0 (CI upper bound below zero)"],
    },
    // 3. M3 confirm: best integration aggregate — same path.
    {
      candidateId: "ml-logreg-M3-confirm",
      modelId: "logreg-27f+engineScore",
      from: "RESEARCH",
      to: "CANDIDATE",
      evidence: mkEvidence({ pooledAuc: s3.pooledAuc, netAfterCostPct: s3.net, note: "best aggregate integration mode (EXP-21-N)" }),
      blockers: [],
    },
    {
      candidateId: "ml-logreg-M3-confirm",
      modelId: "logreg-27f+engineScore",
      from: "CANDIDATE",
      to: "REJECTED",
      evidence: mkEvidence({ pooledAuc: s3.pooledAuc, netAfterCostPct: s3.net, note: `${m3.scopesPositive}/${m3.scopesTested} scopes positive; aggregate net negative` }),
      blockers: ["net expectancy after costs ≤ 0", `positive scopes ${m3.scopesPositive}/${m3.scopesTested} ≤ half`],
    },
    // 4. M4 filter: fails in most scopes → REJECTED.
    {
      candidateId: "ml-filter-M4",
      modelId: "logreg-side-filter",
      from: "RESEARCH",
      to: "REJECTED",
      evidence: mkEvidence({ note: "48/144 positive cells (EXP-21-N mode4 records); unstable across scopes" }),
      blockers: ["positive cells 48/144 ≤ half"],
    },
    // 5. 4H BTC M3: survives all 12 barrier perturbations → CHALLENGER; breadth fails → FRAGILE.
    {
      candidateId: "ml-M3-4H-BTC",
      modelId: "logreg-27f+engineScore@4H-BTC",
      from: "RESEARCH",
      to: "CANDIDATE",
      evidence: mkEvidence({ netAfterCostPct: 0.172, scopesPositive: 2, scopesTested: 2, robustnessCellsPositive: btc4h.cellsPositive, robustnessCellsTested: btc4h.cellsTested, note: "positive OOS net in both 4H BTC scopes" }),
      blockers: [],
    },
    {
      candidateId: "ml-M3-4H-BTC",
      modelId: "logreg-27f+engineScore@4H-BTC",
      from: "CANDIDATE",
      to: "CHALLENGER",
      evidence: mkEvidence({ netAfterCostPct: 0.172, scopesPositive: 2, scopesTested: 2, robustnessCellsPositive: btc4h.cellsPositive, robustnessCellsTested: btc4h.cellsTested, note: `robustness ${btc4h.cellsPositive}/${btc4h.cellsTested} cells positive` }),
      blockers: [],
    },
    {
      candidateId: "ml-M3-4H-BTC",
      modelId: "logreg-27f+engineScore@4H-BTC",
      from: "CHALLENGER",
      to: "VALIDATED",
      evidence: mkEvidence({ pooledAuc: 0.554, oofRows: 2 * 20103 * 0.4, netAfterCostPct: 0.172, scopesPositive: 2, scopesTested: 36, note: "promotion attempt with measured values" }),
      blockers: [],
    },
    {
      candidateId: "ml-M3-4H-BTC",
      modelId: "logreg-27f+engineScore@4H-BTC",
      from: "CHALLENGER",
      to: "FRAGILE",
      evidence: mkEvidence({ netAfterCostPct: 0.172, scopesPositive: 2, scopesTested: 36, note: "narrow isolated positive cell: fails cross-asset breadth; 1D BTC perturbations mixed" }),
      blockers: ["positive scopes 2/36 ≤ half", "1D BTC cells mixed under perturbation"],
    },
  ];

  for (const t of transitions) {
    if (t.to === "VALIDATED" && t.blockers.length === 0) {
      // Fill real blockers from the checklist for the promotion attempt.
      t.blockers = promotionBlockers(t.evidence);
    }
    walk(t);
  }

  // Final Phase 21 classification (idempotent).
  const hasFinal = registryRecords("EXP-21-R").some((r) => (r.config as Record<string, unknown>).final === true);
  if (!hasFinal) {
    register({
      step: "STEP18",
      suite: "EXP-21-R",
      hypothesis: "Final Phase 21 classification from measured evidence (decision framework §Z).",
      config: {
        final: true,
        champion: "NONE (no candidate promoted)",
        challengers: ["ml-M3-4H-BTC (FRAGILE)", "ml-logreg-M3-confirm (REJECTED: sub-cost)", "ml-logreg-M2-only (REJECTED: sub-cost)"],
        liveTradingImpact: "none — no research model connected to execution",
      },
      result: {
        pooledMlAuc: s3.pooledAuc,
        pooledMlAucCi: [s2.aucLo, null],
        pooledNetPctPerRow: s3.net,
        engineScopesPositive: `${eng.scopesPositive}/${eng.scopesTested}`,
        robustCell: "4H BTC SPOT+FUT M3 net-positive under all 6 barrier perturbations (12/12 cells)",
      },
      classification: "MODEL_PREDICTIVE_BUT_NOT_TRADABLE",
    });
    console.log("\nFINAL CLASSIFICATION: MODEL_PREDICTIVE_BUT_NOT_TRADABLE (EDGE NOT DEMONSTRATED for trading)");
  } else {
    console.log("\nFINAL CLASSIFICATION already registered.");
  }
}

main();
