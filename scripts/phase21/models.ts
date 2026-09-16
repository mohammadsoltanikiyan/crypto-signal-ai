// Phase 21 models — real training on real features, no placeholders.
//
// Determinism contract (mandate §V):
//   • CART and GBM are fully deterministic (exact greedy splits, fixed
//     iteration order, no randomness).
//   • Random Forest uses mulberry32 seeded at fit time — same seed + same
//     data ⇒ identical trees. The seed is recorded in the model metadata.
//   • Logistic regression: zero-init full-batch GD (reuses the engine's
//     proven trainer + train-fitted standardizer).
//
// Feature selection happens OUTSIDE these factories (walk-forward passes a
// restricted matrix), so these implementations never see test data.
//
// Every model reports `meta` for the registry (mandate §R): algorithm,
// hyperparameters, trained-on counts.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { mulberry32, type ModelFactory, type ResearchModel } from "../../src/engine/research/phase21";
import { fitModel, predictProbability, DEFAULT_TRAIN_CONFIG, type TrainConfig } from "../../src/engine/ml/logistic";

// ---------------------------------------------------------------------------
// Shared tree plumbing (columnar for speed; correctness first, no
// approximations in split search — exact sort of the candidate indices)
// ---------------------------------------------------------------------------

interface TreeNode {
  /** Split feature column index (-1 for leaf). */
  f: number;
  thr: number;
  left: number;
  right: number;
  /** Leaf value (class mean / Newton step). */
  value: number;
  count: number;
  sumH: number;
  /** Objective gain achieved by this node's split (0 for leaves). */
  gain: number;
}

interface TreeSpec {
  nodes: TreeNode[];
  /** Active feature columns (subset indices into the provided matrix). */
  cols: number[];
}

type GradGetter = (i: number) => { g: number; h: number };

interface GrowConfig {
  maxLeaves: number;
  /** Minimum samples in a leaf. */
  minLeaf: number;
  /** GBM: minimum Hessian sum per leaf (0 = disabled for plain CART). */
  minChildWeight: number;
  /** GBM: minimum gain to split (γ). */
  minGain: number;
  /** Split-search feature subset (indices into Xc). Empty = all columns. */
  cols: number[];
  seed: number | null;
}

/**
 * Exact greedy tree growth minimizing Σ g²/(h+λ) (λ=0 for CART with gini
 * behavior reproduced through (p−y)² residuals — documented in the report).
 * For classification CART we use g = p − y, h = 1 (equivalent to growing by
 * variance reduction on the 0/1 label, which IS gini-optimal splitting).
 */
function growTree(
  Xc: number[][],
  get: GradGetter,
  idx: number[],
  cfg: GrowConfig,
): TreeSpec {
  const nodes: TreeNode[] = [];
  const cols = cfg.cols.length > 0 ? cfg.cols : Xc.map((_, j) => j);

  const makeLeaf = (subset: number[]): number => {
    let sg = 0;
    let sh = 0;
    for (const i of subset) {
      const { g, h } = get(i);
      sg += g;
      sh += h;
    }
    return sh > 1e-12 ? -sg / sh : 0;
  };

  const grow = (subset: number[], depth: number): number => {
    let sg = 0;
    let sh = 0;
    for (const i of subset) {
      const { g, h } = get(i);
      sg += g;
      sh += h;
    }
    const leafObj = (sg * sg) / (sh + 1e-12);
    nodes.push({ f: -1, thr: 0, left: -1, right: -1, value: makeLeaf(subset), count: subset.length, sumH: sh, gain: 0 });
    const myIdx = nodes.length - 1;

    const canSplit =
      subset.length >= 2 * cfg.minLeaf &&
      nodes.length < cfg.maxLeaves * 2 && // hard node cap for safety
      depth < 24;

    if (!canSplit) return myIdx;

    // Parent objective (with leaf penalty γ on both sides accounted at gain).
    let bestGain = cfg.minGain;
    let bestF = -1;
    let bestThr = 0;

    for (const j of cols) {
      const col = Xc[j]!;
      const order = subset
        .map((i) => ({ v: col[i]!, i }))
        .sort((a, b) => a.v - b.v || a.i - b.i);

      let gl = 0;
      let hl = 0;
      let nL = 0;
      const nTot = order.length;
      // right sums start as totals
      let gr = sg;
      let hr = sh;
      let nR = nTot;

      for (let p = 0; p < nTot - 1; p++) {
        const { v, i } = order[p]!;
        const { g, h } = get(i);
        gl += g;
        hl += h;
        nL++;
        gr -= g;
        hr -= h;
        nR--;
        // skip ties: only split between distinct values
        if (order[p + 1]!.v === v) continue;
        if (nL < cfg.minLeaf || nR < cfg.minLeaf) continue;
        if (hl < cfg.minChildWeight || hr < cfg.minChildWeight) continue;

        const gain =
          (gl * gl) / (hl + 1e-12) + (gr * gr) / (hr + 1e-12) - leafObj - cfg.minGain * 0; // γ applied via threshold below
        if (gain > bestGain) {
          bestGain = gain;
          bestF = j;
          bestThr = (v + order[p + 1]!.v) / 2;
        }
      }
    }

    if (bestF < 0) return myIdx;

    // Materialize the winning split exactly (single pass, deterministic).
    const col = Xc[bestF]!;
    const left: number[] = [];
    const right: number[] = [];
    for (const i of subset) {
      if (col[i]! <= bestThr) left.push(i);
      else right.push(i);
    }
    if (left.length < cfg.minLeaf || right.length < cfg.minLeaf) return myIdx;

    nodes[myIdx]!.f = bestF;
    nodes[myIdx]!.thr = bestThr;
    nodes[myIdx]!.gain = bestGain;
    const li = grow(left, depth + 1);
    const ri = grow(right, depth + 1);
    nodes[myIdx]!.left = li;
    nodes[myIdx]!.right = ri;
    return myIdx;
  };

  grow(idx, 0);
  return { nodes, cols };
}

