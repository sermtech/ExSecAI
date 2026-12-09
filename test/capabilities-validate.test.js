/**
 * The capability params validator is a SUBSET of JSON Schema. Two things are pinned:
 * every supported keyword actually constrains, and every unsupported keyword THROWS at
 * compile time -- a keyword ignored in silence would read as a guarantee nobody checks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileParamsSchema, validateParams } from '../scripts/dashboard/server/lib/capabilities/validate.js';

const SCHEMA = {
  type: 'object',
  description: 'annotations are allowed',
  properties: {
    question: { type: 'string', minLength: 3, maxLength: 20, description: 'the question' },
    mode: { type: 'string', enum: ['quick', 'deep'] },
    seats: { type: 'integer', minimum: 2, maximum: 7 },
    budget: { type: 'number', minimum: 0 },
    fast: { type: 'boolean' },
    agents: { type: 'array', items: { type: 'string', minLength: 1, enum: ['a', 'b', 'c'] } },
  },
  required: ['question'],
  additionalProperties: false,
};

test('the documented subset compiles', () => {
  assert.doesNotThrow(() => compileParamsSchema(SCHEMA, 't'));
  assert.doesNotThrow(() => compileParamsSchema({ type: 'object' }, 't'));
});

test('valid params pass', () => {
  compileParamsSchema(SCHEMA, 't');
  assert.equal(validateParams(SCHEMA, { question: 'Move?', mode: 'deep', seats: 3, budget: 1.5, fast: true, agents: ['a', 'c'] }), null);
  assert.equal(validateParams(SCHEMA, { question: 'Move?' }), null);
});

test('each keyword constrains, and the error names the field', () => {
  const cases = [
    [{}, /^question: is required$/],
    [{ question: 7 }, /^question: expected string$/],
    [{ question: 'ab' }, /^question: must be at least 3/],
    [{ question: 'x'.repeat(21) }, /^question: must be at most 20/],
    [{ question: 'abc', mode: 'slow' }, /^mode: must be one of "quick", "deep"$/],
    [{ question: 'abc', seats: 2.5 }, /^seats: expected integer$/],
    [{ question: 'abc', seats: 1 }, /^seats: must be >= 2$/],
    [{ question: 'abc', seats: 8 }, /^seats: must be <= 7$/],
    [{ question: 'abc', budget: 'x' }, /^budget: expected number$/],
    [{ question: 'abc', budget: -1 }, /^budget: must be >= 0$/],
    [{ question: 'abc', fast: 'yes' }, /^fast: expected boolean$/],
    [{ question: 'abc', agents: 'a' }, /^agents: expected array$/],
    [{ question: 'abc', agents: ['a', 2] }, /^agents\[1\]: expected string$/],
    [{ question: 'abc', agents: ['a', 'z'] }, /^agents\[1\]: must be one of/],
    [{ question: 'abc', extra: 1 }, /^extra: is not an allowed parameter$/],
  ];
  for (const [params, re] of cases) {
    const err = validateParams(SCHEMA, params);
    assert.match(String(err), re, `params ${JSON.stringify(params)} gave ${err}`);
  }
});

test('non-object params are refused', () => {
  assert.equal(validateParams(SCHEMA, null), 'params: expected object');
  assert.equal(validateParams(SCHEMA, ['x']), 'params: expected object');
});

test('additionalProperties absent means extra keys are allowed (JSON Schema semantics)', () => {
  const open = { type: 'object', properties: { id: { type: 'string' } } };
  compileParamsSchema(open, 't');
  assert.equal(validateParams(open, { id: 'x', other: 1 }), null);
});

test('unsupported keywords THROW at compile time, naming where', () => {
  const bad = [
    [{ type: 'object', properties: { q: { type: 'string', pattern: '^a' } } }, /t\.properties\.q: unsupported schema keyword "pattern"/],
    [{ type: 'object', properties: { q: { type: 'string', default: 'x' } } }, /unsupported schema keyword "default"/],
    [{ type: 'object', properties: { q: { type: 'array', items: { type: 'string' }, minItems: 1 } } }, /unsupported schema keyword "minItems"/],
    [{ type: 'object', properties: { q: { type: 'object' } } }, /unsupported type "object"/],
    [{ type: 'object', properties: { q: { type: 'array', items: { type: 'number' } } } }, /array items must be a string schema/],
    [{ type: 'object', oneOf: [] }, /t: unsupported schema keyword "oneOf"/],
    [{ type: 'string' }, /type 'object'/],
    [{ type: 'object', required: ['nope'], properties: {} }, /required names "nope"/],
    [{ type: 'object', additionalProperties: {} }, /additionalProperties must be a boolean/],
    [{ type: 'object', properties: { q: { type: 'string', enum: [1] } } }, /enum member 1 is not of type string/],
    [{ type: 'object', properties: { q: { type: 'string', minLength: -1 } } }, /minLength must be a non-negative integer/],
    [null, /params schema must be an object/],
  ];
  for (const [schema, re] of bad) {
    assert.throws(() => compileParamsSchema(schema, 't'), re, JSON.stringify(schema));
  }
});
