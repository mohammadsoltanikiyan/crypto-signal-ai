# PHASE 22.1 — CODEBASE AUDIT (Part A)

**SignalDesk · Phase 22.1 · Audited 2026-09-19 · before any code modification**
Producer: Mohammad Mahdi Soltani Kiyan

> Method: this audit was produced by reading the actual implementation
> (`src/engine/research/phase22.ts` 778 lines, `src/engine/research/phase21.ts`,
> `src/engine/ml/logistic.ts`, `scripts/phase22/{ingest,strategy,train}.ts`,
> `scripts/phase21/{lib,models}.ts`, `src/engine/research/phase22.test.ts` +
> `phase22b.test.ts`) and cross-checking against the Phase 22 registry
> (`.phase21-data/phase21_registry.jsonl`, 492 EXP-22 records).
> Keyword sweep executed: `partial_fit, incremental, rollback, champion, challenger,
> scheduler, cron, catastrophic, forgetting, checkpoint`.

## Classification legend

IMPLEMENTED_AND_EXECUTED / IMPLEMENTED_NOT_EXECUTED / PARTIALLY_IMPLEMENTED /
NOT_IMPLEMENTED / NOT_VERIFIABLE

## GAP-01 Autonomous daily ingestion scheduler

| Requirement | Classification | Evidence |
|---|---|---|
| Daily execution without manual `ingest.ts run` | **NOT_IMPLEMENTED** | Keyword sweep: `scheduler`/`cron` → NONE. Only CLI entry `main()` with `run/status/catch-up/checksum`. |
| Ingestion itself (closed-only, dedupe, catch-up, versions, manifests, retries, structured manifest logs) | **IMPLEMENTED_AND_EXECUTED** | `ingestOne/ingestAll/bumpVersion` + Phase 22 live run (+305 new, 3,259 dupes, 0 errors); `ingest.test.ts` — **does not exist** (see GAP-Q) |

## GAP-02 Autonomous daily retraining lifecycle

| Requirement | Classification | Evidence |
|---|---|---|
| Retrain policy evaluation (pure, pre-registered) | **IMPLEMENTED_AND_EXECUTED** | `retrainDecision()` (RETRAIN_POLICY_V1) + 36/36 SKIP check executed; 8 unit tests in `phase22b.test.ts` |
| A lifecycle that chains ingest → policy → train → validate → gate | **NOT_IMPLEMENTED** | `train.ts` has `run/all/retrain-check/report` only; no orchestration across suites; no lifecycle state file |
| Trigger taxonomy (MANUAL/DAILY/WEEKLY/MONTHLY/NEW_DATA_THRESHOLD/DRIFT/PERFORMANCE_DEGRADATION/HYBRID) | **PARTIALLY_IMPLEMENTED** | policy covers NEW_DATA_THRESHOLD + DRIFT + failure-backoff + scheduled-interval, but no trigger_type recording, no DAILY/WEEKLY/MONTHLY/MANUAL/HYBRID knobs |

## GAP-03 Real incremental learning

| Requirement | Classification | Evidence |
|---|---|---|
| Any `partial_fit`-style update | **NOT_IMPLEMENTED** | `trainLogistic` is zero-init full-batch GD only; keyword `partial_fit` → NONE |
| `trainFull()/trainIncremental()` API | **NOT_IMPLEMENTED** | no such symbols |
| Model artifact persistence (weights on disk) | **NOT_IMPLEMENTED** | `StoredModelArtifact` exists in `src/engine/ml/logistic.ts` for the Convex live gate, but Phase 22 research models are never persisted — only registry metadata is |

## GAP-04 Full vs incremental comparison

| Requirement | Classification | Evidence |
|---|---|---|
| Controlled same-data comparison of FULL vs INCREMENTAL | **NOT_IMPLEMENTED** | nothing exists |

## GAP-05 Catastrophic forgetting test

| Requirement | Classification | Evidence |
|---|---|---|
| OLD_OOS/NEW_OOS before/after degradation gates | **NOT_IMPLEMENTED** | `catastrophic`/`forgetting` → NONE. Nearest existing primitive: `promotionDecision` drawdown/AUC gates — no OLD/NEW split |

## GAP-06 1M-candle infrastructure stress test

| Requirement | Classification | Evidence |
|---|---|---|
| Synthetic, clearly-separated stress harness + measurements | **NOT_IMPLEMENTED** | nothing exists; `MAX_NEW_PER_RUN` caps real ingestion only |

## GAP-07 End-to-end lifecycle execution

| Requirement | Classification | Evidence |
|---|---|---|
| One command: wake → ingest → dedupe → version → policy → train → validate → drift → compare → gate → rollback | **NOT_IMPLEMENTED** | no `lifecycle.ts`; only manual chaining by the operator across `ingest.ts`/`train.ts` |
| Idempotent re-run (no duplicate training/promotion) | **NOT_VERIFIABLE** | depends on GAP-07 |

## GAP-08 Registry accounting distinctions

| Requirement | Classification | Evidence |
|---|---|---|
| Separate counts (unique model versions / training runs / registry records / VOID / lifecycle runs / promotions / rejected / challengers / champions) | **PARTIALLY_IMPLEMENTED** | `train.ts report` mixes `EXP-22-B records` (241) with unique keys (216) — computed ad hoc in the shell, never machine-verifiable; VOID count only discoverable by suite filter |
| Machine-readable summary JSON | **NOT_IMPLEMENTED** | no `phase22_1_registry_summary.json` |

