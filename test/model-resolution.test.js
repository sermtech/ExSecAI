/**
 * Model resolution reads the DATA root and never falls back silently.
 *
 * Incident 2026-10-17: a workspace chat (projectRoot = the workspace folder)
 * read `<workspace>/CONFIG/advanced-settings.json`, which does not exist, so the
 * valid Settings `default_model` was skipped. It fell to pi's settings.json
 * default, which the hub had renamed away, and `createAgentSession` was called
 * with `model: null` -- so the pi SDK picked a provider on its own (openai-codex,
 * dead OAuth) and every turn came back empty.
 *
 * Runs against a REAL ModelRegistry built from a temp PI_CODING_AGENT_DIR, so
 * the stale-default condition is reproduced, not mocked.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const writeJson = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
};

const agentDir = tmp('pi-agent-');
let prevAgentDir;
let resolveDefaultModel;
let ModelNotFoundError;
let createAgentSession;

before(async () => {
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const model = (id) => ({
    id, name: id, reasoning: false, input: ['text'],
    contextWindow: 32000, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  });
  writeJson(path.join(agentDir, 'models.json'), {
    providers: {
      fakeprov: {
        baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'x',
        models: [model('deepseek-v4.1-flash'), model('deepseek-v4-pro')],
      },
    },
  });
  // The stale pi default: renamed away upstream, so absent from the registry.
  writeJson(path.join(agentDir, 'settings.json'), {
    defaultProvider: 'fakeprov', defaultModel: 'deepseek-v4-flash',
  });
  ({ resolveDefaultModel } = await import('../scripts/dashboard/server/lib/agent-bootstrap.js'));
  ({ ModelNotFoundError } = await import('../scripts/core/model-catalog.js'));
  ({ createAgentSession } = await import('../scripts/core/pi-sdk-adapter.js'));
});

after(() => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
});

function dataRootWith(settings) {
  const root = tmp('data-root-');
  writeJson(path.join(root, 'CONFIG', 'advanced-settings.json'), settings);
  return root;
}

test('a workspace chat takes the Settings default from the DATA root, not its own folder', async () => {
  const wsDir = tmp('ws-'); // no CONFIG/ here, exactly like E:/PROJECTS/work/group
  const dataRoot = dataRootWith({ default_model: 'fakeprov/deepseek-v4.1-flash' });
  const r = await resolveDefaultModel(wsDir, '[T]', null, {}, dataRoot);
  assert.equal(r.model?.provider, 'fakeprov');
  assert.equal(r.model?.id, 'deepseek-v4.1-flash');
});

test('a configured default missing from the registry FAILS, naming it and the closest ids', async () => {
  const dataRoot = dataRootWith({ default_model: 'fakeprov/deepseek-v4-flash' });
  await assert.rejects(
    resolveDefaultModel(tmp('ws-'), '[T]', null, {}, dataRoot),
    (err) => {
      assert.ok(err instanceof ModelNotFoundError, `expected ModelNotFoundError, got ${err}`);
      assert.match(err.message, /fakeprov\/deepseek-v4-flash/);
      assert.match(err.message, /fakeprov\/deepseek-v4\.1-flash/, 'suggests the renamed id');
      assert.deepEqual(err.suggestions[0], 'fakeprov/deepseek-v4.1-flash');
      return true;
    },
  );
});

test('a stale per-surface override FAILS instead of quietly using the default', async () => {
  const dataRoot = dataRootWith({ default_model: 'fakeprov/deepseek-v4-pro' });
  await assert.rejects(
    resolveDefaultModel(tmp('ws-'), '[T]', 'fakeprov/gone-model', {}, dataRoot),
    (err) => err instanceof ModelNotFoundError && /fakeprov\/gone-model/.test(err.message),
  );
});

test('with no Settings default, a stale pi default FAILS rather than leaving model null', async () => {
  const dataRoot = dataRootWith({ default_model: '' });
  await assert.rejects(
    resolveDefaultModel(tmp('ws-'), '[T]', null, {}, dataRoot),
    (err) => err instanceof ModelNotFoundError
      && /fakeprov\/deepseek-v4-flash/.test(err.message)
      && /settings\.json/.test(err.message),
  );
});

test('the main chat (no dataRoot argument) still reads its own root', async () => {
  const root = dataRootWith({ default_model: 'fakeprov/deepseek-v4-pro' });
  const r = await resolveDefaultModel(root, '[T]');
  assert.equal(r.model?.id, 'deepseek-v4-pro');
});

test('createAgentSession refuses a missing model, so the SDK can never pick a provider itself', async () => {
  await assert.rejects(createAgentSession({ cwd: tmp('cwd-') }), /model/i);
  await assert.rejects(createAgentSession({ cwd: tmp('cwd-'), model: null }), /model/i);
});

// THE ONE CASCADE RULE (core/model-catalog.js#resolveConfiguredModel), used by the
// chat bootstrap, the supervisor, the factory and councils. Pure: fake registry.
function fakeRegistry(specs) {
  const models = specs.map((s) => { const i = s.indexOf('/'); return { provider: s.slice(0, i), id: s.slice(i + 1) }; });
  return {
    getAll: () => models,
    find: (p, id) => models.find((m) => m.provider === p && m.id === id),
  };
}
const piSettings = (provider, model) => ({ getDefaultProvider: () => provider, getDefaultModel: () => model });

test('resolveConfiguredModel: overrides first, then Settings default, then pi default', async () => {
  const { resolveConfiguredModel } = await import('../scripts/core/model-catalog.js');
  const modelRegistry = fakeRegistry(['hub/a', 'hub/b', 'hub/c']);
  const settingsManager = piSettings('hub', 'c');
  const r1 = resolveConfiguredModel({
    overrides: [{ spec: null, source: 'task' }, { spec: 'hub/a', source: 'agent' }],
    advSettings: { default_model: 'hub/b' }, settingsManager, modelRegistry,
  });
  assert.equal(r1.model.id, 'a');
  assert.equal(r1.source, 'agent');
  const r2 = resolveConfiguredModel({ advSettings: { default_model: 'hub/b' }, settingsManager, modelRegistry });
  assert.equal(r2.model.id, 'b');
  const r3 = resolveConfiguredModel({ advSettings: {}, settingsManager, modelRegistry });
  assert.equal(r3.model.id, 'c');
});

// The tier choice alone, unchecked against the registry: what the chat composer's
// "Default (...)" names (GET /api/chat/default-models). Same tiers, same order.
test('selectModelTier: overrides, then Settings default, then pi default; null when none is set', async () => {
  const { selectModelTier } = await import('../scripts/core/model-catalog.js');
  const settingsManager = piSettings('hub', 'c');
  assert.deepEqual(
    selectModelTier({ overrides: [{ spec: null, source: 'task' }, { spec: 'hub/a', source: 'agent' }], advSettings: { default_model: 'hub/b' }, settingsManager }),
    { spec: 'hub/a', source: 'agent' },
  );
  assert.equal(selectModelTier({ advSettings: { default_model: 'hub/b' }, settingsManager }).spec, 'hub/b');
  const fromPi = selectModelTier({ advSettings: {}, settingsManager });
  assert.equal(fromPi.spec, 'hub/c');
  assert.match(fromPi.source, /settings\.json/);
  assert.equal(selectModelTier({ advSettings: {}, settingsManager: piSettings() }), null);
});

test('resolveConfiguredModel: a set tier that is missing throws, never falls through', async () => {
  const { resolveConfiguredModel, ModelNotFoundError } = await import('../scripts/core/model-catalog.js');
  const modelRegistry = fakeRegistry(['hub/deepseek-v4.1-flash']);
  assert.throws(
    () => resolveConfiguredModel({
      overrides: [{ spec: 'hub/deepseek-v4-flash', source: 'the task Model: field' }],
      advSettings: { default_model: 'hub/deepseek-v4.1-flash' },
      settingsManager: piSettings(), modelRegistry,
    }),
    (err) => err instanceof ModelNotFoundError && /task Model: field/.test(err.message)
      && err.suggestions[0] === 'hub/deepseek-v4.1-flash',
  );
});

test('resolveConfiguredModel: nothing configured anywhere throws', async () => {
  const { resolveConfiguredModel } = await import('../scripts/core/model-catalog.js');
  assert.throws(
    () => resolveConfiguredModel({ advSettings: {}, settingsManager: piSettings(), modelRegistry: fakeRegistry([]) }),
    /No model configured/,
  );
});

// The factory's spawn hands the primitive its roots: with a missing Settings
// model it must reach model resolution and fail THERE, naming the model --
// not stop at "spawnSubagent needs roots".
test('factory spawn passes roots and fails on the named missing model', async () => {
  const { createFactoryContext } = await import('../scripts/supervisor/factory-context.js');
  const root = dataRootWith({ default_model: 'fakeprov/deepseek-v4-flash' });
  const ctx = createFactoryContext(root);
  await assert.rejects(
    ctx.spawnSubagent('goal', 'ctx', tmp('fac-out-'), 'parent', 1),
    (err) => err instanceof ModelNotFoundError && /deepseek-v4-flash/.test(err.message),
  );
});
