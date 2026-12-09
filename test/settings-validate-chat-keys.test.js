/**
 * The REST validator, for the two keys the 2026-08-02 incident wrote.
 *
 * `PUT /api/settings` ran `validateSettings(body)` and then persisted -- but
 * FIELD_VALIDATORS had no entry for `chat_backend`, so the agent's `"claude"` sailed
 * through and sat on disk as a value nothing accepts. The tool in
 * settings-agent-tool.js gives the agent a better path; this closes the one it took.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings } from '../scripts/dashboard/server/routes/system/settings.js';

test('rejects the exact value the agent wrote, naming the legal ones', () => {
  const err = validateSettings({ chat_backend: 'claude' });
  assert.ok(err, 'expected a rejection');
  assert.match(err, /claude-code/);
  assert.match(err, /\bpi\b/);
});

test('accepts both legal backends', () => {
  assert.equal(validateSettings({ chat_backend: 'pi' }), null);
  assert.equal(validateSettings({ chat_backend: 'claude-code' }), null);
});

test('chat_claude_model takes a string or null and nothing else', () => {
  assert.equal(validateSettings({ chat_claude_model: 'sonnet' }), null);
  assert.equal(validateSettings({ chat_claude_model: null }), null);
  assert.match(validateSettings({ chat_claude_model: 7 }) || '', /string or null/);
});

test('an absent key is still not validated, so unrelated PUTs are unaffected', () => {
  assert.equal(validateSettings({ daily_cost_budget_enabled: true }), null);
});

// ---------------------------------------------------------------------------
// live_assist_vision -- the harness/model pair that reads screen frames.
// `{ type: 'object' }` alone would let an unknown harness persist, which is the
// same shape as the chat_backend incident above: stored successfully, ignored
// at runtime, no error anywhere.
// ---------------------------------------------------------------------------

test('live_assist_vision: an unknown harness is refused by name', () => {
  const err = validateSettings({ live_assist_vision: { harness: 'claude', model: null } });
  assert.match(err, /claude/);
  assert.match(err, /harness/);
});

test('live_assist_vision: the real harnesses and inherit are accepted', () => {
  assert.equal(validateSettings({ live_assist_vision: { harness: 'pi', model: 'mimo-v2.5-free' } }), null);
  assert.equal(validateSettings({ live_assist_vision: { harness: 'claude-code', model: null } }), null);
  assert.equal(validateSettings({ live_assist_vision: { harness: null, model: null } }), null);
});

test('live_assist_vision: a non-object is refused', () => {
  assert.match(validateSettings({ live_assist_vision: 'pi' }), /object/);
});

// ---------------------------------------------------------------------------
// live_assist_chunk_timeout_ms -- the ceiling on a WHOLE chunk (the vision read
// plus the reasoning turn it feeds). It was a hardcoded 90s, which is a hosted-
// model number: on this box a local 9B took 139.8s for one turn and would have
// been killed mid-answer. It has to be raisable, and the vision timeout has to
// stay under it.
// ---------------------------------------------------------------------------

test('live_assist_chunk_timeout_ms accepts minutes and refuses nonsense', () => {
  assert.equal(validateSettings({ live_assist_chunk_timeout_ms: 300000 }), null);
  assert.equal(validateSettings({ live_assist_chunk_timeout_ms: 900000 }), null);
  assert.match(validateSettings({ live_assist_chunk_timeout_ms: 500 }), /live_assist_chunk_timeout_ms/);
  assert.match(validateSettings({ live_assist_chunk_timeout_ms: 'ages' }), /number/);
});