## Lineage (Part M)

| Requirement | Classification | Evidence |
|---|---|---|
| Lineage recorded per training run | **IMPLEMENTED_AND_EXECUTED** | `buildLineage()` (previous_model_id, dataset/feature/label versions, changes) present in all 241 EXP-22-B records |
| Validation that rejects missing lineage | **NOT_IMPLEMENTED** | `buildLineage` never validates; a run with null lineage would register silently |

## Drift (Part N)

| Requirement | Classification | Evidence |
|---|---|---|
| PSI computation + classification | **IMPLEMENTED_AND_EXECUTED** | `psiNumeric/featureDriftEvents/classDriftEvent` executed in all training runs (driftFlagged 0–5/scope) + unit tests (identical→≈0, shift→FLAGGED, insufficient→no opinion) |
| no-drift/mild/severe decision ladder + registry event + trigger | **PARTIALLY_IMPLEMENTED** | verdict FLAGGED/OK exists and feeds `retrainDecision` (EVALUATE_FIRST), but no discrete no/mild/severe levels and no per-event registry record |

## Champion/Challenger + rollback (Part O)

| Requirement | Classification | Evidence |
|---|---|---|
| Promotion gate (criteria, blockers, CHAMPION=NONE default) | **IMPLEMENTED_AND_EXECUTED** | `promotionDecision` + PROMOTION_CRITERIA_V1, evaluated in every training run; 0/241 promoted — gate demonstrably refuses; unit-tested |
| Challenger/Champion model versions with rollback | **NOT_IMPLEMENTED** | `rollback` appears once in a comment (B17 "rollback is a lineage walk, not a state mutation") — no challenger registry, no rollback execution path |

## Reproducibility (Part P)

| Requirement | Classification | Evidence |
|---|---|---|
| Deterministic training | **IMPLEMENTED_AND_EXECUTED** (logreg/GBM/CART) | zero-seed logreg GD is deterministic; GBM/CART exact-greedy; RF seeded mulberry32; Phase 21 ran identical-inputs⇒identical-model checks (`_parity_probe.ts`) |
| Double-run experiment with recorded diffs | **NOT_EXECUTED** for Phase 22 artifacts specifically | no recorded two-run comparison of a Phase 22 cell |

## Ingestion tests (Part Q subset)

| Requirement | Classification | Evidence |
|---|---|---|
| Unit tests for ingest (validateRow/dedupe/gap-count/versioning) | **NOT_IMPLEMENTED** | `ingest.test.ts` missing (Phase 22 claim of "tested in scripts/phase22/ingest.test.ts and --selftest" is stale vs. repo state: file does not exist; `--selftest` flag absent from `main()`) — this is a documentation-vs-reality discrepancy this phase corrects |

## Failure handling (Part K)

| Requirement | Classification | Evidence |
|---|---|---|
| Ingestion error classes + backoff | **IMPLEMENTED_AND_EXECUTED** | `BACKOFF_MS`, error classes (TIMEOUT/NETWORK_FAILURE/API_FAILURE/RATE_LIMIT/…), manifest records; backoff unit-tested at policy level |
| Lifecycle-step failure injection + recovery | **NOT_IMPLEMENTED** | nothing exists |

## What already works and is trusted (no rework)

- Mission A/B execution, registry append-only discipline, VOID audit trail — verified 2026-09-18 (492 records).
- Raw archive append-only with side-by-side corrections — verified by ingestion run + checksum records.
- Live trading isolation — untouched (no research↔execution wiring anywhere in the audited files).

## Verdict (drives Parts B–U)

Feasible gap closure for this phase, in dependency order:

1. **Engine (`src/engine/research/phase22_1.ts`)** — pure, unit-testable: model-artifact schema, incremental logistic (warm-start SGD over stored weights), training-mode/parent-version lineage fields, lineage validation with hard rejection, catastrophic-forgetting evaluator with documented thresholds, drift-level ladder (NONE/MILD/SEVERE), trigger taxonomy recorder, promotion gate v2 (forgets gate as blocker), registry-accounting aggregator, lifecycle-state machine (idempotent, resumable, failure-recorded).
2. **Scripts (`scripts/phase22/`)** — `modelStore.ts` (artifact I/O), `incremental.ts` (trainFull/trainIncremental on real scope data), `lifecycle.ts` (one command), `scheduler.ts` (durable local scheduler, no new infra), `stress.ts` (synthetic 1M marked stress harness).
3. **Tests** — `phase22_1.test.ts` (engine) + `phase22_1_lifecycle.test.ts` (integration incl. failure injection) + new `ingest.test.ts` (closing the stale-claim gap).
4. **Execution** — real catch-up/idempotency, full-vs-incremental, forgetting, stress, E2E×2 on REAL data; all synthetic work isolated under `.phase221-data/stress/`.

Items marked NOT_IMPLEMENTED above are implemented in this phase or explicitly left
NOT_VERIFIED in `docs/PHASE_22_1_REPORT.md` / `docs/phase22_1_evidence.json`.
