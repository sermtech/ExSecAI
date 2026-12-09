/**
 * THE SUPERVISOR MUST EXIT.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS AN AUTOMATIC TEST AND NOT A MANUAL PROBE
 * ---------------------------------------------------------------------------
 *
 * A supervisor that finishes its work and then never exits is INVISIBLE. It
 * writes `result.json`, it logs "Automation task Completed", and every artifact
 * on disk says the run succeeded. The only symptom is that the task never fires
 * again -- `scheduler.js` and `trigger-daemon.js` both hold `isRunning` until the
 * child's `close` event, so the daemon waits forever on a process that is done.
 *
 * That failure has now happened three separate times in one month, each from a
 * different ref'd handle: the Pi SDK session's extension timers (fixed by
 * `disposeAgentSession`), a chokidar watcher with `persistent: true`, and the
 * ONNX embed worker thread (fixed here). Three instances of one shape --
 * **a helper written for a process that never ends, used by one that must** --
 * is enough to stop testing it by hand.
 *
 * ---------------------------------------------------------------------------
 * WHAT MAKES IT REPRODUCE
 * ---------------------------------------------------------------------------
 *
 * ONE FILE UNDER `MEMORY/`. `main()` registers a `memory-index-sync` pre-run
 * hook, and an indexable file makes that sync embed, which spawns the
 * process-wide worker thread. Measured 2026-09-11 before the fix: exit 0 after
 * 1.5s on a root with an empty MEMORY/, STILL ALIVE at 90s with one
 * `MEMORY/notes.md`. Every real data root has memory content.
 *
 * THE TASK DELIBERATELY DOES NOT EXIST. Pre-run hooks fire BEFORE `main()`
 * resolves the target task, so a missing task still syncs the index and still
 * starts the worker -- and it takes the EARLIEST of `main()`'s five exits. That
 * is the path a cleanup placed at the end of `main()` would silently miss, which
 * is why the release lives at the entry point instead. It also keeps this test
 * free of a model, a network call and the `uv` toolchain.
 *
 * A THROWAWAY DATA ROOT, ALWAYS. Never `D:\ExSecAI-Data`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { supervisorArgv } from '../scripts/supervisor/roots.js';
import { memoryIndexDbPath } from '../scripts/core/memory-index.js';

/** Generous: the assertion is "it exits at all", not "it exits quickly". */
const EXIT_BUDGET_MS = 60_000;

/**
 * Fire a real supervisor exactly as `scheduler.js` does and report whether it
 * ended on its own.
 *
 * Resolves `{ exited: false }` on timeout rather than hanging the suite, and
 * kills the child so a failure here cannot leave a process behind.
 */
function fireAndWaitForExit(dataRoot, taskArg) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('node', supervisorArgv([`--task=${taskArg}`]), {
      cwd: dataRoot,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot },
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ exited: false, ms: Date.now() - started, code: null });
    }, EXIT_BUDGET_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exited: true, ms: Date.now() - started, code });
    });
  });
}

function seedRoot(t, { withMemory }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-exit-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* worker may still hold the memory store */ } });
  ensureWorkspace(root);
  if (withMemory) {
    fs.writeFileSync(
      path.join(root, 'MEMORY', 'notes.md'),
      '# Notes\n\nA sentence with enough words in it to be worth embedding.\n',
      'utf8',
    );
  }
  return root;
}

test('the supervisor EXITS after a run on a root with memory content', { timeout: 120_000 }, async (t) => {
  // THE REGRESSION TEST. Before the fix this hung until the budget expired,
  // while every artifact on disk said the run had succeeded.
  const root = seedRoot(t, { withMemory: true });
  const result = await fireAndWaitForExit(root, 'no-such-task.md');

  assert.equal(
    result.exited, true,
    `the supervisor was still alive after ${EXIT_BUDGET_MS}ms. Something holds a ref'd handle -- ` +
    'a worker thread, an interval, or a watcher. See releaseProcessResources() in supervisor.js.',
  );
  assert.equal(result.code, 0, `expected a clean exit, got code ${result.code}`);
  // The memory index really was built -- otherwise this test proves nothing,
  // because a root that never started the worker exits either way.
  assert.equal(fs.existsSync(memoryIndexDbPath(path.join(root, 'MEMORY'))), true,
    'premise failed: the memory index never initialised, so the worker was never started');
});

test('and on a bare root, where nothing starts the worker at all', { timeout: 120_000 }, async (t) => {
  // The control. It passed before the fix too; it is here so a future failure
  // says WHICH of the two cases broke.
  const root = seedRoot(t, { withMemory: false });
  const result = await fireAndWaitForExit(root, 'no-such-task.md');

  assert.equal(result.exited, true, `still alive after ${EXIT_BUDGET_MS}ms`);
  assert.equal(result.code, 0, `expected a clean exit, got code ${result.code}`);
});
