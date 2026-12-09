// What the supervisor does around an `Agent Wake:` run (scripts/supervisor/agent-wake-run.js):
// the weekly budget check before the model starts, and the run record + INDEX.md line after.
// Every root is a temp dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  wakeBudget, recordWakeSkipped, recordWakeRun, agentDisplayName, ownedProjectsFor,
} from '../scripts/supervisor/agent-wake-run.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const NOW = new Date(2026, 10, 18, 9, 5, 7); // Wed 2026-11-18 09:05 local

function setup({ budget = 2, index = null } = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-run-'));
  const agentsDir = path.join(dataRoot, 'AGENTS');
  const text = agentText().replace('budget_runs_per_week: 0', `budget_runs_per_week: ${budget}`)
    .replace('wake_schedule:', 'wake_schedule: daily 07:00').replace('# Agent: Test', '# Agent: Studies & Career');
  writePack(agentsDir, 'x', text);
  const runs = path.join(agentsDir, 'x', 'runs');
  if (index !== null) {
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'INDEX.md'), index);
  }
  return { dataRoot, agentsDir, runs, indexFile: path.join(runs, 'INDEX.md') };
}
const lineAt = (day, status = 'Completed') => `- ${new Date(2026, 10, day, 8).toISOString()} | schedule | ${status} | SILENT\n`;

test('budget: under budget this ISO week lets the run start', () => {
  const s = setup({ budget: 2, index: lineAt(16) });
  assert.deepEqual(wakeBudget({ agentsDir: s.agentsDir, slug: 'x', now: NOW }), { budget: 2, used: 1, over: false });
});

test('budget: at the budget the run must not start; last week and skipped lines do not count', () => {
  const s = setup({ budget: 2, index: lineAt(9) + lineAt(10) + lineAt(16) + lineAt(17, 'skipped: budget') + lineAt(17) });
  const b = wakeBudget({ agentsDir: s.agentsDir, slug: 'x', now: NOW });
  assert.deepEqual(b, { budget: 2, used: 2, over: true });
});

test('budget: no INDEX.md yet is zero runs', () => {
  const s = setup({ budget: 1 });
  assert.deepEqual(wakeBudget({ agentsDir: s.agentsDir, slug: 'x', now: NOW }), { budget: 1, used: 0, over: false });
});

test('budget skip appends a `skipped: budget` line and creates no run folder', () => {
  const s = setup({ budget: 1, index: lineAt(16) });
  recordWakeSkipped({ agentsDir: s.agentsDir, slug: 'x', kind: 'email', now: NOW });
  const lines = fs.readFileSync(s.indexFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^- \d{4}-\d\d-\d\dT[\d:.]+Z \| email \| skipped: budget \| /);
  assert.deepEqual(fs.readdirSync(s.runs), ['INDEX.md']);
  // and a skipped line does not count against the next check
  assert.equal(wakeBudget({ agentsDir: s.agentsDir, slug: 'x', now: NOW }).used, 1);
});

test('run record: run.md in runs/<yyyy-MM-dd_HHmm>_<runId>/ with trigger, status, cost, answer and output links; one INDEX line', () => {
  const s = setup();
  const dir = recordWakeRun({
    agentsDir: s.agentsDir, slug: 'x', kind: 'email', status: 'Completed', costUsd: 0.0123,
    answer: 'CRS201 essay is due Friday (CourseSite).', taskName: 'AGENTS/agent-x-email.md',
    outputDir: 'E:/data/TASKS/AGENTS/agent-x-email_output', deliverablesDir: 'E:/proj/.exsecai/outputs/run1',
    now: NOW, runId: 'abc123',
  });
  assert.equal(path.basename(dir), '2026-11-18_0905_abc123');
  assert.equal(path.dirname(dir), s.runs);
  const md = fs.readFileSync(path.join(dir, 'run.md'), 'utf8');
  assert.match(md, /Trigger: email/);
  assert.match(md, /Task: AGENTS\/agent-x-email\.md/);
  assert.match(md, /Status: Completed/);
  assert.match(md, /Cost: \$0\.0123/);
  assert.match(md, /CRS201 essay is due Friday \(CourseSite\)\./);
  assert.match(md, /Log: E:\/data\/TASKS\/AGENTS\/agent-x-email_output/);
  assert.match(md, /Outputs: E:\/proj\/\.exsecai\/outputs\/run1/);
  const lines = fs.readFileSync(s.indexFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(lines[0], `- ${NOW.toISOString()} | email | Completed | CRS201 essay is due Friday (CourseSite).`);
});

test('run record: SILENT is written as SILENT, and a second run appends a second line', () => {
  const s = setup();
  const base = { agentsDir: s.agentsDir, slug: 'x', kind: 'schedule', status: 'Completed', costUsd: 0, taskName: 't.md', outputDir: 'o', deliverablesDir: 'o' };
  recordWakeRun({ ...base, answer: 'SILENT', now: NOW, runId: 'r1' });
  recordWakeRun({ ...base, answer: 'one two', now: new Date(2026, 10, 18, 10), runId: 'r2' });
  const lines = fs.readFileSync(s.indexFile, 'utf8').trim().split('\n');
  assert.match(lines[0], /\| schedule \| Completed \| SILENT$/);
  assert.match(lines[1], /\| one two$/);
  assert.equal(fs.readdirSync(s.runs).filter((n) => n !== 'INDEX.md').length, 2);
});

test('run record: a Failed run is recorded with its status', () => {
  const s = setup();
  recordWakeRun({ agentsDir: s.agentsDir, slug: 'x', kind: 'deadline', status: 'Failed', costUsd: 0, answer: '', taskName: 't.md', outputDir: 'o', deliverablesDir: 'o', now: NOW, runId: 'r9' });
  assert.match(fs.readFileSync(s.indexFile, 'utf8'), /\| deadline \| Failed \| $/m);
});

test('agentDisplayName is the "# Agent: <Name>" heading', () => {
  const s = setup();
  assert.equal(agentDisplayName(s.agentsDir, 'x'), 'Studies & Career');
});

test('ownedProjectsFor reads the workspace registry: only this agent\'s projects; no registry means none', () => {
  const s = setup();
  const configDir = path.join(s.dataRoot, 'CONFIG');
  assert.deepEqual(ownedProjectsFor(configDir, 'x'), []);
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'workspaces.json'), JSON.stringify({ workspaces: {
    a: { id: 'a', name: 'CRS201', directory: 'E:/psy', owner: 'x' },
    b: { id: 'b', name: 'Other', directory: 'E:/other', owner: 'y' },
    c: { id: 'c', name: 'Unowned', directory: 'E:/u' },
  } }));
  assert.deepEqual(ownedProjectsFor(configDir, 'x').map((w) => w.id), ['a']);
  fs.writeFileSync(path.join(configDir, 'workspaces.json'), '{ nope');
  assert.throws(() => ownedProjectsFor(configDir, 'x'));
});
