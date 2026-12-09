/**
 * The supervisor around a "Run now" task (TASKS/AGENTS/run-now-<slug>.md, Status Queued). Real
 * supervisor process, temp data root, a stub dashboard on port 0. NO MODEL IS CALLED: every case
 * stops before a session (the over-budget skip, a refusal, a sweep with nothing to run).
 *   - `--task=` accepts Queued for a Run now task and runs it as a wake of kind `manual`;
 *   - a bare sweep never runs a Queued task, and cancels a Run now task found Pending;
 *   - stuck-task recovery cancels a dead In Progress Run now instead of re-pending it;
 *   - it never runs without its lock (a second supervisor for the same task);
 *   - a Run now and a scheduled wake-up of one agent do not run at the same time, either way.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { wakeTasksFor, runNowTaskText, RUN_NOW_STATUS } from '../scripts/core/agent-wake.js';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import { parseTaskField } from '../scripts/core/parse-task.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN_NOW = 'AGENTS/run-now-x.md';
const SCHEDULED = 'AGENTS/agent-x-schedule.md';
const stub = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => { res.writeHead(202, { 'Content-Type': 'application/json' }); res.end('{"accepted":true}'); });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
after(() => stub.close());

/** A root with agent x (budget 1, already used this week, so a run that is ALLOWED stops at "skipped: budget"). */
function root({ runNowStatus = RUN_NOW_STATUS, scheduledStatus = 'Completed', locks = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-run-now-'));
  const text = agentText().replace('budget_runs_per_week: 0', 'budget_runs_per_week: 1').replace('wake_schedule:', 'wake_schedule: daily 07:00');
  writePack(path.join(dir, 'AGENTS'), 'x', text);
  const runs = path.join(dir, 'AGENTS', 'x', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, 'INDEX.md'), `- ${new Date().toISOString()} | schedule | Completed | SILENT\n`);
  fs.mkdirSync(path.join(dir, 'TASKS', 'AGENTS'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONFIG', 'projects-config.json'), JSON.stringify({ General: { enabled: true, order: 0 }, AGENTS: { enabled: true, order: 1 } }));
  const [scheduled] = wakeTasksFor('x', parseAgentFile(text).frontmatter);
  fs.writeFileSync(path.join(dir, 'TASKS', SCHEDULED), scheduled.text.replace(/^Status:.*$/m, `Status: ${scheduledStatus}\nLast Run: ${new Date().toISOString()}`));
  if (runNowStatus) fs.writeFileSync(path.join(dir, 'TASKS', RUN_NOW), runNowTaskText('x', new Date()).replace(`Status: ${RUN_NOW_STATUS}`, `Status: ${runNowStatus}`));
  fs.mkdirSync(path.join(dir, 'MEMORY', 'locks'), { recursive: true });
  // A lock held by THIS (live) process stands for another supervisor running that task.
  for (const name of locks) fs.writeFileSync(path.join(dir, 'MEMORY', 'locks', `${name}.lock`), `${process.pid}:${Date.now()}`);
  const read = (task) => fs.readFileSync(path.join(dir, 'TASKS', task), 'utf8');
  return { dir, read, status: (task) => parseTaskField(read(task), 'Status'), index: () => fs.readFileSync(path.join(runs, 'INDEX.md'), 'utf8').trim().split('\n') };
}

function supervise(dataRoot, task) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', 'scripts/supervisor.js', ...(task ? [`--task=${task}`] : [])], {
      cwd: CODE_ROOT, windowsHide: true, stdio: 'pipe',
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(stub.address().port) },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

test('--task= accepts a Queued Run now task and runs it as a wake of kind manual (budget counted)', { timeout: 240000 }, async () => {
  const r = root();
  const { code, out } = await supervise(r.dir, RUN_NOW);
  assert.equal(code, 0, out);
  assert.match(out, /Wake budget used \(1\/1/);
  assert.equal(r.index().length, 2);
  assert.match(r.index()[1], /\| manual \| skipped: budget \|/);
  assert.equal(r.status(RUN_NOW), 'Completed');
  // The scheduled task was not touched.
  assert.equal(r.status(SCHEDULED), 'Completed');
});

test('H2: a bare sweep never runs a Queued Run now task', { timeout: 240000 }, async () => {
  const r = root();
  const before = r.read(RUN_NOW);
  const { code, out } = await supervise(r.dir, null);
  assert.equal(code, 0, out);
  assert.equal(r.read(RUN_NOW), before);
  assert.equal(r.index().length, 1);
});

test('H2: a Run now task found Pending (a hand edit, the Tasks page) is refused and cancelled, by a sweep and by --task=', { timeout: 480000 }, async () => {
  for (const task of [null, RUN_NOW]) {
    const r = root({ runNowStatus: 'Pending' });
    const { code, out } = await supervise(r.dir, task);
    assert.equal(code, 0, out);
    assert.match(out, /runs only when queued by the agent's Run now/);
    assert.equal(r.status(RUN_NOW), 'Cancelled');
    assert.match(r.read(RUN_NOW), /^Failure Reason: Run now did not run: /m);
    assert.equal(r.index().length, 1, 'no run, no budget line');
  }
});

test('H2: stuck-task recovery cancels a dead In Progress Run now; it does not put it back to Pending', { timeout: 240000 }, async () => {
  const r = root({ runNowStatus: 'In Progress' }); // no lock: the run died
  const { code, out } = await supervise(r.dir, null);
  assert.equal(code, 0, out);
  assert.equal(r.status(RUN_NOW), 'Cancelled');
  assert.match(r.read(RUN_NOW), /^Failure Reason: Run now did not run: .*died/m);
  assert.equal(r.index().length, 1);
});

test('H1: a second supervisor for a Run now whose lock another live process holds does not run it', { timeout: 240000 }, async () => {
  const r = root({ locks: ['run-now-x.md'] });
  const before = r.read(RUN_NOW);
  const { code, out } = await supervise(r.dir, RUN_NOW);
  assert.equal(code, 0, out);
  assert.match(out, /never runs without its lock/);
  assert.equal(r.read(RUN_NOW), before, 'the task belongs to the lock holder: untouched');
  assert.equal(r.index().length, 1);
});

test('M1: a scheduled wake-up does not start while a Run now of that agent is queued -- skipped, and said so', { timeout: 240000 }, async () => {
  const r = root({ scheduledStatus: 'Pending' });
  const runNowBefore = r.read(RUN_NOW);
  const { code, out } = await supervise(r.dir, SCHEDULED);
  assert.equal(code, 0, out);
  assert.match(out, /a Run now of x is queued or running/);
  assert.equal(r.index().length, 2);
  assert.match(r.index()[1], /\| schedule \| skipped: run now \|/);
  assert.equal(r.status(SCHEDULED), 'Completed');
  assert.equal(r.read(RUN_NOW), runNowBefore);
});

test('M1: a Run now does not start while a scheduled wake-up of that agent runs -- cancelled with the reason', { timeout: 240000 }, async () => {
  const r = root({ scheduledStatus: 'In Progress', locks: ['agent-x-schedule.md'] });
  const { code, out } = await supervise(r.dir, RUN_NOW);
  assert.equal(code, 0, out);
  assert.equal(r.status(RUN_NOW), 'Cancelled');
  assert.match(r.read(RUN_NOW), /^Failure Reason: Run now did not run: a scheduled wake-up of x \(agent-x-schedule\.md\) is running$/m);
  assert.equal(r.index().length, 2);
  assert.match(r.index()[1], /\| manual \| skipped: scheduled wake running \|/);
  assert.equal(r.status(SCHEDULED), 'In Progress');
});
