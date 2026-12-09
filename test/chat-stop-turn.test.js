/**
 * ChatSessionManager#stopTurn -- the main chat's ONE stop entry point
 * (2026-10-18). The chat socket used to branch on the lane itself: claude got
 * abortClaude(), pi got a bare session.abort(). Two holes followed. Claude's
 * kill emits no terminal event, so the client spun forever; and pi's abort()
 * leaves the SDK's follow-up queue intact, so messages sent mid-turn surfaced
 * later, unanswered. The socket now calls stopTurn and nothing else.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';

function managerOnLane(lane, { stopGraceMs = 20 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-stop-'));
  const mgr = new ChatSessionManager(root, { stopGraceMs });
  mgr.getActiveBackendName = () => lane;
  const disposed = [];
  mgr.disposePiSession = async () => { disposed.push('pi'); mgr._agentSession = null; };
  return { mgr, disposed };
}

function fakePiSession({ abortResult = Promise.resolve(), queued = { steering: [], followUp: [] } } = {}) {
  return {
    isStreaming: true,
    aborted: 0,
    clearQueue() { const q = queued; queued = { steering: [], followUp: [] }; return q; },
    abort() { this.aborted++; return abortResult; },
  };
}

test('pi: stop aborts, drops the SDK queue and reports how many it cancelled', async () => {
  const { mgr, disposed } = managerOnLane('pi');
  const session = fakePiSession({ queued: { steering: ['s'], followUp: ['f1', 'f2'] } });
  mgr._agentSession = session;
  const out = mgr.stopTurn();
  await out.done;
  assert.equal(session.aborted, 1);
  assert.equal(out.cancelled, 3, 'counted synchronously, so the client is answered at once');
  assert.deepEqual(session.clearQueue(), { steering: [], followUp: [] }, 'nothing left to surface later');
  assert.deepEqual(disposed, [], 'a confirmed stop keeps the session');
});

test('pi: a stop the SDK never confirms is escalated to disposing the session', async () => {
  const { mgr, disposed } = managerOnLane('pi');
  mgr._agentSession = fakePiSession({ abortResult: new Promise(() => {}) });
  await mgr.stopTurn().done;
  assert.deepEqual(disposed, ['pi']);
});

test('pi: force disposes at once', async () => {
  const { mgr, disposed } = managerOnLane('pi', { stopGraceMs: 60_000 });
  mgr._agentSession = fakePiSession({ abortResult: new Promise(() => {}) });
  await mgr.stopTurn({ force: true }).done;
  assert.deepEqual(disposed, ['pi']);
});

test('pi: stop with no session is a no-op that still answers', async () => {
  const { mgr } = managerOnLane('pi');
  assert.equal(mgr.stopTurn().cancelled, 0);
});

test('claude: stop goes to the claude backend', async () => {
  const { mgr } = managerOnLane('claude-code');
  let aborted = 0;
  mgr._claude = { abort() { aborted++; return Promise.resolve(); } };
  assert.equal(mgr.stopTurn().cancelled, 0);
  assert.equal(aborted, 1);
});

test('every stop moves the stop generation, so a turn still being prepared can bail', async () => {
  const { mgr } = managerOnLane('pi');
  const before = mgr.stopGeneration;
  await mgr.stopTurn().done;
  assert.equal(mgr.stopGeneration, before + 1);
});

test('claude: done follows the backend\'s own interrupt, and force disposes the child', async () => {
  const { mgr } = managerOnLane('claude-code');
  let release;
  mgr._claude = { abort() { return new Promise((r) => { release = r; }); } };
  let settled = false;
  const { done } = mgr.stopTurn();
  done.then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, 'waits for the CLI to end the interrupted turn');
  release();
  await done;
  const disposed = [];
  mgr._claude = { abort() { return new Promise(() => {}); }, async dispose() { disposed.push('claude'); } };
  await mgr.stopTurn({ force: true }).done;
  assert.deepEqual(disposed, ['claude']);
});
