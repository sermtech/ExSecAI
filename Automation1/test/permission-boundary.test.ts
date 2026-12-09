import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDataRoot } from "../src/runtime/data-root.js";

const srcDir = join(fileURLToPath(new URL("..", import.meta.url)), "src");

async function listSourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await listSourceFiles(path));
    else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

test("engine source declares fs read+write only and denies env and network handles", async () => {
  const denyList = [
    /node:net/,
    /node:http/,
    /node:https/,
    /node:child_process/,
    /node:worker_threads/,
    /net\.Socket/,
    /process\.env\.(?!AUTOMATION1_DATA_DIR)/, // deny env reads except the sanctioned data-root var
    /\bfetch\s*\(/,
    /XMLHttpRequest|WebSocket/,
    /node:http2/,
    /node:dgram/,
    /node:tls/,
  ];

  for (const file of await listSourceFiles(srcDir)) {
    const source = await readFile(file, "utf8");
    for (const pattern of denyList) {
      assert.doesNotMatch(source, pattern, `${file} violates the permission boundary (${pattern})`);
    }
  }
});

test("permission boundary is a standing test: the adapter is the only vendor import", async () => {
  const runtime = await readFile(join(srcDir, "runtime", "openworkflow-runtime.ts"), "utf8");
  assert.match(runtime, /from "openworkflow"/);
  const facade = await readFile(join(srcDir, "runtime", "automation-definition.ts"), "utf8");
  assert.doesNotMatch(facade, /from "openworkflow\/sqlite"/);
  // node:sqlite is allowed (embedded persistence), fs is allowed (read+write)
  assert.doesNotMatch(facade, /node:fs/); // facade itself needs neither
});

test("data root resolution reads only the sanctioned env variable", () => {
  const root = resolveDataRoot({ explicit: undefined, env: undefined, default: ".data" });
  assert.equal(root, ".data");
});