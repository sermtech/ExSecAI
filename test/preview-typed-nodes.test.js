/**
 * The two CLIs that load an automation without running it live -- `plan-automation.js`
 * and `preview-automation.js` -- against an automation built ONLY from typed
 * nodes (no bodies.ts). They are callers of `loadAutomation`, which now demands a
 * `nodeEnv`; this proves each supplies one and that typed nodes reach the plan
 * and the recorded preview. Real CLIs, a temp data root, never the live one.
 *
 * NOT covered here: that a preview never RUNS `onRunSuccess` callbacks. No
 * shipped type registers one yet (`new-only` will); the rule is that
 * `preview-automation.js` collects them via `createNodeEnv` and never calls
 * `runSuccessCallbacks`, and the test for it belongs with the first type that needs it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { resolveAutomationPreviewsDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function seed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-typed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = resolveAutomationSplitDir(root, 'typed');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({
    id: 'typed', label: 'Typed',
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'prep', kind: 'step', type: 'set', config: { fields: { names: '{{ trigger.names }}', rules: '{{ file "rules/r.md" | trim }}' } } },
      { id: 'each', kind: 'loop', type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ prep.names }}' } },
      { id: 'shout', kind: 'step', type: 'set', config: { fields: { line: '{{ item | upper }}' } } },
    ],
    edges: [
      { from: 'wake', to: 'prep' },
      { from: 'prep', to: 'each' },
      { from: 'each', to: 'shout', port: 1 },
      { from: 'shout', to: 'each' },
    ],
  }), 'utf8');
  fs.mkdirSync(path.join(dir, 'rules'));
  fs.writeFileSync(path.join(dir, 'rules', 'r.md'), 'be kind\n', 'utf8');
  return root;
}

const run = (root, script, args) => spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', script), 'typed', ...args], {
  cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: root }, encoding: 'utf8',
});

test('plan-automation prints typed nodes by type and the file:read derived from a template', (t) => {
  const res = run(seed(t), 'plan-automation.js', []);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /prep\s+set names, rules/);
  assert.match(res.stdout, /each\s+for-each over \{\{ prep\.names \}\} -> done \| each/);
  assert.match(res.stdout, /read\s+ANY FILE under your data root/);
});

test('preview-automation runs a typed graph with real file reads and records every output', (t) => {
  const root = seed(t);
  const event = path.join(root, 'event.json');
  fs.writeFileSync(event, JSON.stringify({ type: 'webhook', names: ['ann', 'bo'] }), 'utf8');
  const res = run(root, 'preview-automation.js', [`--payload=${event}`, '--run-id=preview-typed-1']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const dir = path.join(resolveAutomationPreviewsDir(root, 'typed'), 'preview-typed-1');
  const outputs = JSON.parse(fs.readFileSync(path.join(dir, 'node-outputs.json'), 'utf8'));
  assert.deepEqual(outputs.nodes.prep.output, { names: ['ann', 'bo'], rules: 'be kind' });
  assert.deepEqual(outputs.nodes.each.output, [{ line: 'ANN' }, { line: 'BO' }]);
});

test('a typed graph with a bad reference is refused by both CLIs, naming the node', (t) => {
  const root = seed(t);
  const file = path.join(resolveAutomationSplitDir(root, 'typed'), 'graph.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  doc.nodes.find((n) => n.id === 'shout').config.fields.line = '{{ nowhere.x }}';
  fs.writeFileSync(file, JSON.stringify(doc), 'utf8');
  for (const script of ['plan-automation.js', 'preview-automation.js']) {
    const res = run(root, script, []);
    assert.equal(res.status, 1, script);
    assert.match(res.stderr, /node "shout".*node "nowhere", which does not exist/, script);
  }
});