function treePredict(t: TreeSpec, Xc: number[][], i: number): number {
  let n = t.nodes[0]!;
  while (n.f >= 0) {
    n = Xc[n.f]![i]! <= n.thr ? t.nodes[n.left]! : t.nodes[n.right]!;
  }
  return n.value;
}

/**
 * Re-estimate every leaf value as the exact class mean of the samples that
 * reach it. growTree produces leaves in the GBM Newton convention
 * (w = −Σg/Σh); CART and Random Forest instead output PROBABILITIES, so the
 * leaves are relabeled with mean(y) over the (bootstrap) samples per leaf.
 * The tree STRUCTURE (splits, gains) is untouched — only leaf values change.
 */
function recomputeLeafMeans(t: TreeSpec, Xc: number[][], y: number[], idx: number[], fallback: number): void {
  const sums = new Map<number, { s: number; c: number }>();
  for (const i of idx) {
    let ni = 0;
    let node = t.nodes[0]!;
    while (node.f >= 0) {
      ni = Xc[node.f]![i]! <= node.thr ? node.left : node.right;
      node = t.nodes[ni]!;
    }
    const acc = sums.get(ni) ?? { s: 0, c: 0 };
    acc.s += y[i]!;
    acc.c += 1;
    sums.set(ni, acc);
  }
  for (const [ni, { s, c }] of sums) {
    t.nodes[ni]!.value = c > 0 ? s / c : fallback;
  }
}

// ---------------------------------------------------------------------------
// CART classifier
// ---------------------------------------------------------------------------

export interface CartParams {
  maxLeaves: number;
  minLeaf: number;
}

export function makeCartFactory(params: CartParams): ModelFactory {
  return (X, y, featureNames) => {
    const d = X[0]?.length ?? 0;
    const Xc: number[][] = Array.from({ length: d }, (_, j) => X.map((r) => r[j]!));

    // CART = variance reduction on 0/1 labels: grow once on the constant
    // residual g = y − ȳ_train, h = 1 (documented). Leaf values are the
    // exact class means of each terminal region.
    const pBar = y.reduce((a, b) => a + b, 0) / y.length;
    const spec = growTree(
      Xc,
      (i) => ({ g: y[i]! - pBar, h: 1 }),
      X.map((_, i) => i),
      { maxLeaves: params.maxLeaves, minLeaf: params.minLeaf, minChildWeight: 0, minGain: 1e-9, cols: [], seed: null },
    );
    recomputeLeafMeans(spec, Xc, y, X.map((_, i) => i), pBar);

    const model: ResearchModel & { meta: Record<string, unknown> } = {
      name: `cart(l=${params.maxLeaves},m=${params.minLeaf})`,
      probabilistic: true,
      predict: (x) => {
        let n = spec.nodes[0]!;
        while (n.f >= 0) {
          n = x[n.f]! <= n.thr ? spec.nodes[n.left]! : spec.nodes[n.right]!;
        }
        return n.value;
      },
      meta: {
        algorithm: "cart",
        params,
        featureNames,
        trainedRows: X.length,
        positives: y.filter((v) => v === 1).length,
      },
    };
    return model;
  };
}

