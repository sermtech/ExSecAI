/**
 * A stored `claudeSessionId` whose transcript no longer exists on disk makes a
 * chat permanently dead: every spawn passes `--resume <id>`, the CLI exits 1
 * with "No conversation found with session ID: <id>" on stderr, and nothing
 * ever clears the id. Measured against claude 2.1.219 on 2026-08-06 -- the
 * whole of stdout for such a spawn is ONE line:
 *
 *   {"type":"result","subtype":"error_during_execution","is_error":true,
 *    "num_turns":0,"session_id":"<the dead id>", ...}
 *
 * Note what is NOT there: no `system:init`. That absence is the detection
 * signal used here, because it is protocol-level and cannot race -- stderr
 * arrives on a different pipe, so a verdict taken at the moment the `result`
 * line is parsed may not yet have seen the sentence that explains it. The
 * decision is therefore deferred to the child's `close`, where stdio is
 * flushed, and the stderr text is what distinguishes a dead session from any
 * other startup failure.
 *
 * Real cause on this machine: claude keys transcripts by cwd, so moving
 * C:\PROJECTS -> E:\PROJECTS orphaned every session id stored for a workspace
 * outside the moved repo (8 of 26 workspace claude chats on 2026-08-06).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createClaudeBackend } from '../scripts/dashboard/server/lib/backends/claude-backend.js';

const DEAD = '2bccfa6e-6c1e-4eec-81b5-fb962ed3d554';
const NO_CONVERSATION = `No conversation found with session ID: ${DEAD}`;

function makeFakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdinWrites = [];
  child.stdin = { write: (s) => { child.stdinWrites.push(s); return true; }, end: () => {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.emit('exit', null, 'SIGTERM'); child.emit('close', null, 'SIGTERM'); return true; };
  child.feedLine = (obj) => child.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'));
  /** The real startup-failure sequence: stderr, the lone result line, exit, close. */
  child.failToResume = (stderrText = NO_CONVERSATION) => {
    child.stderr.emit('data', Buffer.from(stderrText));
    child.feedLine({
      type: 'result', subtype: 'error_during_execution', is_error: true,
      num_turns: 0, duration_ms: 0, session_id: DEAD, total_cost_usd: 0,
    });
    child.emit('exit', 1, null);
    child.emit('close', 1, null);
  };
  return child;
}

function makeBackend(opts = {}) {
  const spawns = [];
  const lost = [];
  const events = [];
  const backend = createClaudeBackend({
    cwd: 'C:/ws',
    projectRoot: 'C:/proj',
    sessionId: opts.sessionId ?? DEAD,
    appendSystemPromptFile: opts.appendSystemPromptFile ?? null,
    onSessionLost: (sid) => lost.push(sid),
    spawnImpl: (cmd, args, options) => {
      const child = makeFakeChild();
      spawns.push({ cmd, args, options, child });
      return child;
    },
    killImpl: (child) => child.kill(),
  });
  backend.subscribe((e) => events.push(e));
  return { backend, spawns, lost, events };
}

const hasFlag = (args, flag) => args.includes(flag);
const flagValue = (args, flag) => args[args.indexOf(flag) + 1];

test('a dead resume target is dropped and the turn replays on a fresh session', async () => {
  const { backend, spawns, lost, events } = makeBackend();

  await backend.prompt({ text: 'check my emails' });
  assert.equal(spawns.length, 1);
  assert.equal(flagValue(spawns[0].args, '--resume'), DEAD, 'the first spawn resumes the stored id');

  spawns[0].child.failToResume();

  assert.deepEqual(lost, [DEAD], 'the owner is told the id is gone so it can be cleared on disk');
  assert.equal(spawns.length, 2, 'the turn is replayed on a second spawn');
  assert.equal(hasFlag(spawns[1].args, '--resume'), false, 'the replay never resumes the dead id again');
  assert.deepEqual(
    JSON.parse(spawns[1].child.stdinWrites[0]).message.content,
    'check my emails',
    'the replay carries the exact message the user sent',
  );
  assert.equal(events.filter((e) => e.type === 'error').length, 0, 'a recovered turn shows the user no error');
});

test('the seed transcript is withheld from the resume spawn and applied to the replay', async () => {
  const { backend, spawns } = makeBackend({ appendSystemPromptFile: 'C:/tmp/seed.md' });

  await backend.prompt({ text: 'hello' });
  assert.equal(
    hasFlag(spawns[0].args, '--append-system-prompt-file'), false,
    'a live session id suppresses the seed, so a healthy resume keeps identical argv',
  );

  spawns[0].child.failToResume();
  assert.equal(
    flagValue(spawns[1].args, '--append-system-prompt-file'), 'C:/tmp/seed.md',
    'once the id is dropped the fresh session is seeded with the prior conversation',
  );
});

test('a startup failure that is not a dead session is surfaced, not retried', async () => {
  const { backend, spawns, lost, events } = makeBackend();

  await backend.prompt({ text: 'hello' });
  spawns[0].child.failToResume('Invalid API key - please run /login');

  assert.deepEqual(lost, [], 'a good session id is never discarded on an unrelated failure');
  assert.equal(spawns.length, 1, 'an unrelated failure is not replayed');
  const errors = events.filter((e) => e.type === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /Invalid API key/, 'the user is shown what stderr actually said');
});

test('a dead session found with no turn in flight is cleared without a replay', async () => {
  const { backend, spawns, lost, events } = makeBackend();

  await backend.getOrCreateSession();
  spawns[0].child.failToResume();

  assert.deepEqual(lost, [DEAD]);
  assert.equal(spawns.length, 1, 'there was no turn to replay');
  const errors = events.filter((e) => e.type === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /No conversation found/);
});

test('the next turn after a recovery starts clean', async () => {
  const { backend, spawns, events } = makeBackend();

  await backend.prompt({ text: 'first' });
  spawns[0].child.failToResume();
  // The replay child answers normally.
  spawns[1].child.feedLine({ type: 'system', subtype: 'init', session_id: 'fresh-1234' });
  spawns[1].child.feedLine({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.01 });

  assert.equal(events.filter((e) => e.type === 'turn_end').length, 1, 'the replayed turn completes');

  await backend.prompt({ text: 'second' });
  assert.equal(spawns.length, 2, 'the healthy child is reused');
  assert.equal(
    JSON.parse(spawns[1].child.stdinWrites[1]).message.content, 'second',
    'the turn lock was released, so the next prompt goes through',
  );
});
