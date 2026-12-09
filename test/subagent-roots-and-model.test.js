/**
 * Subagents: one model rule, explicit roots (2026-10-17).
 *
 * Two copies of the "which model does this subagent get" logic existed
 * (supervisor.js#createTaskTools, agent-chat.js#_buildSubagentOptions) and
 * disagreed; both quietly used the default when a named model was missing.
 * And spawnSubagent took every folder from process.cwd(), which inside the
 * dashboard is the REPO: a workspace chat's subagent got file tools on the
 * ExSecAI repo and no SOUL/core context.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSubagentModel, factoryRoleModel, spawnSubagent } from '../scripts/supervisor/subagent.js';
import { ModelNotFoundError } from '../scripts/core/model-catalog.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fakeRegistry(specs) {
  const models = specs.map((s) => { const i = s.indexOf('/'); return { provider: s.slice(0, i), id: s.slice(i + 1) }; });
  return { getAll: () => models, find: (p, id) => models.find((m) => m.provider === p && m.id === id) };
}
const settings = (obj) => (key, def) => (obj[key] !== undefined ? obj[key] : def);

// The override is a TIER of the one cascade (core/model-catalog.js
// #resolveConfiguredModel): `{ spec, source }`, checked against the registry by
// the resolver spawnSubagent is given, as its top tier. Nothing here touches a
// registry.
test('resolveSubagentModel: an explicit spec wins, naming the spawn_subagent argument', () => {
  const tier = resolveSubagentModel({ explicitSpec: 'hub/a', parentModel: { provider: 'hub', id: 'parent' }, getAdvancedSetting: settings({}) });
  assert.deepEqual(tier, { spec: 'hub/a', source: 'the spawn_subagent model argument' });
});

test('resolveSubagentModel: the parent model is used only while subagents_use_parent_model is on', () => {
  const parent = { provider: 'hub', id: 'parent' };
  const tier = resolveSubagentModel({ parentModel: parent, getAdvancedSetting: settings({}) });
  assert.equal(tier.spec, 'hub/parent');
  assert.match(tier.source, /subagents_use_parent_model/);
  assert.equal(resolveSubagentModel({ parentModel: parent, getAdvancedSetting: settings({ subagents_use_parent_model: false }) }), null);
});

test('resolveSubagentModel: the factory worker model applies when per-role is on', () => {
  const on = { factory_enable_model_per_role: true, subagents_use_parent_model: false };
  const tier = resolveSubagentModel({ getAdvancedSetting: settings({ ...on, factory_worker_model: 'hub/worker' }) });
  assert.deepEqual(tier, { spec: 'hub/worker', source: 'Settings factory_worker_model' });
});

test('resolveSubagentModel: nothing set means null (the main cascade decides)', () => {
  assert.equal(resolveSubagentModel({ getAdvancedSetting: settings({}) }), null);
});

test('factoryRoleModel: off -> null; set -> the tier naming the setting', () => {
  assert.equal(factoryRoleModel('validator', { getAdvancedSetting: settings({ factory_validator_model: 'hub/v' }) }), null);
  const on = { factory_enable_model_per_role: true };
  assert.deepEqual(
    factoryRoleModel('validator', { getAdvancedSetting: settings({ ...on, factory_validator_model: 'hub/v' }) }),
    { spec: 'hub/v', source: 'Settings factory_validator_model' },
  );
  assert.equal(factoryRoleModel('orchestrator', { getAdvancedSetting: settings(on) }), null);
});

// Bug (2026-10-18): spawnSubagent resolved the Settings default on every spawn
// and only then substituted the override, so a stale default broke a subagent
// with a valid explicit, parent or role model; and it resolved AFTER
// registry.register/start, so the failed run stayed `running` forever in
// subagent-registry.json. The override is the resolver's top tier, resolved
// before anything is recorded.
function fakeRegistryStore() {
  return { calls: [], register() { this.calls.push('register'); }, start() { this.calls.push('start'); }, complete() { this.calls.push('complete'); } };
}

test('spawnSubagent hands the override to the resolver as its top tier, before registering', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-out-'));
  const seen = [];
  const stop = new Error('stop: the model resolved');
  const resolveDefaultModel = async (overrides) => { seen.push(overrides); throw stop; };
  const registry = fakeRegistryStore();
  const tier = { spec: 'hub/a', source: 'the spawn_subagent model argument' };
  await assert.rejects(
    spawnSubagent('g', 'c', out, 'p', 1, resolveDefaultModel, out, registry, null, null, tier, 0, { workDir: out, dataRoot: out }),
    (err) => err === stop,
  );
  assert.deepEqual(seen, [[tier]]);
  assert.deepEqual(registry.calls, [], 'a run whose model never resolved is not recorded');
});

test('spawnSubagent with no override asks the resolver for the plain cascade', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-out-'));
  const seen = [];
  const stop = new Error('stop');
  await assert.rejects(
    spawnSubagent('g', 'c', out, 'p', 1, async (overrides) => { seen.push(overrides); throw stop; }, out, null, null, null, null, 0, { workDir: out, dataRoot: out }),
    (err) => err === stop,
  );
  assert.deepEqual(seen, [[]]);
});

test('a missing model leaves no registry record behind', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-out-'));
  const registry = fakeRegistryStore();
  await assert.rejects(
    spawnSubagent('g', 'c', out, 'p', 1, async () => { throw new ModelNotFoundError('hub/gone', 'Settings default_model', fakeRegistry(['hub/a'])); }, out, registry, null, null, null, 0, { workDir: out, dataRoot: out }),
    (err) => err instanceof ModelNotFoundError,
  );
  assert.deepEqual(registry.calls, []);
});

test('spawnSubagent refuses to run without explicit roots', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-out-'));
  let resolved = false;
  await assert.rejects(
    spawnSubagent('g', 'c', out, 'p', 1, async () => { resolved = true; throw new Error('should not get here'); }, out),
    /roots/,
  );
  assert.equal(resolved, false, 'refused before resolving a model');
});

test('subagent.js takes no folder from process.cwd()', () => {
  const src = fs.readFileSync(path.join(CODE_ROOT, 'scripts', 'supervisor', 'subagent.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/process\.cwd\(\)/.test(src), false, 'process.cwd() is CODE_ROOT inside the dashboard');
});