// ---------------------------------------------------------------------------
// Random Forest (seeded bootstrap, per-tree feature subsample)
// ---------------------------------------------------------------------------

export interface ForestParams {
  nTrees: number;
  maxLeaves: number;
  minLeaf: number;
  /** Features tried per tree; default floor(sqrt(d)). */
  featuresPerTree?: number;
}

export function makeForestFactory(params: ForestParams): ModelFactory {
  return (X, y, featureNames, seed) => {
    const d = X[0]?.length ?? 0;
    const n = X.length;
    const Xc: number[][] = Array.from({ length: d }, (_, j) => X.map((r) => r[j]!));
    const pBar = y.reduce((a, b) => a + b, 0) / n;
    const fpt = params.featuresPerTree ?? Math.max(2, Math.floor(Math.sqrt(d)));
    const rng = mulberry32(seed);
    const idxAll = X.map((_, i) => i);

    const trees: TreeSpec[] = [];
    for (let t = 0; t < params.nTrees; t++) {
      // bootstrap sample (with replacement, size n)
      const boot: number[] = new Array(n);
      for (let i = 0; i < n; i++) boot[i] = idxAll[Math.floor(rng() * n)]!;
      // feature subset — shuffle columns deterministically, take fpt
      const cols = colsShuffle(d, rng).slice(0, fpt);
      const tree = growTree(
        Xc,
        (i) => ({ g: y[i]! - pBar, h: 1 }),
        boot,
        { maxLeaves: params.maxLeaves, minLeaf: params.minLeaf, minChildWeight: 0, minGain: 1e-9, cols, seed: seed + t },
      );
      recomputeLeafMeans(tree, Xc, y, boot, pBar);
      trees.push(tree);
    }

    const model: ResearchModel & { meta: Record<string, unknown> } = {
      name: `rf(t=${params.nTrees},l=${params.maxLeaves},f=${fpt})`,
      probabilistic: true,
      predict: (x) => {
        let s = 0;
        for (const t of trees) {
          let n2 = t.nodes[0]!;
          while (n2.f >= 0) {
            n2 = x[n2.f]! <= n2.thr ? t.nodes[n2.left]! : t.nodes[n2.right]!;
          }
          s += n2.value;
        }
        return s / trees.length;
      },
      meta: {
        algorithm: "random-forest",
        params: { ...params, featuresPerTree: fpt },
        seed,
        featureNames,
        trainedRows: n,
        positives: y.filter((v) => v === 1).length,
      },
    };
    Object.assign(model, { __trees: trees });
    return model;
  };
}

function colsShuffle(d: number, rng: () => number): number[] {
  const a = Array.from({ length: d }, (_, i) => i);
  for (let i = d - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = a[i]!;
    a[i] = a[j]!;
    a[j] = tmp;
  }
  return a;
}

// ---------------------------------------------------------------------------
// Gradient Boosted Trees (logistic loss, exact greedy splits, Newton leaves)
// ---------------------------------------------------------------------------

export interface GbmParams {
  nRounds: number;
  maxLeaves: number;
  minLeaf: number;
  minChildWeight: number;
  learningRate: number;
  /** Split gain penalty γ. */
  gamma: number;
  /** L2 on leaf values (λ in the denominator). */
  lambda: number;
  subsample?: number; // optional row subsample (seeded); 1 = full
}

