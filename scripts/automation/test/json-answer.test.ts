/**
 * The pure half of "a model's answer drives a deterministic action": pull one
 * JSON value out of prose, then check it against a small schema subset.
 *
 * Fixtures deliberately vary WHERE the JSON sits (bare, fenced, mid-prose) and
 * WHAT it holds (braces and escapes inside strings, nested arrays, empties),
 * because a scanner that only ever saw one shape passes and still miscounts a
 * brace inside a string.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseJsonAnswer, schemaProblems, validateAgainst } from '../src/nodes/json-answer.ts';
import type { JsonSchema } from '../src/nodes/json-answer.ts';

test('parse: a bare object, array and scalar', () => {
  assert.deepEqual(parseJsonAnswer('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonAnswer('  [1,2]\n'), [1, 2]);
  assert.equal(parseJsonAnswer('42'), 42);
  assert.equal(parseJsonAnswer('null'), null);
});

test('parse: empty object and empty array', () => {
  assert.deepEqual(parseJsonAnswer('{}'), {});
  assert.deepEqual(parseJsonAnswer('Here: []'), []);
});

test('parse: a ```json fenced block', () => {
  assert.deepEqual(parseJsonAnswer('```json\n{"a": [1, {"b": 2}]}\n```'), { a: [1, { b: 2 }] });
});

test('parse: a bare ``` fenced block with prose around it', () => {
  const text = 'Sure, here you go:\n```\n{"start": "2026-10-01T09:00"}\n```\nHope that helps {really}.';
  assert.deepEqual(parseJsonAnswer(text), { start: '2026-10-01T09:00' });
});

test('parse: prose before and after the first top-level object', () => {
  assert.deepEqual(parseJsonAnswer('The answer is {"ok": true} as requested.'), { ok: true });
});

test('parse: prose before an array of arrays', () => {
  assert.deepEqual(parseJsonAnswer('Grid: [[1,2],[3,[4]]] done'), [[1, 2], [3, [4]]]);
});

test('parse: braces, brackets and escaped quotes inside strings do not end the value', () => {
  const text = 'x {"s": "a } b ] \\" { [", "t": "\\\\"} tail }';
  assert.deepEqual(parseJsonAnswer(text), { s: 'a } b ] " { [', t: '\\' });
});

test('parse: unicode escapes inside strings', () => {
  assert.deepEqual(parseJsonAnswer('{"n": "caf\\u00e9 \\ud83d\\ude80"}'), { n: 'caf\u00e9 \u{1F680}' });
});

test('parse: only the FIRST top-level value is read', () => {
  assert.deepEqual(parseJsonAnswer('{"a":1} and then {"b":2}'), { a: 1 });
});

test('parse: nested objects inside arrays inside objects', () => {
  const text = 'r: {"list":[{"k":[{"z":{}}]},[]]}';
  assert.deepEqual(parseJsonAnswer(text), { list: [{ k: [{ z: {} }] }, []] });
});

test('parse: refuses text with no JSON, quoting an excerpt', () => {
  assert.throws(() => parseJsonAnswer('I cannot help with that.'), /no JSON.*I cannot help/s);
});

test('parse: refuses empty text', () => {
  assert.throws(() => parseJsonAnswer('   '), /no JSON/);
});

test('parse: refuses an unbalanced value', () => {
  assert.throws(() => parseJsonAnswer('here {"a": [1, 2}'), /does not parse/);
  assert.throws(() => parseJsonAnswer('here {"a": 1'), /unterminated/);
});

test('parse: refuses invalid JSON rather than repairing it', () => {
  assert.throws(() => parseJsonAnswer("{'a': 1}"), /does not parse/);
  assert.throws(() => parseJsonAnswer('{"a": 1,}'), /does not parse/);
  assert.throws(() => parseJsonAnswer('```json\n{a: 1}\n```'), /does not parse/);
});

test('parse: the excerpt is short even for a huge answer', () => {
  const long = 'no json here '.repeat(500);
  try {
    parseJsonAnswer(long);
    assert.fail('should throw');
  } catch (e) {
    assert.ok((e as Error).message.length < 400, `message length ${(e as Error).message.length}`);
  }
});

const eventSchema: JsonSchema = {
  type: 'object',
  properties: {
    event: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        start: { type: 'string' },
        minutes: { type: 'integer' },
        kind: { enum: ['call', 'meeting'] },
      },
      required: ['title', 'start'],
      additionalProperties: false,
    },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['event'],
};

test('validate: a conforming value has no problems', () => {
  const v = { event: { title: 'x', start: '2026', minutes: 30, kind: 'call' }, tags: ['a'] };
  assert.deepEqual(validateAgainst(v, eventSchema), []);
});

test('validate: type mismatch names the path', () => {
  assert.deepEqual(validateAgainst({ event: { title: 'x', start: 5 } }, eventSchema), [
    '$.event.start: expected string, got number',
  ]);
});

test('validate: integer vs number', () => {
  assert.deepEqual(validateAgainst(1.5, { type: 'integer' }), ['$: expected integer, got number']);
  assert.deepEqual(validateAgainst(2, { type: 'integer' }), []);
  assert.deepEqual(validateAgainst(1.5, { type: 'number' }), []);
  assert.deepEqual(validateAgainst(2, { type: 'number' }), []);
  assert.deepEqual(validateAgainst('2', { type: 'number' }), ['$: expected number, got string']);
});

test('validate: names null, array, object and boolean as such', () => {
  assert.deepEqual(validateAgainst(null, { type: 'string' }), ['$: expected string, got null']);
  assert.deepEqual(validateAgainst([], { type: 'object' }), ['$: expected object, got array']);
  assert.deepEqual(validateAgainst({}, { type: 'array' }), ['$: expected array, got object']);
  assert.deepEqual(validateAgainst(true, { type: 'null' }), ['$: expected null, got boolean']);
  assert.deepEqual(validateAgainst(null, { type: 'null' }), []);
  assert.deepEqual(validateAgainst(false, { type: 'boolean' }), []);
});

test('validate: missing required property', () => {
  assert.deepEqual(validateAgainst({ event: { title: 'x' } }, eventSchema), [
    '$.event: missing required property "start"',
  ]);
});

test('validate: additionalProperties false rejects extras, absent allows them', () => {
  assert.deepEqual(validateAgainst({ event: { title: 't', start: 's', extra: 1 } }, eventSchema), [
    '$.event: unexpected property "extra"',
  ]);
  assert.deepEqual(validateAgainst({ event: { title: 't', start: 's' }, other: 1 }, eventSchema), []);
});

test('validate: enum, with strings and other scalars', () => {
  assert.deepEqual(validateAgainst('x', { enum: ['a', 'b'] }), ['$: expected one of ["a","b"], got "x"']);
  assert.deepEqual(validateAgainst(2, { enum: [1, 2] }), []);
  assert.deepEqual(validateAgainst({ a: [1] }, { enum: [{ a: [1] }] }), []);
});

test('validate: array items report the index path, arrays of arrays nest', () => {
  assert.deepEqual(validateAgainst({ event: { title: 't', start: 's' }, tags: ['a', 3, 'c', null] }, eventSchema), [
    '$.tags[1]: expected string, got number',
    '$.tags[3]: expected string, got null',
  ]);
  const grid: JsonSchema = { type: 'array', items: { type: 'array', items: { type: 'integer' } } };
  assert.deepEqual(validateAgainst([[1], [2, 'x']], grid), ['$[1][1]: expected integer, got string']);
});

test('validate: collects ALL problems, not just the first', () => {
  const problems = validateAgainst({ event: { start: 1, minutes: 'x', kind: 'nap', extra: true } }, eventSchema);
  assert.deepEqual(
    [...problems].sort(),
    [
      '$.event.kind: expected one of ["call","meeting"], got "nap"',
      '$.event.minutes: expected integer, got string',
      '$.event.start: expected string, got number',
      '$.event: missing required property "title"',
      '$.event: unexpected property "extra"',
    ].sort(),
  );
});

test('validate: empty object and empty array against loose schemas', () => {
  assert.deepEqual(validateAgainst({}, { type: 'object' }), []);
  assert.deepEqual(validateAgainst([], { type: 'array', items: { type: 'string' } }), []);
  assert.deepEqual(validateAgainst({}, { type: 'object', required: ['a'], properties: { a: {} } }), [
    '$: missing required property "a"',
  ]);
});

test('validate: a wrong type stops descent into that node only', () => {
  assert.deepEqual(validateAgainst({ event: 'x', tags: [1] }, eventSchema), [
    '$.event: expected object, got string',
    '$.tags[0]: expected string, got number',
  ]);
});

test('validate: a custom root path and a key that is not an identifier', () => {
  assert.deepEqual(validateAgainst({ 'a b': 1 }, { properties: { 'a b': { type: 'string' } } }, '$.out'), [
    '$.out["a b"]: expected string, got number',
  ]);
});

test('schemaProblems: a usable schema has none', () => {
  assert.deepEqual(schemaProblems(eventSchema), []);
  assert.deepEqual(schemaProblems({}), []);
  assert.deepEqual(schemaProblems({ type: 'array', items: { type: 'array', items: { type: 'integer' } } }), []);
});

test('schemaProblems: refuses a non-object schema', () => {
  assert.deepEqual(schemaProblems(null), ['$: schema must be an object, got null']);
  assert.deepEqual(schemaProblems([]), ['$: schema must be an object, got array']);
  assert.deepEqual(schemaProblems('string'), ['$: schema must be an object, got string']);
});

test('schemaProblems: refuses unknown keywords, at any depth', () => {
  assert.deepEqual(schemaProblems({ minimum: 1 }), ['$: unknown keyword "minimum"']);
  assert.deepEqual(schemaProblems({ properties: { a: { items: { pattern: 'x' } } } }), [
    '$.properties.a.items: unknown keyword "pattern"',
  ]);
});

test('schemaProblems: refuses unknown types', () => {
  assert.deepEqual(schemaProblems({ type: 'date' }), [
    '$.type: unknown type "date" (known: object, array, string, number, integer, boolean, null)',
  ]);
  assert.equal(schemaProblems({ type: 42 }).length, 1);
  assert.equal(schemaProblems({ type: ['string', 'null'] }).length, 0, 'a list of known types is allowed (json-answer-types.test.ts)');
});

test('schemaProblems: required must name declared properties', () => {
  assert.deepEqual(schemaProblems({ properties: { a: {} }, required: ['a', 'b'] }), [
    '$.required: "b" is not declared in properties',
  ]);
  assert.deepEqual(schemaProblems({ required: ['a'] }), ['$.required: "a" is not declared in properties']);
  assert.deepEqual(schemaProblems({ properties: { a: {} }, required: 'a' }), ['$.required: must be an array of strings']);
  assert.deepEqual(schemaProblems({ properties: { a: {} }, required: [1] }), ['$.required: must be an array of strings']);
});

test('schemaProblems: enum must be a non-empty array', () => {
  assert.deepEqual(schemaProblems({ enum: 'a' }), ['$.enum: must be an array']);
  assert.deepEqual(schemaProblems({ enum: [] }), ['$.enum: must not be empty']);
});

test('schemaProblems: additionalProperties, properties, items and description shapes', () => {
  assert.deepEqual(schemaProblems({ additionalProperties: 'no' }), ['$.additionalProperties: must be a boolean']);
  assert.deepEqual(schemaProblems({ properties: [] }), ['$.properties: must be an object']);
  assert.deepEqual(schemaProblems({ items: 'x' }), ['$.items: schema must be an object, got string']);
  assert.deepEqual(schemaProblems({ description: 5 }), ['$.description: must be a string']);
});

test('schemaProblems: collects every problem', () => {
  const p = schemaProblems({ type: 'nope', enum: 1, foo: 1 });
  assert.equal(p.length, 3);
});
