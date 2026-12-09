import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspaceThreadsRouter from '../scripts/dashboard/server/routes/workspace/threads.js';
import { createThread, updateThread, readThread } from '../scripts/dashboard/server/lib/thread-store.js';

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-routes-'));
const wsManager = { get: (id) => (id === 'fw-route-test' ? { id, directory: wsDir } : null) };
const calls = [];
const fakeThreadManager = {
  delegate: async (workspaceId, opts) => {
    calls.push(['delegate', workspaceId, opts]);
    const t = createThread(wsDir, { prompt: opts.prompt, mode: opts.mode || 'local' });
    updateThread(wsDir, t.id, { status: 'queued' });
    return readThread(wsDir, t.id);
  },
  delegateAttempts: async (workspaceId, opts) => {
    calls.push(['delegateAttempts', workspaceId, opts]);
    const results = [];
    for (let k = 1; k <= opts.attempts; k++) {
      const t = createThread(wsDir, { prompt: opts.prompt, mode: opts.mode || 'worktree' });
      updateThread(wsDir, t.id, { status: 'queued' });
      results.push(readThread(wsDir, t.id));
    }
    return results;
  },
  approve: async () => { calls.push(['approve']); },
  steer: async (workspaceId, threadId, text) => { calls.push(['steer', workspaceId, threadId, text]); },
  stop: async () => { calls.push(['stop']); },
  markDone: async (workspaceId, threadId) => { calls.push(['markDone', workspaceId, threadId]); },
  continueThread: async (workspaceId, threadId, text) => { calls.push(['continueThread', workspaceId, threadId, text]); },
  approveTasks: async (workspaceId, threadId) => {
    calls.push(['approveTasks', workspaceId, threadId]);
    return [{ id: 'th-child1-aaaa' }, { id: 'th-child2-bbbb' }];
  },
};

const app = express();
app.use(express.json());
app.use('/api/workspaces/:id/threads', workspaceThreadsRouter(wsManager, fakeThreadManager));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test('404 for unknown workspace', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-nope/threads`);
  assert.equal(res.status, 404);
});

test('POST delegates and returns 201 thread; GET lists it; GET by id includes events', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'hello world', mode: 'local', planFirst: false }),
  });
  assert.equal(res.status, 201);
  const thread = await res.json();
  assert.equal(thread.status, 'queued');

  const list = await (await fetch(`${base()}/api/workspaces/fw-route-test/threads`)).json();
  assert.equal(list.length, 1);

  const one = await (await fetch(`${base()}/api/workspaces/fw-route-test/threads/${thread.id}`)).json();
  assert.ok(Array.isArray(one.events));
});

test('unknown thread id on GET returns 404; diff on non-git workspace returns 500', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/th-zzzz-zzzz`);
  assert.equal(res.status, 404);
  const list = await (await fetch(`${base()}/api/workspaces/fw-route-test/threads`)).json();
  const diffRes = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${list[0].id}/diff`);
  assert.equal(diffRes.status, 500);
});

test('POST / with missing prompt returns 400 with error message', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'prompt is required');
});

test('POST / surfaces the real delegate error message instead of a generic 500', async () => {
  // A worktree delegation on a non-git workspace throws a user-actionable
  // validation error. The route must surface that message (400), not bury it
  // under the generic "Failed to delegate thread" 500.
  const orig = fakeThreadManager.delegate;
  fakeThreadManager.delegate = async () => {
    throw new Error('Worktree mode requires the workspace folder to be a git repository');
  };
  try {
    const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'continue the game', mode: 'worktree', planFirst: false }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /git repository/);
  } finally {
    fakeThreadManager.delegate = orig;
  }
});

test('POST /comments routes an inline diff comment through steer; missing body 500s', async () => {
  // Create a real thread so command() can read it back after the steer call.
  const t = createThread(wsDir, { prompt: 'review me', mode: 'worktree' });
  updateThread(wsDir, t.id, { status: 'queued' });
  calls.length = 0;
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/comments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'src/app.js', line: 42, body: 'rename this var' }),
  });
  assert.equal(res.status, 200);
  const steerCall = calls.find(c => c[0] === 'steer');
  assert.ok(steerCall, 'steer was called');
  assert.equal(steerCall[2], t.id);
  assert.match(steerCall[3], /Inline diff comment on src\/app\.js:42/);
  assert.match(steerCall[3], /rename this var/);

  const bad = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/comments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'src/app.js', line: 42 }),
  });
  assert.equal(bad.status, 500);
});

// CODE-02: a comment on a REMOVED line carries the OLD file's line number, which
// is a different file from the one the agent has on disk -- the text must say so.
test('POST /comments: side "old" tells the agent the number is an OLD-file line; side "new" reads as a file line; any other side is refused', async () => {
  const t = createThread(wsDir, { prompt: 'review sides', mode: 'worktree' });
  updateThread(wsDir, t.id, { status: 'queued' });
  const post = (payload) => fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/comments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });

  calls.length = 0;
  assert.equal((await post({ path: 'src/app.js', line: 7, side: 'old', body: 'why was this removed?' })).status, 200);
  const oldText = calls.find(c => c[0] === 'steer')[3];
  assert.match(oldText, /^\[Inline diff comment on src\/app\.js, line 7 of the OLD file \(a removed line\)\]\n/);
  assert.match(oldText, /why was this removed\?/);

  calls.length = 0;
  assert.equal((await post({ path: 'src/app.js', line: 9, side: 'new', body: 'ok' })).status, 200);
  assert.match(calls.find(c => c[0] === 'steer')[3], /^\[Inline diff comment on src\/app\.js:9\]\n/);

  calls.length = 0;
  assert.equal((await post({ path: 'src/app.js', line: 9, side: 'left', body: 'x' })).status, 500);
  assert.equal(calls.some(c => c[0] === 'steer'), false, 'nothing reached the agent');
});

test('POST /threads/:id/mark-done returns 200 and calls markDone', async () => {
  const t = createThread(wsDir, { prompt: 'local review', mode: 'local' });
  updateThread(wsDir, t.id, { status: 'queued' });
  calls.length = 0;
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/mark-done`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 200);
  const markCall = calls.find(c => c[0] === 'markDone');
  assert.ok(markCall, 'markDone was called');
  assert.equal(markCall[2], t.id);
});

