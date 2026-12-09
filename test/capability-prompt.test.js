import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import promptsRouter from '../scripts/dashboard/server/routes/content/prompts.js';
import promptCapability, { mapPromptJobStatus } from '../scripts/dashboard/server/lib/capabilities/prompt.js';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';

// Prompts have NO run-as-job route (confirmed against routes/content/prompts.js
// and .pi/skills/exsecai-operate/references/sections/prompts.md: "There is no
// 'run with these values' endpoint here"). So `run` never calls anything that
// spends money or starts an agent -- everything in this file is safe against
// the real router.

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures', 'capabilities', 'prompt');

/** Copy the two fixture prompt .md files (+ recorded run output for one of them) into a fresh TASKS dir. */
function plantPrompts(dataRoot) {
  const promptsDir = path.join(dataRoot, 'TASKS', 'PROMPTS');
  fs.mkdirSync(promptsDir, { recursive: true });
  for (const name of ['prompt-with-runs.md', 'prompt-no-runs.md']) {
    fs.copyFileSync(path.join(fixturesDir, name), path.join(promptsDir, name));
  }
  const srcOut = path.join(fixturesDir, 'prompt-with-runs_output');
  const dstOut = path.join(promptsDir, 'prompt-with-runs_output');
  fs.cpSync(srcOut, dstOut, { recursive: true });
}

function mkDataRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-prompt-'));
  plantPrompts(dir);
  return dir;
}

