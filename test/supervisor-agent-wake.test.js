/**
 * supervisor.js#processTask around an `Agent Wake:` task: the weekly budget check before the
 * model starts, and the run record + INDEX.md line after. Real supervisor process, temp data
 * root, a stub dashboard on port 0. No model is called: the over-budget path stops before any
 * session, and the second path fails on an unregistered `Workspace:` (also before any session)
 * so the record's wiring is proven without a model.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { wakeTasksFor } from '../scripts/core/agent-wake.js';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import { parseTaskField, updateFieldInContent } from '../scripts/core/parse-task.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TASK = 'AGENTS/agent-x-schedule.md';
const posts = [];
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    posts.push({ url: req.url, body }); // the bell: no body, the record is in the run outbox
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end('{"accepted":true}');
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
after(() => stub.close());

function root({ budget, index = '', extraHeader = '', breakPack = null }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-wake-'));
  const text = agentText().replace('budget_runs_per_week: 0', `budget_runs_per_week: ${budget}`)
    .replace('wake_schedule:', 'wake_schedule: daily 07:00').replace('# Agent: Test', '# Agent: Studies & Career');
  writePack(path.join(dir, 'AGENTS'), 'x', text);
  const runs = path.join(dir, 'AGENTS', 'x', 'runs');
  if (index) {
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'INDEX.md'), index);
  }
  const [task] = wakeTasksFor('x', parseAgentFile(text).frontmatter);
  if (breakPack) breakPack(path.join(dir, 'AGENTS', 'x'), text); // after the task exists: the pack went bad later
  fs.mkdirSync(path.join(dir, 'TASKS', 'AGENTS'), { recursive: true });
  // As its scheduler fire leaves it (the task is born idle): Pending, which is what --task= accepts.
  const fired = updateFieldInContent(task.text, 'Status', 'Pending');
  fs.writeFileSync(path.join(dir, 'TASKS', TASK), extraHeader ? fired.replace('Status: Pending', `Status: Pending\n${extraHeader}`) : fired);
  return { dir, runs, taskFile: path.join(dir, 'TASKS', TASK), indexFile: path.join(runs, 'INDEX.md') };
}

/** The run reports the supervisor wrote for the dashboard (core/run-outbox.js), oldest first. */
function reports(dataRoot) {
  const dir = path.join(dataRoot, 'TASKS', '.run-outbox');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().map((name) => ({ file: name, ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) }));
}

function supervise(dataRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', 'scripts/supervisor.js', `--task=${TASK}`], {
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

test('an over-budget wake-up does not run the model: a skipped line, Status Completed, nothing reported', { timeout: 240000 }, async () => {
  const now = new Date();
  const index = `- ${now.toISOString()} | schedule | Completed | SILENT\n`;
  const r = root({ budget: 1, index });
  posts.length = 0;
  const { code, out } = await supervise(r.dir);
  assert.equal(code, 0, out);
  assert.match(out, /Wake budget used \(1\/1/);
  const lines = fs.readFileSync(r.indexFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /\| schedule \| skipped: budget \|/);
  assert.equal(parseTaskField(fs.readFileSync(r.taskFile, 'utf8'), 'Status'), 'Completed');
  assert.deepEqual(posts, []);
  assert.deepEqual(reports(r.dir), []);
  assert.deepEqual(fs.readdirSync(r.runs), ['INDEX.md']);
});

test('a wake-up that runs gets a run record and an INDEX line, and is still reported', { timeout: 240000 }, async () => {
  const r = root({ budget: 5, extraHeader: 'Workspace: no-such-workspace' });
  posts.length = 0;
  const { code, out } = await supervise(r.dir);
  assert.equal(code, 0, out);
  const folders = fs.readdirSync(r.runs).filter((n) => n !== 'INDEX.md');
  assert.equal(folders.length, 1);
  assert.match(folders[0], /^\d{4}-\d\d-\d\d_\d{4}_[0-9a-f]{8}$/);
  const md = fs.readFileSync(path.join(r.runs, folders[0], 'run.md'), 'utf8');
  assert.match(md, /Trigger: schedule/);
  assert.match(md, /Status: Failed/);
  const lines = fs.readFileSync(r.indexFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\| schedule \| Failed \|/);
  assert.deepEqual(posts, [{ url: '/api/fleet/task-finished', body: '' }]);
  assert.deepEqual(reports(r.dir).map((p) => p.status), ['Failed']);
});

// A broken pack keeps its wake tasks (core/agent-wake-sync.js), so the wake-up itself must stop
// FIRST: before the budget, the factory pre-steps (multi-agent, planning) and any model.
const BROKEN = [
  ['an agent.md error', (dir, text) => fs.writeFileSync(path.join(dir, 'agent.md'), text.replace('color: #64748b', 'color: blue')), /color/],
  ['a budget that is not a number', (dir, text) => fs.writeFileSync(path.join(dir, 'agent.md'), text.replace('budget_runs_per_week: 5', 'budget_runs_per_week: lots')), /budget_runs_per_week/],
  ['no agent.md', (dir) => fs.rmSync(path.join(dir, 'agent.md')), /Agent not found/],
  ['a BOM in MEMORY.md', (dir) => fs.writeFileSync(path.join(dir, 'MEMORY.md'), '\uFEFF' + fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8')), /byte-order mark/],
];
for (const [what, breakPack, why] of BROKEN) {
  test(`a wake-up of a broken pack (${what}) ends Failed at once: reason on the task and in the report, no run, no budget line`, { timeout: 240000 }, async () => {
    const r = root({ budget: 5, breakPack });
    posts.length = 0;
    const { code, out } = await supervise(r.dir);
    assert.equal(code, 0, out);
    const task = fs.readFileSync(r.taskFile, 'utf8');
    assert.equal(parseTaskField(task, 'Status'), 'Failed', out);
    assert.match(parseTaskField(task, 'Failure Reason'), why);
    assert.ok(parseTaskField(task, 'Last Run'), 'stamped like every finished scheduled run');
    const sent = reports(r.dir);
    assert.equal(sent.length, 1, out);
    assert.deepEqual([sent[0].name, sent[0].status], [TASK, 'Failed']);
    assert.match(sent[0].failureReason, why);
    assert.equal(posts.length, 1, 'the dashboard hears of it like any failed run');
    assert.doesNotMatch(out, /--- Processing task/, 'runTask (factory pre-steps, session) never started');
    assert.equal(fs.existsSync(r.runs), false, 'no run record and no INDEX line: the agent did not run, its budget is untouched');
  });
}
