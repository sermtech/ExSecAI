import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  writeCheckpoint,
  readCheckpoint,
  deleteCheckpoint,
  listCheckpoints,
  pruneOldCheckpoints,
} from '../scripts/dashboard/server/lib/terminal-checkpoint.js';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { renderScrollback } from '../scripts/dashboard/server/lib/terminal-read.js';
import { EMULATOR_SCROLLBACK_ROWS } from '../scripts/dashboard/server/lib/terminal-emulator.js';
import { computedEcho, numberedLines, PROMPT_RE } from './fixtures/shell-commands.js';

/**
 * Phase 4 (docs/plans/2026-09-27-project-chat-panel.md): terminal PTY
 * checkpoints, the cold restore for a shell that ended (its exit, a host
 * restart, a reboot). The terminal HOST writes them (it outlives the server).
 *
 * Two groups:
 *   - Pure I/O over terminal-checkpoint.js (no PTY, fast).
 *   - Manager-level behavior with REAL PTYs (powershell.exe on win32), same
 *     convention as terminal-session-workspace.test.js and
 *     terminal-voice-input.test.js -- there is no fake for node-pty in this
 *     repo, so every session created here is destroyed in a finally block.
 *     Each test gets its OWN `TerminalSessionManager` instance (the class is
 *     exported for exactly this) over its OWN temp directory, so tests never
 *     share checkpoint state with each other or with the process-wide
 *     `terminalSessionManager` singleton other terminal test files use.
 */

const CWD = process.cwd();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpTerminalsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-checkpoint-test-'));
}

function checkpointFile(dir, sessionId) {
  return path.join(dir, sessionId, 'checkpoint.json');
}

/** Poll a manager's rendered screen for a session until predicate holds or timeout. */
async function waitForScrollback(mgr, id, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const data = ((await mgr.getRenderedLines(id)) ?? []).join('\n');
    if (predicate(data)) return data;
    if (Date.now() > deadline) return data;
    await sleep(250);
  }
}

function waitForPrompt(mgr, id) {
  return waitForScrollback(mgr, id, (d) => PROMPT_RE.test(d));
}

/**
 * End a manager's terminal host (its shells end, checkpoints written) and
 * disconnect, so no host or shell outlives the test. Idempotent: safe in a
 * finally after the test already stopped it.
 */
async function stop(mgr) {
  await mgr.shutdownHost();
  await mgr.shutdownAll();
}

// ---------------------------------------------------------------------------
// Pure I/O: terminal-checkpoint.js
// ---------------------------------------------------------------------------

