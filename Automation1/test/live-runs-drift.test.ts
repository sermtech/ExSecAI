import assert from "node:assert/strict";
import test from "node:test";
import { liveRuns } from "../web/src/live-runs.generated.js";
import { runDetailSchema } from "../web/src/contracts.js";

/**
 * The Runs tab consumes the generated live-runs module. Every entry must
 * always parse through the RunDetail schema -- a malformed or stale export
 * must fail here, never render broken in the browser. The module may be empty
 * (fresh workspace with no store) but it may never carry an invalid run.
 */
test("every exported live run parses through the RunDetail schema", () => {
  for (const run of liveRuns) {
    assert.ok(
      runDetailSchema.safeParse(run).success,
      `live run ${run.id} failed the RunDetail schema`,
    );
  }
});

test("exported live runs project real durable steps, not invented ones", () => {
  for (const run of liveRuns) {
    // Every run-graph node with a runStatus must map to a recorded step line.
    const stepLines = run.steps.map((step) => step.source.line);
    for (const node of run.graph.nodes) {
      if (node.runStatus !== undefined) {
        assert.ok(
          stepLines.includes(node.source.line),
          `${run.id} node ${node.id} has no matching recorded step`,
        );
      }
    }
  }
});
