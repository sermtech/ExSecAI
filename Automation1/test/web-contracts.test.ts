import assert from "node:assert/strict";
import test from "node:test";
import { runDetailSchema } from "../web/src/contracts.js";
import { boardActionRun } from "../web/src/fixtures.js";
import { toFlowGraph } from "../web/src/graph.js";

test("validates the completed Board-action run fixture", () => {
  const parsed = runDetailSchema.parse(boardActionRun);
  assert.equal(parsed.status, "completed");
  assert.equal(parsed.attempts, 2);
  assert.equal(parsed.steps.find((step) => step.stableStepId === "research[1]")?.attempt, 2);
});

test("rejects malformed host run data instead of creating a graph", () => {
  const malformed = structuredClone(boardActionRun) as { graph: { nodes: unknown[] } };
  malformed.graph.nodes[0] = { id: "read" };
  assert.throws(() => runDetailSchema.parse(malformed));
});

test("maps the derived run graph with source spans and no editable nodes", () => {
  const graph = toFlowGraph(boardActionRun.graph);
  assert.equal(graph.nodes.length, boardActionRun.graph.nodes.length);
  assert.equal(graph.edges.length, boardActionRun.graph.edges.length);
  assert.ok(graph.nodes.every((node) => node.draggable === false && node.connectable === false));
  assert.ok(graph.nodes.every((node) => node.data.node.source.line > 0));
  assert.ok(graph.nodes.some((node) => node.data.node.attempts === 2));
});

test("invalid payload fails visibly with field-level errors", () => {
  const malformed = structuredClone(boardActionRun) as { steps: unknown[]; status: unknown };
  malformed.status = "exploded";
  try {
    runDetailSchema.parse(malformed);
    assert.fail("expected parse to throw");
  } catch (error) {
    const message = (error as Error).message;
    assert.match(message, /status/);
  }
});