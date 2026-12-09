/**
 * GATE SPEND IS VISIBLE (2026-09-11).
 *
 * `evaluateGate` spawns the pi CLI to run an LLM judge and, until this file
 * existed, never recorded what that judge cost. `MEMORY/daily_cost.json` -- the
 * ledger the daily budget gate reads -- could not see a single gate, and the
 * per-run `state.cost` counted Ralph branch spend only. The owner's `lecture`
 * workflow has FOUR LLM gates per run with `actionOnFail: retry_branch`, so
 * "what did that lecture cost" had no answer.
 *
 * THE MECHANISM: the pi CLI persists a session JSONL and every assistant message
 * carries the PROVIDER'S OWN cost (`message.usage.cost.total`) -- not an
 * estimate from a price table this repo would have to keep current. `--session-dir`
 * (`node_modules/@mariozechner/pi-coding-agent/dist/cli/args.js:62`) points that
 * file at a directory the gate owns, so the sum is exactly this call's spend and
 * nothing else's.
 *
 * NO TEST HERE SPAWNS A REAL `pi` OR MAKES A REAL MODEL CALL. The session files
 * are written by hand and the child process is faked through `safeSpawn`'s
 * existing `_spawn` seam.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';

import { buildPiArgs, evaluateGate, readSessionCost } from '../scripts/supervisor/gate-evaluator.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** One line of a pi session JSONL. */
const sessionHeader = (id = 'sess-1') =>
  JSON.stringify({ type: 'session', id, timestamp: Date.now(), version: 8 });

const userMessage = (text) =>
  JSON.stringify({ type: 'message', message: { role: 'user', content: text } });

/**
 * An assistant message carrying the provider's own cost breakdown -- the shape
 * measured on a real session file on this machine, right down to the zeros a
 * free provider reports.
 */
const assistantMessage = (total) => JSON.stringify({
  type: 'message',
  message: {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'nanogpt',
    model: 'some-model',
    usage: {
      input: 1000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 1020,
      cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total },
    },
    stopReason: 'stop',
  },
});

function writeSession(sessionDir, lines, name = '2026-09-11T00-00-00-000Z_abc.jsonl') {
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, name), lines.join('\n') + '\n', 'utf8');
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------
// readSessionCost -- the sum itself
// ---------------------------------------------------------------------------

test('readSessionCost SUMS every assistant message in the session', async (t) => {
  const dir = tempDir('gate-cost-sum-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // A judge that thought twice: two assistant turns, one session.
  writeSession(dir, [
    sessionHeader(),
    userMessage('evaluate this'),
    assistantMessage(0.0125),
    assistantMessage(0.0075),
  ]);

  const read = readSessionCost(dir);
  assert.equal(read.error, null, 'a well-formed session is readable');
  assert.ok(Math.abs(read.cost - 0.02) < 1e-12, `summed both turns, got ${read.cost}`);
  assert.equal(read.messages, 2, 'and says how many turns it summed');
});

test('readSessionCost ignores the user turns and the non-message entries', async (t) => {
  const dir = tempDir('gate-cost-ignore-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeSession(dir, [
    sessionHeader(),
    JSON.stringify({ type: 'model_change', model: 'x' }),
    userMessage('evaluate this'),
    assistantMessage(0.004),
  ]);

  const read = readSessionCost(dir);
  assert.equal(read.cost, 0.004);
  assert.equal(read.messages, 1);
});

