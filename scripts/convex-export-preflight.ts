#!/usr/bin/env bun
/**
 * Read-only preflight for a Convex CLI export directory.
 *
 * Run after: bunx convex export --prod --path ./artifacts/convex-export/
 * This script never connects to Convex/PostgreSQL and never writes imported data.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface TableReport {
  table: string;
  count: number;
  duplicateIds: number;
  invalidDocuments: number;
  anonymousUsers?: number;
}

export interface ExportReport {
  ok: boolean;
  tables: TableReport[];
  errors: string[];
  warnings: string[];
  totalDocuments: number;
}

const REQUIRED_TABLES = [
  "users",
  "watchlist",
  "signals",
  "adaptiveWeights",
  "mlModels",
  "paperAccounts",
  "paperPositions",
  "paperFills",
  "actionLog",
  "systemEvents",
  "aiAnalyses",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function inspectTableLines(table: string, lines: string[]): TableReport {
  const ids = new Set<string>();
  let duplicateIds = 0;
  let invalidDocuments = 0;
  let anonymousUsers = 0;
  let count = 0;

  for (const line of lines) {
    if (!line.trim()) continue;
    count += 1;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed) || typeof parsed._id !== "string" ||
          typeof parsed._creationTime !== "number" ||
          !Number.isFinite(parsed._creationTime)) {
        invalidDocuments += 1;
        continue;
      }
      if (ids.has(parsed._id)) duplicateIds += 1;
      ids.add(parsed._id);
      if (table === "users" && parsed.isAnonymous === true) anonymousUsers += 1;
    } catch {
      invalidDocuments += 1;
    }
  }

  return {
    table,
    count,
    duplicateIds,
    invalidDocuments,
    ...(table === "users" ? { anonymousUsers } : {}),
  };
}

export async function inspectExport(root: string): Promise<ExportReport> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const tables: TableReport[] = [];
  let entries: string[];\n  let storagePresent = false;

  try {
    entries = await readdir(root, { withFileTypes: true }).then((items) =>
      items.filter((item) => item.isDirectory() && !item.name.startsWith("_"))
        .map((item) => item.name).sort(),
    );
  } catch {
    return {
      ok: false,
      tables: [],
      errors: [`Export directory is missing or unreadable: ${root}`],
      warnings,
      totalDocuments: 0,
    };
  }

  for (const table of entries) {
    const file = join(root, table, "documents.jsonl");
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      errors.push(`Missing documents.jsonl for table '${table}'.`);
      continue;
    }
    tables.push(inspectTableLines(table, raw.split(/\\r?\\n/)));
  }

  const present = new Set(tables.map((table) => table.table));
  for (const required of REQUIRED_TABLES) {
    if (!present.has(required)) errors.push(`Required application table missing: '${required}'.`);
  }

  for (const table of tables) {
    if (table.duplicateIds > 0) errors.push(`Table '${table.table}' contains duplicate _id values.`);
    if (table.invalidDocuments > 0) errors.push(`Table '${table.table}' contains invalid JSONL documents or missing Convex metadata.`);
  }

  const users = tables.find((table) => table.table === "users");
  if (users?.anonymousUsers) {
    warnings.push(`${users.anonymousUsers} anonymous user record(s) require an explicit owner-approved identity policy.`);
  }
  if (storagePresent) {
    warnings.push("File storage export detected; storage migration is not handled by this preflight.");
  }

  return {
    ok: errors.length === 0,
    tables,
    errors,
    warnings,
    totalDocuments: tables.reduce((sum, table) => sum + table.count, 0),
  };
}

async function main() {
  const root = process.argv[2];
  if (!root || root === "--help" || root === "-h") {
    process.stdout.write("Usage: bun run scripts/convex-export-preflight.ts <export-directory>\\n");
    process.exitCode = root ? 0 : 2;
    return;
  }
  const report = await inspectExport(root);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\\n`);
  if (!report.ok) process.exitCode = 1;
}

if (import.meta.main) await main();
