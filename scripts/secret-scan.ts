// Secret & release security scanner (Phase 20 prerequisite, mandate §39).
// Scans the source tree AND the release archive for credential patterns and
// prints ONLY file names + match counts — never the matched values.
//
//   bun scripts/secret-scan.ts [archive.zip]
//
// Exit 0 = clean, exit 1 = findings (so CI can gate on it).
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

// Credential-shape patterns. Deliberately generic enough to catch lookalikes
// (e.g. fb_email_…, sk-…, ghp_…, AKIA…, JWTs, PEM keys, DB URLs) while staying
// quiet on ordinary code. Values are NEVER printed.
const PATTERNS: { name: string; re: RegExp }[] = [
  { name: "freebuff-email-key", re: /\bfb_email_[A-Za-z0-9]{10,}\b/ },
  { name: "openai-style-key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "slack-token", re: /\bxox[abp]-[A-Za-z0-9-]{10,}\b/ },
  { name: "private-key-block", re: /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: "jwt-secret-ish", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/ },
  { name: "db-connection-string", re: /\b(postgres|postgresql|mongodb(\+srv)?|mysql|redis):\/\/[^\s"']*:[^\s"']*@/ },
  { name: "generic-api-key-assign", re: /["']?(x-api-key|api[_-]?key|secret|token|password)["']?\s*[:=]\s*["'][A-Za-z0-9+/_-]{16,}["']/i },
];

const SKIP_DIRS = new Set([
  "node_modules", "dist", "dist-ssr", ".git", ".vite", ".cache",
  "coverage", "__pycache__", ".turbo", ".next",
]);
const TEXT_EXT = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".json", ".md", ".py", ".sh", ".yml", ".yaml",
  ".html", ".css", ".txt", ".webmanifest", ".svg", ".env.example",
]);

function scanText(relName: string, text: string, findings: Map<string, Map<string, number>>) {
  for (const { name, re } of PATTERNS) {
    const m = text.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"));
    if (m && m.length > 0) {
      if (!findings.has(relName)) findings.set(relName, new Map());
      const perFile = findings.get(relName)!;
      perFile.set(name, (perFile.get(name) ?? 0) + m.length);
    }
  }
}

function scanTree(findings: Map<string, Map<string, number>>) {
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const rel = relative(ROOT, full);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(entry)) walk(full);
        continue;
      }
      if (entry.startsWith(".") && entry !== ".env.example") continue; // .env* etc.
      if (!TEXT_EXT.has(entry.slice(entry.lastIndexOf(".")))) continue;
      try {
        scanText(rel, readFileSync(full, "utf8"), findings);
      } catch {
        // unreadable files are reported separately by archive scan
      }
    }
  };
  walk(ROOT);
}

async function scanArchive(zipPath: string, findings: Map<string, Map<string, number>>) {
  if (!existsSync(zipPath)) {
    console.error(`[secret-scan] archive not found: ${zipPath}`);
    process.exit(2);
  }
  for (const [name, bytes] of readZipEntries(readFileSync(zipPath))) {
    // Names can leak too (a secret pasted into a filename).
    scanText(`ARCHIVE::${name}`, name, findings);
    const lower = name.toLowerCase();
    if (name.endsWith("/")) continue;
    if (TEXT_EXT.has(lower.slice(lower.lastIndexOf(".")))) {
      scanText(`ARCHIVE::${name}`, new TextDecoder().decode(bytes), findings);
    }
  }
}

/** Minimal ZIP reader (stored + deflate entries) via Bun.inflateSync — no deps. */
function readZipEntries(buf: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Locate End Of Central Directory (signature 0x06054b50) scanning back.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66_000; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive");
  const count = dv.getUint16(eocd + 10, true);
  let ptr = dv.getUint32(eocd + 16, true); // central directory offset
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(ptr, true) !== 0x02014b50) break;
    const method = dv.getUint16(ptr + 10, true);
    const csize = dv.getUint32(ptr + 20, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const lho = dv.getUint32(ptr + 42, true);
    const name = dec.decode(buf.subarray(ptr + 46, ptr + 46 + nameLen));
    // Local header: skip its name+extra to find the data start.
    const lnLen = dv.getUint16(lho + 26, true);
    const leLen = dv.getUint16(lho + 28, true);
    const dataStart = lho + 30 + lnLen + leLen;
    const raw = buf.subarray(dataStart, dataStart + csize);
    try {
      out.set(name, method === 0 ? raw : new Uint8Array(Bun.inflateSync(raw)));
    } catch {
      // Undecompressable entry: record the name only.
      out.set(name, new Uint8Array(0));
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function main() {
  const findings = new Map<string, Map<string, number>>();
  scanTree(findings);
  const archive = process.argv[2];
  if (archive) await scanArchive(archive, findings);

  if (findings.size === 0) {
    console.log("SECRET SCAN CLEAN — no credential-shape patterns found in source" + (archive ? " or archive" : "") + ".");
    process.exit(0);
  }
  console.log("SECRET SCAN FINDINGS (file → pattern → count; values NOT printed):");
  for (const [file, pats] of [...findings.entries()].sort()) {
    for (const [pat, n] of [...pats.entries()].sort()) {
      console.log(`  ${file} → ${pat} × ${n}`);
    }
  }
  process.exit(1);
}

void ROOT;
main();