test('a FREE provider reports 0 and is NOT reported as unreadable', async (t) => {
  // The distinction this whole design turns on: "$0.00" and "I could not tell"
  // are different facts, and a ledger that collapses them is lying about one of
  // them. The real session file this fixture was measured from reads 0 because
  // the provider is free.
  const dir = tempDir('gate-cost-free-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeSession(dir, [sessionHeader(), userMessage('x'), assistantMessage(0)]);

  const read = readSessionCost(dir);
  assert.equal(read.cost, 0);
  assert.equal(read.error, null, 'free is a KNOWN zero, not an unknown one');
  assert.equal(read.messages, 1);
});

test('a MISSING session file reports an error alongside its zero', async (t) => {
  const dir = tempDir('gate-cost-missing-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = readSessionCost(dir);
  assert.equal(read.cost, 0);
  assert.ok(read.error, 'the zero is marked as UNKNOWN, not as free');
  assert.match(read.error, /no session file/i);
});

test('a session DIRECTORY that does not exist reports an error, never throws', async (t) => {
  const read = readSessionCost(path.join(os.tmpdir(), 'gate-cost-no-such-dir-xyz'));
  assert.equal(read.cost, 0);
  assert.ok(read.error);
});

test('a CORRUPT session file reports an error alongside its zero', async (t) => {
  const dir = tempDir('gate-cost-corrupt-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'broken.jsonl'), '{not json at all\nalso not json\n', 'utf8');

  const read = readSessionCost(dir);
  assert.equal(read.cost, 0);
  assert.ok(read.error, 'unparseable is UNKNOWN, not free');
});

// ---------------------------------------------------------------------------
// buildPiArgs
// ---------------------------------------------------------------------------

test('buildPiArgs points the CLI at the session dir the gate owns', () => {
  assert.deepEqual(
    buildPiArgs('/tmp/p.txt', 'some-model', '/tmp/sess'),
    ['-p', '@/tmp/p.txt', '--model', 'some-model', '--session-dir', '/tmp/sess'],
  );
  // The flag pi really accepts, spelled exactly as its arg parser reads it.
  assert.ok(buildPiArgs('/tmp/p.txt', null, '/tmp/sess').includes('--session-dir'));
});

test('buildPiArgs omits the flag when no session dir is asked for', () => {
  assert.deepEqual(buildPiArgs('/tmp/p.txt', undefined), ['-p', '@/tmp/p.txt']);
  assert.deepEqual(buildPiArgs('/tmp/p.txt', 'm'), ['-p', '@/tmp/p.txt', '--model', 'm']);
});

// ---------------------------------------------------------------------------
// evaluateGate -- end to end, with a FAKE child
// ---------------------------------------------------------------------------

const VERDICT_JSON = '{"verdict":"pass","reasoning":"looks fine","criteriaResults":[],"feedback":""}';

/**
 * Stand in for the pi CLI.
 *
 * `safeSpawn` already carries a `_spawn` seam for exactly this
 * (`scripts/core/spawn-utils.js:76-80`), so nothing new had to be invented to
 * keep a real model call out of the test suite. The fake reads `--session-dir`
 * out of its own argv, writes whatever session the test asked for, then answers
 * on stdout and closes -- which is the order the real CLI does it in, because
 * `SessionManager` appends each message with `appendFileSync` before the process
 * exits.
 */
function fakePi({ sessionLines, stdout = VERDICT_JSON, seen = {} }) {
  return (exec, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};

    const i = args.indexOf('--session-dir');
    seen.sessionDir = i >= 0 ? args[i + 1] : null;
    seen.args = args;

    setImmediate(() => {
      if (sessionLines && seen.sessionDir) writeSession(seen.sessionDir, sessionLines);
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      child.emit('close', 0);
    });
    return child;
  };
}

function gateFixture(t) {
  const dir = tempDir('gate-eval-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'branches', 'branch-1a'), { recursive: true });

  const phase = {
    id: 'phase-1',
    name: 'Research',
    branches: [{ id: 'branch-1a', name: 'One' }],
    gate: { id: 'gate-1', criteria: ['It is good'], maxRetries: 1 },
  };
  const phaseState = {
    status: 'running',
    gate: { status: 'pending', retries: 0, attempts: [] },
    branches: { 'branch-1a': { status: 'complete' } },
  };
  return { dir, phase, phaseState };
}

const logOf = (dir) => fs.readFileSync(path.join(dir, 'workflow.log'), 'utf8');

test('a gate REPORTS what its judge cost, on the verdict', async (t) => {
  const { dir, phase, phaseState } = gateFixture(t);
  const seen = {};

  const result = await evaluateGate(dir, phase, phaseState, {
    model: 'some-model',
    projectRoot: dir,
    _spawn: fakePi({ sessionLines: [sessionHeader(), userMessage('x'), assistantMessage(0.0125), assistantMessage(0.0075)], seen }),
  });

  assert.equal(result.verdict, 'pass', 'the verdict is unchanged by any of this');
  assert.ok(Math.abs(result.cost - 0.02) < 1e-12, `the gate says what it cost, got ${result.cost}`);

  // The session dir was really handed to the CLI, and it is INSIDE the workflow
  // directory so a gate's session cannot be confused with any other pi session
  // on this machine.
  assert.ok(seen.sessionDir, '--session-dir reached the child');
  assert.equal(path.dirname(seen.sessionDir), dir);

  // And it is cleaned up, like the prompt file beside it.
  assert.ok(!fs.existsSync(seen.sessionDir), 'the session dir was removed');
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.startsWith('.gate-')), [],
    'no gate scratch left behind at all',
  );
  assert.match(logOf(dir), /Gate gate-1 cost: \$0\.0200/, 'and the log says the amount');
});

test('an UNREADABLE session costs the gate nothing but its verdict, and SAYS so', async (t) => {
  // The one deliberate fallback in this feature. A cost read that fails must
  // never turn a passing gate into a failure -- the judge did its job and the
  // ledger missed it, which are different problems. The log is what keeps
  // "free" and "unknown" distinguishable afterwards.
  const { dir, phase, phaseState } = gateFixture(t);

  const result = await evaluateGate(dir, phase, phaseState, {
    model: 'some-model',
    projectRoot: dir,
    _spawn: fakePi({ sessionLines: null }),   // the child writes NO session file
  });

  assert.equal(result.verdict, 'pass', 'the verdict survives a failed cost read');
  assert.equal(result.cost, 0);
  assert.match(logOf(dir), /could not be read/i, 'the log says the zero is UNKNOWN');
  assert.ok(!/Gate gate-1 cost: \$0\.0000/.test(logOf(dir)), 'and does not report it as a known zero');
});

test('a CORRUPT session leaves the verdict alone too', async (t) => {
  const { dir, phase, phaseState } = gateFixture(t);
  const seen = {};

  const result = await evaluateGate(dir, phase, phaseState, {
    projectRoot: dir,
    _spawn: (exec, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      const i = args.indexOf('--session-dir');
      seen.sessionDir = args[i + 1];
      setImmediate(() => {
        fs.mkdirSync(seen.sessionDir, { recursive: true });
        fs.writeFileSync(path.join(seen.sessionDir, 'x.jsonl'), 'not json\n', 'utf8');
        child.stdout.emit('data', Buffer.from(VERDICT_JSON));
        child.emit('close', 0);
      });
      return child;
    },
  });

  assert.equal(result.verdict, 'pass');
  assert.equal(result.cost, 0);
  assert.match(logOf(dir), /could not be read/i);
});

test('a gate whose evaluator CRASHED still reports a cost field, never undefined', async (t) => {
  // `workflow-graph-runner.js` banks `verdict.cost` on every path. A field that
  // is sometimes absent would make the banker's type check the only thing
  // standing between a spawn failure and NaN in the ledger.
  const { dir, phase, phaseState } = gateFixture(t);

  const result = await evaluateGate(dir, phase, phaseState, {
    projectRoot: dir,
    _spawn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => child.emit('error', new Error('spawn ENOENT')));
      return child;
    },
  });

  assert.equal(result.error, 'spawn');
  assert.equal(result.cost, 0, 'a gate that never ran cost nothing');
});
