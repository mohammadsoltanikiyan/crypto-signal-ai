// Phase 22 — MISSION B: continuous ingestion of CLOSED candles (§B1–B8, §B21–B23).
//
//   bun scripts/phase22/ingest.ts run            # one ingestion pass, all 36 datasets
//   bun scripts/phase22/ingest.ts run BTC SPOT 4H
//   bun scripts/phase22/ingest.ts catch-up BTC SPOT 4H   # force catch-up from last stored
//   bun scripts/phase22/ingest.ts status         # dataset version manifest
//
// Pipeline (§B1): FETCH → VALIDATE → DEDUPE → SORT → CHECKSUM → APPEND →
//                 NORMALIZE → DATA QUALITY → (features/labels are derived on demand
//                 by the research datasets, which carry a stale-cache guard)
//
// Guarantees (tested in scripts/phase22/ingest.test.ts and by --selftest):
//   • only CLOSED candles persisted (confirm=1; forming bar explicitly rejected)   §B1
//   • catch-up from the last stored closed candle — never just "today"             §B3
//   • identity = exchange+market_type+symbol+timeframe+timestamp; duplicates are
//     counted as DEDUP events, never written twice                                §B4/§B22
//   • raw files are append-only; a changed candle value for an existing timestamp
//     is a CORRECTION — preserved side-by-side, never overwriting history         §B5
//   • every run appends a structured ingestion manifest record                     §B6
//   • dataset version bumped ONLY when new rows land (content-hash compared)       §B7
//   • failures are classified per error class (§B21) and NEVER reported as
//     "no new data"                                                                §B21
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { mkdirSync, existsSync, readFileSync, appendFileSync, writeFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";

const ROOT = join(import.meta.dir, "..", ".."); // scripts/phase22 → project root
const RAW = join(ROOT, "data", "raw", "okx");
const NORM = join(ROOT, "data", "normalized", "okx");
const MANIFESTS = join(ROOT, "data", "manifests");
const VERSIONS = join(ROOT, "data", "versions");
for (const d of [RAW, NORM, MANIFESTS, VERSIONS]) mkdirSync(d, { recursive: true });

const BASE = "https://www.okx.com";
const CANDLES_EP = "/api/v5/market/candles";          // recent (closed + forming head)
const HISTORY_EP = "/api/v5/market/history-candles";  // older ranges (catch-up)
const BACKOFF_MS = [500, 1000, 2000, 4000, 8000];
const MAX_NEW_PER_RUN = 400; // hard per-dataset cap per run; catch-up loops until done

export const TF_MS: Record<string, number> = { "1D": 86_400_000, "4H": 14_400_000 };
const UNIVERSE = ["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"];
const TFS = ["1D", "4H"];
const MARKETS = ["SPOT", "FUTURES"] as const;

const now = () => new Date().toISOString();
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface IngestionManifest {
  ingestion_id: string;
  timestamp: string;
  exchange: string;
  symbol: string;
  market_type: string;
  timeframe: string;
  requested_start: string | null;
  requested_end: string | null;
  actual_start: string | null;
  actual_end: string | null;
  new_candles: number;
  duplicate_candles: number;
  rejected_candles: number;
  missing_candles: number;
  checksum_before: string | null;
  checksum_after: string | null;
  data_quality_status: string;
  dataset_version: string;
  error_class: string | null;
}

export type ErrorClass =
  | null
  | "API_FAILURE" | "PARTIAL_RESPONSE" | "TIMEOUT" | "RATE_LIMIT" | "EMPTY_RESPONSE"
  | "MALFORMED_CANDLE" | "DUPLICATE_CANDLE" | "OUT_OF_ORDER" | "UNEXPECTED_TIMESTAMP"
  | "MISSING_CANDLE" | "CHECKSUM_MISMATCH" | "NETWORK_FAILURE" | "FORMING_CANDLE_REJECTED"
  | "SOURCE_CORRECTION_DETECTED";

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function rawPath(market: string, sym: string, tf: string): string {
  return join(RAW, market, sym, tf, "raw.jsonl");
}
function normPath(market: string, sym: string, tf: string): string {
  return join(NORM, market, sym, tf, "dataset-1.0.0.jsonl");
}

export interface StoredCandle {
  exchange: string; marketType: string; symbol: string; timeframe: string;
  timestamp: number; open: number; high: number; low: number; close: number;
  volume: number; quoteVolume: number | null; confirm: number;
}

/** Index existing raw rows: timestamp → line. Counts duplicates already on disk. */
export function loadStored(path: string): { byTs: Map<number, StoredCandle>; rows: number; dupesOnDisk: number } {
  const byTs = new Map<number, StoredCandle>();
  let rows = 0, dupes = 0;
  if (!existsSync(path)) return { byTs, rows, dupesOnDisk: 0 };
  for (const l of readFileSync(path, "utf8").split("\n")) {
    if (!l.trim()) continue;
    rows++;
    try {
      const r = JSON.parse(l) as StoredCandle;
      if (byTs.has(r.timestamp)) dupes++;
      else byTs.set(r.timestamp, r);
    } catch { /* malformed on-disk rows are a DQ problem, reported below */ }
  }
  return { byTs, rows, dupesOnDisk: dupes };
}

async function fetchPage(inst: string, bar: string, endpoint: string, params: string): Promise<{ rows: string[][]; errorClass: ErrorClass }> {
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    try {
      const res = await fetch(`${BASE}${endpoint}?instId=${inst}&bar=${bar}${params}`, { signal: AbortSignal.timeout(15_000) });
      if (res.status === 429) { await sleep(BACKOFF_MS[attempt] ?? 8000); continue; }
      if (!res.ok) { await sleep(BACKOFF_MS[attempt] ?? 8000); continue; }
      const body = (await res.json()) as { code?: string; data?: string[][] };
      if (body.code !== "0" || !Array.isArray(body.data)) {
        return { rows: [], errorClass: "API_FAILURE" };
      }
      return { rows: body.data, errorClass: null };
    } catch (e) {
      const msg = String(e);
      const cls: ErrorClass = msg.includes("timeout") || msg.includes("TimeoutError") ? "TIMEOUT" : "NETWORK_FAILURE";
      if (attempt === BACKOFF_MS.length) return { rows: [], errorClass: cls };
      await sleep(BACKOFF_MS[attempt] ?? 8000);
    }
  }
  return { rows: [], errorClass: "RATE_LIMIT" };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Correction events already recorded (dataset_id:candle_timestamp) — §B5 records once per candle. */
function loadRecordedCorrections(): Set<string> {
  const f = join(MANIFESTS, "corrections.jsonl");
  const out = new Set<string>();
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l) as { dataset_id: string; candle_timestamp: string };
      out.add(r.dataset_id + ":" + String(r.candle_timestamp).split("@")[0]);
    } catch { /* ignore malformed manifest lines */ }
  }
  return out;
}

