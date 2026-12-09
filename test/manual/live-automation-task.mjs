/**
 * LIVE smoke: stage 7's acceptance criterion -- a `Type: automation` task fired
 * through the REAL path.
 *
 *   node --import tsx/esm test/manual/live-automation-task.mjs
 *
 * MANUAL, not part of `npm test`, for the same reason as the other live smokes:
 * it spawns the actual supervisor, which drives actual Ralph loops against a
 * real model. It costs money and minutes. The CONTRACT -- what lands in
 * result.json, what the status becomes, how a misconfigured task fails -- is
 * covered without spend in `test/automation-task-mode.test.js`; what only this
 * can prove is that the spawn, the frontmatter read and the early return line up
 * in one real process.
 *
 * Writes ONLY into a fresh temp directory. Never touches D:\ExSecAI-Data.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { resolveAutomationDir } from '../../scripts/supervisor/automation-task.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const CORPUS = path.join(REPO, 'scripts', 'automation', '.references', 'workflows-export');
const MODEL = 'zen_bridge/big-pickle';

function seedRoot({ automation = 'demo', fixture = 'e2e-topology-test.json' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-task-live-'));
  fs.mkdirSync(path.join(root, 'TASKS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'AGENTS'), { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS', 'r.md'), '# Role\n', 'utf8');

  const dir = resolveAutomationDir(root, automation);
  fs.mkdirSync(dir, { recursive: true });
  const source = JSON.parse(fs.readFileSync(path.join(CORPUS, fixture), 'utf8'));
  for (const phase of source.phases) phase.gate = null;
  source.model = MODEL;
  fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(source, null, 2), 'utf8');

  for (const phase of source.phases) {
    for (const branch of phase.branches) {
      const bd = path.join(dir, 'branches', branch.id);
      fs.mkdirSync(bd, { recursive: true });
      fs.writeFileSync(path.join(bd, 'prd.md'), [
        `# PRD: ${branch.name}`,
        '',
        '## Overview',
        'One trivial deliverable, so a failure means the engine and not the model.',
        '',
        '### US-1: Write a file [Priority: 1]',
        `- [ ] Create a file named \`done-${branch.id}.md\` in this directory containing the single line: OK`,
        '',
      ].join('\n'), 'utf8');
    }
  }

  const taskPath = path.join(root, 'TASKS', 'demo-automation.md');
  fs.writeFileSync(taskPath, [
    '# Demo Automation',
    '',
    'Status: Pending',
    'Priority: High',
    'Type: automation',
    `Automation: ${automation}`,
    '',
    'Run the demo graph.',
    '',
  ].join('\n'), 'utf8');

  return { root, taskPath };
}

const { root, taskPath } = seedRoot();
console.log(`[task] root  ${root}`);
console.log(`[task] model ${MODEL}`);
console.log('[task] spawning the real supervisor -- expect minutes\n');

const started = Date.now();
const run = spawnSync(
  process.execPath,
  ['--import', 'tsx/esm', path.join(REPO, 'scripts', 'supervisor.js'), '--task=demo-automation.md'],
  { cwd: REPO, env: { ...process.env, EXSECAI_DATA_DIR: root }, encoding: 'utf8', timeout: 600000 },
);

const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(`[task] supervisor exited ${run.status} in ${secs}s`);

const checks = [];
const check = (label, fn) => {
  try { fn(); checks.push([label, true, '']); }
  catch (err) { checks.push([label, false, err.message.split('\n')[0]]); }
};

check('the supervisor took the AUTOMATION path, not the agent session', () => {
  assert.match(out, /Running automation "demo"/);
  assert.doesNotMatch(out, /Agent finished work/, 'a session ran, which means the early return did not fire');
});

check('the task reached a terminal status', () => {
  assert.match(fs.readFileSync(taskPath, 'utf8'), /^Status: (Completed|Failed)$/m);
});

const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
check('the task produced its _output', () => {
  assert.ok(fs.existsSync(outputDir), `no output dir at ${outputDir}`);
});

let result = null;
check('result.json names the automation', () => {
  const p = path.join(outputDir, 'result.json');
  assert.ok(fs.existsSync(p), `no result.json; dir held: ${fs.readdirSync(outputDir)}`);
  result = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(result.metadata.automation, 'demo');
});

check('the graph engine left its own durable record', () => {
  assert.ok(fs.existsSync(path.join(resolveAutomationDir(root, 'demo'), 'run-record.json')));
});

console.log('');
if (result) {
  console.log(`[task] status   : ${result.status}`);
  console.log(`[task] cost     : $${(result.cost?.usd ?? 0).toFixed(4)}`);
  console.log(`[task] summary  : ${JSON.stringify(result.summary)}`);
  if (result.failureReason) console.log(`[task] reason   : ${result.failureReason}`);
}

console.log('');
for (const [label, ok, why] of checks) console.log(`[task] ${ok ? 'PASS' : 'FAIL'}  ${label}${why ? ` -- ${why}` : ''}`);

const ok = checks.every(([, c]) => c);
if (!ok) console.log(`\n[task] supervisor tail:\n${out.slice(-1500)}`);
console.log(`\n[task] RESULT: ${ok ? 'PASS' : 'FAIL'}`);
console.log(`[task] artifacts left at ${root}`);
process.exit(ok ? 0 : 1);
