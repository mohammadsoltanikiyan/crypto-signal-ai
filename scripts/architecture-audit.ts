import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

export interface AuditFile { path: string; content: string; }

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const CONVEX_IMPORT = /(?:from\s*|import\s*\(\s*)["'](?:convex(?:\/[^"']*)?|@convex-dev\/[^"']+)["']/;
const CONVEX_RUNTIME_CONFIG = /\b(?:ConvexProvider|ConvexReactClient|ConvexHttpClient|VITE_CONVEX_URL|CONVEX_DEPLOYMENT)\b/;

export function auditConvexIndependence(files: AuditFile[], packageJsonText: string): string[] {
  const violations: string[] = [];
  let manifest: Record<string, unknown>;
  try { manifest = JSON.parse(packageJsonText) as Record<string, unknown>; }
  catch { return ["package.json: invalid JSON"]; }

  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const deps = manifest[section];
    if (!deps || typeof deps !== "object") continue;
    for (const name of Object.keys(deps as Record<string, unknown>)) {
      if (name === "convex" || name.startsWith("@convex-dev/")) violations.push("package.json: Convex dependency " + name);
    }
  }

  for (const file of files) {
    const normalized = file.path.replaceAll("\\", "/");
    if (/^(?:convex|src\/convex)(?:\/|$)/.test(normalized)) violations.push(normalized + ": legacy Convex runtime directory");
    const extension = normalized.slice(normalized.lastIndexOf("."));
    if (!SOURCE_EXTENSIONS.has(extension)) continue;
    // The audit's own detector patterns and test fixtures intentionally mention
    // Convex APIs; they are not application runtime dependencies.
    if (normalized === "scripts/architecture-audit.ts" || /\.test\.[^.]+$/.test(normalized)) continue;
    const source = file.content
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    if (CONVEX_IMPORT.test(source)) violations.push(normalized + ": Convex runtime import");
    if (CONVEX_RUNTIME_CONFIG.test(source)) violations.push(normalized + ": Convex client/deployment configuration");
  }
  return violations.sort();
}

async function collectFiles(root: string, directory: string): Promise<AuditFile[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const result: AuditFile[] = [];
  for (const entry of entries) {
    if (["node_modules", ".git", "dist"].includes(entry.name)) continue;
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await collectFiles(root, absolute));
    else if (SOURCE_EXTENSIONS.has(absolute.slice(absolute.lastIndexOf(".")))) {
      result.push({ path: relative(root, absolute), content: await readFile(absolute, "utf8") });
    }
  }
  return result;
}

async function main() {
  const root = resolve(process.cwd());
  const manifest = await readFile(join(root, "package.json"), "utf8");
  const files: AuditFile[] = [{ path: "package.json", content: manifest }];
  for (const directory of ["src", "server", "scripts"]) {
    try { files.push(...await collectFiles(root, join(root, directory))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const violations = auditConvexIndependence(files, manifest);
  if (violations.length) {
    console.error("Convex independence audit FAILED:");
    for (const violation of violations) console.error(" - " + violation);
    process.exitCode = 1;
    return;
  }
  console.log("Convex independence audit passed across " + files.length + " source/manifest files.");
}

if (import.meta.main) void main();
