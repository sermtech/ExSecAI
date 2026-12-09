import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, buildPiArgs } from '../scripts/supervisor/gate-evaluator.js';

// ---------------------------------------------------------------------------
// extractJson
// ---------------------------------------------------------------------------

describe('extractJson', () => {
  it('returns null for empty string', () => {
    assert.equal(extractJson(''), null);
  });

  it('returns null when no JSON object present', () => {
    assert.equal(extractJson('no braces here'), null);
    assert.equal(extractJson('{"unclosed"'), null);
  });

  it('parses a plain JSON object', () => {
    const result = extractJson('{"verdict":"pass","reasoning":"ok"}');
    assert.ok(result);
    assert.equal(result.verdict, 'pass');
    assert.equal(result.reasoning, 'ok');
  });

  it('extracts JSON embedded in surrounding prose', () => {
    const output = 'Some preamble text\n{"verdict":"fail","feedback":"needs work"}\nSome trailing text';
    const result = extractJson(output);
    assert.ok(result);
    assert.equal(result.verdict, 'fail');
    assert.equal(result.feedback, 'needs work');
  });

  it('handles nested braces correctly', () => {
    const output = '{"verdict":"pass","meta":{"score":9,"sub":{"ok":true}}}';
    const result = extractJson(output);
    assert.ok(result);
    assert.equal(result.verdict, 'pass');
    assert.equal(result.meta.score, 9);
    assert.equal(result.meta.sub.ok, true);
  });

  it('sanitizes literal newlines inside string values', () => {
    // LLMs sometimes emit unescaped newlines inside JSON strings
    const output = '{"reasoning":"line one\nline two","verdict":"pass"}';
    const result = extractJson(output);
    assert.ok(result, 'should not return null for unescaped newline in string');
    assert.equal(result.verdict, 'pass');
    // Newline was escaped during sanitization
    assert.ok(result.reasoning.includes('line one'));
  });

  it('returns null when JSON is malformed beyond sanitization', () => {
    // Completely invalid JSON that cannot be salvaged
    const result = extractJson('{broken: no quotes}');
    assert.equal(result, null);
  });

  it('returns the FIRST complete JSON object only', () => {
    const output = '{"first":1}{"second":2}';
    const result = extractJson(output);
    assert.ok(result);
    assert.equal(result.first, 1);
    assert.equal(result.second, undefined);
  });
});

// ---------------------------------------------------------------------------
// buildPiArgs
// ---------------------------------------------------------------------------

describe('buildPiArgs', () => {
  it('returns base args without model', () => {
    const args = buildPiArgs('/tmp/prompt.txt', undefined);
    assert.deepEqual(args, ['-p', '@/tmp/prompt.txt']);
  });

  it('appends model flag when model is provided', () => {
    const args = buildPiArgs('/tmp/prompt.txt', 'claude-sonnet-4-5');
    assert.deepEqual(args, ['-p', '@/tmp/prompt.txt', '--model', 'claude-sonnet-4-5']);
  });

  it('does not append model flag when model is null', () => {
    const args = buildPiArgs('/tmp/p.txt', null);
    assert.equal(args.length, 2);
  });

  it('does not append model flag when model is empty string', () => {
    // empty string is falsy -> not appended
    const args = buildPiArgs('/tmp/p.txt', '');
    assert.equal(args.length, 2);
  });
});
