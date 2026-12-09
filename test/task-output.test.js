import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { checkDeliverables, createFailureNotification, extractTaskSummary, writeTaskResult } from '../scripts/supervisor/task-output.js';

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('checkDeliverables: no Deliverables section -> valid; missing files reported', () => {
  const dir = tmpdir('deliv-');
  assert.deepEqual(checkDeliverables('no section here', dir), { valid: true });

  const content = '## Deliverables\n- `report.md`\n- data.json\n';
  const res = checkDeliverables(content, dir);
  assert.equal(res.valid, false);
  assert.deepEqual(res.missing, ['report.md', 'data.json']);

  fs.writeFileSync(path.join(dir, 'report.md'), 'x');
  fs.writeFileSync(path.join(dir, 'data.json'), '{}');
  assert.deepEqual(checkDeliverables(content, dir), { valid: true });
});

test('createFailureNotification: writes a Pending High task and dedups', () => {
  const tasksDir = tmpdir('tasks-');
  createFailureNotification('my-task.md', 'boom', tasksDir);
  const dateStr = new Date().toISOString().slice(0, 10);
  const expected = path.join(tasksDir, `failure-my-task-${dateStr}.md`);
  assert.ok(fs.existsSync(expected));
  const body = fs.readFileSync(expected, 'utf8');
  assert.match(body, /Status: Pending/);
  assert.match(body, /Priority: High/);
  assert.match(body, /boom/);
  // second call same day is a no-op (dedup)
  const before = fs.statSync(expected).mtimeMs;
  createFailureNotification('my-task.md', 'different error', tasksDir);
  assert.match(fs.readFileSync(expected, 'utf8'), /boom/); // unchanged
});

test('extractTaskSummary: empty dir -> empty findings; happy path extracts bullets', async () => {
  const rules = { enabled: true, default: { maxBullets: 5, includeMetrics: false, extractPatterns: ['## Findings'] } };

  // disabled rules short-circuit
  assert.deepEqual(await extractTaskSummary('/nonexistent', {}, { enabled: false, default: {} }),
    { findings: [], metrics: {} });

  // existing but empty dir
  const empty = tmpdir('out-empty-');
  const r1 = await extractTaskSummary(empty, {}, rules);
  assert.deepEqual(r1.findings, []);

  // happy path: a markdown file with a Findings section
  const dir = tmpdir('out-');
  fs.writeFileSync(path.join(dir, 'out.md'), '## Findings\n- first point\n- second point\n\n## Other\nx');
  const r2 = await extractTaskSummary(dir, {}, rules);
  assert.deepEqual(r2.findings, ['first point', 'second point']);
  assert.deepEqual(r2.sourceFiles, ['out.md']);
});

test('writeTaskResult: writes result.json with pretty JSON', () => {
  const dir = tmpdir('res-');
  const logs = [];
  writeTaskResult(dir, { task: 't', status: 'Completed' }, (m) => logs.push(m));
  const written = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  assert.deepEqual(written, { task: 't', status: 'Completed' });
  assert.ok(logs.some(l => l.includes('result.json')));
});
