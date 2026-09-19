// Phase 22.1 — persistent stores: model artifacts, lifecycle states, champions.
//
// Layout (isolated from research data; nothing here touches data/raw):
//   .phase221-data/
//     models/<scope>/<model_version>.json      IncModel artifacts (immutable)
//     lifecycle/<scope>/state.json             current lifecycle state (atomic)
//     lifecycle/<scope>/history.jsonl          append-only lifecycle records
//     champions/<scope>.json                   { current, prior } + lineage
//     stress/                                  SYNTHETIC INFRASTRUCTURE ONLY
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync, renameSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { IncModel, LifecycleState, LineageV2 } from "../../src/engine/research/phase22_1";

const ROOT = join(import.meta.dir, "..", "..");
export const DATA = join(ROOT, ".phase221-data");
export const MODELS_DIR = join(DATA, "models");
export const LIFECYCLE_DIR = join(DATA, "lifecycle");
export const CHAMPIONS_DIR = join(DATA, "champions");
export const STRESS_DIR = join(DATA, "stress");

for (const d of [MODELS_DIR, LIFECYCLE_DIR, CHAMPIONS_DIR, STRESS_DIR]) mkdirSync(d, { recursive: true });

// ---------------------------------------------------------------------------
// Model artifacts — immutable once written; a re-write with the same version
// and identical bytes is a no-op, a differing write is REJECTED (no overwrites).
// ---------------------------------------------------------------------------

export interface StoredModel {
  artifact: IncModel;
  lineage: LineageV2;
  scope: string;
}

function modelPath(scope: string, version: string): string {
  return join(MODELS_DIR, scope, `${version}.json`);
}

export function saveModel(m: StoredModel): { written: boolean; path: string } {
  const p = modelPath(m.scope, m.lineage.model_version);
  mkdirSync(join(MODELS_DIR, m.scope), { recursive: true });
  const bytes = JSON.stringify(m);
  if (existsSync(p)) {
    const prev = readFileSync(p, "utf8");
    if (prev === bytes) return { written: false, path: p };
    throw new Error(`MODEL_STORE_CONFLICT: ${p} exists with different content — versions are immutable`);
  }
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, p);
  return { written: true, path: p };
}

export function loadModel(scope: string, version: string): StoredModel | null {
  const p = modelPath(scope, version);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as StoredModel;
}

export function latestModelVersion(scope: string): string | null {
  const dir = join(MODELS_DIR, scope);
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir) as string[];
  const versions = names.filter((n) => n.endsWith(".json")).map((n) => n.replace(/\.json$/, "")).sort();
  return versions.length ? versions[versions.length - 1]! : null;
}

// ---------------------------------------------------------------------------
// Lifecycle states — atomic single-file state + append-only history
// ---------------------------------------------------------------------------

export function lifecyclePath(scope: string): string {
  return join(LIFECYCLE_DIR, scope, "state.json");
}
export function lifecycleHistoryPath(scope: string): string {
  return join(LIFECYCLE_DIR, scope, "history.jsonl");
}

export function loadLifecycleState(scope: string): LifecycleState | null {
  const p = lifecyclePath(scope);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as LifecycleState;
}

export function saveLifecycleState(s: LifecycleState): void {
  const dir = join(LIFECYCLE_DIR, s.scope);
  mkdirSync(dir, { recursive: true });
  const tmp = `${lifecyclePath(s.scope)}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 1));
  renameSync(tmp, lifecyclePath(s.scope));
  appendFileSync(lifecycleHistoryPath(s.scope), JSON.stringify({ at: s.updated_at, stage: s.stage, error: s.error, policy: s.policy_decision, model_version: s.model_version }) + "\n");
}

export function appendLifecycleRecord(scope: string, record: Record<string, unknown>): void {
  const dir = join(LIFECYCLE_DIR, scope);
  mkdirSync(dir, { recursive: true });
  appendFileSync(lifecycleHistoryPath(scope), JSON.stringify(record) + "\n");
}

export function lifecycleHistory(scope: string): Array<Record<string, unknown>> {
  const p = lifecycleHistoryPath(scope);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Champion registry — explicit current/prior with lineage (rollback support)
// ---------------------------------------------------------------------------

export interface ChampionState {
  scope: string;
  current: { model_version: string; dataset_version: string; promoted_at: string } | null;
  prior: { model_version: string; dataset_version: string; promoted_at: string } | null;
  history: Array<{ at: string; event: string; model_version: string | null; note: string }>;
}

export function loadChampion(scope: string): ChampionState {
  const p = join(CHAMPIONS_DIR, `${scope}.json`);
  if (!existsSync(p)) return { scope, current: null, prior: null, history: [] };
  return JSON.parse(readFileSync(p, "utf8")) as ChampionState;
}

export function saveChampion(c: ChampionState): void {
  const tmp = `${join(CHAMPIONS_DIR, c.scope)}.json.tmp`;
  writeFileSync(tmp, JSON.stringify(c, null, 1));
  renameSync(tmp, join(CHAMPIONS_DIR, `${c.scope}.json`));
}
