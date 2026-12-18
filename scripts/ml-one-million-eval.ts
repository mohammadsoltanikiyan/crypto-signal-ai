import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Candle } from "../src/engine/indicators";
import { runSegmentedIsolatedMlResearch } from "../src/engine/ml/research";

const DATA_ROOT = process.env.ONE_MILLION_DATA_DIR ?? "artifacts";
const OUTPUT_DIR = process.env.ONE_MILLION_REPORT_DIR ?? "artifacts/report";
const BAR_MS = 15 * 60_000;
const MIN_SEGMENT_BARS = 1_000;
const EXPECTED_TOTAL = Number(process.env.ML_EXPECTED_TOTAL ?? 1_000_000);
const EXPECTED_SYMBOLS = Number(process.env.ML_EXPECTED_SYMBOLS ?? 5);
const EXPECTED_PER_SYMBOL = EXPECTED_TOTAL / EXPECTED_SYMBOLS;
const TUNE_TRAIN_CONFIGS = process.env.ML_TUNE_TRAIN_CONFIGS === "true";
const TRAIN_CONFIG_CANDIDATES = [
  { l2: 0.01, lr: 0.1, epochs: 2_000 },
  { l2: 0.001, lr: 0.1, epochs: 2_000 },
  { l2: 0.1, lr: 0.1, epochs: 2_000 },
  { l2: 1, lr: 0.1, epochs: 2_000 },
];

async function findManifest(dir: string): Promise<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      try { return await findManifest(path); } catch { /* continue */ }
    }
    if (entry.isFile() && entry.name === "manifest.json") return path;
  }
  throw new Error("ONE_MILLION_MANIFEST_NOT_FOUND");
}

function readCandles(text: string): Candle[] {
  const rows: Candle[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as Record<string, unknown>;
    rows.push({
      time: Number(row.time), open: Number(row.open), high: Number(row.high),
      low: Number(row.low), close: Number(row.close), volume: Number(row.volume),
    });
  }
  return rows;
}

async function main(): Promise<void> {
  const manifestPath = await findManifest(DATA_ROOT);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    targetTotal: number;
    collectedTotal: number;
    timeframe: string;
    symbols: Array<{ symbol: string; target: number; collected: number; file: string; audit: Record<string, unknown> }>;
  };
  if (manifest.targetTotal !== EXPECTED_TOTAL || manifest.collectedTotal !== EXPECTED_TOTAL || manifest.timeframe !== "15m") {
    throw new Error("ML_ARTIFACT_SCOPE_MISMATCH");
  }
  if (manifest.symbols.length !== EXPECTED_SYMBOLS || manifest.symbols.some(s => s.target !== EXPECTED_PER_SYMBOL || s.collected !== EXPECTED_PER_SYMBOL)) {
    throw new Error("ML_SYMBOL_ALLOCATION_MISMATCH");
  }

  const symbols: unknown[] = [];
  let segmentCount = 0;
  let segmentFailures = 0;
  for (const entry of manifest.symbols) {
    const filePath = join(manifestPath.substring(0, manifestPath.lastIndexOf("/")), entry.file);
    const candles = readCandles(await readFile(filePath, "utf8"));
    if (candles.length !== EXPECTED_PER_SYMBOL) throw new Error(`CANDLE_COUNT_MISMATCH:${entry.symbol}:${candles.length}`);

    const result = runSegmentedIsolatedMlResearch(candles, {
      exchange: "binance",
      sourceExchange: "binance",
      symbol: entry.symbol,
      timeframe: "15m",
      marketType: "SPOT",
      barMs: BAR_MS,
    }, MIN_SEGMENT_BARS, TUNE_TRAIN_CONFIGS ? {
      trainConfigCandidates: TRAIN_CONFIG_CANDIDATES,
      innerValidationFraction: 0.2,
    } : undefined);

    const segments = result.segmentResults.map(({ segment, candidate, error }) => {
      segmentCount++;
      if (!candidate || error) segmentFailures++;
      return {
        segment,
        error,
        training: candidate ? {
          candidates: candidate.training.candidates,
          datasetRows: candidate.training.datasetRows,
          trainRows: candidate.training.trainRows,
          validationRows: candidate.training.validationRows,
          purgedRows: candidate.training.purgedRows,
          validationStatus: candidate.training.validationStatus,
          metrics: candidate.training.metrics,
          walkForward: candidate.training.walkForward,
          economicEvaluation: candidate.training.economicEvaluation,
        } : null,
        restrictions: candidate?.restrictions ?? null,
      };
    });

    symbols.push({
      symbol: entry.symbol,
      candles: candles.length,
      sourceAudit: entry.audit,
      partition: result.partition,
      segments,
      restrictions: result.restrictions,
    });
    console.log(JSON.stringify({
      symbol: entry.symbol,
      candles: candles.length,
      gaps: result.partition.gapIntervals,
      segments: result.partition.segments.length,
      failedSegments: segments.filter((s: any) => s.error).length,
    }));
  }

  const report = {
    status: segmentFailures === 0 ? "COMPLETED_RESEARCH_ONLY" : "COMPLETED_WITH_SEGMENT_FAILURES",
    createdAt: new Date().toISOString(),
    artifact: {
      targetTotal: manifest.targetTotal,
      collectedTotal: manifest.collectedTotal,
      timeframe: manifest.timeframe,
      symbols: manifest.symbols.map(s => s.symbol),
    },
    policy: {
      gapHandling: "hard segment boundary; no synthetic candles; no cross-gap windows or labels",
      minSegmentBars: MIN_SEGMENT_BARS,
      segmentsCombined: false,
      modelsPromoted: false,
      usedBySignalScoring: false,
      liveTradingAuthority: false,
    },
    totals: {
      inputCandles: manifest.collectedTotal,
      symbols: manifest.symbols.length,
      segments: segmentCount,
      failedSegments: segmentFailures,
    },
    symbols,
  };

  await mkdir(OUTPUT_DIR, { recursive: true });
  await writeFile(join(OUTPUT_DIR, "candle-evaluation.json"), JSON.stringify(report, null, 2));
  await writeFile(join(OUTPUT_DIR, "candle-evaluation.md"), [
    `# ${EXPECTED_TOTAL.toLocaleString("en-US")}-candle ML research evaluation`,
    "",
    `- Status: ${report.status}`,
    `- Input candles: ${manifest.collectedTotal.toLocaleString("en-US")}`,
    `- Symbols: ${manifest.symbols.length}`,
    `- Independent contiguous segments: ${segmentCount}`,
    `- Failed segments: ${segmentFailures}`,
    "- Production activation: DENIED",
    "- Model promotion: DENIED",
    "",
    ...symbols.flatMap((item: any) => [
      `## ${item.symbol}`,
      `- Candles: ${item.candles.toLocaleString("en-US")}`,
      `- Gap intervals: ${item.partition.gapIntervals}`,
      `- Segments evaluated: ${item.segments.length}`,
      `- Failed segments: ${item.segments.filter((s: any) => s.error).length}`,
      "",
      ...item.segments.map((s: any) => `- ${s.segment.firstTime}–${s.segment.lastTime}: ${s.error ?? `rows=${s.training.datasetRows}, OOS AUC=${s.training.metrics.rocAuc}, WF=${(s.training.walkForward ? "APPLIED" : "NOT_APPLIED")}`}`),
      "",
    ]),
  ].join("\n"));
  console.log(`Wrote ${join(OUTPUT_DIR, "candle-evaluation.json")}`);
  if (segmentFailures > 0) process.exitCode = 1;
}

await main();