test('writeCheckpoint/readCheckpoint round trip', () => {
  const dir = tmpTerminalsDir();
  try {
    const data = {
      name: 'T1',
      workspaceId: 'ws-1',
      cwd: CWD,
      cols: 80,
      rows: 24,
      lastCommandLine: 'echo hi',
      savedAt: Date.now(),
      scrollbackBase64: Buffer.from('hello world', 'utf8').toString('base64'),
    };
    writeCheckpoint(dir, 'sess-1', data);
    const read = readCheckpoint(dir, 'sess-1');
    assert.deepStrictEqual(read, data);
    assert.ok(fs.existsSync(checkpointFile(dir, 'sess-1')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readCheckpoint returns null for a session that was never written', () => {
  const dir = tmpTerminalsDir();
  try {
    assert.strictEqual(readCheckpoint(dir, 'nope'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('deleteCheckpoint removes the directory and reports whether one existed', () => {
  const dir = tmpTerminalsDir();
  try {
    writeCheckpoint(dir, 'sess-2', { name: 'T2', workspaceId: null, cwd: CWD, cols: 80, rows: 24, lastCommandLine: null, savedAt: Date.now(), scrollbackBase64: '' });
    assert.strictEqual(deleteCheckpoint(dir, 'sess-2'), true);
    assert.strictEqual(fs.existsSync(checkpointFile(dir, 'sess-2')), false);
    assert.strictEqual(deleteCheckpoint(dir, 'sess-2'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listCheckpoints lists every session, skipping an unreadable one', () => {
  const dir = tmpTerminalsDir();
  try {
    writeCheckpoint(dir, 'sess-a', { name: 'A', workspaceId: null, cwd: CWD, cols: 80, rows: 24, lastCommandLine: null, savedAt: 1, scrollbackBase64: '' });
    writeCheckpoint(dir, 'sess-b', { name: 'B', workspaceId: null, cwd: CWD, cols: 80, rows: 24, lastCommandLine: null, savedAt: 2, scrollbackBase64: '' });
    // A corrupt checkpoint: valid directory, unparsable file.
    fs.mkdirSync(path.join(dir, 'sess-corrupt'));
    fs.writeFileSync(path.join(dir, 'sess-corrupt', 'checkpoint.json'), '{ not json');

    const listed = listCheckpoints(dir).map((c) => c.sessionId).sort();
    assert.deepStrictEqual(listed, ['sess-a', 'sess-b']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listCheckpoints on a directory that does not exist yet is empty, not an error', () => {
  const dir = path.join(os.tmpdir(), `terminal-checkpoint-test-missing-${Date.now()}`);
  assert.deepStrictEqual(listCheckpoints(dir), []);
});

test('pruneOldCheckpoints removes only checkpoints older than maxAgeMs', () => {
  const dir = tmpTerminalsDir();
  try {
    const now = Date.now();
    const eightDaysMs = 8 * 24 * 60 * 60 * 1000;
    writeCheckpoint(dir, 'old', { name: 'Old', workspaceId: null, cwd: CWD, cols: 80, rows: 24, lastCommandLine: null, savedAt: now - eightDaysMs, scrollbackBase64: '' });
    writeCheckpoint(dir, 'fresh', { name: 'Fresh', workspaceId: null, cwd: CWD, cols: 80, rows: 24, lastCommandLine: null, savedAt: now, scrollbackBase64: '' });

    const removed = pruneOldCheckpoints(dir, 7 * 24 * 60 * 60 * 1000, now);
    assert.deepStrictEqual(removed, ['old']);
    assert.strictEqual(fs.existsSync(checkpointFile(dir, 'old')), false);
    assert.strictEqual(fs.existsSync(checkpointFile(dir, 'fresh')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Manager-level: real PTYs, own instance, own temp dir each.
// ---------------------------------------------------------------------------

test('unchanged output does not rewrite the checkpoint', async () => {
  const dir = tmpTerminalsDir();
  const mgr = new TerminalSessionManager();
  await mgr.configure({ terminalsDir: dir });
  let id;
  try {
    id = await mgr.createSession(CWD, 80, 24, { name: 'T-unchanged' });
    await waitForPrompt(mgr, id);

    await mgr.checkpointNow();
    assert.ok(fs.existsSync(checkpointFile(dir, id)), 'first write with real output must land');
    const firstMtime = fs.statSync(checkpointFile(dir, id)).mtimeMs;
    const firstContent = fs.readFileSync(checkpointFile(dir, id), 'utf8');

    // No new output since the write above -- outputChanged was reset to false.
    await sleep(50);
    await mgr.checkpointNow();
    const secondContent = fs.readFileSync(checkpointFile(dir, id), 'utf8');
    assert.strictEqual(secondContent, firstContent, 'unchanged output must not rewrite the file');

    // Now produce new output and confirm the gate DOES let a write through.
    mgr.writeToSession(id, 'echo changed\r');
    await waitForScrollback(mgr, id, (d) => d.includes('changed'));
    await mgr.checkpointNow();
    const thirdContent = fs.readFileSync(checkpointFile(dir, id), 'utf8');
    assert.notStrictEqual(thirdContent, firstContent, 'new output must produce a new write');
    void firstMtime;
  } finally {
    if (id) await mgr.destroySession(id, -1, 'test-cleanup');
    await stop(mgr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('destroySession deletes the checkpoint unless the reason keeps the terminal (stop)', async () => {
  const dirA = tmpTerminalsDir();
  const dirB = tmpTerminalsDir();
  const mgrA = new TerminalSessionManager();
  const mgrB = new TerminalSessionManager();
  await mgrA.configure({ terminalsDir: dirA });
  await mgrB.configure({ terminalsDir: dirB });
  let idA, idB;
  try {
    idA = await mgrA.createSession(CWD, 80, 24, { name: 'T-cleanup' });
    idB = await mgrB.createSession(CWD, 80, 24, { name: 'T-shutdown' });
    await waitForPrompt(mgrA, idA);
    await waitForPrompt(mgrB, idB);
    await mgrA.checkpointNow({ force: true });
    await mgrB.checkpointNow({ force: true });
    assert.ok(fs.existsSync(checkpointFile(dirA, idA)));
    assert.ok(fs.existsSync(checkpointFile(dirB, idB)));

    await mgrA.destroySession(idA, -1, 'client-destroy');
    assert.strictEqual(fs.existsSync(checkpointFile(dirA, idA)), false, 'an ordinary close deletes its checkpoint');

    await mgrB.destroySession(idB, -1, 'stop');
    assert.ok(fs.existsSync(checkpointFile(dirB, idB)), 'a stop preserves its checkpoint');
    idA = null;
    idB = null;
  } finally {
    if (idA) await mgrA.destroySession(idA, -1, 'test-cleanup');
    if (idB) await mgrB.destroySession(idB, -1, 'test-cleanup');
    await stop(mgrA);
    await stop(mgrB);
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('a stopped row after a simulated restart (new manager instance over the same dir, no PTYs)', async () => {
  const dir = tmpTerminalsDir();
  const mgr1 = new TerminalSessionManager();
  await mgr1.configure({ terminalsDir: dir });
  let id;
  try {
    id = await mgr1.createSession(CWD, 80, 24, { name: 'T-restart', workspaceId: 'ws-restart' });
    await waitForPrompt(mgr1, id);
    await mgr1.checkpointNow({ force: true });
    // 'stop' ends the shell and keeps the terminal with its checkpoint --
    // what a host restart or the shell exiting does.
    await mgr1.destroySession(id, -1, 'stop');
    await stop(mgr1);

    // A brand new instance, no live PTYs at all, "restarting" over the same dir.
    const mgr2 = new TerminalSessionManager();
    try {
      await mgr2.configure({ terminalsDir: dir });
      const rows = mgr2.list();
      const row = rows.find((r) => r.id === id);
      assert.ok(row, 'the registered terminal must surface in list()');
      assert.strictEqual(row.alive, false);
      assert.strictEqual(row.name, 'T-restart');
      assert.strictEqual(row.workspaceId, 'ws-restart');
      assert.strictEqual(mgr2.hasSession(id), false, 'a stopped row is not a live session');
      // The saved screen comes back with its geometry, and renders to plain
      // lines with no escape sequences left -- what the stopped tile shows.
      const saved = await mgr2.getStoppedCheckpoint(id);
      assert.strictEqual(saved.cols, 80);
      assert.strictEqual(saved.rows, 24);
      const lines = await renderScrollback(saved.ansi, { cols: saved.cols, rows: saved.rows });
      assert.ok(lines.some((l) => PROMPT_RE.test(l)), 'the prompt survives rendering');
      assert.ok(lines.every((l) => !l.includes('\x1b')), 'no raw ANSI escapes in rendered lines');
    } finally {
      await stop(mgr2);
    }
    id = null;
  } finally {
    if (id) await mgr1.destroySession(id, -1, 'test-cleanup');
    await stop(mgr1);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('start re-spawns a stopped terminal at its cwd UNDER THE SAME ID', async () => {
  const dir = tmpTerminalsDir();
  const mgr1 = new TerminalSessionManager();
  await mgr1.configure({ terminalsDir: dir });
  let id, started = false;
  const mgr2 = new TerminalSessionManager();
  try {
    id = await mgr1.createSession(CWD, 80, 24, { name: 'T-start-here' });
    await waitForPrompt(mgr1, id);
    await mgr1.checkpointNow({ force: true });
    await mgr1.destroySession(id, -1, 'stop');
    await stop(mgr1);

    await mgr2.configure({ terminalsDir: dir });
    assert.ok(mgr2.isStopped(id));

    const row = await mgr2.startTerminal(id);
    started = true;
    assert.strictEqual(row.id, id, 'the id survives the restart');
    assert.strictEqual(mgr2.hasSession(id), true);
    assert.strictEqual(mgr2.getSessionInfo(id).name, 'T-start-here');
    assert.strictEqual(mgr2.isStopped(id), false);
    assert.strictEqual(mgr2.list().filter((r) => r.id === id).length, 1, 'one row, now alive');

    await waitForPrompt(mgr2, id); // prove the new shell is really alive
  } finally {
    if (started) await mgr2.destroySession(id, -1, 'test-cleanup');
    await stop(mgr1);
    await stop(mgr2);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('re-run last command starts the shell and types the saved command line', async () => {
  const dir = tmpTerminalsDir();
  // Hand-craft a checkpoint directly (terminal-checkpoint.js), rather than
  // going through a live session, to pin an exact lastCommandLine without
  // depending on the input-line tracker's own behavior in this test.
  const marker = 'CHECK' + 'POINT'; // built from two literals, like the sibling voice-input test, so it cannot appear by accident
  writeCheckpoint(dir, 'restored-rerun', {
    name: 'T-rerun',
    workspaceId: null,
    cwd: CWD,
    cols: 80,
    rows: 24,
    lastCommandLine: computedEcho(marker.slice(0, 5), marker.slice(5)),
    savedAt: Date.now(),
    scrollbackBase64: '',
  });

  const mgr = new TerminalSessionManager();
  let newId;
  try {
    await mgr.configure({ terminalsDir: dir });
    // An unregistered checkpoint is ADOPTED at boot under its folder id.
    assert.ok(mgr.isStopped('restored-rerun'));

    newId = (await mgr.startTerminal('restored-rerun', { rerun: true })).id;
    assert.strictEqual(newId, 'restored-rerun');
    assert.strictEqual(mgr.isStopped('restored-rerun'), false);

    const out = await waitForScrollback(mgr, newId, (d) => d.includes(marker));
    assert.ok(out.includes(marker), `expected the re-run command's OUTPUT in scrollback, got: ${out.slice(-300)}`);
  } finally {
    if (newId) await mgr.destroySession(newId, -1, 'test-cleanup');
    await stop(mgr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('re-run with no known last command still starts the shell, never inventing a command', async () => {
  const dir = tmpTerminalsDir();
  writeCheckpoint(dir, 'restored-no-cmd', {
    name: 'T-no-cmd',
    workspaceId: null,
    cwd: CWD,
    cols: 80,
    rows: 24,
    lastCommandLine: null,
    savedAt: Date.now(),
    scrollbackBase64: '',
  });

  const mgr = new TerminalSessionManager();
  let newId;
  try {
    await mgr.configure({ terminalsDir: dir });
    newId = (await mgr.startTerminal('restored-no-cmd', { rerun: true })).id;
    assert.strictEqual(newId, 'restored-no-cmd');
    await waitForPrompt(mgr, newId);
  } finally {
    if (newId) await mgr.destroySession(newId, -1, 'test-cleanup');
    await stop(mgr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('closing a stopped terminal removes the checkpoint and starts nothing', async () => {
  const dir = tmpTerminalsDir();
  writeCheckpoint(dir, 'restored-delete', {
    name: 'T-delete',
    workspaceId: null,
    cwd: CWD,
    cols: 80,
    rows: 24,
    lastCommandLine: null,
    savedAt: Date.now(),
    scrollbackBase64: '',
  });

  const mgr = new TerminalSessionManager();
  try {
    await mgr.configure({ terminalsDir: dir });
    assert.strictEqual(await mgr.closeTerminal('nope-not-there'), false);
    assert.strictEqual(await mgr.closeTerminal('restored-delete'), true);
    assert.strictEqual(fs.existsSync(checkpointFile(dir, 'restored-delete')), false);
    assert.strictEqual(mgr.list().length, 0);
    assert.strictEqual(mgr.sessions.size, 0, 'closing a stopped terminal must never spawn a PTY');
  } finally {
    await stop(mgr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an UNREGISTERED checkpoint older than 7 days is pruned at boot and never appears', async () => {
  const dir = tmpTerminalsDir();
  const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
  writeCheckpoint(dir, 'ancient', {
    name: 'Ancient', workspaceId: null, cwd: CWD, cols: 80, rows: 24,
    lastCommandLine: null, savedAt: eightDaysAgo, scrollbackBase64: '',
  });

  const mgr = new TerminalSessionManager();
  try {
    await mgr.configure({ terminalsDir: dir });
    assert.strictEqual(mgr.list().some((r) => r.id === 'ancient'), false);
    assert.strictEqual(fs.existsSync(checkpointFile(dir, 'ancient')), false);
  } finally {
    await stop(mgr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a written checkpoint carries the serialized screen, bounded by the emulator\'s scrollback rows, and no raw ring', async () => {
  const dir = tmpTerminalsDir();
  const mgr = new TerminalSessionManager();
  await mgr.configure({ terminalsDir: dir });
  let id;
  try {
    id = await mgr.createSession(CWD, 80, 24, { name: 'T-cap' });
    await waitForPrompt(mgr, id);
    // Well past the emulator's row cap, from the shell itself.
    const total = EMULATOR_SCROLLBACK_ROWS + 300;
    mgr.writeToSession(id, `${numberedLines('cap-line-', total)}\r`);
    await waitForScrollback(mgr, id, (d) => d.includes(`cap-line-${total}`), 60000);
    await mgr.checkpointNow({ force: true });
    const cp = readCheckpoint(dir, id);
    assert.strictEqual(cp.scrollbackBase64, undefined, 'the raw ring is no longer written');
    const lines = await renderScrollback(cp.snapshotAnsi, { cols: cp.cols, rows: cp.rows });
    assert.ok(lines.some((l) => l.includes(`cap-line-${total}`)), 'the newest output is kept');
    assert.ok(!lines.includes('cap-line-1'), 'the oldest output fell off');
    assert.ok(lines.length <= EMULATOR_SCROLLBACK_ROWS + cp.rows, `${lines.length} rendered lines`);
  } finally {
    if (id) await mgr.destroySession(id, -1, 'test-cleanup');
    await stop(mgr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
