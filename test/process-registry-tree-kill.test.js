import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ProcessManager, isPidAlive } from '../scripts/dashboard/server/lib/process-registry.js';

// On Windows, kill() uses taskkill /T, which already stops the whole tree.
const WINDOWS = process.platform === 'win32';

/** Alive and not a zombie: a killed process can linger as a zombie until its parent reaps it. */
function running(pid) {
  if (!isPidAlive(pid)) return false;
  if (!fs.existsSync('/proc')) return true;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return false;
  }
}

async function waitUntil(fn, ms) {
  const deadline = Date.now() + ms;
  while (!fn() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  return fn();
}

test('stopping a task also stops the processes the task started', { skip: WINDOWS && 'taskkill /T covers Windows' }, async () => {
  const task = spawn(process.execPath, ['-e', [
    "const { spawn } = require('node:child_process');",
    "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    'console.log(g.pid);',
    'setInterval(() => {}, 1000);',
  ].join('\n')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const startedPid = await new Promise((resolve, reject) => {
    task.stdout.once('data', (d) => resolve(Number(String(d).trim())));
    task.once('error', reject);
  });
  try {
    const pm = new ProcessManager();
    pm.register('tree-task', task);
    assert.equal(pm.kill('tree-task'), true);
    assert.equal(await waitUntil(() => !running(task.pid), 3000), true, 'the task process is still running');
    assert.equal(await waitUntil(() => !running(startedPid), 3000), true, 'a process the task started is still running');
  } finally {
    for (const pid of [startedPid, task.pid]) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
});

/** A node task that runs `body` on SIGTERM; prints "ready" once the handler is installed. */
function spawnTask(body) {
  const task = spawn(process.execPath, ['-e', [
    "const fs = require('node:fs');",
    `process.on('SIGTERM', () => { ${body} });`,
    "console.log('ready');",
    'setInterval(() => {}, 1000);',
  ].join('\n')], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    task.stdout.once('data', () => resolve(task));
    task.once('error', reject);
  });
}

test('a stopping task gets a chance to save before it ends', { skip: WINDOWS && 'taskkill /T covers Windows' }, async () => {
  const marker = path.join(os.tmpdir(), `tree-kill-saved-${process.pid}-${Date.now()}`);
  const task = await spawnTask(`setTimeout(() => { fs.writeFileSync(${JSON.stringify(marker)}, 'saved'); process.exit(0); }, 300);`);
  try {
    const pm = new ProcessManager();
    pm.register('saving-task', task);
    assert.equal(pm.kill('saving-task'), true);
    assert.equal(await waitUntil(() => !running(task.pid), 4000), true, 'the task is still running');
    assert.equal(fs.existsSync(marker), true, 'the task was ended before it could save');
  } finally {
    try { process.kill(task.pid, 'SIGKILL'); } catch { /* gone */ }
    fs.rmSync(marker, { force: true });
  }
});

test('a task that ignores the polite stop is still gone after the grace period', { skip: WINDOWS && 'taskkill /T covers Windows' }, async () => {
  const task = await spawnTask('/* ignore */');
  try {
    const pm = new ProcessManager({ graceMs: 300 });
    pm.register('stubborn-task', task);
    assert.equal(pm.kill('stubborn-task'), true);
    assert.equal(await waitUntil(() => !running(task.pid), 4000), true, 'the task survived the grace period');
  } finally {
    try { process.kill(task.pid, 'SIGKILL'); } catch { /* gone */ }
  }
});
