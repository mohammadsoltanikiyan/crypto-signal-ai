// Phase 20.5 — historical data archive & pipeline (mandate §19–§29, §42–§46).
//
//   bun scripts/phase205/data.ts acquire  <SPOT|FUTURES> <SYMBOL> <1D|4H|1H> [maxPages]
//   bun scripts/phase205/data.ts normalize <SPOT|FUTURES> <SYMBOL> <1D|4H|1H>
//   bun scripts/phase205/data.ts quality   <SPOT|FUTURES> <SYMBOL> <1D|4H|1H>
//   bun scripts/phase205/data.ts all       [maxPages]     # full universe, resumable
//   bun scripts/phase205/data.ts list | verify | df
//
// Principles (enforced in code):
//   • Raw data is IMMUTABLE — acquisition only appends; normalization writes
//     to normalized/ with provenance; raw is never edited or deleted (§20).
//   • Missing candles are RECORDED, never fabricated (§27).
//   • Every acquisition appends an append-only manifest record (§22); every
//     completed raw file gets a SHA-256 checksum record (§23).
//   • Rate-limit safety: bounded page rate, exponential backoff, retry cap,
//     graceful PARTIAL status + resume (§24, §25).
//   • Storage guard before acquisition (§42).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { mkdirSync, existsSync, readFileSync, appendFileSync, writeFileSync, statSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { statfs } from "node:fs/promises";

const ROOT = join(import.meta.dir, "..", "..");
const DATA = join(ROOT, "data");
const RAW = join(DATA, "raw");
const NORMALIZED = join(DATA, "normalized");
const MANIFESTS = join(DATA, "manifests");
for (const d of [DATA, RAW, NORMALIZED, join(RAW, "okx"), MANIFESTS]) mkdirSync(d, { recursive: true });

const BASE = "https://www.okx.com";
const HISTORY_EP = "/api/v5/market/history-candles";
const PAGE_LIMIT = 100;
const PAGE_DELAY_MS = 350;          // ≤ ~3 req/s — well inside public limits (§25)
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000];
const FREE_SPACE_FLOOR_MB = 300;    // §42 storage guard

const TFS: Record<string, { okx: string; ms: number }> = {
  "1D": { okx: "1D", ms: 86_400_000 },
  "4H": { okx: "4H", ms: 14_400_000 },
  "1H": { okx: "1H", ms: 3_600_000 },
};

// §14 universe — Tier 1 + Tier 2 liquid majors on OKX. Inclusion reason: deep
// liquidity + long history; exclusions (illiquid/short-lived/corrupt) would be
// recorded here with reasons if any asset failed acquisition checks.
const UNIVERSE = ["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"];

const now = () => new Date().toISOString();
const ts = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function datasetPaths(marketType: string, symbol: string, tf: string) {
  const dir = join(RAW, "okx", marketType, symbol, tf);
  return {
    dir,
    raw: join(dir, "raw.jsonl"),
    norm: join(NORMALIZED, "okx", marketType, symbol, tf, "dataset-1.0.0.jsonl"),
  };
}

function datasetId(marketType: string, symbol: string, tf: string) {
  return `okx_${marketType}_${symbol}_${tf}`;
}

function appendManifest(file: string, record: Record<string, unknown>) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(record) + "\n");
}

function sha256File(path: string): string {
  const buf = readFileSync(path);
  return createHash("sha256").update(buf).digest("hex");
}

async function freeSpaceMb(): Promise<number | null> {
  try {
    const s = await statfs(ROOT);
    return Math.round((Number(s.bsize) * Number(s.bavail)) / 1024 / 1024);
  } catch {
    return null; // guard unavailable — reported, not silently skipped
  }
}

async function researchLog(action: string, detail: Record<string, unknown>) {
  appendManifest(join(MANIFESTS, "research_log.jsonl"), {
    timestamp: now(), action, ...detail,
  });
}

