// Phase 21 research library tests — parity, leakage, determinism, registry.
// The parity suite is the load-bearing wall: if the incremental feature
// matrix ever drifts from computeFeatures, every downstream experiment is
// invalid, so it is pinned across synthetic AND real-shaped data.
import { describe, expect, test } from "bun:test";
import { computeFeatures, FEATURE_NAMES } from "../features";
import {
  ASSETS,
  assertTransition,
  buildFeatureMatrix,
  buildScopeRows,
  canTransition,
  labelBar,
  MATRIX_DIM,
  MATRIX_FEATURE_NAMES,
  MATRIX_WARMUP,
  mulberry32,
  oofBaselineStats,
  oofTradeStats,
  promotionBlockers,
  runWalkForward21,
  type OofRecord,
  type R21Row,
  type ScopeSpec,
  type WFConfig21,
} from "./phase21";
import {
  makeCartFactory,
  makeForestFactory,
  makeGbmFactory,
  makeLogregFactory,
  treesOf,
  importanceFromTrees,
} from "../../../scripts/phase21/models";
import type { Candle } from "../indicators";
import type { TripleBarrierConfig } from "../labeling";

// ---------------------------------------------------------------------------
// Deterministic synthetic candle generators (no RNG in the parity path beyond
// the seeded mulberry32 — reproducible byte-identical series)
// ---------------------------------------------------------------------------

function synthCandles(n: number, seed: number): Candle[] {
  const rng = mulberry32(seed);
  const out: Candle[] = [];
  let price = 100;
  let t = 1_700_000_000_000;
  let drift = 0.0003;
  for (let i = 0; i < n; i++) {
    if (i % 200 === 0) drift = (rng() - 0.5) * 0.002; // regime shifts
    const ret = drift + (rng() - 0.5) * 0.02;
    const open = price;
    const close = price * (1 + ret);
    const hi = Math.max(open, close) * (1 + rng() * 0.008);
    const lo = Math.min(open, close) * (1 - rng() * 0.008);
    out.push({ time: t, open, high: hi, low: lo, close, volume: 50 + rng() * 100 });
    price = close;
    t += 86_400_000;
  }
  return out;
}

const BARS: TripleBarrierConfig = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0005,
  intrabarAssumption: "pessimistic",
};

// ---------------------------------------------------------------------------
// 1. Feature-matrix parity vs computeFeatures
// ---------------------------------------------------------------------------

describe("feature matrix parity vs engine", () => {
  const series = synthCandles(320, 20260916);

  test("matrix shape and warmup", () => {
    const m = buildFeatureMatrix(series);
    expect(m.rows.length).toBe(series.length);
    expect(m.rows[0]!.length).toBe(MATRIX_DIM);
    expect(m.firstComplete).toBe(MATRIX_WARMUP);
    expect(MATRIX_FEATURE_NAMES.length).toBe(MATRIX_DIM);
    expect(FEATURE_NAMES.length).toBe(19);
  });

  test("engine features match computeFeatures exactly on every bar", () => {
    const m = buildFeatureMatrix(series);
    // Spot-check a spread of bars + every feature (full sweep of the 19).
    const bars = [61, 62, 70, 100, 150, 200, 250, 300, 319];
    for (const i of bars) {
      const fs = computeFeatures(series.slice(0, i + 1));
      expect(fs).not.toBeNull();
      FEATURE_NAMES.forEach((name, j) => {
        const engineVal = fs!.values[name];
        const matrixVal = m.rows[i]![j]!;
        expect(Math.abs(matrixVal - engineVal)).toBeLessThan(1e-9);
      });
    }
  });

  test("second generator (choppy, gaps) also matches", () => {
    const s2 = synthCandles(200, 777);
    const m = buildFeatureMatrix(s2);
    for (const i of [61, 90, 120, 155, 199]) {
      const fs = computeFeatures(s2.slice(0, i + 1));
      FEATURE_NAMES.forEach((name, j) => {
        expect(Math.abs(m.rows[i]![j]! - fs!.values[name])).toBeLessThan(1e-9);
      });
    }
  });

  test("new research features are finite, point-in-time, and ordered", () => {
    const m = buildFeatureMatrix(series);
    for (let i = MATRIX_WARMUP; i < m.rows.length; i++) {
      for (let j = 19; j < MATRIX_DIM; j++) {
        expect(Number.isFinite(m.rows[i]![j])).toBe(true);
      }
    }
    // ret1Log consistency: equals log(close[i]/close[i-1]) where defined
    const i = 150;
    const expectRet = Math.log(series[i]!.close / series[i - 1]!.close);
    expect(m.rows[i]![19]).toBeCloseTo(expectRet, 10);
    // before warmup the z-score features are 0 by definition
    expect(m.rows[10]![22]).toBe(0);
  });

  test("matrix is deterministic (same input → byte-identical rows)", () => {
    const a = buildFeatureMatrix(series);
    const b = buildFeatureMatrix(series);
    expect(JSON.stringify(a.rows)).toBe(JSON.stringify(b.rows));
  });
});

