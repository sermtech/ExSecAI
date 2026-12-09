import assert from "node:assert/strict";
import test from "node:test";
import { deriveKey } from "../src/runtime/automation-definition.js";

test("deriveKey produces the automationId:triggerKind:triggerIdentity:stepId shape", () => {
  const key = deriveKey("board-actions", "email", "msg-123", "notify");
  assert.match(key, /^board-actions:email:msg-123:notify$/);
});

test("two triggers differing only by kind never collide", () => {
  const email = deriveKey("a", "email", "same-identity", "step");
  const telegram = deriveKey("a", "telegram", "same-identity", "step");
  assert.notEqual(email, telegram);
  const whatsapp = deriveKey("a", "whatsapp", "same-identity", "step");
  assert.notEqual(email, whatsapp);
  assert.notEqual(telegram, whatsapp);
});

test("every trigger kind yields a distinct key for a shared identity", () => {
  const kinds = ["manual", "schedule", "email", "webhook", "telegram", "whatsapp", "internal"] as const;
  const keys = kinds.map((kind) => deriveKey("automation", kind, "identity", "step"));
  assert.equal(new Set(keys).size, kinds.length);
});

test("the captured store rejects keys that are not trigger-derived", async () => {
  const { createCapturedCapabilities } = await import("../src/capabilities/captured.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const directory = mkdtempSync(join(tmpdir(), "automation1-idem-"));
  const captured = createCapturedCapabilities({ directory });
  try {
    await assert.rejects(
      captured.task.create({ title: "x", idempotencyKey: "run-123" }),
      /trigger-derived/,
    );
    await assert.rejects(
      captured.task.create({ title: "x", idempotencyKey: "too-short" }),
      /trigger-derived/,
    );
  } finally {
    captured.close();
    rmSync(directory, { recursive: true, force: true });
  }
});