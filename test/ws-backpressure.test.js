import test from 'node:test';
import assert from 'node:assert/strict';
import { isWsBackpressured, awaitWsDrain } from '../scripts/dashboard/server/lib/ws-helpers.js';

const OPEN = 1, CLOSED = 3;

test('isWsBackpressured is true only above threshold', () => {
  assert.equal(isWsBackpressured({ bufferedAmount: 10 }, 100), false);
  assert.equal(isWsBackpressured({ bufferedAmount: 200 }, 100), true);
  assert.equal(isWsBackpressured({}, 100), false);
});

test('awaitWsDrain resolves once the buffer falls below threshold', async () => {
  const ws = { bufferedAmount: 1000, readyState: OPEN };
  setTimeout(() => { ws.bufferedAmount = 0; }, 30);
  await awaitWsDrain(ws, { threshold: 100, intervalMs: 5 });
  assert.equal(ws.bufferedAmount, 0);
});

test('awaitWsDrain bails out promptly if the socket is closed', async () => {
  const ws = { bufferedAmount: 1_000_000, readyState: CLOSED };
  await awaitWsDrain(ws, { threshold: 100, intervalMs: 5 });
  assert.ok(true);
});

test('awaitWsDrain bails out if the signal aborts', async () => {
  const ws = { bufferedAmount: 1_000_000, readyState: OPEN };
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  await awaitWsDrain(ws, { threshold: 100, intervalMs: 5, signal: ac.signal });
  assert.ok(true);
});
