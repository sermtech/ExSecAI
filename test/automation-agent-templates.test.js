/**
 * Loader-level proof for agent-step templates and the `decide` / `write` types:
 * the parts only the HOST loader can show. That the prompt resolves and the
 * schema retry works is pinned in `scripts/automation/test/agent-templates.test.ts`;
 * here the claim is that the loader REFUSES a bad agent prompt at load, derives
 * `file:read` / `llm:<backend>` into the effective `uses` before `makeCaps`, and
 * hands agentBody its env so a templated prompt actually runs end to end.
 * Throwaway data root, fake capabilities, never a real model.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadAutomation, resolveAutomationSplitDir, resolveAutomationsDir } from '../scripts/supervisor/automation-module.js';
import { execute } from '../scripts/automation/src/run/execute.ts';
import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_ENV = createNodeEnv({ runDir: 'runs/test' }).nodeEnv;

function seed(t, agentPrompt, extraNodes = [], extraEdges = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-agent-tpl-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  const dir = resolveAutomationSplitDir(root, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({
    id: 'demo', label: 'Demo', uses: ['agent:pi'],
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'prep', kind: 'step', type: 'set', config: { fields: { title: '{{ trigger.title }}' } } },
      { id: 'review.model', kind: 'attachment', config: { harness: 'pi', model: null } },
      { id: 'review', kind: 'step', config: { agent: { access: 'read-only', prompt: agentPrompt } } },
      ...extraNodes,
    ],
    edges: [
      { from: 'wake', to: 'prep' },
      { from: 'prep', to: 'review' },
      { from: 'review.model', to: 'review', kind: 'model' },
      ...extraEdges,
    ],
  }), 'utf8');
  return root;
}

function caps({ reads = [], sessions = [], asks = [] } = {}) {
  return {
    account: null,
    file: { read: async (p) => { reads.push(p); return 'RULES\n'; }, write: async () => { throw new Error('no'); }, list: async () => [] },
    agent: async (spec, prompt) => { sessions.push(prompt); return { text: 'reviewed', costUsd: 0, turns: 1 }; },
    llm: { ask: async (p) => { asks.push(p); return 'written'; }, choose: async (p, choices) => ({ choice: choices[0], why: 'first' }) },
  };
}

const load = (root, makeCaps) => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo', makeCaps });

test('a bad reference in an agent prompt is refused at load, naming the step', async (t) => {
  await assert.rejects(load(seed(t, 'Hi {{ ghost.x }}'), () => caps()), /agent step "review" prompt: references node "ghost", which does not exist/);
  await assert.rejects(load(seed(t, '{{ file "../secret" }}'), () => caps()), /agent step "review" prompt: file "..\/secret" must not climb/);
});

test('file "x" in an agent prompt derives file:read BEFORE makeCaps; a literal prompt derives nothing', async (t) => {
  let seen = null;
  await load(seed(t, 'Rules: {{ file "rules/r.md" }}'), (def) => { seen = [...def.uses]; return caps(); });
  assert.deepEqual(seen, ['agent:pi', 'file:read']);
  let literal = null;
  await load(seed(t, 'plain'), (def) => { literal = [...def.uses]; return caps(); });
  assert.deepEqual(literal, ['agent:pi']);
});

test('a templated agent prompt runs end to end: the loader gave agentBody its env', async (t) => {
  const reads = [];
  const sessions = [];
  const root = seed(t, 'Review {{ prep.title }}\n{{ file "rules/r.md" | trim }}');
  const { workflow, bodies } = await load(root, () => caps({ reads, sessions }));
  const run = await execute(workflow, bodies, { id: 'e1', at: '2026-09-28T12:00:00Z', payload: { title: 'Plan' } }, 'r1');
  assert.deepEqual(sessions, ['Review Plan\nRULES']);
  assert.deepEqual(reads, ['AUTOMATIONS/demo/rules/r.md']);
  assert.equal(run.outcomes['review'], 'ok');
});

test('decide and write derive llm:<backend>, and run through the loader with the recorded {choice, why}', async (t) => {
  const asks = [];
  const root = seed(t, 'plain', [
    { id: 'pick', kind: 'branch', type: 'decide', outputs: ['urgent', 'later'], config: { prompt: 'Is {{ prep.title }} urgent?' } },
    { id: 'draft', kind: 'step', type: 'write', config: { prompt: 'Draft {{ pick.choice }} because {{ pick.why }}', output: 'text' } },
  ], [{ from: 'prep', to: 'pick' }, { from: 'pick', to: 'draft', port: 0 }]);
  let seen = null;
  const { workflow, bodies } = await load(root, (def) => { seen = [...def.uses]; return caps({ asks }); });
  assert.deepEqual(seen, ['agent:pi', 'llm:pi']);
  const run = await execute(workflow, bodies, { id: 'e1', at: '2026-09-28T12:00:00Z', payload: { title: 'Plan' } }, 'r1');
  assert.deepEqual(asks, ['Draft urgent because first']);
  assert.deepEqual(run.outputs['pick'], { choice: 'urgent', why: 'first' });
  assert.equal(run.outputs['draft'], 'written');
});
