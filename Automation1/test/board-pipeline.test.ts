import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCapturedCapabilities } from "../src/capabilities/captured.js";
import { createBoardPipeline } from "../src/workflows/board-pipeline.js";
import { createSqliteRuntime } from "../src/runtime/openworkflow-runtime.js";

function setup(directory: string, sleep: "10ms" | "1s" = "10ms") {
  const captured = createCapturedCapabilities({ directory });
  const runtime = createSqliteRuntime({ databasePath: join(directory, "workflow.sqlite") });
  let researchCalls = 0;
  const pipeline = createBoardPipeline({
    triggerIdentity: "provider-msg-42",
    capabilities: {
      extract: async (document) => document.items,
      research: async (item) => {
        researchCalls += 1;
        if (item.id === "two" && researchCalls < 3) throw new Error("ECONNRESET");
        return { id: item.id, note: `research:${item.id}` };
      },
      task: captured.task,
      message: captured.message,
    },
    sleep,
  });
  runtime.register(pipeline.workflow);
  return { captured, runtime, pipeline, researchCalls: () => researchCalls };
}

test("normal path: branch, bounded fan-out, fan-in, short sleep, writes exactly once", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-board-"));
  const { captured, runtime, pipeline, researchCalls } = setup(directory);
  await runtime.start();

  try {
    const result = await runtime.run(pipeline.workflow, {
      eventId: "event-42",
      items: [
        { id: "one", title: "First", requiresResearch: true },
        { id: "two", title: "Second", requiresResearch: true },
        { id: "three", title: "Third", requiresResearch: false },
      ],
    });

    assert.equal(result.research.length, 2);
    assert.deepEqual(
      (await captured.captured.tasks()).map((task) => task.title),
      ["First", "Second", "Third"],
    );
    assert.deepEqual(await captured.captured.messages(), [
      {
        text: "Created 3 board tasks",
        idempotencyKey: "board-actions:email:provider-msg-42:notify",
      },
    ]);
    assert.equal(researchCalls(), 3); // one ECONNRESET retry for item two
  } finally {
    await runtime.stop();
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("empty branch: terminal success, zero writes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-empty-"));
  const { captured, runtime, pipeline } = setup(directory);
  await runtime.start();

  try {
    const result = await runtime.run(pipeline.workflow, { eventId: "empty", items: [] });
    assert.deepEqual(result, { research: [] });
    assert.deepEqual(await captured.captured.tasks(), []);
    assert.deepEqual(await captured.captured.messages(), []);
  } finally {
    await runtime.stop();
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("11-item bound: loud terminal failure before any captured write", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-bound-"));
  const { captured, runtime, pipeline } = setup(directory);
  await runtime.start();

  try {
    await assert.rejects(
      runtime.run(pipeline.workflow, {
        eventId: "too-many",
        items: Array.from({ length: 11 }, (_, index) => ({
          id: String(index),
          title: `Item ${index}`,
          requiresResearch: false,
        })),
      }),
      /maximum of 10 items/,
    );
    assert.deepEqual(await captured.captured.tasks(), []);
    assert.deepEqual(await captured.captured.messages(), []);
  } finally {
    await runtime.stop();
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspection shows every durable step with per-run status and attempt", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-inspect-"));
  const { captured, runtime, pipeline } = setup(directory);
  await runtime.start();

  try {
    const run = await runtime.startRun(pipeline.workflow, {
      eventId: "inspect-event",
      items: [{ id: "one", title: "First", requiresResearch: true }],
    });
    await run.result();

    const inspection = await runtime.inspect(run.id);
    assert.equal(inspection?.status, "completed");
    assert.ok((inspection?.attempts ?? 0) >= 2);
    const names = (inspection?.steps ?? []).map((step) => step.name);
    assert.deepEqual(names, ["read-and-extract", "research[0]", "short-pause", "task:one", "notify"]);
    assert.ok((inspection?.steps ?? []).every((step) => step.kind === "function" || step.kind === "sleep"));

    // retry visible: item "one" research had no retry, so research[0] attempt is 1;
    // attempts above 2 come from the openworkflow run attempt counter
    assert.equal((inspection?.steps ?? []).find((step) => step.name === "short-pause")?.kind, "sleep");
  } finally {
    await runtime.stop();
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});