test('POST /threads/:id/continue routes text through continueThread and returns 200', async () => {
  const t = createThread(wsDir, { prompt: 'finished thread', mode: 'local' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'running' });
  updateThread(wsDir, t.id, { status: 'done' });
  calls.length = 0;
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/continue`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'keep going' }),
  });
  assert.equal(res.status, 200);
  const call = calls.find(c => c[0] === 'continueThread');
  assert.ok(call, 'continueThread was called');
  assert.equal(call[2], t.id);
  assert.equal(call[3], 'keep going');
});

test('POST /threads/:id/continue on nonexistent thread returns 404', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/th-zzzz-zzzz/continue`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'x' }),
  });
  assert.equal(res.status, 404);
});

test('POST /threads/:id/stop on nonexistent thread returns 404', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/th-zzzz-zzzz/stop`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error, 'Thread not found');
});

test('GET /threads/triage returns only unread automation threads; after POST /read it disappears', async () => {
  // Create an automation thread directly via createThread (source='automation', unread)
  const autoThread = createThread(wsDir, { prompt: 'automation job', mode: 'local', source: 'automation' });

  // Should appear in triage
  const triageRes = await fetch(`${base()}/api/workspaces/fw-route-test/threads/triage`);
  assert.equal(triageRes.status, 200);
  const triage = await triageRes.json();
  const inTriage = triage.find(t => t.id === autoThread.id);
  assert.ok(inTriage, 'automation thread appears in triage');
  assert.equal(inTriage.source, 'automation');
  assert.ok(!inTriage.readAt);

  // Mark it read via the route
  const readRes = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${autoThread.id}/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(readRes.status, 200);
  const readThread = await readRes.json();
  assert.ok(readThread.readAt, 'readAt is set after mark-read');

  // No longer in triage
  const triageAfter = await (await fetch(`${base()}/api/workspaces/fw-route-test/threads/triage`)).json();
  assert.ok(!triageAfter.find(t => t.id === autoThread.id), 'disappears from triage after mark-read');
});

test('POST / with parentId passes it through to delegate', async () => {
  calls.length = 0;
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'child task', mode: 'local', planFirst: false, parentId: 'th-abc123-def456' }),
  });
  assert.equal(res.status, 201);
  const delegateCall = calls.find(c => c[0] === 'delegate');
  assert.ok(delegateCall, 'delegate was called');
  assert.equal(delegateCall[2].parentId, 'th-abc123-def456');
});

test('PATCH /plan-tasks persists re-id-ed edits on an awaiting_approval thread', async () => {
  // Walk a real thread to awaiting_approval via the store.
  const t = createThread(wsDir, { prompt: 'plan me', mode: 'local', planStyle: 'tasks' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'planning' });
  updateThread(wsDir, t.id, { status: 'awaiting_approval' });
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/plan-tasks`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tasks: [
      { id: 'whatever', title: 'Edited A', prompt: 'do edited A' },
      { title: 'B', prompt: 'do B' },
    ] }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.planTasks.length, 2);
  assert.equal(body.planTasks[0].id, 'pt-1');
  assert.equal(body.planTasks[0].title, 'Edited A');
  assert.equal(body.planTasks[1].id, 'pt-2');
  // persisted
  assert.equal(readThread(wsDir, t.id).planTasks[1].prompt, 'do B');
});

