# Packages the SignalDesk source into a release zip.
# Excludes: hidden files/directories (VCS state, local settings, platform
# secrets — those are managed via the Keys UI), dependency and build output
# directories, caches, and previously generated archives.
#
# Run: python3 scripts/package_release.py [output.zip]
#
# Producer: Mohammad Mahdi Soltani Kiyan

import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, sys.argv[1] if len(sys.argv) > 1 else "signaldesk-v1.0-rc.zip")

EXCLUDE_DIRS = {
    # VCS / local state (hidden anyway, listed for clarity)
    ".git", ".github", ".husky", ".vscode", ".idea",
    # dependencies & build output
    "node_modules", "dist", "dist-ssr", ".vite", ".cache", "coverage",
    # python noise
    "__pycache__",
    # Phase 20 experiment data cache (datasets + registry) — reproducible
    # from scripts/phase20/, not release material (§39 release hygiene)
    ".phase20-data",
    # Phase 20.5 historical market-data archive (~50 MB of raw/normalized
    # candles + manifests + scan caches) — re-acquirable via
    # scripts/phase205/data.ts, not release material (§39)
    "data",
}
EXCLUDE_FILES = {
    ".DS_Store",
    # previously generated archives (never re-pack stale artifacts)
    "signaldesk-source-mmsk.zip",
    "signaldesk-source-mmsk.tar.gz",
}


def included(rel_parts, filename, full_path):
    if os.path.realpath(full_path) == os.path.realpath(OUT):
        return False  # never walk the archive into itself (zip bomb guard)
    if any(p in EXCLUDE_DIRS for p in rel_parts[:-1]):
        return False
    if filename in EXCLUDE_FILES:
        return False
    if filename.startswith("."):  # hidden files anywhere (.env*, .gitignore, …)
        return False
    # never pack archives (incl. copies served from public/) — stale bloat
    if filename.endswith((".zip", ".tar.gz", ".tgz")):
        return False
    return True


def main():
    count = 0
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for dirpath, dirnames, filenames in os.walk(ROOT):
            rel_dir = os.path.relpath(dirpath, ROOT)
            parts = () if rel_dir == "." else tuple(rel_dir.split(os.sep))
            for fn in sorted(filenames):
                full = os.path.join(dirpath, fn)
                rel_parts = parts + (fn,)
                if not included(rel_parts, fn, full):
                    continue
                if os.path.isfile(full) and not os.path.islink(full):
                    zf.write(full, os.path.join(*rel_parts))
                    count += 1
    size = os.path.getsize(OUT)
    print(f"wrote {os.path.basename(OUT)}: {count} files, {size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
