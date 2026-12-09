import assert from "node:assert/strict";
import test from "node:test";
import { CAPABILITY_SET, capabilityIds, type CapabilityDescriptor } from "../src/capabilities/capability-set.js";

test("capability set defines the five contract capabilities exactly", () => {
  assert.deepEqual(
    [...capabilityIds].sort(),
    ["http.get", "llm.extract", "message.send", "records.read", "task.create"],
  );
});

test("every descriptor carries plan wording, write badge, and preview disposition", () => {
  for (const descriptor of capabilityIds.map((id) => CAPABILITY_SET[id])) {
    assert.ok(descriptor.planWording.length > 0, `${descriptor.id} plan wording`);
    assert.equal(typeof descriptor.writes, "boolean", `${descriptor.id} write badge`);
    assert.ok(["read", "captured", "costed"].includes(descriptor.previewDisposition), `${descriptor.id} preview disposition`);
  }
});

test("write badge matches capability mode and idempotency requirement", () => {
  for (const descriptor of capabilityIds.map((id) => CAPABILITY_SET[id])) {
    if (descriptor.mode === "write") {
      assert.equal(descriptor.writes, true, `${descriptor.id} must be a write`);
      assert.equal(descriptor.requiresIdempotencyKey, true, `${descriptor.id} must require idempotency`);
      assert.notEqual(descriptor.previewDisposition, "read", `${descriptor.id} cannot preview-read a write`);
    } else {
      assert.equal(descriptor.writes, false, `${descriptor.id} must not be a write`);
      assert.equal(descriptor.requiresIdempotencyKey, false, `${descriptor.id} must not require idempotency`);
    }
  }
});

test("one definition site: every map key matches its descriptor id", () => {
  for (const [key, descriptor] of Object.entries(CAPABILITY_SET)) {
    assert.equal(key, descriptor.id, `map key ${key} diverges from descriptor id`);
  }
});

test("typed access to a capability descriptor", () => {
  const descriptor: CapabilityDescriptor = CAPABILITY_SET["message.send"];
  assert.equal(descriptor.label, "Send summary");
  assert.equal(descriptor.mode, "write");
});