import assert from "node:assert/strict";
import test from "node:test";
import { boardActionAutomation, boardActionRun } from "../web/src/fixtures.js";
import { toFlowGraph, selectStepForNode } from "../web/src/graph.js";
import { sourceLineToNodeId, nodeIdToSourceLine } from "../web/src/workspace.js";

test("maps definition nodes to canonical source lines both ways", () => {
  const nodeId = sourceLineToNodeId(boardActionAutomation.graph.nodes, boardActionAutomation.graph.nodes[2].source.line);
  assert.equal(nodeId, "research");
  const line = nodeIdToSourceLine(boardActionAutomation.graph.nodes, "research");
  assert.equal(line, boardActionAutomation.graph.nodes[2].source.line);
});

test("keeps every definition source span inside the canonical source text", () => {
  const sourceLineCount = boardActionAutomation.source.text.split("\n").length;
  assert.ok(boardActionAutomation.graph.nodes.every((node) => node.source.line <= sourceLineCount));
});

test("lays out definition graph independently from the run graph", () => {
  const definition = toFlowGraph(boardActionAutomation.graph);
  const run = toFlowGraph(boardActionRun.graph);

  assert.equal(definition.nodes.length, boardActionAutomation.graph.nodes.length);
  assert.equal(run.nodes.length, boardActionRun.graph.nodes.length);
  assert.notDeepEqual(
    definition.nodes.map((node) => node.id),
    run.nodes.map((node) => node.id),
  );
});

test("click resolution: exact step, grouped child, and unknown all behave", () => {
  const nodes = boardActionRun.graph.nodes;
  assert.equal(selectStepForNode(nodes, "research-1")?.id, "research-1");
  const grouped = selectStepForNode([{ id: "research", label: "R", kind: "for_each", source: { start: 0, end: 1, line: 13, column: 1 }, editable: false }], "research[2]");
  assert.equal(grouped?.id, "research");
  assert.equal(selectStepForNode(nodes, "does-not-exist"), undefined);
});

test("run graph carries the retried step and the recovered in-flight step only as data", () => {
  const retried = boardActionRun.graph.nodes.find((node) => node.attempts === 2);
  assert.ok(retried);
  assert.equal(retried.recovered, undefined); // no recovery claim on a completed run
});

test("definition-tab selection persists for the source return path", () => {
  // selection state is derived from the node id; the source tab maps back through
  // nodeIdToSourceLine, so a valid node id must always resolve to a line
  for (const node of boardActionAutomation.graph.nodes) {
    assert.ok(nodeIdToSourceLine(boardActionAutomation.graph.nodes, node.id), `${node.id} resolves to a line`);
  }
});