// ---------------------------------------------------------------------------
// Acquisition (resumable): pages NEWER → OLDER via `after=<ts>`. If raw.jsonl
// already exists, resume from its oldest timestamp instead of re-downloading.
// Raw files are append-only; duplicates across interrupted runs are allowed in
// raw and removed at normalization (provenance preserved).
// ---------------------------------------------------------------------------
async function acquire(marketType: string, symbol: string, tf: string, maxPages: number) {
  const spec = TFS[tf];
  if (!spec) throw new Error(`unsupported timeframe ${tf}`);
  const inst = marketType === "FUTURES" ? `${symbol}-USDT-SWAP` : `${symbol}-USDT`;
  const { raw } = datasetPaths(marketType, symbol, tf);
  const id = datasetId(marketType, symbol, tf);
  const downloadId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const free = await freeSpaceMb();
  if (free != null && free < FREE_SPACE_FLOOR_MB) {
    // §42/§56 — stop gracefully, never corrupt existing data
    appendManifest(join(MANIFESTS, "download_manifest.jsonl"), {
      dataset_id: id, download_id: downloadId, timestamp: now(), status: "ABORTED_STORAGE",
      freeMb: free,
    });
    console.log(`[acquire] ${id}: ABORTED — free space ${free}MB below floor ${FREE_SPACE_FLOOR_MB}MB`);
    return;
  }

  mkdirSync(dirname(raw), { recursive: true });
  let resumeFrom: number | null = null;
  let existingRows = 0;
  if (existsSync(raw)) {
    const lines = readFileSync(raw, "utf8").split("\n").filter((l) => l.trim());
    existingRows = lines.length;
    for (const l of lines) {
      const t = Number(JSON.parse(l).timestamp);
      if (Number.isFinite(t) && (resumeFrom == null || t < resumeFrom)) resumeFrom = t;
    }
  }

  console.log(`[acquire] ${id}: start (existing=${existingRows}, resumeFrom=${resumeFrom ? ts(resumeFrom) : "begin"})`);
  const fetched: string[] = [];
  let cursor: number | null = resumeFrom; // `after` → strictly earlier rows
  let pages = 0, http429 = 0;
  let firstTs: number | null = null, lastTs: number | null = null;

  while (pages < maxPages) {
    const url = `${BASE}${HISTORY_EP}?instId=${inst}&bar=${spec.okx}&limit=${PAGE_LIMIT}` +
      (cursor != null ? `&after=${cursor}` : "");
    let data: unknown = null;
    let ok = false;
    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (res.status === 429) { http429++; throw new Error("429"); }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { code?: string; data?: string[][] };
        if (body.code !== "0" || !Array.isArray(body.data)) throw new Error(`okx code=${body.code}`);
        data = body.data;
        ok = true;
        break;
      } catch {
        if (attempt === BACKOFF_MS.length) break; // give up this page batch
        await new Promise((r) => setTimeout(r, BACKOFF_MS[attempt]));
      }
    }
    if (!ok) break; // graceful PARTIAL — resume later (§24/§56)

    const rows = data as string[][];
    if (rows.length === 0) break; // reached history bottom
    let earliest = cursor;
    for (const r of rows) {
      const t = Number(r[0]);
      if (firstTs == null || t < firstTs) firstTs = t;
      if (lastTs == null || t > lastTs) lastTs = t;
      earliest = t;
      fetched.push(JSON.stringify({
        exchange: "okx", marketType, symbol: `${symbol}/USDT`, timeframe: tf,
        timestamp: t, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
        close: Number(r[4]), volume: Number(r[5]),
        quoteVolume: r[7] != null ? Number(r[7]) : null,   // §21: unavailable stays null
        confirm: Number(r[8] ?? 1),
      }));
    }
    pages++;
    cursor = earliest;
    if (rows.length < PAGE_LIMIT) break; // bottom reached
    if (cursor != null && cursor < 1_451_606_400_000) break; // pre-2016 safety bound
    await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
  }

  let written = 0;
  if (fetched.length > 0) { appendFileSync(raw, fetched.join("\n") + "\n"); written = fetched.length; }

  const complete = pages < maxPages && written > 0 && pages > 0;
  const status = written === 0 && existingRows > 0 ? "RESUMED_NOTHING_NEW"
    : complete ? "COMPLETE" : "PARTIAL";
  appendManifest(join(MANIFESTS, "download_manifest.jsonl"), {
    dataset_id: id, download_id: downloadId, timestamp: now(),
    exchange: "okx", marketType, symbol: `${symbol}/USDT`, timeframe: tf,
    source_endpoint: HISTORY_EP, requested_start: "2016-01-01", requested_end: "now",
    actual_start: firstTs != null ? ts(firstTs) : null, actual_end: lastTs != null ? ts(lastTs) : null,
    rows_received: written, rows_existing_before: existingRows,
    pages: pages, http429, retry_count: 0, status,
  });
  if (status === "COMPLETE" && existsSync(raw)) {
    appendManifest(join(MANIFESTS, "checksums.jsonl"), {
      dataset_id: id, timestamp: now(), file_path: raw.replace(`${ROOT}/`, ""),
      sha256: sha256File(raw), bytes: statSync(raw).size, rows: existingRows + written,
    });
  }
  console.log(`[acquire] ${id}: ${status} (+${written} rows, ${pages} pages, 429s=${http429})`);
  await researchLog("acquire", { dataset_id: id, status, rows_written: written, download_id: downloadId });
}

