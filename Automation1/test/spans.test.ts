import assert from "node:assert/strict";
import test from "node:test";
import { computeSourceSpans } from "../web/src/spans.js";

const source = "line one\nline two has marker here\nline three\n";

test("computes spans anchored at the marker's line and column", () => {
  const spans = computeSourceSpans(source, [{ nodeId: "n", marker: "has marker" }]);
  const span = spans.get("n");
  assert.equal(span?.line, 2);
  assert.equal(span?.column, 10);
  assert.equal(source.slice(span!.start, span!.end), "has marker");
});

test("fails loudly when a marker is absent from the source", () => {
  assert.throws(() => computeSourceSpans(source, [{ nodeId: "n", marker: "nothing" }]), /Marker not found/);
});

test("spans are unique per node and do not overlap the wrong lines", () => {
  const spans = computeSourceSpans(source, [
    { nodeId: "a", marker: "line one" },
    { nodeId: "b", marker: "line three" },
  ]);
  assert.equal(spans.get("a")?.line, 1);
  assert.equal(spans.get("b")?.line, 3);
});