test('PATCH /plan-tasks rejects a non-array / malformed task list with 500', async () => {
  const t = createThread(wsDir, { prompt: 'plan me 2', mode: 'local', planStyle: 'tasks' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'planning' });
  updateThread(wsDir, t.id, { status: 'awaiting_approval' });
  const bad = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/plan-tasks`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tasks: [{ title: 'no prompt' }] }),
  });
  assert.equal(bad.status, 500);
});

test('PATCH /plan-tasks rejects an empty array with 500', async () => {
  const t = createThread(wsDir, { prompt: 'plan me empty', mode: 'local', planStyle: 'tasks' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'planning' });
  updateThread(wsDir, t.id, { status: 'awaiting_approval' });
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/plan-tasks`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tasks: [] }),
  });
  // withErrorHandler converts thrown errors to 500 with the action name, not
  // the raw message; so we assert the status code and that the thread was NOT
  // mutated (planTasks still null, since the thread has no existing planTasks).
  assert.equal(res.status, 500);
  assert.equal(readThread(wsDir, t.id).planTasks, null, 'planTasks not mutated on empty-array rejection');
});

test('PATCH /plan-tasks with 15 tasks is capped to MAX_PLAN_TASKS (12)', async () => {
  const t = createThread(wsDir, { prompt: 'plan overflow', mode: 'local', planStyle: 'tasks' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'planning' });
  updateThread(wsDir, t.id, { status: 'awaiting_approval' });
  const fifteen = Array.from({ length: 15 }, (_, i) => ({
    id: `whatever-${i}`,
    title: `Task ${i + 1}`,
    prompt: `do task ${i + 1}`,
  }));
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/plan-tasks`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tasks: fifteen }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.planTasks.length, 12, 'PATCH must cap plan tasks at 12');
  // Verify persistence
  const stored = readThread(wsDir, t.id);
  assert.equal(stored.planTasks.length, 12, 'persisted planTasks must be capped at 12');
  // IDs should be re-assigned pt-1 through pt-12
  assert.equal(stored.planTasks[0].id, 'pt-1');
  assert.equal(stored.planTasks[11].id, 'pt-12');
});

test('PATCH /plan-tasks 404 for unknown thread', async () => {
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/th-zzzz-zzzz/plan-tasks`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tasks: [{ title: 'A', prompt: 'a' }] }),
  });
  assert.equal(res.status, 404);
});

test('POST /approve-tasks returns parent + children', async () => {
  const t = createThread(wsDir, { prompt: 'plan me 3', mode: 'local', planStyle: 'tasks' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'planning' });
  updateThread(wsDir, t.id, { status: 'awaiting_approval' });
  calls.length = 0;
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/approve-tasks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.parent && body.parent.id === t.id);
  assert.equal(body.children.length, 2);
  const call = calls.find(c => c[0] === 'approveTasks');
  assert.ok(call, 'approveTasks was called');
  assert.equal(call[2], t.id);
});