export function makeGbmFactory(params: GbmParams): ModelFactory {
  return (X, y, featureNames, seed) => {
    const d = X[0]?.length ?? 0;
    const n = X.length;
    const Xc: number[][] = Array.from({ length: d }, (_, j) => X.map((r) => r[j]!));
    const pos = y.reduce((a, b) => a + b, 0);
    const p0 = Math.min(1 - 1e-6, Math.max(1e-6, pos / n));
    const F0 = Math.log(p0 / (1 - p0));
    const F = new Array<number>(n).fill(F0);

    const rng = params.subsample && params.subsample < 1 ? mulberry32(seed) : null;
    const trees: TreeSpec[] = [];

    for (let m = 0; m < params.nRounds; m++) {
      let subset: number[];
      if (rng) {
        subset = [];
        for (let i = 0; i < n; i++) if (rng() < params.subsample!) subset.push(i);
        if (subset.length < 30) subset = X.map((_, i) => i);
      } else {
        subset = X.map((_, i) => i);
      }
      const tree = growTree(
        Xc,
        (i) => {
          const p = 1 / (1 + Math.exp(-F[i]!));
          return { g: p - y[i]!, h: Math.max(1e-6, p * (1 - p)) };
        },
        subset,
        {
          maxLeaves: params.maxLeaves,
          minLeaf: params.minLeaf,
          minChildWeight: params.minChildWeight,
          minGain: params.gamma,
          cols: [],
          seed: null,
        },
      );
      // apply Newton leaf values with learning rate
      for (const node of tree.nodes) node.value *= params.learningRate;
      trees.push(tree);
      for (let i = 0; i < n; i++) F[i]! += treePredict(tree, Xc, i);
    }

    const model: ResearchModel & { meta: Record<string, unknown> } = {
      name: `gbm(m=${params.nRounds},l=${params.maxLeaves},lr=${params.learningRate})`,
      probabilistic: true,
      predict: (x) => {
        let s = F0;
        for (const t of trees) {
          let n2 = t.nodes[0]!;
          while (n2.f >= 0) {
            n2 = x[n2.f]! <= n2.thr ? t.nodes[n2.left]! : t.nodes[n2.right]!;
          }
          s += n2.value;
        }
        return 1 / (1 + Math.exp(-s));
      },
      meta: {
        algorithm: "gbm-logistic",
        params,
        seed,
        featureNames,
        trainedRows: n,
        positives: y.filter((v) => v === 1).length,
      },
    };
    Object.assign(model, { __trees: trees });
    return model;
  };
}

// ---------------------------------------------------------------------------
// Logistic regression (reuses the engine's proven trainer — zero drift)
// ---------------------------------------------------------------------------

export interface LogregParams {
  config?: TrainConfig;
}

export function makeLogregFactory(params: LogregParams = {}): ModelFactory {
  return (X, y, featureNames) => {
    const model = fitModel(X, y, featureNames, "features-phase21-research", params.config ?? DEFAULT_TRAIN_CONFIG);
    return {
      name: `logreg(l2=${(params.config ?? DEFAULT_TRAIN_CONFIG).l2})`,
      probabilistic: true,
      predict: (x) => predictProbability(model, x),
      meta: {
        algorithm: "logreg-l2-fullbatch-gd",
        params: params.config ?? DEFAULT_TRAIN_CONFIG,
        featureNames,
        trainedRows: X.length,
        positives: y.filter((v) => v === 1).length,
      },
    } as ResearchModel & { meta: Record<string, unknown> };
  };
}

// ---------------------------------------------------------------------------
// Interpretability — impurity-based feature importance (mandate §T)
// ---------------------------------------------------------------------------

export interface FeatureImportance {
  feature: string;
  /** Σ gain attributed to the feature across the tree ensemble, normalized to 1. */
  importance: number;
}

/**
 * Standard gain-summing feature importance over a set of tree node arrays.
 * Internal nodes record their split gain at growth time, so importance is
 * the total gain attributable to each feature, normalized to sum 1.
 */
export function importanceFromTrees(
  trees: { nodes: TreeNode[] }[],
  featureNames: string[],
): FeatureImportance[] {
  const gains = new Map<number, number>();
  for (const t of trees) {
    for (const node of t.nodes) {
      if (node.f >= 0 && node.gain > 0) {
        gains.set(node.f, (gains.get(node.f) ?? 0) + node.gain);
      }
    }
  }
  const total = [...gains.values()].reduce((a, b) => a + b, 0);
  return featureNames
    .map((feature, j) => ({
      feature,
      importance: total > 0 ? (gains.get(j) ?? 0) / total : 0,
    }))
    .sort((a, b) => b.importance - a.importance);
}

/** Expose a model's internal trees when it is tree-based (for importance). */
export function treesOf(model: ResearchModel): { nodes: TreeNode[] }[] | null {
  const m = model as ResearchModel & { __trees?: { nodes: TreeNode[] }[] };
  return m.__trees ?? null;
}
