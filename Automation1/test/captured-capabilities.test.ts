import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCapturedCapabilities } from "../src/capabilities/captured.js";
import { deriveKey } from "../src/runtime/automation-definition.js";

test("captures task and message writes once by trigger-derived key", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-captured-"));
  const captured = createCapturedCapabilities({ directory });
  const taskKey = deriveKey("board-actions", "email", "msg-42", "task:three");
  const messageKey = deriveKey("board-actions", "email", "msg-42", "notify");

  try {
    await captured.task.create({ title: "Third", idempotencyKey: taskKey });
    await captured.task.create({ title: "Third again", idempotencyKey: taskKey });
    await captured.message.send({ text: "Created 3 tasks", idempotencyKey: messageKey });
    await captured.message.send({ text: "Created 3 tasks", idempotencyKey: messageKey });

    assert.deepEqual(await captured.captured.tasks(), [{ title: "Third", idempotencyKey: taskKey }]);
    assert.deepEqual(await captured.captured.messages(), [{ text: "Created 3 tasks", idempotencyKey: messageKey }]);
  } finally {
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preserves concurrent captured writes with distinct trigger-derived keys", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-concurrent-"));
  const captured = createCapturedCapabilities({ directory });

  try {
    await Promise.all(
      ["f", "s", "t"].map((letter, index) =>
        captured.task.create({
          title: `Task ${letter}`,
          idempotencyKey: deriveKey("board-actions", "email", "msg-9", `task:${index}`),
        }),
      ),
    );

    assert.deepEqual(
      (await captured.captured.tasks()).map((task) => task.title).sort(),
      ["Task f", "Task s", "Task t"],
    );
  } finally {
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("captures live in the resolved data root", async () => {
  const directory = mkdtempSync(join(tmpdir(), "automation1-root-captured-"));
  const captured = createCapturedCapabilities({ directory });
  try {
    const key = deriveKey("a", "manual", "run-manual-1", "task:1");
    await captured.task.create({ title: "First", idempotencyKey: key });
    assert.equal((await captured.captured.tasks()).length, 1);
  } finally {
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});