/**
 * LiveAssistSession._initAgent caches its init across chunks, so it carries the
 * same rule as ChatSessionManager.getOrCreateSession (2026-09-29 incident): a
 * bootstrap that never settles is rejected at a deadline and the cache is
 * cleared; a late session is disposed, never adopted.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { LiveAssistSession } from '../scripts/dashboard/server/lib/live-assist-session.js';

const tick = (ms) => new Promise(r => setTimeout(r, ms));

function makeSession(extra = {}) {
  const calls = [];
  const disposed = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-init-'));
  const s = new LiveAssistSession(root, { agentName: 't', sessionMode: 'full' }, null, {
    bootstrap: () => new Promise((resolve, reject) => { calls.push({ resolve, reject }); }),
    disposeSession: async (x) => { disposed.push(x); },
    initDeadlineMs: 40,
    ...extra,
  });
  return { s, calls, disposed };
}

describe('LiveAssistSession init deadline', () => {
  it('rejects at the deadline, and the next call starts a fresh attempt', async () => {
    const { s, calls } = makeSession();
    await assert.rejects(s._initAgent(), /live assist session did not start within/);
    const next = s._initAgent();
    assert.equal(calls.length, 2);
    calls[1].resolve({ session: { name: 'second' } });
    assert.equal((await next).name, 'second');
  });

  it('a late session is disposed and not adopted', async () => {
    const { s, calls, disposed } = makeSession();
    await assert.rejects(s._initAgent(), /did not start/);
    const late = { name: 'late' };
    calls[0].resolve({ session: late });
    await tick(20);
    assert.deepEqual(disposed, [late]);
    assert.equal(s.agentSession, null);
  });
});
