import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDataRoot } from "../src/runtime/data-root.js";

test("resolves an explicitly set data root that already exists", () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-root-"));
  try {
    const root = resolveDataRoot({ explicit: directory, env: undefined, default: join(directory, "default") });
    assert.equal(root, directory);
    assert.ok(existsSync(root));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("fails loudly when an explicitly set data root does not exist", () => {
  const missing = join(tmpdir(), `automation1-missing-${Date.now()}`);
  assert.throws(
    () => resolveDataRoot({ explicit: missing, env: undefined, default: missing }),
    /does not exist/,
  );
});

test("falls back to env then default when no explicit root is set", () => {
  const existing = mkdtempSync(join(tmpdir(), "automation1-env-"));
  const fallback = mkdtempSync(join(tmpdir(), "automation1-default-"));
  try {
    assert.equal(
      resolveDataRoot({ explicit: undefined, env: existing, default: fallback }),
      existing,
    );
    assert.equal(
      resolveDataRoot({ explicit: undefined, env: undefined, default: fallback }),
      fallback,
    );
  } finally {
    rmSync(existing, { recursive: true, force: true });
    rmSync(fallback, { recursive: true, force: true });
  }
});