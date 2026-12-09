"""Mutation check: break each new guard on purpose, confirm the RIGHT test fails.

A test that passes is not evidence the guard is load-bearing -- only a test that
goes red when the guard is removed is. Binary-safe reads because
scripts/core/memory-index.js carries a deliberate NUL byte.

Usage: python -X utf8 test/manual/_mutate-check.py
"""
import io, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

MUTATIONS = [
    (
        "shouldSkip drops the retired-snapshot rule",
        "scripts/core/memory-file-scanner.js",
        b"  if (RETIRED_SNAPSHOT_RE.test(first)) return true;",
        b"  if (false && RETIRED_SNAPSHOT_RE.test(first)) return true;",
        "test/memory-file-scanner.test.js",
    ),
    (
        "watcher ignore stops consulting shouldSkip",
        "scripts/core/memory-file-scanner.js",
        b"    if (shouldSkip(norm)) return true;",
        b"    if (false && shouldSkip(norm)) return true;",
        "test/memory-file-scanner.test.js",
    ),
    (
        "post-rebuild compaction hand-back removed",
        "scripts/core/memory-index.js",
        b"          this.compactIfDue().catch((e) => {",
        b"          (async () => {}) && ((e) => {",
        "test/memory-index-compaction.test.js",
    ),
    (
        "idle-sync compaction flush removed",
        "scripts/core/memory-index.js",
        b"      await this.compactIfDue();\r\n      return;",
        b"      return;",
        "test/memory-index-compaction.test.js",
    ),
]


def run(testfile):
    p = subprocess.run(
        ["npx.cmd", "tsx", "--test", testfile],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    out = p.stdout or ""
    failed = [l.strip() for l in out.splitlines() if l.strip().startswith("not ok")]
    return p.returncode, failed


ok = True
for name, relpath, old, new, testfile in MUTATIONS:
    path = os.path.join(ROOT, relpath)
    with open(path, "rb") as f:
        original = f.read()
    if old not in original:
        print("SKIP  %-48s (anchor not found)" % name)
        ok = False
        continue
    try:
        with open(path, "wb") as f:
            f.write(original.replace(old, new, 1))
        code, failed = run(testfile)
    finally:
        with open(path, "wb") as f:
            f.write(original)
    if code == 0:
        print("BAD   %-48s guard removed and the suite STAYED GREEN" % name)
        ok = False
    else:
        print("GOOD  %-48s -> %s" % (name, "; ".join(failed[:3]) or "failed"))

# Prove the restore worked: everything must be green again.
print("")
for testfile in ("test/memory-file-scanner.test.js", "test/memory-index-compaction.test.js"):
    code, failed = run(testfile)
    print("%-52s restored: %s" % (testfile, "GREEN" if code == 0 else "STILL RED " + str(failed)))
    if code != 0:
        ok = False

sys.exit(0 if ok else 1)
