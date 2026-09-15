// Phase 20 — STEP 11: historical-data acquisition + inventory (mandate §16).
//
// Pages OKX's public `history-candles` endpoint (after=<oldest seen>) to build
// the longest honest candle history reachable from this environment — the
// precondition any walk-forward needs. LEGITIMATE public endpoints only; no
// credentials; no order endpoints (mandate §16/§43).
//
//   bun scripts/phase20/acquire.ts SYMBOL TIMEFRAME SPOT|FUTURES [MAXPAGES]
//
// Output: a JSON inventory to stdout (counts, first/last timestamps, gaps).
// Candles are cached under .phase20-data/ so later steps are reproducible
// without re-hitting the exchange.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const DATA_DIR = join(ROOT, ".phase20-data");

const BAR_MS: Record<string, number> = {
  "1H": 3_600_000,
  "4H": 4 * 3_600_000,
  "1D": 24 * 3_600_000,
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function okxInst(symbol: string, marketType: "SPOT" | "FUTURES"): string {
  const pair = symbol.replace("/", "-").toUpperCase();
  return marketType === "FUTURES" ? `${pair}-SWAP` : pair;
}

async function fetchPage(instId: string, bar: string, after?: number): Promise<string[][]> {
  const url =
    `https://www.okx.com/api/v5/market/history-candles?instId=${instId}&bar=${bar}&limit=100` +
    (after ? `&after=${after}` : "");
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`OKX HTTP ${res.status}`);
  const body = (await res.json()) as { code: string; data?: string[][]; msg?: string };
  if (body.code !== "0" || !body.data) throw new Error(`OKX error ${body.code}: ${body.msg}`);
  return body.data;
}

function toCandles(rows: string[][]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    const [t, o, h, l, c, v] = r.map(Number) as [number, number, number, number, number, number];
    if (![t, o, h, l, c, v].every(Number.isFinite)) continue;
    out.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
  }
  return out; // newest-first as returned; caller normalizes
}

function cachePath(symbol: string, timeframe: string, marketType: string): string {
  const inst = okxInst(symbol, marketType as "SPOT" | "FUTURES");
  return join(DATA_DIR, `${inst}_${timeframe}.json`);
}

/** Acquire the full reachable history (paginated), with a disk cache. */
export async function acquireHistory(
  symbol: string,
  timeframe: keyof typeof BAR_MS,
  marketType: "SPOT" | "FUTURES",
  maxPages = 60,
): Promise<{ candles: Candle[]; pages: number; cached: boolean }> {
  const barMs = BAR_MS[timeframe];
  if (!barMs) throw new Error(`Unsupported timeframe ${timeframe}`);
  mkdirSync(DATA_DIR, { recursive: true });
  const path = cachePath(symbol, timeframe, marketType);

  if (existsSync(path)) {
    const cached = JSON.parse(readFileSync(path, "utf8")) as { candles: Candle[]; pages: number };
    return { candles: cached.candles, pages: cached.pages, cached: true };
  }

  const instId = okxInst(symbol, marketType);
  const byTime = new Map<number, Candle>();
  let after: number | undefined;
  let pages = 0;
  for (let p = 0; p < maxPages; p++) {
    const rows = await fetchPage(instId, timeframe, after);
    const page = toCandles(rows);
    if (page.length === 0) break;
    for (const c of page) byTime.set(c.time, c); // dedupe: last write wins
    pages++;
    const oldest = Math.min(...page.map((c) => c.time));
    if (after === oldest) break; // pagination stalled
    after = oldest;
    await new Promise((r) => setTimeout(r, 250)); // polite pacing (~4 req/s max)
  }

  // Closed-candle policy at acquisition: drop the forming bar, sort ascending.
  const interval = barMs;
  const now = Date.now();
  const candles = [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .filter((c) => now >= c.time + interval);

  writeFileSync(path, JSON.stringify({ candles, pages, acquiredAt: now }, null, 1));
  return { candles, pages, cached: false };
}

/** STEP 11 inventory: counts, range, missing-bar report (mandate §16). */
export function inventory(candles: Candle[], timeframe: keyof typeof BAR_MS) {
  const barMs = BAR_MS[timeframe];
  let missing = 0;
  let largestGap = 0;
  for (let i = 1; i < candles.length; i++) {
    const d = candles[i].time - candles[i - 1].time;
    if (d > barMs) {
      const gap = Math.round(d / barMs) - 1;
      missing += gap;
      largestGap = Math.max(largestGap, gap);
    }
  }
  const dupes = candles.length - new Set(candles.map((c) => c.time)).size;
  return {
    candleCount: candles.length,
    firstTimestamp: candles[0]?.time ?? null,
    lastTimestamp: candles[candles.length - 1]?.time ?? null,
    missingBars: missing,
    largestGapBars: largestGap,
    duplicateTimestamps: dupes,
    barMs,
  };
}

async function main() {
  const symbol = process.argv[2] ?? "BTC/USDT";
  const timeframe = (process.argv[3] ?? "1D") as keyof typeof BAR_MS;
  const marketType = (process.argv[4] ?? "SPOT") === "FUTURES" ? "FUTURES" : "SPOT";
  const maxPages = Number(process.argv[5] ?? "60");

  console.error(`[p20] acquiring ${marketType} ${symbol} ${timeframe} (max ${maxPages} pages)…`);
  const { candles, pages, cached } = await acquireHistory(symbol, timeframe, marketType, maxPages);
  const inv = inventory(candles, timeframe);
  const line = JSON.stringify(
    {
      datasetScope: { symbol, exchange: "okx", marketType, timeframe },
      acquisition: { pages, cached, source: "okx public history-candles", acquiredAt: new Date().toISOString() },
      ...inv,
      firstISO: inv.firstTimestamp ? new Date(inv.firstTimestamp).toISOString() : null,
      lastISO: inv.lastTimestamp ? new Date(inv.lastTimestamp).toISOString() : null,
    },
    null,
    1,
  );
  console.log(line);
}

if (import.meta.main) main();

// Re-export for sibling scripts.
export { DATA_DIR, listCachedDatasets };

function listCachedDatasets(): string[] {
  if (!existsSync(DATA_DIR)) return [];
  return readdirSync(DATA_DIR).filter((f) => f.endsWith(".json"));
}
