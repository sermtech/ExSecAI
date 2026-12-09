import { test } from 'node:test';
import assert from 'node:assert';
import { buildFailurePayload } from '../scripts/core/task-fire.js';

test('buildFailurePayload: shapes an error event payload', () => {
  const p = buildFailurePayload({ sourceTask: 'foo', error: 'boom', attempts: 2, firedAt: '2026-06-12T00:00:00Z' });
  assert.equal(p.type, 'error');
  assert.equal(p.firedAt, '2026-06-12T00:00:00Z');
  assert.equal(p.count, 1);
  assert.equal(p.messages[0].sourceTask, 'foo');
  assert.equal(p.messages[0].error, 'boom');
  assert.equal(p.messages[0].attempts, 2);
});
