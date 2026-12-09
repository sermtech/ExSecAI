import assert from "node:assert/strict";
import test from "node:test";
import { boardActionAutomation } from "../web/src/fixtures.js";
import { updateResearchConcurrency } from "../web/src/ast-draft.js";

test("draft edit changes only the supported research concurrency literal", () => {
  const result = updateResearchConcurrency(boardActionAutomation.source.text, 3);
  assert.equal(result.previousConcurrency, 2);
  assert.equal(result.concurrency, 3);
  assert.match(result.source, /\{ concurrency: 3 \}/);
  // the edited source still parses and now reports 3 as its previous value
  const reparse = updateResearchConcurrency(result.source, 4);
  assert.equal(reparse.previousConcurrency, 3);
});

test("draft source leaves all non-research regions byte-identical", () => {
  const result = updateResearchConcurrency(boardActionAutomation.source.text, 5);
  // the only difference is the digit of the research concurrency literal
  const before = boardActionAutomation.source.text;
  const after = result.source;
  assert.equal(before.length, after.length); // single-digit replace, same length
  assert.equal(before.replace("concurrency: 2", "concurrency: 5"), after);
});

test("draft refuses out-of-range or non-integer values with a reason", () => {
  assert.throws(() => updateResearchConcurrency(boardActionAutomation.source.text, 0), /integer from 1 through 10/);
  assert.throws(() => updateResearchConcurrency(boardActionAutomation.source.text, 11), /integer from 1 through 10/);
  assert.throws(() => updateResearchConcurrency(boardActionAutomation.source.text, 2.5), /integer from 1 through 10/);
});