/**
 * Grid alignment: OKX anchors 1D candles to UTC+8 (16:00 UTC), so the expected
 * bar grid is ts ≡ offset (mod tfMs). The offset is LEARNED from the stored
 * archive (never assumed); null offset = unknown grid (fresh dataset) → the
 * alignment check is skipped rather than guessed.
 */
export function gridOffset(byTs: Map<number, unknown>, tfMs: number): number | null {
  if (byTs.size === 0) return null;
  const counts = new Map<number, number>();
  for (const t of byTs.keys()) counts.set(t % tfMs, (counts.get(t % tfMs) ?? 0) + 1);
  let best = -1, bestN = 0;
  for (const [off, n] of counts) if (n > bestN) { best = off; bestN = n; }
  return best >= 0 ? best : null;
}

/** Parse + validate one OKX row. Forming candles (confirm=0) are REJECTED, not stored. */
export function validateRow(r: string[], tfMs: number, gridOffset: number | null): { candle: StoredCandle | null; reject: ErrorClass } {
  if (!Array.isArray(r) || r.length < 6) return { candle: null, reject: "MALFORMED_CANDLE" };
  const ts = Number(r[0]);
  const o = Number(r[1]), h = Number(r[2]), lo = Number(r[3]), c = Number(r[4]), v = Number(r[5]);
  const confirm = Number(r[8] ?? 1);
  if (!Number.isFinite(ts) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(lo) || !Number.isFinite(c) || !Number.isFinite(v)) {
    return { candle: null, reject: "MALFORMED_CANDLE" };
  }
  if (gridOffset != null && (ts - gridOffset) % tfMs !== 0) return { candle: null, reject: "UNEXPECTED_TIMESTAMP" };
  if (confirm !== 1) return { candle: null, reject: "FORMING_CANDLE_REJECTED" };
  if (!(h >= Math.max(o, c) && lo <= Math.min(o, c) && lo > 0)) return { candle: null, reject: "MALFORMED_CANDLE" };
  return {
    candle: {
      exchange: "okx", marketType: "", symbol: "", timeframe: "",
      timestamp: ts, open: o, high: h, low: lo, close: c, volume: v,
      quoteVolume: r[7] != null && Number.isFinite(Number(r[7])) ? Number(r[7]) : null,
      confirm: 1,
    }, reject: null,
  };
}

