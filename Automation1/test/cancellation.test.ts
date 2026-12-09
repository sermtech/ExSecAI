import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCapturedCapabilities } from "../src/capabilities/captured.js";
import { createSqliteRuntime } from "../src/runtime/openworkflow-runtime.js";
import { createBoardPipeline } from "../src/workflows/board-pipeline.js";

test("cancellation during a durable sleep prevents later captured writes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-cancel-"));
  const captured = createCapturedCapabilities({ directory });
  const runtime = createSqliteRuntime({ databasePath: join(directory, "workflow.sqlite") });
  const pipeline = createBoardPipeline({
    triggerIdentity: "provider-msg-cancel",
    capabilities: {
      extract: async (document) => document.items,
      research: async (item) => ({ id: item.id, note: "unused" }),
      task: captured.task,
      message: captured.message,
    },
    sleep: "1s",
  });

  runtime.register(pipeline.workflow);
  await runtime.start();

  try {
    const run = await runtime.startRun(pipeline.workflow, {
      eventId: "cancel-event",
      items: [{ id: "one", title: "First", requiresResearch: false }],
    });

    await new Promise((resolve) => setTimeout(resolve, 100));
    await runtime.cancel(run.id);

    await assert.rejects(run.result(), /was canceled/);
    assert.equal((await runtime.inspect(run.id))?.status, "canceled");
    assert.deepEqual(await captured.captured.tasks(), []);
    assert.deepEqual(await captured.captured.messages(), []);
  } finally {
    await runtime.stop();
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});