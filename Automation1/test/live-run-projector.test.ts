import assert from "node:assert/strict";
import test from "node:test";
import { boardActionAutomation } from "../web/src/fixtures.js";
import { runDetailSchema } from "../web/src/contracts.js";
import { projectRunDetail } from "../scripts/live-run-projector.js";

/**
 * Live-run projector is OUR bridge from the openworkflow store to the web
 * RunDetail contract. These tests pin its projection rules to the fixture
 * shape so the Runs tab never renders a schema-violating or invented graph.
 */

const definition = boardActionAutomation;

function runRow(overrides: Partial<Parameters<typeof projectRunDetail>[0]["run"]> = {}) {
  return {
    id: "run-11111111-2222-4333-8444-555555555555",
    workflowName: "board-action-research",
    status: "completed",
    idempotencyKey: "board-minutes-2026-09-08-10-00-00",
    attempts: 3,
    startedAt: new Date("2026-09-08T10:00:00.000Z"),
    finishedAt: new Date("2026-09-08T10:00:02.000Z"),
    createdAt: new Date("2026-09-08T10:00:00.000Z"),
    ...overrides,
  };
}

function stepRow(
  stepName: string,
  overrides: Partial<Parameters<typeof projectRunDetail>[0]["steps"][number]> = {},
) {
  return {
    stepName,
    kind: "function",
    status: "completed",
    error: null,
    startedAt: new Date("2026-09-08T10:00:00.000Z"),
    finishedAt: new Date("2026-09-08T10:00:01.000Z"),
    ...overrides,
  };
}

test("projects a clean run into the fixture-shaped graph (fan-out expands, fans-in fan-in)", () => {
  const steps = [
    stepRow("read-and-extract"),
    stepRow("research[0]"),
    stepRow("research[1]"),
    stepRow("short-pause", { kind: "sleep" }),
    stepRow("task:one"),
    stepRow("task:two"),
    stepRow("notify"),
  ];
  const detail = projectRunDetail({ run: runRow(), steps, definition });
  const parsed = runDetailSchema.parse(detail);

  assert.equal(parsed.status, "completed");
  assert.equal(parsed.triggerIdentity, "board-minutes-2026-09-08-10-00-00");
  assert.equal(parsed.attempts, 3);

  // Research fan expands into per-child nodes; the task fan aggregates.
  const nodeIds = parsed.graph.nodes.map((node) => node.id);
  assert.deepEqual(nodeIds, ["read", "pause", "notify", "research-0", "research-1", "tasks"]);
  assert.ok(nodeIds.includes("research-0") && nodeIds.includes("research-1"));

  // Edge kind inheritance: read -> research carries the branch outcome.
  const edges = parsed.graph.edges;
  assert.ok(edges.some((edge) => edge.kind === "branch_false"));
  assert.ok(edges.some((edge) => edge.kind === "fan_in"));

  // One step record per durable step, including the task fan children.
  assert.equal(parsed.steps.length, 7);
  assert.ok(parsed.steps.some((step) => step.stableStepId === "task:one"));
  assert.ok(parsed.steps.every((step) => step.source.line > 0));
});

test("a retried step appears as per-attempt count and carries its recorded error", () => {
  const steps = [
    stepRow("research[0]", { status: "failed", error: { message: "ECONNRESET" } }),
    stepRow("research[0]"),
  ];
  const detail = projectRunDetail({
    run: runRow({ attempts: 3 }),
    steps,
    definition,
  });
  const parsed = runDetailSchema.parse(detail);
  const node = parsed.graph.nodes.find((candidate) => candidate.id === "research-0");
  assert.ok(node);
  assert.equal(node?.attempts, 2);
  assert.equal(node?.runStatus, "completed");
  const step = parsed.steps.find((candidate) => candidate.stableStepId === "research[0]");
  assert.equal(step?.attempt, 2);
  assert.equal(step?.error?.message, "ECONNRESET");
  assert.equal(step?.error?.retryable, true);
});

test("unknown recorded step names are dropped, never invented into the graph", () => {
  const steps = [stepRow("read-and-extract"), stepRow("mystery-step")];
  const detail = projectRunDetail({ run: runRow(), steps, definition });
  assert.ok(!detail.steps.some((step) => step.stableStepId === "mystery-step"));
  assert.ok(!detail.graph.nodes.some((node) => node.label.includes("mystery")));
});

test("every projected run parses through the RunDetail schema", () => {
  for (const steps of [
    [stepRow("read-and-extract"), stepRow("notify")],
    [stepRow("research[0]"), stepRow("read-and-extract"), stepRow("notify")],
  ]) {
    const detail = projectRunDetail({ run: runRow(), steps, definition });
    assert.ok(runDetailSchema.safeParse(detail).success);
  }
});