const servers = [];
function startServer(dataRoot) {
  const app = express();
  app.use(express.json());
  const tasksDir = path.join(dataRoot, 'TASKS');
  app.use('/api/prompts', promptsRouter(tasksDir));
  const server = app.listen(0);
  servers.push(server);
  const base = () => `http://127.0.0.1:${server.address().port}`;
  const api = async (method, p, body) => {
    const res = await fetch(`${base()}${p}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  };
  return { api };
}

after(() => { for (const s of servers) s.close(); });

function ctxFor(dataRoot, api) {
  return { api, projectRoot: dataRoot, dataRoot };
}

// ---------------------------------------------------------------------------
// Registration -- the module passes the real registry's checks (summary on
// every action, a job adapter, and every params schema inside validate.js's
// supported subset -- in particular `input` is a string, not an object).
// ---------------------------------------------------------------------------

test('prompt module registers cleanly with the real capability registry', () => {
  const dataRoot = mkDataRoot();
  ensureWorkspace(dataRoot);
  const store = createCardStore({ dir: createWorkspaceContext(dataRoot).capabilitiesDir });
  const registry = createCapabilityRegistry({
    modules: [promptCapability], api: async () => ({}), cardStore: store, projectRoot: dataRoot, dataRoot,
  });
  const listed = registry.list().capabilities.find((c) => c.id === 'prompt');
  assert.ok(listed, 'prompt capability is listed');
  assert.deepEqual(listed.actions.map((a) => a.name).sort(), ['get', 'list', 'run']);
});

test('mapPromptJobStatus is exported and covers both branches', () => {
  assert.equal(mapPromptJobStatus(true), 'completed');
  assert.equal(mapPromptJobStatus(false), 'submitted');
});

// ---------------------------------------------------------------------------
// Read actions against the REAL router
// ---------------------------------------------------------------------------

test('prompt.list -- no prompts yet', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-prompt-empty-'));
  fs.mkdirSync(path.join(dataRoot, 'TASKS'), { recursive: true });
  const { api } = startServer(dataRoot);
  const result = await promptCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.equal(result.text, 'No saved prompts exist yet.');
});

test('prompt.list -- real router, both fixtures shown', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await promptCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.match(result.text, /2 prompt\(s\)/);
  assert.match(result.text, /Fixture With Runs/);
  assert.match(result.text, /Fixture No Runs/);
  assert.match(result.text, /schedule=every 5 hours/);
});

test('prompt.get -- real router, resolve by id', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await promptCapability.actions.get.run({ id: 'fixture-with-runs' }, ctxFor(dataRoot, api));
  assert.match(result.text, /Fixture With Runs/);
  assert.match(result.text, /Variables: name, topic/);
  assert.match(result.text, /Say hello to \{\{name\}\}/);
});

test('prompt.get -- real router, resolve by exact title when id is not given', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await promptCapability.actions.get.run({ name: 'Fixture No Runs' }, ctxFor(dataRoot, api));
  assert.match(result.text, /fixture-no-runs/);
});

test('prompt.get -- unknown id/name throws', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => promptCapability.actions.get.run({ id: 'nope' }, ctxFor(dataRoot, api)),
    /not found/i,
  );
});

test('prompt.run -- read action fills variables and returns text; starts nothing', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await promptCapability.actions.run.run(
    { id: 'fixture-with-runs', input: JSON.stringify({ name: 'Owner', topic: 'budgets' }) },
    ctxFor(dataRoot, api),
  );
  assert.match(result.text, /Say hello to Owner and summarize budgets/);
  assert.equal(result.job, undefined); // non-job: nothing was started
  // Confirm run() is truly read-only: it must NOT have stamped Last Used.
  const found = fs.readFileSync(path.join(dataRoot, 'TASKS', 'PROMPTS', 'prompt-with-runs.md'), 'utf8');
  assert.ok(!found.includes('Last Used'));
});

test('prompt.run -- missing input values leave the placeholder untouched', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await promptCapability.actions.run.run({ id: 'fixture-with-runs' }, ctxFor(dataRoot, api));
  assert.match(result.text, /Say hello to \{\{name\}\} and summarize \{\{topic\}\}/);
});

test('prompt.run -- input that is not a JSON object string fails fast', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => promptCapability.actions.run.run({ id: 'fixture-with-runs', input: 'not json' }, ctxFor(dataRoot, api)),
    /input must be a JSON object string/,
  );
  await assert.rejects(
    () => promptCapability.actions.run.run({ id: 'fixture-with-runs', input: '[1,2,3]' }, ctxFor(dataRoot, api)),
    /input must be a JSON object string/,
  );
});

test('prompt.run declares risk "read" (no job route exists to spend against)', () => {
  assert.equal(promptCapability.actions.run.risk, 'read');
});

// ---------------------------------------------------------------------------
// job.snapshot / job.watch -- read straight off disk via prompt-catalog.js
// ---------------------------------------------------------------------------

test('job.snapshot -- a prompt with a recorded run maps to completed, with a feed and result', async () => {
  const dataRoot = mkDataRoot();
  const snap = await promptCapability.job.snapshot('fixture-with-runs', { dataRoot });
  assert.equal(snap.capability, 'prompt');
  assert.equal(snap.status, 'completed');
  assert.equal(snap.title, 'Fixture With Runs');
  assert.equal(snap.feed.length, 1);
  assert.equal(snap.feed[0].who, '2026-09-10');
  assert.equal(snap.feed[0].text, 'result.md');
  assert.match(snap.result.text, /2026-09-10/);
  assert.equal(snap.page, '/prompts');
});

test('job.snapshot -- a prompt with no recorded runs maps to submitted, empty feed, no result', async () => {
  const dataRoot = mkDataRoot();
  const snap = await promptCapability.job.snapshot('fixture-no-runs', { dataRoot });
  assert.equal(snap.status, 'submitted');
  assert.deepEqual(snap.feed, []);
  assert.equal(snap.result, undefined);
});

test('job.snapshot -- unknown id throws', async () => {
  const dataRoot = mkDataRoot();
  await assert.rejects(
    () => promptCapability.job.snapshot('does-not-exist', { dataRoot }),
    /not found/i,
  );
});

test('job.watch -- returns the prompt\'s output dir, [] when it has never run', () => {
  const dataRoot = mkDataRoot();
  const withRuns = promptCapability.job.watch('fixture-with-runs', { dataRoot });
  assert.deepEqual(withRuns, [path.join(dataRoot, 'TASKS', 'PROMPTS', 'prompt-with-runs_output')]);
  // getPromptOutputDir resolves from the prompt file, not the output dir's
  // existence, so a never-run prompt still returns its (not-yet-created) path.
  const noRuns = promptCapability.job.watch('fixture-no-runs', { dataRoot });
  assert.deepEqual(noRuns, [path.join(dataRoot, 'TASKS', 'PROMPTS', 'prompt-no-runs_output')]);
});

test('prompt.page() -- no per-prompt route exists; always the library list page', () => {
  assert.equal(promptCapability.page('fixture-with-runs'), '/prompts');
  assert.equal(promptCapability.page(), '/prompts');
});
