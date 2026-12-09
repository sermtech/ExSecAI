import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "@typescript-eslint/typescript-estree";
import { boardActionAutomation } from "../web/src/fixtures.js";
import { updateResearchConcurrency } from "../web/src/ast-draft.js";

/**
 * Oracle crosscheck: the browser token scanner must agree with real TypeScript
 * parsing (typescript-estree, node-only) on BOTH the value and the byte range
 * of the research concurrency literal, before AND after an edit. If the
 * scanner drifts from what a real parser sees, this test fails.
 */
function oracleConcurrency(source: string): { value: number; range: [number, number] } {
  const ast = parse(source, { loc: true, range: true, sourceType: "module" });
  const results: Array<{ value: number; range: [number, number] }> = [];

  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const node = value as Record<string, unknown>;
    if (
      node.type === "CallExpression" &&
      (node.callee as Record<string, unknown> | undefined)?.type === "Identifier" &&
      (node.callee as Record<string, unknown>).name === "forEach"
    ) {
      const args = node.arguments as Array<Record<string, unknown>>;
      const firstArgument = args[1];
      const options = args[4];
      if (
        firstArgument?.type === "Literal" && firstArgument.value === "research" &&
        options?.type === "ObjectExpression"
      ) {
        const property = (options.properties as Array<Record<string, unknown>>).find((candidate) =>
          candidate.type === "Property" &&
          (candidate.key as Record<string, unknown>)?.name === "concurrency",
        );
        const literal = property?.value as Record<string, unknown> | undefined;
        if (literal?.type === "Literal" && typeof literal.value === "number" && Array.isArray(literal.range)) {
          results.push({ value: literal.value, range: literal.range as [number, number] });
        }
      }
    }
    Object.values(node).forEach(visit);
  };

  visit(ast);
  assert.equal(results.length, 1, "oracle must see exactly one research concurrency literal");
  return results[0];
}

test("scanner agrees with the estree oracle on the base source", () => {
  const before = boardActionAutomation.source.text;
  const scanner = updateResearchConcurrency(before, 3);
  const oracle = oracleConcurrency(before);

  assert.equal(scanner.previousConcurrency, oracle.value);
  assert.equal(scanner.sourceStart, oracle.range[0]);
  assert.equal(scanner.sourceEnd, oracle.range[1]);
  assert.equal(before.slice(scanner.sourceStart, scanner.sourceEnd), String(oracle.value));
});

test("scanner agrees with the estree oracle on the edited source", () => {
  const before = boardActionAutomation.source.text;
  const edited = updateResearchConcurrency(before, 3).source;
  const oracle = oracleConcurrency(edited);

  assert.equal(oracle.value, 3);
  // the edited literal sits at the same position, now holding 3
  assert.equal(edited.slice(oracle.range[0], oracle.range[1]), "3");
});

test("splice round-trip preserves everything except the literal", () => {
  const before = boardActionAutomation.source.text;
  const result = updateResearchConcurrency(before, 4);
  const reparse = updateResearchConcurrency(result.source, 2);
  assert.equal(reparse.source, before);
  assert.equal(reparse.previousConcurrency, 4);
});

test("refusals: absent, ambiguous, dynamic, and malformed concurrency", () => {
  const base = boardActionAutomation.source.text;

  assert.throws(() => updateResearchConcurrency("const x = 1;", 3), /no forEach calls/);

  // ambiguous: two research forEach calls
  const ambiguous = base
    .replace("const research = await forEach(", "const research = await forEach(")
    .concat("\n\nconst second = await forEach(step, \"research\", [], async () => 1, { concurrency: 2 });");
  assert.throws(() => updateResearchConcurrency(ambiguous, 3), /exactly one literal/);

  // dynamic: concurrency from a variable, not a literal
  const dynamic = base.replace("{ concurrency: 2 }", "{ concurrency: CONCURRENCY }");
  assert.throws(() => updateResearchConcurrency(dynamic, 3), /numeric literal/);

  // malformed: non-integer / out of range
  assert.throws(() => updateResearchConcurrency(base, 0), /integer from 1 through 10/);
  assert.throws(() => updateResearchConcurrency(base, 11), /integer from 1 through 10/);
  assert.throws(() => updateResearchConcurrency(base, 2.5), /integer from 1 through 10/);
});

test("scanner is escape-aware: strings and templates mentioning forEach do not confuse it", () => {
  const source =
    `const note = "forEach(step, \\"research\\", [], fn, { concurrency: 99 })";\n` +
    "const tpl = `forEach(step, \"research\", [], fn, { concurrency: 98 })`;\n" +
    `const real = await forEach(step, "research", [], async (item) => item, { concurrency: 2 });`;
  const result = updateResearchConcurrency(source, 5);
  assert.equal(result.previousConcurrency, 2);
  assert.match(result.source, /{ concurrency: 5 }/);
});