/**
 * Unit tests for the snapshot-SSE primitive.
 *
 * `createSnapshotSource` is the watcher/debounce/compute core extracted so that
 * BOTH the single-topic `setupSnapshotSSE` route helper and the multiplexed
 * stream hub drive identical behaviour from one implementation.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'events';
import express from 'express';
import { createSnapshotSource, setupSnapshotSSE } from '../scripts/dashboard/server/lib/snapshot-sse.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('createSnapshotSource sends an initial snapshot on start', async () => {
  const seen = [];
  const source = createSnapshotSource(
    { compute: () => ({ n: 1 }), watch: new EventEmitter() },
    { onSnapshot: (p) => seen.push(p), onError: (m) => seen.push({ error: m }) },
  );
  source.start();
  await wait(20);
  source.close();
  assert.deepEqual(seen, [{ n: 1 }]);
});

test('createSnapshotSource recomputes on an emitter event, debounced', async () => {
  const emitter = new EventEmitter();
  let n = 0;
  const seen = [];
  const source = createSnapshotSource(
    { compute: () => ({ n: ++n }), watch: emitter, debounceMs: 20 },
    { onSnapshot: (p) => seen.push(p), onError: () => {} },
  );
  source.start();
  await wait(10);
  emitter.emit('change');
  emitter.emit('change');
  emitter.emit('change');
  await wait(80);
  source.close();
  // Initial + ONE coalesced recompute, not three.
  assert.deepEqual(seen, [{ n: 1 }, { n: 2 }]);
});

test('createSnapshotSource routes a compute throw to onError, not onSnapshot', async () => {
  const snapshots = [];
  const errors = [];
  const source = createSnapshotSource(
    { compute: () => { throw new Error('compute exploded'); }, watch: new EventEmitter() },
    { onSnapshot: (p) => snapshots.push(p), onError: (m) => errors.push(m) },
  );
  source.start();
  await wait(20);
  source.close();
  assert.deepEqual(snapshots, []);
  assert.deepEqual(errors, ['compute exploded']);
});

test('createSnapshotSource close() removes every emitter listener and stops snapshots', async () => {
  const watched = new EventEmitter();
  const extra = new EventEmitter();
  const seen = [];
  const source = createSnapshotSource(
    {
      compute: () => ({ ok: true }),
      watch: watched,
      emitters: [{ emitter: extra, event: 'bump' }],
      debounceMs: 5,
    },
    { onSnapshot: (p) => seen.push(p), onError: () => {} },
  );
  source.start();
  await wait(20);
  assert.equal(watched.listenerCount('change'), 1);
  assert.equal(extra.listenerCount('bump'), 1);

  source.close();
  assert.equal(watched.listenerCount('change'), 0);
  assert.equal(extra.listenerCount('bump'), 0);

  watched.emit('change');
  extra.emit('bump');
  await wait(30);
  assert.equal(seen.length, 1, 'no snapshot after close');
});

test('setupSnapshotSSE still writes plain data frames and a named snapshot_error', async () => {
  const emitter = new EventEmitter();
  let fail = false;
  const app = express();
  app.get('/ok', (req, res) => setupSnapshotSSE(req, res, {
    compute: () => { if (fail) throw new Error('nope'); return { hello: 'world' }; },
    watch: emitter,
    debounceMs: 5,
  }));
  const server = app.listen(0);
  const port = server.address().port;

  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/ok`, { signal: controller.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  async function readUntil(predicate) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (predicate(buf)) return;
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
    if (!predicate(buf)) assert.fail(`timed out waiting; buffer so far:\n${buf}`);
  }

  await readUntil((b) => b.includes('data: {"hello":"world"}'));
  fail = true;
  emitter.emit('change');
  await readUntil((b) => b.includes('event: snapshot_error'));
  assert.match(buf, /event: snapshot_error\ndata: \{"message":"nope"\}/);

  controller.abort();
  await new Promise((r) => server.close(r));
});
