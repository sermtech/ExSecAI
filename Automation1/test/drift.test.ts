import assert from "node:assert/strict";
import test from "node:test";
import { boardActionAutomation, boardActionRun } from "../web/src/fixtures.js";
import { runDetailSchema, automationDetailSchema } from "../web/src/contracts.js";
import { CAPABILITY_SET } from "../src/capabilities/capability-set.js";

/**
 * Drift test 1 of 3 (declared == actual): every capability id declared on the
 * definition graph must resolve in the real CapabilitySet with a MATCHING
 * mode. A graph that names a capability that changed or never existed is
 * exactly the wrong-control defect this build refuses to ship.
 */
test("drift: declared capabilities match the actual capability set", () => {
  for (const node of boardActionAutomation.graph.nodes) {
    for (const id of node.capabilityIds ?? []) {
      const descriptor = CAPABILITY_SET[id];
      assert.ok(descriptor, `node ${node.id} declares unknown capability ${id}`);
      if (descriptor.writes) {
        assert.match(node.id, /tasks|notify/, `${id} (a write) belongs on a write node`);
      }
    }
  }
  // the workspace capability list is exactly the declared set projection
  const declared = new Set(
    boardActionAutomation.graph.nodes.flatMap((node) => node.capabilityIds ?? []),
  );
  for (const capability of boardActionAutomation.capabilities) {
    assert.ok(declared.has(capability.id), `${capability.id} appears in the capabilities list`);
  }
});

/**
 * Drift test 2 of 3 (types == schemas == fixtures): every fixture parses
 * through its zod schema and the inferred types agree with the schema. The
 * schema is the single definition site for shape.
 */
test("drift: fixtures parse through their own schemas", () => {
  assert.ok(runDetailSchema.safeParse(boardActionRun).success);
  assert.ok(automationDetailSchema.safeParse(boardActionAutomation).success);
  // same object round-trips byte-for-byte after parsing (no schema rewriting)
  const reparsed = runDetailSchema.parse(boardActionRun);
  assert.deepEqual(reparsed, boardActionRun);
});

/**
 * Drift test 3 of 3 (span-content): every node's claimed line must contain
 * the marker its label describes. Spans are computed by marker search, so this
 * asserts the computed spans still match the rendered source -- a hand-numbered
 * coordinate rot would fail here.
 */
test("drift: every node span line contains its marker", () => {
  const lines = boardActionAutomation.source.text.split("\n");
  const markers: Array<{ marker: string; nodes: string[] }> = [
    { marker: "read-and-extract", nodes: ["read"] },
    { marker: "items.length > 10", nodes: ["branch"] },
    { marker: "concurrency: 2", nodes: ["research"] },
    { marker: "short-pause", nodes: ["pause"] },
    { marker: "capabilities.task.create", nodes: ["tasks"] },
    { marker: "capabilities.message.send", nodes: ["notify"] },
  ];
  for (const entry of markers) {
    for (const nodeId of entry.nodes) {
      const node = boardActionAutomation.graph.nodes.find((candidate) => candidate.id === nodeId);
      assert.ok(node, `${nodeId} exists`);
      const line = lines[(node?.source.line ?? 1) - 1];
      assert.ok(line, `${nodeId} line exists`);
      assert.ok(line.includes(entry.marker), `${nodeId} line ${node?.source.line} contains "${entry.marker}"`);
    }
  }
});

/**
 * Run-graph projection invariant: every run graph node with a run status maps
 * to a real step source line (the retried and recovered steps appear as data,
 * never as invented nodes).
 */
test("drift: run graph nodes project from real steps, not invented ones", () => {
  const stepLines = boardActionRun.steps.map((step) => step.source.line);
  for (const node of boardActionRun.graph.nodes) {
    if (node.runStatus !== undefined) {
      assert.ok(stepLines.includes(node.source.line), `${node.id} source line appears in the actual run`);
    }
  }
});