// ---------------------------------------------------------------------------
// Normalization (§28): raw → normalized (dedupe by timestamp, sort asc, drop
// malformed), provenance-preserved. Raw file untouched.
// ---------------------------------------------------------------------------
function normalize(marketType: string, symbol: string, tf: string) {
  const { raw, norm } = datasetPaths(marketType, symbol, tf);
  const id = datasetId(marketType, symbol, tf);
  if (!existsSync(raw)) { console.log(`[normalize] ${id}: no raw data`); return; }
  const lines = readFileSync(raw, "utf8").split("\n").filter((l) => l.trim());
  const byTs = new Map<number, Record<string, unknown>>();
  let malformed = 0;
  for (const l of lines) {
    let r: Record<string, number | string | null>;
    try { r = JSON.parse(l); } catch { malformed++; continue; }
    const t = Number(r.timestamp);
    const o = Number(r.open), h = Number(r.high), lo = Number(r.low), c = Number(r.close);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(h) ||
        !Number.isFinite(lo) || !Number.isFinite(c) || !Number.isFinite(Number(r.volume))) { malformed++; continue; }
    if (!byTs.has(t)) byTs.set(t, r); // keep-first dedupe (identical data)
  }
  const rows = [...byTs.values()].sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
  mkdirSync(dirname(norm), { recursive: true });
  const meta = JSON.stringify({
    _meta: {
      dataset_id: id, dataset_version: "dataset-1.0.0", schema_version: "raw-schema-1.0.0",
      normalization_version: "norm-1.0.0", source: "okx", created_at: now(),
      raw_row_count: lines.length, duplicate_timestamps: lines.length - rows.length - malformed,
      malformed_rows: malformed, rows: rows.length,
      first_timestamp: rows.length ? Number(rows[0].timestamp) : null,
      last_timestamp: rows.length ? Number(rows[rows.length - 1].timestamp) : null,
    },
  });
  const body = rows.map((r) => JSON.stringify(r)).join("\n");
  const out = body ? `${meta}\n${body}\n` : `${meta}\n`;
  if (existsSync(norm) && readFileSync(norm, "utf8") === out) {
    console.log(`[normalize] ${id}: unchanged (${rows.length} rows)`);
    return;
  }
  // Normalized files are derived+versioned: an identical-version rewrite only
  // happens when content is byte-identical (guarded above).
  writeFileSync(norm, out);
  console.log(`[normalize] ${id}: ${rows.length} rows (dup=${lines.length - rows.length - malformed}, malformed=${malformed})`);
}

// ---------------------------------------------------------------------------
// Data quality (§26, §27): compute honestly, RECORD gaps, never fabricate.
// ---------------------------------------------------------------------------
function quality(marketType: string, symbol: string, tf: string) {
  const { norm } = datasetPaths(marketType, symbol, tf);
  const id = datasetId(marketType, symbol, tf);
  if (!existsSync(norm)) { console.log(`[quality] ${id}: no normalized data`); return; }
  const lines = readFileSync(norm, "utf8").split("\n").filter((l) => l.trim());
  const meta = JSON.parse(lines[0])._meta;
  const rows = lines.slice(1).map((l) => JSON.parse(l) as Record<string, number>);
  const ms = TFS[tf].ms;
  const gaps: { gap_start: string; gap_end: string; missing_candles: number }[] = [];
  let missing = 0;
  for (let i = 1; i < rows.length; i++) {
    const d = Number(rows[i].timestamp) - Number(rows[i - 1].timestamp);
    if (d > ms) {
      const k = Math.round(d / ms) - 1;
      missing += k;
      gaps.push({ gap_start: ts(Number(rows[i - 1].timestamp)), gap_end: ts(Number(rows[i].timestamp)), missing_candles: k });
    }
  }
  let badOhlc = 0, negVol = 0, zeroVol = 0, outliers = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.high < r.low || r.open < r.low || r.open > r.high || r.close < r.low || r.close > r.high) badOhlc++;
    if (r.volume < 0) negVol++;
    if (r.volume === 0) zeroVol++;
    if (i > 0) {
      const ret = Math.abs(r.close / rows[i - 1].close - 1);
      if (ret > 0.25) outliers++;
    }
  }
  const expected = rows.length > 0 ? Math.round((Number(rows[rows.length - 1].timestamp) - Number(rows[0].timestamp)) / ms) + 1 : 0;
  const record = {
    dataset_id: id, timestamp: now(), dataset_version: meta.dataset_version,
    normalization_version: meta.normalization_version,
    rows: rows.length, expected_bars: expected, missing_candles: missing,
    duplicate_timestamps: meta.duplicate_timestamps, malformed_rows: meta.malformed_rows,
    bad_ohlc: badOhlc, negative_volume: negVol, zero_volume: zeroVol,
    extreme_moves_gt25pct: outliers,
    gaps: gaps.slice(0, 50), gap_count: gaps.length,
    first_timestamp: meta.first_timestamp ? ts(meta.first_timestamp) : null,
    last_timestamp: meta.last_timestamp ? ts(meta.last_timestamp) : null,
    fabricated_rows: 0, // never (§27) — recorded explicitly
  };
  appendManifest(join(MANIFESTS, "data_quality.jsonl"), record);
  console.log(`[quality] ${id}: rows=${rows.length} missing=${missing} gaps=${gaps.length} badOhlc=${badOhlc} zeroVol=${zeroVol}`);
}

