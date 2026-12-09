/**
 * `Uses Output: true` + `Depends On:` silently injected NOTHING when the
 * dependency was a SCHEDULED task, because a scheduled run writes its
 * result.json into `<base>_output/<YYYY-MM-DD>/` (supervisor.js processTask)
 * while loadDependencyOutput only ever looked at the flat `<base>_output/`.
 * The chain reported success and handed the downstream agent an empty string.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadDependencyOutput } from '../scripts/supervisor/task-chain.js';

function seed() {
  const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-dated-'));
  return tasksDir;
}

const DEPENDENT = `Status: Pending
Uses Output: true
Depends On: producer.md

# Consumer
`;

function writeResult(dir, summary, deliverable) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
    task: 'producer.md',
    status: 'Completed',
    summary: [summary],
    deliverables: [deliverable],
  }));
  fs.writeFileSync(path.join(dir, deliverable), `contents of ${deliverable}: ${summary}`);
}

test('flat _output result is still loaded (regression guard)', () => {
  const tasksDir = seed();
  writeResult(path.join(tasksDir, 'producer_output'), 'flat summary', 'notes.md');
  const out = loadDependencyOutput(DEPENDENT, tasksDir);
  assert.match(out, /flat summary/);
  assert.match(out, /contents of notes\.md/);
});

test('dated run subdir result IS loaded when no flat result exists', () => {
  const tasksDir = seed();
  writeResult(path.join(tasksDir, 'producer_output', '2026-08-30'), 'dated summary', 'notes.md');
  const out = loadDependencyOutput(DEPENDENT, tasksDir);
  assert.match(out, /dated summary/, 'summary from the dated run must be injected');
  assert.match(out, /contents of notes\.md/, 'deliverable preview must resolve inside the dated dir');
});

test('newest dated run wins when several exist', () => {
  const tasksDir = seed();
  writeResult(path.join(tasksDir, 'producer_output', '2026-08-29'), 'older summary', 'notes.md');
  writeResult(path.join(tasksDir, 'producer_output', '2026-08-31'), 'newest summary', 'notes.md');
  const out = loadDependencyOutput(DEPENDENT, tasksDir);
  assert.match(out, /newest summary/);
  assert.doesNotMatch(out, /older summary/);
});

test('flat result takes precedence over dated runs', () => {
  const tasksDir = seed();
  writeResult(path.join(tasksDir, 'producer_output'), 'flat summary', 'notes.md');
  writeResult(path.join(tasksDir, 'producer_output', '2026-08-31'), 'dated summary', 'notes.md');
  const out = loadDependencyOutput(DEPENDENT, tasksDir);
  assert.match(out, /flat summary/);
});

test('still returns empty string when the dependency never ran', () => {
  const tasksDir = seed();
  fs.mkdirSync(path.join(tasksDir, 'producer_output'), { recursive: true });
  assert.equal(loadDependencyOutput(DEPENDENT, tasksDir), '');
});
