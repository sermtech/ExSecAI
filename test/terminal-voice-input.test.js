import { test, after } from 'node:test';
import assert from 'node:assert';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { terminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import { TERMINAL_CONTROL_KEYS, toTerminalInput } from '../scripts/core/terminal-dictation.js';
import { computedEcho, PROMPT_RE } from './fixtures/shell-commands.js';

/**
 * Voice control of terminal PTYs: the server-held voice target and the REST
 * input path (docs/plans/2026-08-28-voice-terminal-control-design.md).
 *
 * THE PROPERTY UNDER TEST IS STRUCTURAL: text delivered through
 * `POST /api/terminal/input` goes through `toTerminalInput`, so a dictated
 * string CANNOT carry the carriage return that would execute it. Execution is
 * a separate enumerated `key` -- the one named door beside the sanitiser.
 *
 * The execution tests use a PowerShell expression whose OUTPUT differs from
 * its SOURCE -- `echo ('PW'+'NED')` prints PWNED, a string that appears
 * nowhere in what was typed -- so "did it run" is decidable from the
 * scrollback without parsing prompts.
 *
 * Real PTYs (powershell.exe), destroyed in finally blocks, same as
 * terminal-session-workspace.test.js.
 */

const CWD = process.cwd();

// One router + one HTTP server (and one terminal host, over a temp terminals
// dir -- never the live data root) for the whole file.
const TERMINALS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-voice-input-'));
const { router, ready } = setupTerminal(CWD, { terminalsDir: TERMINALS_DIR });
await ready;
const app = express();
app.use(express.json());
app.use('/api/terminal', router);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
const BASE = `http://127.0.0.1:${server.address().port}/api/terminal`;

after(async () => {
  server.close();
  // Ends the host and its shells (the dashboard's own shutdown leaves them running).
  await terminalSessionManager.shutdownHost();
  await terminalSessionManager.shutdownAll();
  await fs.promises.rm(TERMINALS_DIR, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
});

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

function createSession(options = {}) {
  return terminalSessionManager.createSession(CWD, 80, 24, options);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A live terminal's rendered screen (the server-side emulator), as one string. */
async function screenText(id) {
  return ((await terminalSessionManager.getRenderedLines(id)) ?? []).join('\n');
}

/** Poll the rendered screen until `predicate` holds or `timeoutMs` passes. */
async function waitForScrollback(id, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const data = await screenText(id);
    if (predicate(data)) return data;
    if (Date.now() > deadline) return data;
    await sleep(250);
  }
}

/** Wait for the shell prompt so typed input lands at a prompt, not into boot. */
function waitForPrompt(id) {
  return waitForScrollback(id, (d) => PROMPT_RE.test(d));
}

test('TERMINAL_CONTROL_KEYS is the enter/ctrl-c enum and nothing else', () => {
  assert.deepStrictEqual(Object.keys(TERMINAL_CONTROL_KEYS).sort(), ['ctrl-c', 'enter']);
  assert.strictEqual(TERMINAL_CONTROL_KEYS.enter, '\r');
  assert.strictEqual(TERMINAL_CONTROL_KEYS['ctrl-c'], '\x03');
  // The enum values are exactly what toTerminalInput strips: the door and the
  // wall must disagree, or the door is not a door.
  for (const seq of Object.values(TERMINAL_CONTROL_KEYS)) {
    assert.strictEqual(toTerminalInput(`a${seq}b`).includes(seq), false);
  }
});

test('manager: setVoiceTarget/getVoiceTarget round-trip; unknown id refused', async () => {
  const id = await createSession();
  try {
    assert.strictEqual(terminalSessionManager.setVoiceTarget('nope'), false);
    assert.strictEqual(terminalSessionManager.setVoiceTarget(id), true);
    assert.strictEqual(terminalSessionManager.getVoiceTarget(), id);
    assert.strictEqual(terminalSessionManager.setVoiceTarget(null), true);
    assert.strictEqual(terminalSessionManager.getVoiceTarget(), null);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  }
});

test('manager: destroying the target session clears the voice target', async () => {
  const id = await createSession();
  terminalSessionManager.setVoiceTarget(id);
  await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  assert.strictEqual(terminalSessionManager.getVoiceTarget(), null);
});

test('manager: destroying a NON-target session leaves the target alone', async () => {
  const a = await createSession();
  const b = await createSession();
  try {
    terminalSessionManager.setVoiceTarget(a);
    await terminalSessionManager.destroySession(b, -1, 'test-cleanup');
    assert.strictEqual(terminalSessionManager.getVoiceTarget(), a);
  } finally {
    await terminalSessionManager.destroySession(a, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('GET /sessions carries voiceTargetSessionId', async () => {
  const id = await createSession();
  try {
    terminalSessionManager.setVoiceTarget(id);
    const { status, body } = await api('GET', '/sessions');
    assert.strictEqual(status, 200);
    assert.strictEqual(body.voiceTargetSessionId, id);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  }
});

test('PUT /voice-target by sessionId; unknown id 404; null clears', async () => {
  const id = await createSession();
  try {
    let r = await api('PUT', '/voice-target', { sessionId: id });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, id);

    r = await api('PUT', '/voice-target', { sessionId: 'missing' });
    assert.strictEqual(r.status, 404);

    r = await api('PUT', '/voice-target', { sessionId: null });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(terminalSessionManager.getVoiceTarget(), null);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  }
});

test('PUT /voice-target by name: case-insensitive; miss 404 names live sessions', async () => {
  const id = await createSession({ name: 'build' });
  try {
    let r = await api('PUT', '/voice-target', { name: 'Build' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, id);
    assert.strictEqual(r.body.name, 'build');

    r = await api('PUT', '/voice-target', { name: 'no such terminal' });
    assert.strictEqual(r.status, 404);
    assert.ok(Array.isArray(r.body.names), 'a miss lists the live names');
    assert.ok(r.body.names.includes('build'));
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('PUT /voice-target: a spoken number word reaches a default T{n} name', async () => {
  const id = await createSession({ name: 't3' });
  try {
    const r = await api('PUT', '/voice-target', { name: 'three' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, id);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('PUT /voice-target: a duplicate name is ambiguous, 409, and sets nothing', async () => {
  const a = await createSession({ name: 'dup' });
  const b = await createSession({ name: 'dup' });
  try {
    const r = await api('PUT', '/voice-target', { name: 'dup' });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(terminalSessionManager.getVoiceTarget(), null);
  } finally {
    await terminalSessionManager.destroySession(a, -1, 'test-cleanup');
    await terminalSessionManager.destroySession(b, -1, 'test-cleanup');
  }
});

test('POST /input with no target anywhere is 409 no_target', async () => {
  terminalSessionManager.setVoiceTarget(null);
  const r = await api('POST', '/input', { text: 'echo hello' });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'no_target');
});

test('POST /input: unknown key is 400 unknown_key and writes nothing', async () => {
  const id = await createSession();
  try {
    const r = await api('POST', '/input', { sessionId: id, key: 'del' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.body.code, 'unknown_key');
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  }
});

test('POST /input: text that sanitises to nothing, with no key, is 400', async () => {
  const id = await createSession();
  try {
    const r = await api('POST', '/input', { sessionId: id, text: '\r\n\x1b' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.body.code, 'nothing_to_send');
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  }
});

test('a CR inside dictated text NEVER executes; key enter DOES', async () => {
  const id = await createSession();
  try {
    terminalSessionManager.setVoiceTarget(id);
    await waitForPrompt(id);

    // Dictated text carrying a CR. If the CR survived, PowerShell would run
    // the line and the scrollback would contain the CONCATENATED output --
    // a string that appears nowhere in the typed source.
    let r = await api('POST', '/input', { text: computedEcho('PW', 'NED') + '\rjunk' });
    assert.strictEqual(r.status, 200);
    // The echoed text reaches the scrollback; give it time to be sure the
    // absence below is an absence, not a race.
    await waitForScrollback(id, (d) => d.includes('junk'));
    assert.ok(
      !(await screenText(id)).includes('PWNED'),
      'text with an embedded CR must not execute',
    );

    // Clear the staged junk (Ctrl+C at a prompt abandons the line), then type
    // the command and press the one named door.
    await api('POST', '/input', { key: 'ctrl-c' });
    await sleep(300);
    r = await api('POST', '/input', { text: computedEcho('PW', 'NED'), key: 'enter' });
    assert.strictEqual(r.status, 200);
    const data = await waitForScrollback(id, (d) => d.includes('PWNED'));
    assert.ok(data.includes('PWNED'), `key:'enter' executes the staged line; scrollback tail: ${JSON.stringify(data.slice(-400))}`);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('POST /input falls back to the voice target when sessionId is absent', async () => {
  const id = await createSession();
  try {
    terminalSessionManager.setVoiceTarget(id);
    await waitForPrompt(id);
    const r = await api('POST', '/input', { text: 'echo targeted' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, id);
    // PSReadLine (loaded by the shell-integration bootstrap) colours the echo
    // of typed input -- `\x1b[93mecho \x1b[mtargeted` -- so compare without SGR codes.
    const plain = (d) => d.replace(/\x1b\[[0-9;]*m/g, '');
    const data = await waitForScrollback(id, (d) => plain(d).includes('echo targeted'));
    assert.ok(plain(data).includes('echo targeted'));
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('PUT /voice-target by position: the Nth live terminal of the project, stopped ones skipped', async () => {
  const a = await createSession();
  const b = await createSession();
  const c = await createSession();
  try {
    let r = await api('PUT', '/voice-target', { name: 'two', project: 'general' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, b);
    assert.strictEqual(r.body.project, 'general');
    assert.strictEqual(terminalSessionManager.getVoiceTarget(), b);

    r = await api('PUT', '/voice-target', { name: 'terminal 3', project: 'general' });
    assert.strictEqual(r.body.sessionId, c);

    // Stop the middle terminal (it stays registered, as a stopped row): the third now answers to number two.
    await terminalSessionManager.destroySession(b, -1, 'stop');
    assert.strictEqual(terminalSessionManager.isStopped(b), true, 'b is registered but not alive');
    r = await api('PUT', '/voice-target', { name: '2', project: 'general' });
    assert.strictEqual(r.body.sessionId, c);
    r = await api('PUT', '/voice-target', { name: '3', project: 'general' });
    assert.strictEqual(r.status, 404, 'only two live terminals are left');
    assert.strictEqual(r.body.count, 2);
  } finally {
    await terminalSessionManager.closeTerminal(a);
    await terminalSessionManager.closeTerminal(b);
    await terminalSessionManager.closeTerminal(c);
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('PUT /voice-target by position: another project is skipped; out of range is 404 with the count line', async () => {
  const g = await createSession();
  const w = await createSession({ workspaceId: 'no-such-workspace-is-general' });
  try {
    // A deleted workspace's terminal counts under General, so General has two.
    let r = await api('PUT', '/voice-target', { name: 'two', project: 'general' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, w);

    r = await api('PUT', '/voice-target', { name: 'five', project: 'general' });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.body.code, 'out_of_range');
    assert.strictEqual(r.body.count, 2);
    assert.strictEqual(r.body.error, 'There is no terminal 5. This project has terminals 1 to 2.');

    r = await api('PUT', '/voice-target', { name: 'one', project: 'some-other-project' });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.body.count, 0);
    assert.strictEqual(r.body.error, 'There is no terminal 1. This project has no terminals.');
  } finally {
    await terminalSessionManager.destroySession(g, -1, 'test-cleanup');
    await terminalSessionManager.destroySession(w, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('PUT /voice-target: a non-number name with a project uses the name rule; every 200 carries project', async () => {
  const id = await createSession({ name: 'build' });
  try {
    let r = await api('PUT', '/voice-target', { name: 'build', project: 'general' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, id);
    assert.strictEqual(r.body.project, 'general', 'the named terminal project key');

    r = await api('PUT', '/voice-target', { name: 'build' });
    assert.strictEqual(r.body.project, 'general');

    r = await api('PUT', '/voice-target', { sessionId: id });
    assert.strictEqual(r.body.project, 'general');

    r = await api('PUT', '/voice-target', { sessionId: null });
    assert.strictEqual(r.body.project, null, 'a cleared target has no project');
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});

test('PUT /voice-target: a number word WITHOUT project resolves by the T-name rule, not by position', async () => {
  // Creation order says "two" is the second terminal ('other'); the T-name says it is T2.
  const t2 = await createSession({ name: 'T2' });
  const other = await createSession({ name: 'other' });
  try {
    const r = await api('PUT', '/voice-target', { name: 'two' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sessionId, t2);
    assert.strictEqual(r.body.project, 'general');
  } finally {
    await terminalSessionManager.destroySession(other, -1, 'test-cleanup');
    await terminalSessionManager.destroySession(t2, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});
