/**
 * ChatSessionManager.getOrCreateSession must never cache a dead init.
 *
 * Incident 2026-09-29: the in-flight `_initPromise` was cached and the bootstrap
 * hung on a busy memory index, so every later message awaited the same promise
 * ("Preparing..." for 50+ minutes). The init is now raced against a deadline; on
 * timeout or rejection the cache is cleared so the NEXT prompt starts fresh, and
 * a session that arrives late is disposed, never adopted.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { SESSION_INIT_DEADLINE_MS } from '../scripts/dashboard/server/lib/agent-bootstrap.js';

function freshRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'csm-init-')); }
const tick = (ms) => new Promise(r => setTimeout(r, ms));

/** A bootstrap whose every call is controllable from the test. */
function controllableBootstrap() {
  const calls = [];
  const bootstrap = () => new Promise((resolve, reject) => { calls.push({ resolve, reject }); });
  return { bootstrap, calls };
}

function makeMgr(extra = {}) {
  const disposed = [];
  const b = controllableBootstrap();
  const mgr = new ChatSessionManager(freshRoot(), {
    bootstrap: b.bootstrap,
    initDeadlineMs: 40,
    disposeSession: async (s) => { disposed.push(s); },
    ...extra,
  });
  return { mgr, disposed, calls: b.calls };
}

const fakeSession = (name) => ({ name, model: null, subscribe: () => () => {}, getSessionStats: () => ({ cost: 0 }) });

describe('getOrCreateSession init deadline', () => {
  it('exports ONE 45 s default', () => {
    assert.equal(SESSION_INIT_DEADLINE_MS, 45_000);
  });

  it('rejects within the deadline when the bootstrap never resolves', async () => {
    const { mgr } = makeMgr();
    const t0 = Date.now();
    await assert.rejects(mgr.getOrCreateSession(), /chat session did not start within/);
    assert.ok(Date.now() - t0 < 1500);
  });

  it('the NEXT call after a timeout starts a new attempt, and can succeed', async () => {
    const { mgr, calls } = makeMgr();
    await assert.rejects(mgr.getOrCreateSession(), /did not start/);
    const next = mgr.getOrCreateSession();
    assert.equal(calls.length, 2, 'a second bootstrap was started, not the dead promise reused');
    calls[1].resolve({ session: fakeSession('second') });
    const s = await next;
    assert.equal(s.name, 'second');
    assert.equal(mgr.getSession().name, 'second');
  });

  it('a rejected init also clears the cache', async () => {
    const { mgr, calls } = makeMgr({ initDeadlineMs: 300 });
    const p = mgr.getOrCreateSession();
    calls[0].reject(new Error('boom'));
    await assert.rejects(p, /boom/);
    mgr.getOrCreateSession().catch(() => {});
    assert.equal(calls.length, 2);
  });

  it('a session that resolves AFTER the deadline is disposed and never adopted', async () => {
    const { mgr, disposed, calls } = makeMgr();
    await assert.rejects(mgr.getOrCreateSession(), /did not start/);
    const late = fakeSession('late');
    calls[0].resolve({ session: late });
    await tick(20);
    assert.deepEqual(disposed, [late]);
    assert.equal(mgr.getSession(), null, 'late session must not be adopted');
  });

  it('a teardown while an init is in flight stops that init from adopting a session', async () => {
    const { mgr, disposed, calls } = makeMgr({ initDeadlineMs: 300 });
    const p = mgr.getOrCreateSession();
    p.catch(() => {});
    await mgr._teardownPiSession();
    const stale = fakeSession('stale');
    calls[0].resolve({ session: stale });
    await assert.rejects(p);
    assert.equal(mgr.getSession(), null);
    assert.deepEqual(disposed, [stale]);
    // and a fresh call starts a fresh attempt
    mgr.getOrCreateSession().catch(() => {});
    assert.equal(calls.length, 2);
  });

  it('a normal init still returns and caches the session', async () => {
    const { mgr, calls } = makeMgr({ initDeadlineMs: 300 });
    const p = mgr.getOrCreateSession();
    calls[0].resolve({ session: fakeSession('ok') });
    assert.equal((await p).name, 'ok');
    assert.equal((await mgr.getOrCreateSession()).name, 'ok');
    assert.equal(calls.length, 1);
  });
});
