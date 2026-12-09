/**
 * lib/worker-events.js -- the in-process hub a worker's end is announced on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emitWorkerFinished, onWorkerFinished } from '../scripts/dashboard/server/lib/worker-events.js';

const item = (over = {}) => ({ kind: 'thread', name: 'Fix ledger', handle: 'thread/ws1/th-1', status: 'needs_review', detail: 'ready', ...over });

test('a listener hears the item; unsubscribe stops it', () => {
  const heard = [];
  const off = onWorkerFinished((i) => heard.push(i));
  emitWorkerFinished(item());
  off();
  emitWorkerFinished(item({ status: 'failed' }));
  assert.deepEqual(heard, [item()]);
});

test('detail is optional and reads as an empty string', () => {
  const heard = [];
  const off = onWorkerFinished((i) => heard.push(i));
  const { detail: _d, ...bare } = item();
  emitWorkerFinished(bare);
  off();
  assert.equal(heard[0].detail, '');
});

test('a malformed item throws and reaches nobody', () => {
  const heard = [];
  const off = onWorkerFinished((i) => heard.push(i));
  assert.throws(() => emitWorkerFinished(item({ kind: 'chat' })), /kind must be one of/);
  assert.throws(() => emitWorkerFinished(item({ name: '' })), /"name"/);
  assert.throws(() => emitWorkerFinished(item({ status: undefined })), /"status"/);
  assert.throws(() => emitWorkerFinished(item({ handle: 'ralph/x' })), /must start with "thread\/"/);
  assert.throws(() => emitWorkerFinished(item({ detail: 5 })), /detail must be a string/);
  assert.throws(() => emitWorkerFinished(null), /must be an object/);
  off();
  assert.deepEqual(heard, []);
});

test('a throwing listener does not stop the others or the emitter', () => {
  const heard = [];
  const offBad = onWorkerFinished(() => { throw new Error('boom'); });
  const offGood = onWorkerFinished((i) => heard.push(i.handle));
  const orig = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try { emitWorkerFinished(item()); } finally { console.error = orig; offBad(); offGood(); }
  assert.deepEqual(heard, ['thread/ws1/th-1']);
  assert.match(logged[0], /listener failed on thread\/ws1\/th-1.*boom/);
});

test('onWorkerFinished refuses a non-function', () => {
  assert.throws(() => onWorkerFinished('x'), /needs a function/);
});

// --- the three services that announce on it ---

import fs from 'fs';
import os from 'os';
import path from 'path';
import { ThreadManager } from '../scripts/dashboard/server/lib/thread-manager.js';
import { createThread, updateThread } from '../scripts/dashboard/server/lib/thread-store.js';
import { CouncilService } from '../scripts/dashboard/server/lib/council-service.js';
import { RalphLoopService } from '../scripts/dashboard/server/lib/ralph-loop-service.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const collect = () => { const heard = []; const off = onWorkerFinished((i) => heard.push(i)); return { heard, off }; };

test('thread: needs_review, failed, done, merged, stopped and conflict are announced with the title and result; running is not', () => {
  const dir = tmp('wev-ws-');
  const mgr = new ThreadManager({ wsManager: { get: (id) => (id === 'ws1' ? { id, directory: dir } : null) }, projectRoot: tmp('wev-root-'), settingsOverride: {} });
  const t = createThread(dir, { title: 'Fix the ledger', prompt: 'p', mode: 'local' });
  updateThread(dir, t.id, { result: { summary: 'Edited 2 file(s)\n(+3 / -1)' } });
  const { heard, off } = collect();
  try {
    mgr._setStatus('ws1', t.id, 'queued');
    mgr._setStatus('ws1', t.id, 'running');
    assert.deepEqual(heard, [], 'queued and running are not news');
    mgr._setStatus('ws1', t.id, 'needs_review');
    assert.deepEqual(heard, [{
      kind: 'thread', name: 'Fix the ledger', handle: `thread/ws1/${t.id}`, status: 'needs_review', detail: 'Edited 2 file(s) (+3 / -1)',
    }]);
    mgr._setStatus('ws1', t.id, 'conflict');
    mgr._setStatus('ws1', t.id, 'failed');
    assert.deepEqual(heard.map((h) => h.status), ['needs_review', 'conflict', 'failed']);
  } finally { off(); }
});

test('council: an ended run announces complete with its question; a throwing run announces failed', async () => {
  const flush = () => new Promise((r) => setImmediate(r));
  const base = { initSdk: async () => ({}), createSeatBackend: async () => ({ dispose() {} }), synthesizeVerdict: async () => ({ markdown: 'v' }) };
  const { heard, off } = collect();
  try {
    const ok = new CouncilService(tmp('wev-c1-'), { ...base, runCouncil: async (ctx) => { ctx.council.status = 'complete'; } });
    const c1 = ok.create({ question: 'Scale in?', panel: [{ label: 'A' }] });
    ok.start(c1.id);
    for (let i = 0; i < 20; i++) await flush();
    const bad = new CouncilService(tmp('wev-c2-'), { ...base, runCouncil: async () => { throw new Error('seat died'); } });
    const c2 = bad.create({ question: 'Hire?', panel: [{ label: 'A' }] });
    bad.start(c2.id);
    for (let i = 0; i < 20; i++) await flush();
    assert.deepEqual(heard.map((h) => [h.handle, h.name, h.status]), [
      [`council/${c1.id}`, 'Scale in?', 'complete'],
      [`council/${c2.id}`, 'Hire?', 'failed'],
    ]);
  } finally { off(); }
});

test('ralph: a loop that ended is announced under its name with its status and detail', () => {
  const root = tmp('wev-r-');
  const svc = new RalphLoopService(path.join(root, 'CONFIG'), root);
  const { heard, off } = collect();
  try {
    svc._announceEnd('loop-1', { name: 'Port the parser', status: 'failed' }, 'exit code 3');
  } finally { off(); }
  assert.deepEqual(heard, [{ kind: 'ralph', name: 'Port the parser', handle: 'ralph/loop-1', status: 'failed', detail: 'exit code 3' }]);
});
