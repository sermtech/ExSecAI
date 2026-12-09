/**
 * MemoryIndexProxy lifecycle, against a FAKE host (test/helpers/fake-memory-host.js)
 * that speaks the real protocol. What each test guards:
 *  - the deadline: a read against a wedged index must reject by name, not hang
 *  - exit rejects pending by name; the next call restarts the child
 *  - the restart back-off doubles per consecutive unhealthy exit and resets after a
 *    healthy run, so a crash loop cannot spin
 *  - close(): graceful shutdown, kill after the grace period, no orphan when the
 *    parent dies
 * The real host over a real store is covered by memory-index-host.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'helpers', 'fake-memory-host.js');
const PARENT = path.join(HERE, 'helpers', 'proxy-parent.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeProxy(opts = {}) {
  const logs = [];
  const proxy = new MemoryIndexProxy('unused', { hostPath: FAKE, log: (l) => logs.push(l), ...opts });
  return { proxy, logs };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function waitDead(pid, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await sleep(50);
  }
  return false;
}

test('a call round-trips, structured values survive, and status reports the child', async () => {
  const { proxy } = makeProxy();
  try {
    assert.equal(proxy.status().alive, false, 'lazy: no child before the first call');
    const r = await proxy.search('ok', 3);
    assert.deepEqual(r.args, ['ok', 3]);
    assert.ok(r.set instanceof Set && r.set.has(2), 'a Set crosses the channel');
    const st = proxy.status();
    assert.equal(st.alive, true);
    assert.equal(st.pid, r.pid);
    assert.equal(st.pending, 0);
    assert.equal(st.filesIndexed, 7);
    assert.equal(st.restarts, 0);
  } finally { await proxy.close(); }
});

test('a host-side error rejects with its name and message', async () => {
  const { proxy } = makeProxy();
  try {
    await assert.rejects(proxy.getEntity('fail'), (e) => e.name === 'FakeError' && e.message === 'boom' && e.hostStack === 'fake stack');
  } finally { await proxy.close(); }
});

test('a read that never answers rejects by name at the deadline, and its late reply is ignored', async () => {
  const { proxy } = makeProxy({ deadlines: { read: 150 } });
  try {
    const t0 = Date.now();
    await assert.rejects(proxy.graphSearch('hang'), (e) => e.name === 'MemoryCallTimeoutError' && /graphSearch exceeded 150ms/.test(e.message));
    const took = Date.now() - t0;
    assert.ok(took >= 140 && took < 1500, `rejected at the deadline, took ${took}ms`);
    assert.equal(proxy.status().pending, 0, 'the timed-out call is no longer pending');
    // the child is still healthy and serves the next call
    assert.equal((await proxy.search('ok')).method, 'search');
  } finally { await proxy.close(); }
});

test('a per-call deadline overrides the class default; sync has no deadline by default', async () => {
  const { proxy } = makeProxy({ deadlines: { read: 5000 } });
  try {
    await assert.rejects(proxy.call('search', ['hang'], { deadlineMs: 100 }), (e) => e.name === 'MemoryCallTimeoutError');
    const slow = await proxy.sync('slow:400'); // longer than any read deadline here
    assert.equal(slow.method, 'sync');
  } finally { await proxy.close(); }
});

test('killing the child rejects pending calls by name; the parent survives and the next call succeeds', async () => {
  const { proxy, logs } = makeProxy({ backoff: { baseMs: 50, maxMs: 200, healthyMs: 60_000 } });
  try {
    const first = await proxy.search('ok');
    const pending = [proxy.graphSearch('hang'), proxy.sync('hang')];
    const settled = Promise.allSettled(pending);
    await sleep(100);
    assert.equal(proxy.status().pending, 2);
    assert.equal(proxy.status().syncing, true);
    process.kill(first.pid, 'SIGKILL');
    const results = await settled;
    for (const r of results) {
      assert.equal(r.status, 'rejected');
      assert.equal(r.reason.name, 'MemoryHostExitedError');
    }
    assert.equal(proxy.status().pending, 0);
    assert.equal(proxy.status().syncing, false);
    assert.match(proxy.status().lastError, /memory host exited/);

    const again = await proxy.search('ok');
    assert.notEqual(again.pid, first.pid, 'a fresh child answered');
    assert.equal(proxy.status().restarts, 1);
    assert.ok(logs.some((l) => /exited pid=\d+ code=null signal=SIGKILL/.test(l) || /exited pid=\d+ code=\d+/.test(l)), 'exit logged with code/signal');
    assert.ok(logs.filter((l) => /started pid=/.test(l)).length === 2, 'both starts logged');
  } finally { await proxy.close(); }
});

test('the restart back-off doubles per consecutive unhealthy exit', async () => {
  const { proxy } = makeProxy({ backoff: { baseMs: 200, maxMs: 5000, healthyMs: 60_000 } });
  try {
    await proxy.search('ok');
    await assert.rejects(proxy.getEntity('crash'), (e) => e.name === 'MemoryHostExitedError');
    let t0 = Date.now();
    await proxy.search('ok'); // exit #1 -> wait ~200ms
    const d1 = Date.now() - t0;
    await assert.rejects(proxy.getEntity('crash'), (e) => e.name === 'MemoryHostExitedError');
    t0 = Date.now();
    await proxy.search('ok'); // exit #2 -> wait ~400ms
    const d2 = Date.now() - t0;
    assert.ok(d1 >= 180, `first restart waited ${d1}ms, expected >= 200`);
    assert.ok(d2 >= 380, `second restart waited ${d2}ms, expected >= 400`);
  } finally { await proxy.close(); }
});

test('the back-off is capped, and a healthy run resets it', async () => {
  const capped = makeProxy({ backoff: { baseMs: 100, maxMs: 120, healthyMs: 60_000 } });
  try {
    await capped.proxy.search('ok');
    for (let i = 0; i < 3; i++) {
      await assert.rejects(capped.proxy.getEntity('crash'), (e) => e.name === 'MemoryHostExitedError');
      const t0 = Date.now();
      await capped.proxy.search('ok');
      const d = Date.now() - t0;
      assert.ok(d < 1000, `restart ${i + 1} waited ${d}ms; the cap is 120ms`);
    }
  } finally { await capped.proxy.close(); }

  const healthy = makeProxy({ backoff: { baseMs: 800, maxMs: 5000, healthyMs: 100 } });
  try {
    await healthy.proxy.search('ok');
    await sleep(250); // a healthy run: longer than healthyMs
    await assert.rejects(healthy.proxy.getEntity('crash'), (e) => e.name === 'MemoryHostExitedError');
    const t0 = Date.now();
    await healthy.proxy.search('ok');
    const d = Date.now() - t0;
    assert.ok(d < 700, `restart after a healthy run waited ${d}ms; base back-off is 800ms and should not apply`);
  } finally { await healthy.proxy.close(); }
});

test('close() shuts the child down gracefully, then refuses further calls', async () => {
  const { proxy, logs } = makeProxy();
  const r = await proxy.search('ok');
  await proxy.close();
  assert.equal(await waitDead(r.pid), true, 'child exited');
  assert.ok(logs.some((l) => /\(requested\)/.test(l)), 'exit was logged as requested');
  await assert.rejects(proxy.search('ok'), (e) => e.name === 'MemoryProxyClosedError');
  assert.equal(proxy.status().restarts, 0, 'a requested exit is not a crash');
});

test('close() kills a child that ignores shutdown after the grace period', async () => {
  const logs = [];
  const proxy = new MemoryIndexProxy('unused', {
    hostPath: FAKE,
    log: (l) => logs.push(l),
    graceMs: 200,
    forkFn: (file, args, o) => fork(file, [...args, 'ignore-shutdown'], o),
  });
  const r = await proxy.search('ok');
  const t0 = Date.now();
  await proxy.close();
  const took = Date.now() - t0;
  assert.ok(took >= 190 && took < 4000, `close took ${took}ms`);
  assert.equal(await waitDead(r.pid), true, 'child was killed');
  assert.ok(logs.some((l) => /did not exit within 200ms/.test(l)));
});

test('a method that is not on the list is refused, and markDirty with no child is a no-op', async () => {
  const { proxy } = makeProxy();
  await assert.rejects(proxy.call('dropTable', []), /not an RPC method/);
  await assert.rejects(proxy.call('markDirty', []), /not an RPC method/);
  proxy.markDirty();
  assert.equal(proxy.status().alive, false, 'markDirty does not start a child');
  await proxy.close();
});

const freeze = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const turn = () => new Promise((r) => setImmediate(r));

test('a reply already sent survives a parent freeze past the deadline', async () => {
  const { proxy } = makeProxy({ deadlines: { read: 300 } });
  try {
    await proxy.search('ok');
    const call = proxy.graphSearch('slow:50');
    await turn(); await turn();
    freeze(600);
    assert.deepEqual((await call).args, ['slow:50']);
  } finally { await proxy.close(); }
});

test('a host paused with the parent, answering just after the wake, is not failed', async () => {
  const { proxy } = makeProxy({ deadlines: { read: 300 } });
  try {
    await proxy.search('ok');
    const call = proxy.graphSearch('slow:700');
    await turn(); await turn();
    freeze(600);
    assert.deepEqual((await call).args, ['slow:700']);
  } finally { await proxy.close(); }
});

test('a hung host still rejects after a freeze, and the real timeout is logged', async () => {
  const { proxy, logs } = makeProxy({ deadlines: { read: 200 } });
  try {
    await proxy.search('ok');
    const call = proxy.graphSearch('hang');
    await turn(); await turn();
    freeze(1200);
    const woke = Date.now();
    await assert.rejects(call, (e) => e.name === 'MemoryCallTimeoutError');
    assert.ok(Date.now() - woke < 400, `rejected ${Date.now() - woke}ms after the wake`);
    assert.ok(logs.some((l) => /graphSearch timed out after 200ms awake/.test(l)), 'the timeout leaves a trace');
  } finally { await proxy.close(); }
});

test('a settled call leaves no deadline timer behind', async () => {
  const { proxy } = makeProxy({ deadlines: { read: 60_000 } });
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  try {
    await proxy.search('ok');
    const before = timers();
    await proxy.search('ok');
    assert.ok(timers() <= before, 'the deadline and its sampler are both cleared');
  } finally { await proxy.close(); }
});

test('a proxy whose parent dies leaves no orphan host', async () => {
  const parent = spawn(process.execPath, [PARENT], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  const pid = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('parent never reported a child pid')), 15_000);
    parent.stdout.on('data', (c) => {
      out += c;
      const m = /CHILD_PID=(\d+)/.exec(out);
      if (m) { clearTimeout(t); resolve(Number(m[1])); }
    });
  });
  assert.equal(alive(pid), true);
  parent.kill('SIGKILL');
  assert.equal(await waitDead(pid), true, `child ${pid} outlived its parent`);
});
