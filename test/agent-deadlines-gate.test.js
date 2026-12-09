// The built-in deadline gate (scripts/gates/agent-deadlines.mjs): a NO-MODEL check that fires an
// agent's wake_deadline_within wake-up once per deadline of its MEMORY.md section 8.
// Contract (same as CONFIG/gates/ambient-watch.mjs): check mode prints nothing (skip) or ONE
// JSON object (fire) and writes a proposed seen-state sidecar; --commit promotes it.
// Every root is a temp dir; "today" is injected through AGENT_GATE_TODAY.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wakeTasksFor } from '../scripts/core/agent-wake.js';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import { createScheduler } from '../scripts/dashboard/server/lib/scheduler.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'scripts', 'gates', 'agent-deadlines.mjs');
const TASK = 'AGENTS/agent-x-deadline.md';

const memoryWith = (lines) => [
  '# MEMORY -- x', '',
  '## 1. What this is', '## 2. Current state', '## 3. Decisions', '## 4. Open threads',
  '## 5. Topic files', '## 6. Remembered', '## 7. Recent journal', '',
  '## 8. Deadlines (agents: one per line, soonest first; read by a no-model check)',
  ...lines, '',
].join('\n');

/** A temp root with agent x (wake_deadline_within: <within>) and its generated deadline task. */
function setup({ within = '3d', deadlines = [] } = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-gate-'));
  const agentsDir = path.join(dataRoot, 'AGENTS');
  const text = agentText().replace('budget_runs_per_week: 0', 'budget_runs_per_week: 5')
    .replace('wake_deadline_within:', `wake_deadline_within: ${within}`);
  writePack(agentsDir, 'x', text, { memory: memoryWith(deadlines.map(([d, w]) => `- ${d}: ${w} -- test`)) });
  const [task] = wakeTasksFor('x', parseAgentFile(text).frontmatter);
  fs.mkdirSync(path.join(dataRoot, 'TASKS', 'AGENTS'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'TASKS', TASK), task.text);
  const state = path.join(agentsDir, 'x', 'runs', 'deadline-state.json');
  const run = (args = [], { today = '2026-11-17', taskName = TASK } = {}) => {
    const env = { ...process.env, EXSECAI_DATA_DIR: dataRoot, AGENT_GATE_TODAY: today };
    if (taskName === null) delete env.EXSECAI_GATE_TASK; else env.EXSECAI_GATE_TASK = taskName;
    return spawnSync(process.execPath, [GATE, ...args], { cwd: dataRoot, encoding: 'utf8', env });
  };
  return { dataRoot, agentsDir, state, sidecar: state.replace('.json', '.next.json'), run };
}

test('gate: a deadline 3 days out fires ONE JSON object and writes the sidecar, not the state', () => {
  const g = setup({ deadlines: [['2026-11-20', 'CRS201 essay']] });
  const r = g.run();
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.agent, 'x');
  assert.deepEqual(out.deadlines, [{ date: '2026-11-20', what: 'CRS201 essay -- test', daysLeft: 3 }]);
  assert.ok(fs.existsSync(g.sidecar));
  assert.ok(!fs.existsSync(g.state));
});

test('gate: nothing within the window prints nothing and writes nothing', () => {
  const g = setup({ deadlines: [['2026-11-21', 'four days out'], ['2026-11-10', 'already past']] });
  const r = g.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.ok(!fs.existsSync(g.sidecar));
});

test('gate: no deadlines at all is a skip', () => {
  const g = setup();
  const r = g.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('gate: respects N days from wake_deadline_within; the day itself fires', () => {
  const dl = [['2026-11-20', 'three days out'], ['2026-11-17', 'today']];
  assert.deepEqual(JSON.parse(setup({ within: '0d', deadlines: dl }).run().stdout).deadlines.map((d) => d.what.split(' --')[0]), ['today']);
  assert.deepEqual(JSON.parse(setup({ within: '2d', deadlines: dl }).run().stdout).deadlines.map((d) => d.daysLeft), [0]);
  assert.deepEqual(JSON.parse(setup({ within: '5d', deadlines: dl }).run().stdout).deadlines.map((d) => d.daysLeft), [3, 0]);
});

test('gate: fires once per deadline: after --commit the same deadline is quiet, a new one fires alone', () => {
  const g = setup({ deadlines: [['2026-11-20', 'CRS201 essay']] });
  assert.ok(g.run().stdout);
  assert.equal(g.run(['--commit']).status, 0);
  assert.ok(fs.existsSync(g.state));
  assert.ok(!fs.existsSync(g.sidecar));
  assert.equal(g.run().stdout, '', 'a committed deadline fired again');
  assert.equal(g.run([], { today: '2026-11-19' }).stdout, '', 'a later day fired the same deadline again');

  fs.appendFileSync(path.join(g.agentsDir, 'x', 'MEMORY.md'), '- 2026-11-19: CRS202 quiz -- test\n');
  const next = JSON.parse(g.run().stdout);
  assert.deepEqual(next.deadlines.map((d) => d.date), ['2026-11-19']);
});

test('gate: a fire that was never committed (the run did not start) fires again', () => {
  const g = setup({ deadlines: [['2026-11-20', 'CRS201 essay']] });
  assert.ok(g.run().stdout);
  assert.ok(g.run().stdout);
});

test('gate: --commit without a sidecar is an error; so are a missing task name and a task with no Agent Wake', () => {
  const g = setup({ deadlines: [['2026-11-20', 'x']] });
  const commit = g.run(['--commit']);
  assert.notEqual(commit.status, 0);
  assert.match(commit.stderr, /sidecar/);

  const noTask = g.run([], { taskName: null });
  assert.notEqual(noTask.status, 0);
  assert.match(noTask.stderr, /EXSECAI_GATE_TASK/);
  assert.equal(noTask.stdout, '');

  fs.writeFileSync(path.join(g.dataRoot, 'TASKS', 'AGENTS', 'plain.md'), '# x\nStatus: Pending\n');
  const plain = g.run([], { taskName: 'AGENTS/plain.md' });
  assert.notEqual(plain.status, 0);
  assert.match(plain.stderr, /Agent Wake/);
});

test('gate: the scheduler fires the real gate for a fixture deadline 3 days out, then commits', async () => {
  const g = setup({ deadlines: [['2026-11-20', 'CRS201 essay']] });
  const configDir = path.join(g.dataRoot, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'projects-config.json'), JSON.stringify({ AGENTS: { enabled: true, order: 1 } }));
  const spawns = [];
  const scheduler = createScheduler(g.dataRoot, path.join(g.dataRoot, 'TASKS'), configDir, {
    spawnSupervisor: (name) => {
      spawns.push(name);
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 0;
      setImmediate(() => child.emit('spawn'));
      return child;
    },
  });
  process.env.AGENT_GATE_TODAY = '2026-11-17';
  try {
    scheduler.start();
    scheduler.reloadTask(TASK);
    const t0 = Date.now();
    while (!fs.existsSync(g.state)) {
      if (Date.now() - t0 > 20000) throw new Error('the gate never committed');
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    delete process.env.AGENT_GATE_TODAY;
    scheduler.stop();
  }
  assert.deepEqual(spawns, [TASK]);
  const event = JSON.parse(fs.readFileSync(path.join(g.dataRoot, 'TASKS', 'AGENTS', 'agent-x-deadline_output', '_input', 'event.json'), 'utf8'));
  assert.equal(event.messages[0].deadlines[0].date, '2026-11-20');
});
