/**
 * `type` as a LIST of types (`["object","null"]`), the JSON Schema way to say
 * "optional but explicit": a model that must answer the key, and may answer null.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { schemaProblems, validateAgainst, type JsonSchema } from '../src/nodes/json-answer.ts';

const schema: JsonSchema = {
  type: 'object',
  required: ['event'],
  additionalProperties: false,
  properties: {
    event: {
      type: ['object', 'null'],
      required: ['title'],
      additionalProperties: false,
      properties: { title: { type: 'string' } },
    },
    n: { type: ['integer', 'string'] },
  },
};

test('schemaProblems accepts a list of known types', () => {
  assert.deepEqual(schemaProblems(schema), []);
});

test('schemaProblems refuses an empty list, an unknown member, a non-string member and a duplicate', () => {
  assert.match(schemaProblems({ type: [] }).join('|'), /\$\.type: must not be empty/);
  assert.match(schemaProblems({ type: ['object', 'blob'] }).join('|'), /unknown type "blob"/);
  assert.match(schemaProblems({ type: ['object', 3] }).join('|'), /unknown type 3/);
  assert.match(schemaProblems({ type: ['null', 'null'] }).join('|'), /listed twice/);
});

test('a single type still works and still reads the same in its message', () => {
  assert.deepEqual(schemaProblems({ type: 'string' }), []);
  assert.deepEqual(validateAgainst(5, { type: 'string' }), ['$: expected string, got number']);
});

test('validateAgainst: null and a matching object both pass the object-or-null slot', () => {
  assert.deepEqual(validateAgainst({ event: null }, schema), []);
  assert.deepEqual(validateAgainst({ event: { title: 'x' } }, schema), []);
});

test('validateAgainst: the object member still gets its own checks (required, additionalProperties)', () => {
  assert.match(validateAgainst({ event: {} }, schema).join('|'), /\$\.event: missing required property "title"/);
  assert.match(validateAgainst({ event: { title: 'x', end: 1 } }, schema).join('|'), /unexpected property "end"/);
});

test('validateAgainst: a value of none of the listed types names all of them', () => {
  assert.deepEqual(validateAgainst({ event: 'soon' }, schema), ['$.event: expected object or null, got string']);
  assert.deepEqual(validateAgainst({ event: [] }, schema), ['$.event: expected object or null, got array']);
});

test('validateAgainst: integer inside a list keeps its whole-number rule', () => {
  assert.deepEqual(validateAgainst({ event: null, n: 3 }, schema), []);
  assert.deepEqual(validateAgainst({ event: null, n: 'x' }, schema), []);
  assert.deepEqual(validateAgainst({ event: null, n: 1.5 }, schema), ['$.n: expected integer or string, got number']);
});

test('the required key is still required when null is allowed', () => {
  assert.match(validateAgainst({}, schema).join('|'), /missing required property "event"/);
});
