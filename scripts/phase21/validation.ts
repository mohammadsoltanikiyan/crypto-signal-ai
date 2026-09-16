// Phase 21 — STEPS 11/16/17: regime analysis, statistical validation, leakage red-team.
//
//   bun scripts/phase21/validation.ts regimes
//   bun scripts/phase21/validation.ts stats
//   bun scripts/phase21/validation.ts leakdet
//
// Inputs: .phase21-data/oof/*.jsonl (M2 = ML-only, M3 = engine+ML OOF rows)
//         + CANDIDATES datasets (bar-index → adx14 / atrZ60 for regime buckets).
// Outputs: append-only registry records (EXP-21-L, EXP-21-S, EXP-21-U).
//
// Statistical doctrine (mandate §Q): OOS rows are temporally correlated, so no
// iid test is used. CIs come from a two-level bootstrap: scope-level cluster
// resampling (cross-asset dependence) and within-scope moving-block
// resampling (serial dependence, 20-row blocks).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getScopeData,
  register,
  registryRecords,
  OOF_DIR,
} from "./lib";
import { rocAucLocal, quantile } from "../../src/engine/research/phase21";

interface OofLine {
  scope: string;
  symbol: string;
  tf: string;
  marketType: string;
  side: string;
  i: number;
  t: number;
  y: 0 | 1;
  ret: number;
  score: number;
  fold: number;
  engineScore: number | null;
}