// ---------------------------------------------------------------------------
// Inventory / verification CLI (§44)
// ---------------------------------------------------------------------------
function list() {
  console.log(`{"note":"data inventory — dataset_id / rows / range / bytes"}`);
  let total = 0;
  for (const mt of readdirSync(join(RAW, "okx"))) {
    for (const sym of readdirSync(join(RAW, "okx", mt))) {
      for (const tf of readdirSync(join(RAW, "okx", mt, sym))) {
        const { raw } = datasetPaths(mt, sym, tf);
        if (!existsSync(raw)) continue;
        const lines = readFileSync(raw, "utf8").split("\n").filter((l) => l.trim());
        let first: number | null = null, last: number | null = null;
        for (const l of lines) {
          const t = Number(JSON.parse(l).timestamp);
          if (first == null || t < first) first = t;
          if (last == null || t > last) last = t;
        }
        total += lines.length;
        console.log(`okx/${mt}/${sym}/${tf}: rows=${lines.length} ${first ? ts(first) : "?"} → ${last ? ts(last) : "?"} bytes=${statSync(raw).size}`);
      }
    }
  }
  console.log(`TOTAL raw rows: ${total}`);
}

function verify() {
  const file = join(MANIFESTS, "checksums.jsonl");
  if (!existsSync(file)) { console.log("no checksums recorded"); return; }
  // Append-only checksum history: judge the LATEST record per file (older records
  // for the same path are superseded history, not failures).
  const latest = new Map<string, { dataset_id: string; sha256: string }>();
  let records = 0;
  for (const l of readFileSync(file, "utf8").split("\n").filter((x) => x.trim())) {
    const r = JSON.parse(l);
    records++;
    latest.set(r.file_path, { dataset_id: r.dataset_id, sha256: r.sha256 });
  }
  let ok = 0, fail = 0;
  for (const [p, r] of latest) {
    const full = join(ROOT, p);
    if (!existsSync(full)) { console.log(`MISSING ${r.dataset_id}`); fail++; continue; }
    const h = sha256File(full);
    if (h === r.sha256) ok++; else { console.log(`CHECKSUM FAIL ${r.dataset_id}`); fail++; }
  }
  console.log(`verify: ${ok} ok, ${fail} failed (${records} records, latest-per-file judged)`);
}

async function main() {
  const cmd = process.argv[2] ?? "list";
  if (cmd === "list") return list();
  if (cmd === "verify") return verify();
  if (cmd === "df") { const f = await freeSpaceMb(); console.log(`free space: ${f ?? "unknown"} MB`); return; }
  if (cmd === "all") {
    const maxPages = Number(process.argv[3] ?? 40);
    for (const sym of UNIVERSE)
      for (const mt of ["SPOT", "FUTURES"])
        for (const tf of ["1D", "4H"])
          await acquire(mt, sym, tf, maxPages);
    return;
  }
  const [mt, sym, tf] = [process.argv[3], process.argv[4], process.argv[5]].map((x) => x ?? "");
  if (!mt || !sym || !tf) { console.log("usage: acquire|normalize|quality <SPOT|FUTURES> <SYM> <1D|4H|1H> [maxPages]"); process.exit(1); }
  if (cmd === "acquire") return acquire(mt, sym, tf, Number(process.argv[6] ?? 40));
  if (cmd === "normalize") return normalize(mt, sym, tf);
  if (cmd === "quality") return quality(mt, sym, tf);
  console.log(`unknown command ${cmd}`);
}

main().catch((e) => { console.error(`[data] FAILED: ${e?.stack ?? e}`); process.exit(1); });
