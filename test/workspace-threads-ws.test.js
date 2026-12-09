import { test } from 'node:test';
import assert from 'node:assert';
import { createThreadEventRouter } from '../scripts/dashboard/server/routes/realtime/workspace-threads.js';

test('router fans events out only to subscribers of that workspace', () => {
  const sentA = [], sentB = [];
  const fakeWsA = { readyState: 1, send: (s) => sentA.push(JSON.parse(s)), OPEN: 1 };
  const fakeWsB = { readyState: 1, send: (s) => sentB.push(JSON.parse(s)), OPEN: 1 };
  const router = createThreadEventRouter();
  router.subscribe('fw-aaa', fakeWsA);
  router.subscribe('fw-bbb', fakeWsB);
  router.dispatch('fw-aaa', 'th-1', { type: 'status_changed', status: 'running' });
  assert.equal(sentA.length, 1);
  assert.equal(sentA[0].type, 'thread_event');
  assert.equal(sentA[0].threadId, 'th-1');
  assert.equal(sentB.length, 0);
  router.unsubscribe('fw-aaa', fakeWsA);
  router.dispatch('fw-aaa', 'th-1', { type: 'x' });
  assert.equal(sentA.length, 1);
});
