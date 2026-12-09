import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const webSrc = join(fileURLToPath(new URL("../web/src", import.meta.url)));

async function listWebSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await listWebSources(path));
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) files.push(path);
  }
  return files;
}

test("browser sources have no network or mutation command", async () => {
  const sources = await listWebSources(webSrc);
  assert.ok(sources.length > 0);

  for (const file of sources) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /fetch\s*\(/, `${file} has fetch`);
    assert.doesNotMatch(source, /XMLHttpRequest|WebSocket|EventSource/, `${file} has a network handle`);
    assert.doesNotMatch(source, /onConnect|onNodesChange|onEdgesChange|addEdge|saveSource|applyRepair/, `${file} mutates`);
    assert.doesNotMatch(source, /node:fs|node:path|node:url|node:crypto|node:sqlite|node:child_process/, `${file} imports a node module`);
    assert.doesNotMatch(source, /process\.cwd|require\s*\(/, `${file} uses node runtime globals`);
  }
});

test("web source does not import the estree oracle (node-only)", async () => {
  const sources = await listWebSources(webSrc);
  for (const file of sources) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /typescript-estree/, `${file} must not import estree`);
  }
});