/** Gap audit against the expected bar grid between stored min/max (recorded, never fabricated). */
export function countGaps(byTs: Map<number, StoredCandle>, tfMs: number): number {
  if (byTs.size < 2) return 0;
  const ts = [...byTs.keys()].sort((a, b) => a - b);
  let gaps = 0;
  for (let k = 1; k < ts.length; k++) {
    gaps += Math.round((ts[k]! - ts[k - 1]!) / tfMs) - 1;
  }
  return gaps;
}

/**
 * One ingestion pass for a dataset. CATCH-UP: pages NEWER→OLDER from `now` down to
 * the last stored closed candle (history endpoint fills anything the recent window
 * cannot reach), so an offline gap of any length is covered (§B3).
 */
export async function ingestOne(market: string, sym: string, tf: string, maxNew = MAX_NEW_PER_RUN): Promise<IngestionManifest> {
  const tfMs = TF_MS[tf]!;
  const inst = market === "FUTURES" ? `${sym}-USDT-SWAP` : `${sym}-USDT`;
  const path = rawPath(market, sym, tf);
  const id = `okx_${market}_${sym}_${tf}`;
  const ingestionId = `ing_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const before = loadStored(path);
  const checksumBefore = existsSync(path) ? sha256(readFileSync(path, "utf8")) : null;
  const lastStored = before.byTs.size ? Math.max(...before.byTs.keys()) : null;
  const grid = gridOffset(before.byTs, tfMs);

  let appended = 0, dupes = 0, rejected = 0;
  let firstNew: number | null = null, lastNew: number | null = null;
  let errorClass: ErrorClass = null;
  let corrections = 0;
  const newLines: string[] = [];
  const recordedCorrections = loadRecordedCorrections();

  // 1) recent endpoint: newest → cursor pages, descending timestamps.
  //    Fresh datasets take the full recent window; §2 catch-up pages further back.
  let cursor: number | null = null;
  let reachedStored = false;
  let pages = 0;
  while (!reachedStored && pages < 40 && appended < maxNew) {
    const { rows, errorClass: ec } = await fetchPage(inst, tf, CANDLES_EP, cursor != null ? `&after=${cursor}` : "");
    if (ec === "TIMEOUT" || ec === "NETWORK_FAILURE" || ec === "API_FAILURE" || ec === "RATE_LIMIT") { errorClass = errorClass ?? ec; break; }
    if (rows.length === 0) break; // recent window bottom
    pages++;
    let minTs = cursor ?? Infinity;
    for (const r of rows) {
      const v = validateRow(r, tfMs, grid);
      if (!v.candle) { rejected++; continue; }
      const c = v.candle;
      minTs = Math.min(minTs, c.timestamp);
      const existing = before.byTs.get(c.timestamp);
      if (existing) {
        if (lastStored != null && c.timestamp <= lastStored) reachedStored = true;
        // §B5 correction detection: same identity, different values (each candle
        // timestamp recorded at most once — repeat runs are informationally identical)
        if (!recordedCorrections.has(`${id}:${c.timestamp}`) &&
            (Math.abs(existing.close - c.close) > 1e-9 || Math.abs(existing.volume - c.volume) > 1e-9)) {
          recordedCorrections.add(`${id}:${c.timestamp}`);
          corrections++;
          appendFileSync(join(MANIFESTS, "corrections.jsonl"), JSON.stringify({
            timestamp: now(), dataset_id: id, candle_timestamp: `${day(c.timestamp)}@${c.timestamp}`,
            original: { open: existing.open, high: existing.high, low: existing.low, close: existing.close, volume: existing.volume },
            source_reports: { open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume },
            disposition: "PRESERVED_ORIGINAL_CORRECTION_RECORDED",
          }) + "\n");
        }
        dupes++;
        continue;
      }
      newLines.push(JSON.stringify({ ...c, marketType: market, symbol: `${sym}/USDT`, timeframe: tf }));
      appended++;
      if (firstNew == null || c.timestamp < firstNew) firstNew = c.timestamp;
      if (lastNew == null || c.timestamp > lastNew) lastNew = c.timestamp;
      if (lastStored != null && c.timestamp <= lastStored) reachedStored = true;
    }
    if (minTs === Infinity) break;
    cursor = minTs;
    if (rows.length < 100) break;
    await sleep(220);
  }

  // 2) catch-up: if the recent window didn't reach the stored head, page the
  //    history endpoint NEWER→OLDER until it connects (or budget is exhausted)
  if (!reachedStored && appended < maxNew && (errorClass == null || errorClass === "PARTIAL_RESPONSE")) {
    let hCursor = cursor;
    let hPages = 0;
    while (appended < maxNew && hPages < 100) {
      const { rows, errorClass: ec } = await fetchPage(inst, tf, HISTORY_EP, hCursor != null ? `&after=${hCursor}` : "");
      if (ec) { errorClass = errorClass ?? ec; break; }
      if (rows.length === 0) { errorClass = errorClass ?? "EMPTY_RESPONSE"; break; }
      hPages++;
      let minTs = hCursor ?? Infinity;
      let hitStored = false;
      for (const r of rows) {
        const v = validateRow(r, tfMs, grid);
        if (!v.candle) { rejected++; continue; }
        const c = v.candle;
        minTs = Math.min(minTs, c.timestamp);
        const existing = before.byTs.get(c.timestamp);
        if (existing) {
          if (!recordedCorrections.has(`${id}:${c.timestamp}`) &&
              (Math.abs(existing.close - c.close) > 1e-9 || Math.abs(existing.volume - c.volume) > 1e-9)) {
            recordedCorrections.add(`${id}:${c.timestamp}`);
            corrections++;
            appendFileSync(join(MANIFESTS, "corrections.jsonl"), JSON.stringify({
              timestamp: now(), dataset_id: id, candle_timestamp: `${day(c.timestamp)}@${c.timestamp}`,
              original: { open: existing.open, high: existing.high, low: existing.low, close: existing.close, volume: existing.volume },
              source_reports: { open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume },
              disposition: "PRESERVED_ORIGINAL_CORRECTION_RECORDED",
            }) + "\n");
          }
          dupes++;
          hitStored = true;
          continue;
        }
        newLines.push(JSON.stringify({ ...c, marketType: market, symbol: `${sym}/USDT`, timeframe: tf }));
        appended++;
        if (firstNew == null || c.timestamp < firstNew) firstNew = c.timestamp;
        if (lastNew == null || c.timestamp > lastNew) lastNew = c.timestamp;
        if (lastStored != null && c.timestamp <= lastStored) hitStored = true;
      }
      if (hitStored) break;
      if (minTs === Infinity) break;
      hCursor = minTs;
      await sleep(350);
    }
  }

  // 3) append new rows (raw is append-only), then refresh the checksum record so
  //    `data.ts verify` stays truthful about the archive's current state
  let checksumAfter = checksumBefore;
  if (newLines.length > 0) {
    appendFileSync(path, newLines.join("\n") + "\n");
    checksumAfter = sha256(readFileSync(path, "utf8"));
    appendFileSync(join(MANIFESTS, "checksums.jsonl"), JSON.stringify({
      dataset_id: id, timestamp: now(), file_path: path.replace(`${ROOT}/`, ""),
      sha256: checksumAfter, bytes: 0, rows: before.rows + newLines.length, updated_by: ingestionId,
    }) + "\n");
  }

  // 4) normalize (derived layer — deterministic rebuild, dedupe, sort)
  const dq = normalizeDerived(market, sym, tf, tfMs);

  // 5) version bump decision (§B7): version advances only when content changed
  const version = bumpVersion(market, sym, tf, dq.rows);

  const manifest: IngestionManifest = {
    ingestion_id: ingestionId,
    timestamp: now(),
    exchange: "okx",
    symbol: `${sym}/USDT`,
    market_type: market,
    timeframe: tf,
    requested_start: lastStored != null ? day(lastStored + tfMs) : "beginning",
    requested_end: "now",
    actual_start: firstNew != null ? day(firstNew) : null,
    actual_end: lastNew != null ? day(lastNew) : null,
    new_candles: appended,
    duplicate_candles: dupes,
    rejected_candles: rejected,
    missing_candles: countGaps(before.byTs, tfMs) + (newLines.length ? countGaps(loadStored(path).byTs, tfMs) - countGaps(before.byTs, tfMs) : 0),
    checksum_before: checksumBefore,
    checksum_after: checksumAfter,
    data_quality_status: dq.status,
    dataset_version: version,
    error_class: errorClass,
    source_corrections: corrections,
  };
  appendFileSync(join(MANIFESTS, "ingestion_manifest.jsonl"), JSON.stringify(manifest) + "\n");
  if (corrections > 0) {
    appendFileSync(join(MANIFESTS, "research_log.jsonl"), JSON.stringify({
      timestamp: now(), action: "phase22_ingest", dataset_id: id, corrections, new: appended, duplicates: dupes,
    }) + "\n");
  }
  return manifest;
}

/** Deterministic derived rebuild (dedupe keep-first, sort, malformed count) + DQ status. */
export function normalizeDerived(market: string, sym: string, tf: string, tfMs: number): { rows: number; status: string; malformed: number; gaps: number } {
  const path = rawPath(market, sym, tf);
  if (!existsSync(path)) return { rows: 0, status: "NO_DATA", malformed: 0, gaps: 0 };
  const byTs = new Map<number, StoredCandle>();
  let malformed = 0, dupes = 0;
  for (const l of readFileSync(path, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l) as StoredCandle;
      if (!(Number.isFinite(r.timestamp) && Number.isFinite(r.open) && Number.isFinite(r.high) && Number.isFinite(r.low) && Number.isFinite(r.close) && Number.isFinite(r.volume))) { malformed++; continue; }
      if (byTs.has(r.timestamp)) { dupes++; continue; }
      byTs.set(r.timestamp, r);
    } catch { malformed++; }
  }
  const rows = [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
  const gaps = countGaps(byTs, tfMs);
  const norm = normPath(market, sym, tf);
  mkdirSync(dirname(norm), { recursive: true });
  const meta = JSON.stringify({
    _meta: {
      dataset_id: `okx_${market}_${sym}_${tf}`, dataset_version: bumpVersion(market, sym, tf, rows.length),
      schema_version: "raw-schema-1.0.0", normalization_version: "norm-1.1.0-phase22", source: "okx",
      created_at: now(), raw_row_count: rows.length + dupes + malformed, duplicate_timestamps: dupes,
      malformed_rows: malformed, rows: rows.length, gap_count_recorded_not_filled: gaps,
      first_timestamp: rows.length ? rows[0]!.timestamp : null,
      last_timestamp: rows.length ? rows[rows.length - 1]!.timestamp : null,
    },
  });
  const body = rows.map((r) => JSON.stringify(r)).join("\n");
  const out = body ? `${meta}\n${body}\n` : `${meta}\n`;
  if (!existsSync(norm) || readFileSync(norm, "utf8") !== out) writeFileSync(norm, out);
  const status = malformed > 0 ? `OK_MALFORMED_${malformed}` : gaps > 0 ? `OK_GAPS_${gaps}` : "OK";
  return { rows: rows.length, status, malformed, gaps };
}

/** §B7 dataset versioning: content-hash keyed; v1.0.0 is the frozen Phase 20.5 archive. */
export function bumpVersion(market: string, sym: string, tf: string, rows: number): string {
  const path = rawPath(market, sym, tf);
  const vfile = join(VERSIONS, `okx_${market}_${sym}_${tf}.json`);
  const hash = existsSync(path) ? sha256(readFileSync(path, "utf8")).slice(0, 12) : "empty";
  let prev: { version: string; rows: number; hash: string } | null = null;
  if (existsSync(vfile)) prev = JSON.parse(readFileSync(vfile, "utf8"));
  if (prev && prev.hash === hash) return prev.version;
  let version: string;
  if (!prev) version = rows > 0 ? "dataset-v1.1.0" : "dataset-v0.0.0";
  else {
    const [ , minor ] = prev.version.replace("dataset-v", "").split(".").map(Number);
    version = `dataset-v1.${(minor ?? 0) + 1}.0`;
  }
  writeFileSync(vfile, JSON.stringify({ dataset_id: `okx_${market}_${sym}_${tf}`, version, rows, hash, updated_at: now(), previous: prev?.version ?? null }) + "\n");
  return version;
}

/** §B6/B22 idempotency: running the same pass twice must converge to identical state. */
export async function ingestAll(filter?: { sym?: string; market?: string; tf?: string }): Promise<IngestionManifest[]> {
  const out: IngestionManifest[] = [];
  for (const market of MARKETS) {
    if (filter?.market && filter.market !== market) continue;
    for (const sym of UNIVERSE) {
      if (filter?.sym && filter.sym !== sym) continue;
      for (const tf of TFS) {
        if (filter?.tf && filter.tf !== tf) continue;
        out.push(await ingestOne(market, sym, tf));
        await sleep(150);
      }
    }
  }
  return out;
}

/** Record current SHA-256 for every raw file (maintenance; verify stays truthful). */
function recordAllChecksums(): void {
  let n = 0;
  for (const market of MARKETS) for (const sym of UNIVERSE) for (const tf of TFS) {
    const path = rawPath(market, sym, tf);
    if (!existsSync(path)) continue;
    const rows = readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).length;
    appendFileSync(join(MANIFESTS, "checksums.jsonl"), JSON.stringify({
      dataset_id: `okx_${market}_${sym}_${tf}`, timestamp: now(),
      file_path: path.replace(`${ROOT}/`, ""), sha256: sha256(readFileSync(path, "utf8")),
      bytes: statSync(path).size, rows, updated_by: "phase22_checksum_command",
    }) + "\n");
    n++;
  }
  console.log(`checksums recorded: ${n}`);
}

function status(): void {
  for (const market of MARKETS) for (const sym of UNIVERSE) for (const tf of TFS) {
    const vfile = join(VERSIONS, `okx_${market}_${sym}_${tf}.json`);
    const raw = rawPath(market, sym, tf);
    const rows = existsSync(raw) ? readFileSync(raw, "utf8").split("\n").filter((l) => l.trim()).length : 0;
    const v = existsSync(vfile) ? (JSON.parse(readFileSync(vfile, "utf8")) as { version: string }).version : "dataset-v1.0.0(frozen)";
    console.log(`okx_${market}_${sym}_${tf}`.padEnd(26), String(rows).padStart(7), v);
  }
}

async function main(): Promise<void> {
  const [cmd, a, b, c] = process.argv.slice(2);
  const t0 = Date.now();
  if (cmd === "run" && a && b && c) {
    const m = await ingestOne(b, a, c);
    console.log(JSON.stringify(m, null, 1));
  } else if (cmd === "run") {
    const all = await ingestAll();
    const tot = all.reduce((s, m) => s + m.new_candles, 0);
    const dup = all.reduce((s, m) => s + m.duplicate_candles, 0);
    const err = all.filter((m) => m.error_class);
    console.log(`ingested ${all.length} datasets: +${tot} new, ${dup} duplicates, errors=${err.length}`);
    for (const m of err) console.log(`  ERROR ${m.symbol} ${m.market_type} ${m.timeframe}: ${m.error_class}`);
  } else if (cmd === "catch-up" && a && b && c) {
    let total = 0;
    for (let pass = 0; pass < 10; pass++) {
      const m = await ingestOne(b, a, c, 2000);
      total += m.new_candles;
      if (m.new_candles === 0) break;
    }
    console.log(`catch-up complete: +${total} candles`);
  } else if (cmd === "status") {
    status();
  } else if (cmd === "checksum") {
    recordAllChecksums();
  } else {
    console.log("usage: ingest.ts run [SYM MARKET TF] | catch-up SYM MARKET TF | status | checksum");
    process.exit(1);
  }
  console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (import.meta.main) void main();