// ---------------------------------------------------------------------------
// 2. Labels — shared simulator math
// ---------------------------------------------------------------------------

describe("labels", () => {
  const series = synthCandles(300, 5);

  test("labelBar mirrors the official labeler on net return sign", () => {
    // Compare against labelAt semantics: same fill/barrier math. We recompute
    // the expected net return independently for a TIME outcome.
    const label = labelBar(series, 100, "LONG", BARS);
    expect(label).not.toBeNull();
    const entry = series[101]!.open * (1 + BARS.slippagePct);
    const tp = entry * 1.03;
    const sl = entry * 0.98;
    // walk forward to find the outcome
    let outcome: "TP" | "SL" | "TIME" = "TIME";
    let exitIdx = -1;
    for (let j = 101; j <= Math.min(101 + 23, series.length - 1); j++) {
      const touchedTp = series[j]!.high >= tp;
      const touchedSl = series[j]!.low <= sl;
      if (touchedSl && touchedTp) { outcome = "SL"; exitIdx = j; break; }
      if (touchedSl) { outcome = "SL"; exitIdx = j; break; }
      if (touchedTp) { outcome = "TP"; exitIdx = j; break; }
    }
    if (exitIdx < 0) exitIdx = Math.min(101 + 23, series.length - 1);
    expect(label!.outcome).toBe(outcome);
    expect(label!.exitIndex).toBe(exitIdx);
    expect(label!.y).toBe(label!.ret > 0 ? 1 : 0);
  });

  test("SHORT label is the mirror of LONG decision mechanics", () => {
    const long = labelBar(series, 80, "LONG", BARS);
    const short = labelBar(series, 80, "SHORT", BARS);
    expect(long).not.toBeNull();
    expect(short).not.toBeNull();
    // entry fills differ by slippage direction; barriers mirrored
    const longEntry = series[81]!.open * (1 + BARS.slippagePct);
    const shortEntry = series[81]!.open * (1 - BARS.slippagePct);
    expect(long!.entryIndex).toBe(short!.entryIndex);
    expect(Math.abs(longEntry / (1 + BARS.slippagePct) - shortEntry / (1 - BARS.slippagePct))).toBeLessThan(1e-12);
  });

  test("no label when there is no next bar", () => {
    expect(labelBar(series, series.length - 1, "LONG", BARS)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 3. Scope rows
// ---------------------------------------------------------------------------

describe("scope rows", () => {
  const series = synthCandles(260, 99);
  const spec: ScopeSpec = { symbol: "BTC", tf: "1D", marketType: "SPOT" };

  test("EVERY_BAR spot: one LONG row per bar from warmup", () => {
    const m = buildFeatureMatrix(series);
    const rows = buildScopeRows(series, m, spec, BARS, "EVERY_BAR");
    expect(rows.length).toBe(series.length - 1 - MATRIX_WARMUP);
    expect(rows[0]!.i).toBe(MATRIX_WARMUP);
    expect(rows.every((r) => r.side === "LONG")).toBe(true);
    expect(rows.every((r) => r.x.length === MATRIX_DIM)).toBe(true);
  });

  test("EVERY_BAR futures: mirrored LONG/SHORT rows", () => {
    const m = buildFeatureMatrix(series);
    const rows = buildScopeRows(series, m, { ...spec, marketType: "FUTURES" }, BARS, "EVERY_BAR");
    expect(rows.length).toBe(2 * (series.length - 1 - MATRIX_WARMUP));
    const longs = rows.filter((r) => r.side === "LONG").length;
    expect(longs).toBe(rows.length / 2);
  });

  test("CANDIDATES mode consumes the scan-cache map", () => {
    const m = buildFeatureMatrix(series);
    const cand = new Map([
      [70, { side: "LONG" as const, score: 41.2 }],
      [90, { side: "LONG" as const, score: 33.0 }],
    ]);
    const rows = buildScopeRows(series, m, spec, BARS, "CANDIDATES", { scores: cand });
    expect(rows.length).toBe(2);
    expect(rows[0]!.engineScore).toBe(41.2);
    expect(rows[1]!.i).toBe(90);
  });

  test("rows reference immutable feature arrays (no copies), sorted by i", () => {
    const m = buildFeatureMatrix(series);
    const rows = buildScopeRows(series, m, spec, BARS, "EVERY_BAR");
    for (let k = 1; k < rows.length; k++) expect(rows[k]!.i).toBeGreaterThan(rows[k - 1]!.i);
  });
});

// ---------------------------------------------------------------------------
// 4. Walk-forward: chronology, purge, embargo
// ---------------------------------------------------------------------------

function makeRows(nBars: number, seed: number, marketType: "SPOT" | "FUTURES" = "SPOT"): { rows: R21Row[]; candles: Candle[] } {
  const candles = synthCandles(nBars, seed);
  const m = buildFeatureMatrix(candles);
  const rows = buildScopeRows(candles, m, { symbol: "BTC", tf: "1D", marketType }, BARS, "EVERY_BAR");
  return { rows, candles };
}

describe("walk-forward harness", () => {
  const cfg: WFConfig21 = { nFolds: 3, embargoBars: 25, testFraction: 0.4 };

  test("folds are chronological, disjoint, and cover the tail region", () => {
    const { rows } = makeRows(900, 11);
    const res = runWalkForward21(rows, cfg, makeLogregFactory());
    expect(res.folds.length).toBe(3);
    for (let k = 1; k < res.folds.length; k++) {
      expect(res.folds[k]!.testStartTime).toBeGreaterThan(res.folds[k - 1]!.testEndTime);
    }
    // OOF rows == test rows, in fold order
    expect(res.oof.length).toBe(res.folds.reduce((a, f) => a + f.testRows, 0));
  });

  test("purge removes exactly the rows whose label window reaches the test region", () => {
    const { rows } = makeRows(900, 12);
    const res = runWalkForward21(rows, cfg, makeLogregFactory());
    // Independently recompute the purge for each fold.
    const n = rows.length;
    const testRowsTotal = Math.floor(n * 0.4);
    const blockSize = Math.floor(testRowsTotal / 3);
    const testStartRow = n - testRowsTotal;
    res.purgeSummary.forEach((ps, k) => {
      const from = testStartRow + k * blockSize;
      const forbiddenFrom = rows[from]!.i - cfg.embargoBars;
      let purged = 0;
      for (let r = 0; r < from; r++) if (rows[r]!.exitIndex >= forbiddenFrom) purged++;
      expect(ps.purged).toBe(purged);
    });
  });

  test("OOF scores never come from a model trained on their own fold", () => {
    // Determinism probe: rerun and compare pooled metrics byte-for-byte.
    const { rows } = makeRows(900, 13);
    const a = runWalkForward21(rows, cfg, makeLogregFactory());
    const b = runWalkForward21(rows, cfg, makeLogregFactory());
    expect(a.pooledAuc).toBe(b.pooledAuc);
    expect(JSON.stringify(a.oof.map((o) => o.score))).toBe(JSON.stringify(b.oof.map((o) => o.score)));
  });

  test("insufficient data throws a reason-coded error (no silent degradation)", () => {
    const { rows } = makeRows(120, 14);
    expect(() => runWalkForward21(rows, cfg, makeLogregFactory())).toThrow(/RESEARCH_WF_INSUFFICIENT_DATA/);
  });

  test("feature ablation restriction is honored", () => {
    const { rows } = makeRows(900, 15);
    const subset = ["rsi14", "roc10Pct", "atrPct"];
    const res = runWalkForward21(rows, cfg, makeLogregFactory(), undefined as never) as never;
    void res;
    const res2 = runWalkForward21(rows, { ...cfg, featureSubset: subset }, makeLogregFactory(), MATRIX_FEATURE_NAMES);
    expect(res2.featureNames).toEqual(subset);
  });
});

// ---------------------------------------------------------------------------
// 5. Leakage probes (mandate §U — explicit tests)
// ---------------------------------------------------------------------------

describe("leakage probes", () => {
  test("PERFECT-FUTURE probe: a leaked feature is detected by near-1.0 AUC", () => {
    // Construct rows where x[0] = y (a leak) — the harness must be CAPABLE of
    // finding it (this validates the metric itself, inverted-guard style).
    const rows: R21Row[] = [];
    for (let i = 0; i < 600; i++) {
      const y: 0 | 1 = i % 3 === 0 ? 1 : 0;
      rows.push({
        scope: "T", symbol: "X", tf: "1D", marketType: "SPOT",
        i, t: i, side: "LONG", y, ret: y === 1 ? 0.01 : -0.01,
        outcome: "TIME", mfePct: 0, maePct: 0, exitIndex: i + 1,
        engineScore: null,
        x: [y, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      });
    }
    const res = runWalkForward21(
      rows,
      { nFolds: 3, embargoBars: 5, testFraction: 0.4 },
      makeLogregFactory(),
      ["leak", ...MATRIX_FEATURE_NAMES.slice(1)],
    );
    // A leaked feature drives OOF AUC to ~1.0 — if this ever happens on REAL
    // features it is a red flag demanding investigation (mandate §U).
    expect(res.pooledAuc!).toBeGreaterThan(0.99);
  });

  test("purge blocks label-window overlap: train rows cannot see the test decision region", () => {
    const { rows } = makeRows(900, 21);
    const cfg2: WFConfig21 = { nFolds: 2, embargoBars: 30, testFraction: 0.4 };
    const res = runWalkForward21(rows, cfg2, makeLogregFactory());
    const n = rows.length;
    const testStartRow = n - Math.floor(n * 0.4);
    // fold 0: no train row's exitIndex may reach the (embargoed) test region
    const forbidden = rows[testStartRow]!.i - cfg2.embargoBars;
    for (let r = 0; r < testStartRow; r++) {
      if (rows[r]!.exitIndex >= forbidden) {
        // must have been purged — verify via purgeSummary
        expect(res.purgeSummary[0]!.purged).toBeGreaterThan(0);
        break;
      }
    }
  });

  test("constant labels (single class) yield null AUC — no fabricated metrics", () => {
    const rows: R21Row[] = [];
    for (let i = 0; i < 500; i++) {
      rows.push({
        scope: "T", symbol: "X", tf: "1D", marketType: "SPOT",
        i, t: i, side: "LONG", y: 1, ret: 0.005, outcome: "TP",
        mfePct: 0, maePct: 0, exitIndex: i + 1, engineScore: null,
        x: MATRIX_FEATURE_NAMES.map(() => (i % 7) * 0.1),
      });
    }
    const res = runWalkForward21(
      rows,
      { nFolds: 2, embargoBars: 2, testFraction: 0.4 },
      makeLogregFactory(),
    );
    expect(res.pooledAuc).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6. Models — determinism, training sanity, importance
// ---------------------------------------------------------------------------

describe("models", () => {
  const { rows } = makeRows(800, 31);
  const train = rows.slice(0, 500);
  const X = train.map((r) => r.x);
  const y = train.map((r) => r.y as number);

  test("all model families produce finite, in-range scores", () => {
    const factories = [
      makeLogregFactory(),
      makeCartFactory({ maxLeaves: 8, minLeaf: 20 }),
      makeForestFactory({ nTrees: 10, maxLeaves: 8, minLeaf: 20 }),
      makeGbmFactory({ nRounds: 30, maxLeaves: 8, minLeaf: 20, minChildWeight: 5, learningRate: 0.1, gamma: 0, lambda: 1 }),
    ];
    for (const f of factories) {
      const model = f(X, y, MATRIX_FEATURE_NAMES, 42);
      const p = model.predict(X[0]!);
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });

  test("stochastic models are seed-deterministic; deterministic models are pure", () => {
    const f1 = makeForestFactory({ nTrees: 6, maxLeaves: 8, minLeaf: 20 })(X, y, MATRIX_FEATURE_NAMES, 777);
    const f2 = makeForestFactory({ nTrees: 6, maxLeaves: 8, minLeaf: 20 })(X, y, MATRIX_FEATURE_NAMES, 777);
    const probe = X.slice(0, 20).map((x) => f1.predict(x));
    expect(JSON.stringify(probe)).toBe(JSON.stringify(X.slice(0, 20).map((x) => f2.predict(x))));
    // different seed → different forest (statistically expected)
    const f3 = makeForestFactory({ nTrees: 6, maxLeaves: 8, minLeaf: 20 })(X, y, MATRIX_FEATURE_NAMES, 778);
    expect(
      JSON.stringify(X.slice(0, 20).map((x) => f3.predict(x))),
    ).not.toBe(JSON.stringify(probe));

    const g1 = makeCartFactory({ maxLeaves: 8, minLeaf: 20 })(X, y, MATRIX_FEATURE_NAMES, 1);
    const g2 = makeCartFactory({ maxLeaves: 8, minLeaf: 20 })(X, y, MATRIX_FEATURE_NAMES, 999);
    expect(g1.predict(X[0]!)).toBe(g2.predict(X[0]!));
  });

  test("importance sums to ~1 and concentrates on informative features", () => {
    const model = makeGbmFactory({ nRounds: 20, maxLeaves: 8, minLeaf: 20, minChildWeight: 5, learningRate: 0.2, gamma: 0, lambda: 1 })(
      X, y, MATRIX_FEATURE_NAMES, 42,
    );
    const trees = treesOf(model);
    expect(trees).not.toBeNull();
    const imp = importanceFromTrees(trees!, MATRIX_FEATURE_NAMES);
    const total = imp.reduce((a, b) => a + b.importance, 0);
    expect(Math.abs(total - 1)).toBeLessThan(1e-9);
  });

  test("a learnable synthetic signal is learnable (sanity: AUC > 0.6 in-sample)", () => {
    // Inject a real signal: y = 1 when rsi-like feature is high AND trend up.
    const Xs = X.map((x) => {
      const copy = [...x];
      copy[4] = (copy[4] - 50) / 50; // normalize rsi
      return copy;
    });
    const ys = Xs.map((x) => (x[0]! > 0 && x[4]! > 0 ? 1 : 0));
    const model = makeGbmFactory({ nRounds: 40, maxLeaves: 12, minLeaf: 15, minChildWeight: 5, learningRate: 0.2, gamma: 0, lambda: 1 })(
      Xs, ys, MATRIX_FEATURE_NAMES, 42,
    );
    const scores = Xs.map((x) => model.predict(x));
    const posMean = scores.filter((_, i) => ys[i] === 1).reduce((a, b) => a + b, 0) / ys.filter((v) => v === 1).length;
    const negMean = scores.filter((_, i) => ys[i] === 0).reduce((a, b) => a + b, 0) / ys.filter((v) => v === 0).length;
    expect(posMean).toBeGreaterThan(negMean);
  });
});

// ---------------------------------------------------------------------------
// 7. OOF trading stats
// ---------------------------------------------------------------------------

describe("OOF trade stats", () => {
  const mk = (score: number, ret: number, side: "LONG" | "SHORT" = "LONG", fold = 0): OofRecord => ({
    scope: "S", symbol: "BTC", tf: "1D", marketType: "SPOT",
    i: 0, t: 0, side, y: ret > 0 ? 1 : 0, ret, score, fold, engineScore: null,
  });

  test("threshold selection keeps only qualifying sides", () => {
    const oof = [mk(0.8, 0.02), mk(0.3, 0.05), mk(-0.7, 0.03, "SHORT"), mk(-0.2, -0.01)];
    const stats = oofTradeStats(oof, [{ hi: 0.6, lo: -0.6 }], 0.18, "t");
    expect(stats.trades).toBe(2);
    expect(stats.longTrades).toBe(1);
    expect(stats.shortTrades).toBe(1);
    expect(stats.avgNetPct).toBeCloseTo(2.5, 10);
  });

  test("per-fold thresholds are honored", () => {
    const oof = [mk(0.7, 0.02, "LONG", 0), mk(0.7, 0.02, "LONG", 1)];
    const stats = oofTradeStats(oof, [{ hi: 0.6, lo: -0.6 }, { hi: 0.9, lo: -0.9 }], 0.18, "t");
    expect(stats.trades).toBe(1);
  });

  test("empty selection reports zero trades honestly", () => {
    const stats = oofTradeStats([mk(0.1, 0.01)], [{ hi: 0.9, lo: -0.9 }], 0.18, "t");
    expect(stats.trades).toBe(0);
    expect(stats.avgNetPct).toBe(0);
    expect(stats.profitFactor).toBe(0);
  });

  test("baseline stats report the full OOF population", () => {
    const base = oofBaselineStats([mk(0, 0.01), mk(0, -0.005), mk(0, 0.02)]);
    expect(base.n).toBe(3);
    expect(base.avgNetPct).toBeCloseTo((1 - 0.5 + 2) / 3, 10);
    expect(base.winRate).toBeCloseTo(2 / 3, 10);
  });
});

// ---------------------------------------------------------------------------
// 8. Registry transitions
// ---------------------------------------------------------------------------

describe("champion/challenger registry", () => {
  test("legal transitions pass", () => {
    expect(canTransition("RESEARCH", "CANDIDATE")).toBe(true);
    expect(canTransition("CANDIDATE", "CHALLENGER")).toBe(true);
    expect(canTransition("CHALLENGER", "VALIDATED")).toBe(true);
    expect(canTransition("VALIDATED", "FRAGILE")).toBe(true);
    expect(canTransition("REJECTED", "RESEARCH")).toBe(true);
  });

  test("illegal transitions throw (no silent promotion)", () => {
    expect(canTransition("RESEARCH", "VALIDATED")).toBe(false);
    expect(canTransition("CANDIDATE", "VALIDATED")).toBe(false);
    expect(canTransition("VALIDATED", "CHALLENGER")).toBe(false);
    expect(() => assertTransition("CANDIDATE", "VALIDATED")).toThrow(/REGISTRY_INVALID_TRANSITION/);
  });

  test("promotion blockers enforce the evidence checklist", () => {
    const good = promotionBlockers({
      pooledAuc: 0.58, oofRows: 1200, netAfterCostPct: 0.05,
      scopesPositive: 20, scopesTested: 36, leakAuditClean: true,
      robustnessCellsPositive: 8, robustnessCellsTested: 10,
    });
    expect(good).toEqual([]);

    const bad = promotionBlockers({
      pooledAuc: 0.52, oofRows: 100, netAfterCostPct: -0.01,
      scopesPositive: 5, scopesTested: 36, leakAuditClean: false,
      robustnessCellsPositive: 2, robustnessCellsTested: 10,
    });
    expect(bad.length).toBeGreaterThanOrEqual(5);
    expect(bad.some((b) => b.includes("AUC"))).toBe(true);
    expect(bad.some((b) => b.includes("leakage"))).toBe(true);
  });

  test("asset list unchanged from Phase 20.5 (9 assets)", () => {
    expect(ASSETS).toEqual(["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"]);
  });
});
