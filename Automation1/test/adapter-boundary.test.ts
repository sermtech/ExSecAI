import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const automationDefinition = new URL("../src/workflows/board-pipeline.ts", import.meta.url);

test("automation definitions do not import the runtime vendor directly", async () => {
  const source = await readFile(automationDefinition, "utf8");
  assert.doesNotMatch(source, /from "openworkflow"/);
  assert.match(source, /from "\.\.\/runtime\/automation-definition\.js"/);
});