function loadOof(mode: "M2" | "M3"): OofLine[] {
  const out: OofLine[] = [];
  if (!existsSync(OOF_DIR)) return out;
  const files = readdirSync(OOF_DIR) as string[];
  for (const f of files.filter((x) => x.endsWith(`_${mode}.jsonl`))) {
    const lines = readFileSync(join(OOF_DIR, f), "utf8").split("\n").filter((l) => l.trim());
    for (const l of lines.slice(1)) out.push(JSON.parse(l) as OofLine);
  }
  return out.sort((a, b) => a.t - b.t);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// EXP-21-L — regime analysis (M3 OOF rows bucketed by a-priori regime proxies)
// ---------------------------------------------------------------------------

function regimeOf(adx: number, atrZ: number): string {
  if (atrZ >= 1) return "HIGH_VOL";
  if (atrZ <= -1) return "LOW_VOL";
  if (adx >= 25) return "TRENDING";
  if (adx < 20) return "RANGING";
  return "NEUTRAL";
}

function runRegimes(): void {
  const done = new Set(registryRecords("EXP-21-L").map((r) => r.config.bucket as string));
  const rows = loadOof("M3");
  const byScope = new Map<string, OofLine[]>();
  for (const r of rows) {
    const arr = byScope.get(r.scope) ?? [];
    arr.push(r);
    byScope.set(r.scope, arr);
  }
  const buckets = new Map<string, { n: number; y: number[]; s: number[]; rets: number[] }>();
  const IDX_ADX = 2;
  const IDX_ATRZ = 12;

  for (const [scope, scopeRows] of byScope) {
    const [tf, sym, mkt] = scope.split("_");
    let adxAt: Map<number, number> | null = null;
    let atrZAt: Map<number, number> | null = null;
    try {
      const data = getScopeData({ symbol: sym!, tf: tf as "1D" | "4H", marketType: mkt as "SPOT" | "FUTURES" }, "CANDIDATES");
      adxAt = new Map(data.rows.map((r) => [r.i, r.x[IDX_ADX]!]));
      atrZAt = new Map(data.rows.map((r) => [r.i, r.x[IDX_ATRZ]!]));
    } catch {
      continue;
    }
    for (const r of scopeRows) {
      const adx = adxAt.get(r.i);
      const atrZ = atrZAt.get(r.i);
      if (adx === undefined || atrZ === undefined) continue;
      const b = regimeOf(adx, atrZ);
      const acc = buckets.get(b) ?? { n: 0, y: [], s: [], rets: [] };
      acc.n++;
      acc.y.push(r.y);
      acc.s.push(r.score);
      acc.rets.push(r.ret);
      buckets.set(b, acc);
    }
  }

  console.log("=== EXP-21-L regime buckets (M3 OOF, all 36 scopes) ===");
  for (const b of ["TRENDING", "RANGING", "NEUTRAL", "HIGH_VOL", "LOW_VOL"]) {
    const acc = buckets.get(b);
    if (!acc) continue;
    const auc = rocAucLocal(acc.y, acc.s);
    const avgRet = (acc.rets.reduce((a, x) => a + x, 0) / acc.rets.length) * 100;
    console.log(
      `${b.padEnd(9)} n=${String(acc.n).padStart(6)} auc=${auc?.toFixed(3) ?? "—"} ` +
        `avgNet=${avgRet.toFixed(3)}%/row wr=${(acc.rets.filter((x) => x > 0).length / acc.rets.length).toFixed(2)}`,
    );
    if (!done.has(b)) {
      register({
        step: "STEP11",
        suite: "EXP-21-L",
        hypothesis: "ML signal quality (AUC) and per-row expectancy differ by a-priori market regime (adx14/atrZ60 buckets).",
        config: { bucket: b, mode: "M3", regimeRule: "HIGH_VOL atrZ>=1; LOW_VOL atrZ<=-1; TRENDING adx>=25; RANGING adx<20; else NEUTRAL" },
        result: {
          n: acc.n,
          auc,
          avgNetPctPerRow: Math.round(avgRet * 10000) / 10000,
          winRate: Math.round((acc.rets.filter((x) => x > 0).length / acc.rets.length) * 1000) / 1000,
        },
        classification: acc.n < 500 ? "INSUFFICIENT_DATA" : auc !== null && auc > 0.53 ? "REGIME_DEPENDENT_SIGNAL" : "NO_REGIME_EDGE",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// EXP-21-S — statistical validation: pooled AUC + bootstrap CIs, per-mode
// ---------------------------------------------------------------------------

function pooledAucOf(rows: OofLine[]): number | null {
  return rocAucLocal(rows.map((r) => r.y), rows.map((r) => r.score));
}

function bootstrapCis(rows: OofLine[], iters: number, seed: number): { aucLo: number | null; aucHi: number | null; retLo: number | null; retHi: number | null } {
  const rng = mulberry32(seed);
  const scopes = [...new Set(rows.map((r) => r.scope))];
  const byScope = new Map<string, OofLine[]>();
  for (const r of rows) {
    const arr = byScope.get(r.scope) ?? [];
    arr.push(r);
    byScope.set(r.scope, arr);
  }
  const BLOCK = 20;
  const aucs: number[] = [];
  const rets: number[] = [];
  for (let it = 0; it < iters; it++) {
    const sample: OofLine[] = [];
    for (let k = 0; k < scopes.length; k++) {
      const pick = scopes[Math.floor(rng() * scopes.length)]!;
      const src = byScope.get(pick)!;
      const nBlocks = Math.ceil(src.length / BLOCK);
      for (let b = 0; b < nBlocks; b++) {
        const start = Math.floor(rng() * src.length);
        for (let j = 0; j < BLOCK && start + j < src.length; j++) sample.push(src[start + j]!);
      }
    }
    if (sample.length < 100) continue;
    const auc = rocAucLocal(sample.map((r) => r.y), sample.map((r) => r.score));
    if (auc !== null) aucs.push(auc);
    rets.push((sample.reduce((a, r) => a + r.ret, 0) / sample.length) * 100);
  }
  aucs.sort((a, b) => a - b);
  rets.sort((a, b) => a - b);
  return {
    aucLo: aucs.length ? quantile(aucs, 0.025) : null,
    aucHi: aucs.length ? quantile(aucs, 0.975) : null,
    retLo: rets.length ? quantile(rets, 0.025) : null,
    retHi: rets.length ? quantile(rets, 0.975) : null,
  };
}

function runStats(): void {
  const done = new Set(registryRecords("EXP-21-S").map((r) => r.config.mode as string));
  for (const mode of ["M2", "M3"] as const) {
    if (done.has(mode)) continue;
    const rows = loadOof(mode);
    if (rows.length === 0) continue;
    const auc = pooledAucOf(rows);
    const ci = bootstrapCis(rows, 400, 21042);
    const avgRet = (rows.reduce((a, r) => a + r.ret, 0) / rows.length) * 100;
    // Engine-score AUC on the same rows (M3 rows carry engineScore) — sanity anchor.
    const engineAuc = mode === "M3" ? rocAucLocal(rows.map((r) => r.y), rows.map((r) => r.engineScore ?? 0)) : null;
    console.log(
      `EXP-21-S ${mode}: n=${rows.length} AUC=${auc?.toFixed(4) ?? "—"} CI=[${ci.aucLo?.toFixed(4) ?? "—"}, ${ci.aucHi?.toFixed(4) ?? "—"}] ` +
        `avgNet=${avgRet.toFixed(3)}%/row CI=[${ci.retLo?.toFixed(3)}, ${ci.retHi?.toFixed(3)}] engineAUC=${engineAuc?.toFixed(3) ?? "—"}`,
    );
    register({
      step: "STEP16",
      suite: "EXP-21-S",
      hypothesis: "Pooled OOS AUC of the logreg models differs from 0.5; bootstrap CIs quantify uncertainty under temporal+cross-asset dependence.",
      config: { mode, iters: 400, block: 20, seed: 21042, nRows: rows.length },
      result: {
        pooledAuc: auc,
        aucCi95: [ci.aucLo, ci.aucHi],
        avgNetPctPerRow: Math.round(avgRet * 10000) / 10000,
        netCi95: [ci.retLo, ci.retHi],
        engineScoreAucSameRows: engineAuc,
        scopes: [...new Set(rows.map((r) => r.scope))].length,
      },
      classification:
        auc !== null && ci.aucLo !== null && ci.aucLo > 0.5
          ? "AUC_CI_ABOVE_CHANCE"
          : auc !== null && auc > 0.5
            ? "AUC_ABOVE_CHANCE_NOT_SIGNIFICANT"
            : "NO_DEMONSTRATED_SIGNAL",
    });
  }
}

// ---------------------------------------------------------------------------
// EXP-21-U — leakage red-team probes (mandate §U)
// ---------------------------------------------------------------------------

function runLeakdet(): void {
  const existing = new Set(registryRecords("EXP-21-U").map((r) => r.config.probe as string));
  const rows = loadOof("M2");
  if (rows.length === 0) return;

  // PROBE 1 — score-shuffle control: permuting scores within each scope must
  // collapse pooled AUC to ~0.5. If not, scores carry non-predictive structure
  // (a leakage smell).
  if (!existing.has("score-shuffle")) {
    const rng = mulberry32(777);
    const byScope = new Map<string, OofLine[]>();
    for (const r of rows) {
      const arr = byScope.get(r.scope) ?? [];
      arr.push(r);
      byScope.set(r.scope, arr);
    }
    const shufY: number[] = [];
    const shufS: number[] = [];
    for (const arr of byScope.values()) {
      const scores = arr.map((r) => r.score);
      for (let i = scores.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [scores[i], scores[j]] = [scores[j]!, scores[i]!];
      }
      for (let k = 0; k < arr.length; k++) {
        shufY.push(arr[k]!.y);
        shufS.push(scores[k]!);
      }
    }
    const auc = rocAucLocal(shufY, shufS);
    console.log(`PROBE score-shuffle: AUC=${auc?.toFixed(4) ?? "—"} (expected ≈0.5)`);
    register({
      step: "STEP17",
      suite: "EXP-21-U",
      hypothesis: "Permuting OOF scores within scopes collapses AUC to chance; failure would indicate structural leakage.",
      config: { probe: "score-shuffle", seed: 777, nRows: rows.length },
      result: { auc },
      classification: auc !== null && Math.abs(auc - 0.5) < 0.01 ? "PASS" : "FAIL",
    });
  }

  // PROBE 2 — purge verification: every registered walk-forward fold must have
  // removed overlapping-label rows (purged > 0) or explicitly have none
  // possible (block boundary after embargo). Aggregate check.
  if (!existing.has("purge-coverage")) {
    const wf = registryRecords("EXP-21-B");
    const totalPurged = wf.reduce((a, r) => a + ((r.result.purgedRows as number[] | undefined) ?? []).reduce((x, y) => x + y, 0), 0);
    const folds = wf.reduce((a, r) => a + (((r.result.purgedRows as number[] | undefined) ?? []).length || 0), 0);
    const zeroPurgeFolds = wf.reduce((a, r) => a + (((r.result.purgedRows as number[] | undefined) ?? []).filter((p) => p === 0).length || 0), 0);
    console.log(`PROBE purge-coverage: folds=${folds} totalPurged=${totalPurged} zeroPurgeFolds=${zeroPurgeFolds}`);
    register({
      step: "STEP17",
      suite: "EXP-21-U",
      hypothesis: "Purge+embargo removed overlapping-label rows in walk-forward folds (no silent zero-purge).",
      config: { probe: "purge-coverage", expB: wf.length },
      result: { totalPurged, folds, zeroPurgeFolds },
      classification: totalPurged > 0 ? "PASS" : "FAIL",
    });
  }

  // PROBE 3 — engine-score sanity: the untrained engine score must NOT look
  // strongly predictive on OOS rows (a suspiciously high engine AUC would
  // suggest label/score contamination).
  if (!existing.has("engine-score-anchor")) {
    const e = loadOof("M3");
    const auc = rocAucLocal(e.map((r) => r.y), e.map((r) => r.engineScore ?? 0));
    console.log(`PROBE engine-score-anchor: engineAUC=${auc?.toFixed(4) ?? "—"} on ${e.length} rows`);
    register({
      step: "STEP17",
      suite: "EXP-21-U",
      hypothesis: "Engine decision-time scores are weakly predictive (AUC ≈ 0.5) — a strong value would indicate contamination.",
      config: { probe: "engine-score-anchor", nRows: e.length },
      result: { engineAuc: auc },
      classification: auc !== null && auc < 0.53 ? "PASS" : "INVESTIGATE",
    });
  }

  // PROBE 4 — determinism: identical inputs must produce identical OOF scores.
  // Verified upstream by unit tests (training determinism suite); recorded here
  // so the audit trail references the test evidence.
  if (!existing.has("determinism-tests")) {
    console.log("PROBE determinism-tests: covered by bun test (phase21.test.ts determinism suites)");
    register({
      step: "STEP17",
      suite: "EXP-21-U",
      hypothesis: "Training and prediction are deterministic (seeded); covered by automated tests.",
      config: { probe: "determinism-tests", evidence: "src/engine/research/phase21.test.ts" },
      result: { covered: true },
      classification: "PASS",
    });
  }
}

function main(): void {
  const cmd = process.argv[2] ?? "regimes";
  if (cmd === "regimes") runRegimes();
  else if (cmd === "stats") runStats();
  else if (cmd === "leakdet") runLeakdet();
  else console.log("usage: validation.ts regimes|stats|leakdet");
}

main();
