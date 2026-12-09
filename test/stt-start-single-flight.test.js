import test from 'node:test';
import assert from 'node:assert/strict';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

const tick = () => new Promise((r) => setImmediate(r));

/** A service whose worker "start" is a controllable promise. */
function slowStartService() {
  const svc = new STTService();
  svc._model = 'm1';
  const ctl = { starts: 0 };
  svc._doStart = (model) => {
    ctl.starts++;
    return new Promise((resolve, reject) => {
      ctl.ok = () => { svc._ready = true; svc._proc = {}; svc._model = model; resolve(); };
      ctl.fail = (e) => reject(e);
    });
  };
  return { svc, ctl };
}

test('feeds during a start await it instead of throwing, and arrive in call order', async () => {
  const { svc, ctl } = slowStartService();
  const sent = [];
  svc._send = (obj) => sent.push(obj.id);
  const p = svc.start('m1');
  const feeds = [1, 2, 3].map((n) => svc.streamFeed('s' + n, Buffer.alloc(4), 2));
  await tick();
  assert.deepEqual(sent, [], 'nothing sent while the start is in flight');
  ctl.ok();
  await Promise.all([p, ...feeds]);
  assert.deepEqual(sent, ['s1', 's2', 's3']);
  assert.equal(ctl.starts, 1, 'one start only');
});

test('start(sameModel) while starting joins the in-flight promise', async () => {
  const { svc, ctl } = slowStartService();
  const a = svc.start('m1');
  const b = svc.start('m1');
  ctl.ok();
  await Promise.all([a, b]);
  assert.equal(ctl.starts, 1);
});

test('start(differentModel) while starting still rejects', async () => {
  const { svc, ctl } = slowStartService();
  const a = svc.start('m1');
  await assert.rejects(() => svc.start('m2'), /already starting/);
  ctl.ok();
  await a;
});

test('a failed start rejects every waiter with the real error and the next call retries', async () => {
  const { svc, ctl } = slowStartService();
  svc._send = () => {};
  const p = svc.start('m1');
  const f1 = svc.streamFeed('a', Buffer.alloc(4), 2);
  const f2 = svc.streamFeed('b', Buffer.alloc(4), 2);
  const settled = Promise.allSettled([p, f1, f2]);
  ctl.fail(new Error('model load exploded'));
  for (const r of await settled) {
    assert.equal(r.status, 'rejected');
    assert.match(r.reason.message, /model load exploded/);
  }
  const retry = svc.streamFeed('c', Buffer.alloc(4), 2);
  await tick();
  assert.equal(ctl.starts, 2, 'rejection was not cached');
  ctl.ok();
  await retry;
});

test('a session reports a given error message once per turn and logs the suppressed count', async () => {
  const svc = new STTService();
  const results = [];
  const session = svc.createStreamingSession('e1', { onResult: (r) => results.push(r) });
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  try {
    for (let i = 0; i < 5; i++) session._reportError('boom');
    session._reportError('other');
    assert.deepEqual(results.map((r) => r.message), ['boom', 'other']);
    session._endTurnErrors();
    assert.ok(logs.some((l) => /suppressed 4 repeat\(s\) of "boom"/.test(l)), logs.join('\n'));
    session._reportError('boom');
    assert.equal(results.length, 3, 'a new turn reports the message again');
  } finally {
    console.error = orig;
  }
});