test('GET /threads/triage excludes user-source threads', async () => {
  // All threads from prior tests are user-source (created via delegate stub which
  // uses createThread without source param -> defaults to user).
  const triageRes = await fetch(`${base()}/api/workspaces/fw-route-test/threads/triage`);
  const triage = await triageRes.json();
  // The automation thread from the previous test is now read (readAt set) so not in triage.
  // Any remaining threads in the dir should be user-source and excluded.
  for (const t of triage) {
    assert.equal(t.source, 'automation', `unexpected user thread in triage: ${t.id}`);
  }
});

test('POST / with attempts=2 calls delegateAttempts and returns array (201)', async () => {
  calls.length = 0;
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'try it', mode: 'worktree', attempts: 2 }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.ok(Array.isArray(body), 'response is an array');
  assert.equal(body.length, 2, 'two attempt threads returned');
  const call = calls.find(c => c[0] === 'delegateAttempts');
  assert.ok(call, 'delegateAttempts was called');
  assert.equal(call[2].attempts, 2);
  assert.equal(call[2].prompt, 'try it');
  // Single-delegate path NOT called when attempts >= 2
  assert.ok(!calls.find(c => c[0] === 'delegate'), 'delegate was NOT called for the attempts path');
});

test('POST / with attempts=1 or missing attempts uses single delegate path', async () => {
  calls.length = 0;
  const res1 = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'single', mode: 'local', planFirst: false, attempts: 1 }),
  });
  assert.equal(res1.status, 201);
  const body1 = await res1.json();
  // Single thread object (not array) is returned
  assert.ok(!Array.isArray(body1), 'single thread returned (not array) for attempts=1');
  calls.length = 0;
  const res2 = await fetch(`${base()}/api/workspaces/fw-route-test/threads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'no attempts field', mode: 'local', planFirst: false }),
  });
  assert.equal(res2.status, 201);
  assert.ok(!Array.isArray(await res2.json()), 'single thread returned when attempts absent');
});

// --- CR2: persisted diff snapshot ---

test('CR2: GET /diff on a merged thread with mergedDiff returns the snapshot (200, not 500)', async () => {
  const snapshot = { base: 'main', files: [{ path: 'a.txt', added: 2, removed: 0, binary: false, patch: '@@ ...' }] };
  const t = createThread(wsDir, { prompt: 'cr2 merged', mode: 'worktree' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'running' });
  updateThread(wsDir, t.id, { status: 'needs_review' });
  updateThread(wsDir, t.id, { status: 'merged', mergedDiff: snapshot });
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/diff`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.base, 'main');
  assert.equal(body.files.length, 1);
  assert.equal(body.files[0].path, 'a.txt');
});

test('CR2: GET /diff on a merged thread with null mergedDiff returns {base:null,files:[]} (200)', async () => {
  const t = createThread(wsDir, { prompt: 'cr2 merged no diff', mode: 'worktree' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'running' });
  updateThread(wsDir, t.id, { status: 'needs_review' });
  updateThread(wsDir, t.id, { status: 'merged' });
  // mergedDiff is null (default) - no snapshot was captured
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/diff`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { base: null, files: [] });
});

test('CR2: GET /diff on a done thread with mergedDiff returns the snapshot (200)', async () => {
  const snapshot = { base: 'HEAD', files: [{ path: 'b.txt', added: 5, removed: 1, binary: false, patch: '' }] };
  const t = createThread(wsDir, { prompt: 'cr2 done', mode: 'local' });
  updateThread(wsDir, t.id, { status: 'queued' });
  updateThread(wsDir, t.id, { status: 'running' });
  updateThread(wsDir, t.id, { status: 'needs_review' });
  updateThread(wsDir, t.id, { status: 'done', mergedDiff: snapshot });
  const res = await fetch(`${base()}/api/workspaces/fw-route-test/threads/${t.id}/diff`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.base, 'HEAD');
  assert.equal(body.files[0].path, 'b.txt');
});
