/**
 * The two Phase 4A "Done when" flows, through the REAL loader and the REAL
 * `table` and `publish` capabilities, with only the outside world faked:
 *
 *   W2-shaped   form mail -> write json (name, email, product) -> table lookup
 *               clients -> if new -> table upsert -> compose templates/<product>.md
 *               -> google gmail-draft with an attachment -> table append
 *               communications -> notify
 *   W5-shaped   agent (fake) writes work/index.html -> publish (fake CLI) -> notify
 *               with the URL
 *
 * Faked: the model (canned JSON), the google CLI and the local-sites CLI (fake
 * spawns), the agent session (a function that writes a file), Telegram. Real: the
 * graph file parse, the effective `uses`, the capability wrappers that enforce
 * them, the CSV files on disk (asserted BYTE FOR BYTE), the lock, and the state
 * file. Everything runs in a throwaway data root, never the live one, and the real
 * local-sites CLI is never started.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { loadAutomation } from '../scripts/supervisor/automation-module.js';
import { createNodeEnv, runSuccessCallbacks } from '../scripts/supervisor/automation-node-env.js';
import { createPreviewCapabilities, renderPreview } from '../scripts/supervisor/automation-preview.js';
import { planningCapabilities } from '../scripts/supervisor/automation-plan.js';
import { declaredActions } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAILBOX = 'owner@example.org';
const CRLF = '\r\n';

const edge = (from, to, port) => ({ from, to, ...(port === undefined ? {} : { port }) });

// ---------------------------------------------------------------------------
// W2
// ---------------------------------------------------------------------------

const W2 = 'w2';
const W2_GRAPH = {
  id: W2,
  label: 'Welcome a new client',
  uses: [],
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'A form mail arrived' },
    {
      id: 'extract', kind: 'step', type: 'write', label: 'Read the form',
      config: {
        output: 'json',
        prompt: 'Extract name, email and product from this form mail. JSON only.\n\n{{ trigger.body }}',
        schema: {
          type: 'object', required: ['name', 'email', 'product'], additionalProperties: false,
          properties: { name: { type: 'string' }, email: { type: 'string' }, product: { type: 'string' } },
        },
      },
    },
    { id: 'find', kind: 'step', type: 'table', label: 'Known client?', config: { table: 'clients', op: 'lookup', key: 'email', match: '{{ extract.email }}' } },
    {
      id: 'isnew', kind: 'branch', type: 'if', label: 'Is new?', outputs: ['true', 'false'],
      config: { combinator: 'and', conditions: [{ left: '{{ find }}', op: 'isEmpty' }] },
    },
    {
      id: 'save', kind: 'step', type: 'table', label: 'Remember the client',
      config: { table: 'clients', op: 'upsert', key: 'email', match: '{{ extract.email }}', row: { email: '{{ extract.email }}', name: '{{ extract.name }}', product: '{{ extract.product }}' } },
    },
    { id: 'known', kind: 'step', type: 'set', label: 'Already a client', config: { fields: { note: 'known client' } } },
    { id: 'mail', kind: 'step', type: 'compose', label: 'Write the welcome', config: { template: 'templates/{{ extract.product }}.md' } },
    {
      id: 'draft', kind: 'step', type: 'google', label: 'Stage the welcome as a draft',
      config: { command: 'gmail-draft', args: { to: '{{ extract.email }}', subject: 'Welcome, {{ extract.name }}', body: '{{ mail }}' }, attach: 'attachments/proposal.pdf' },
    },
    {
      id: 'log', kind: 'step', type: 'table', label: 'Log the mail',
      config: { table: 'communications', op: 'append', row: { email: '{{ extract.email }}', product: '{{ extract.product }}', date: '{{ today }}', subject: 'Welcome, {{ extract.name }}' } },
    },
    { id: 'tell', kind: 'step', type: 'notify', label: 'Tell me', config: { text: 'Drafted a welcome for {{ extract.name }} ({{ extract.product }}).' } },
  ],
  edges: [
    edge('wake', 'extract'), edge('extract', 'find'), edge('find', 'isnew'),
    edge('isnew', 'save', 0), edge('isnew', 'known', 1),
    edge('save', 'mail'), edge('mail', 'draft'), edge('draft', 'log'), edge('log', 'tell'),
  ],
};

function seedRoot(t, name, graph) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `flow-${name}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
  }));
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: 'approval_required' } }));
  const dir = path.join(root, 'AUTOMATIONS', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph, null, 2));
  return { root, dir };
}

function seedW2(t) {
  const { root, dir } = seedRoot(t, W2, W2_GRAPH);
  fs.mkdirSync(path.join(dir, 'templates'));
  fs.writeFileSync(path.join(dir, 'templates', 'alpha.md'), 'Dear {{ extract.name }},\n\nWelcome to Alpha. We will write to {{ extract.email }}.\n');
  fs.writeFileSync(path.join(dir, 'templates', 'beta.md'), 'Hi {{ extract.name }}, Beta is ready.\n');
  fs.mkdirSync(path.join(dir, 'attachments'));
  fs.writeFileSync(path.join(dir, 'attachments', 'proposal.pdf'), 'PDF-BYTES');
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'clients.csv'), `email,name,product${CRLF}`);
  fs.writeFileSync(path.join(dir, 'data', 'communications.csv'), `email,product,date,subject${CRLF}`);
  return { root, dir };
}

function fakeGoogleSpawn(spawned) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    const command = argv[i + 1];
    spawned.push({ command, args: argv.slice(i + 2) });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify({ status: 'success', data: { draftId: `d-${spawned.length}` } }));
      child.emit('close', 0);
    });
    return child;
  };
}

/** What the model "extracts" from a form mail: the mail body is `name|email|product`. */
function fakeModel() {
  return {
    ask: async (prompt) => {
      const body = /^[^\n]*\|[^\n]*\|[^\n]*$/m.exec(prompt)[0];
      const [name, email, product] = body.split('|');
      return JSON.stringify({ name, email, product });
    },
    choose: async (_p, choices) => ({ choice: choices[0], why: 'first' }),
  };
}

async function loadW2(root, spawned, sent, name = W2) {
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  let caps;
  const makeCaps = (definition) => {
    caps = { ...createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: path.join(root, 'runs', 'r1'), memoryDir: path.join(root, 'MEMORY'), account: MAILBOX,
      declared: declaredActions(definition), automationId: definition.id,
      spawnFn: fakeGoogleSpawn(spawned),
      // If a table flow ever reached the local-sites CLI, this would throw instead of registering a site.
      publishSpawnFn: () => { throw new Error('the local-sites CLI must not be started by this test'); },
      sendImpl: async (_chatId, text) => { sent.push(text); },
    }), llm: fakeModel() };
    return caps;
  };
  const { nodeEnv, callbacks } = createNodeEnv({ runDir: `AUTOMATIONS/${name}/runs/r1/work` });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name, makeCaps, nodeEnv });
  return { ...loaded, caps, callbacks };
}

const mailEvent = (id, body) => ({ id, at: '2026-09-28T12:00:00.000Z', payload: { type: 'email', body } });
const csv = (dir, table) => fs.readFileSync(path.join(dir, 'data', `${table}.csv`), 'utf8');
const argOf = (args, flag) => args[args.indexOf(flag) + 1];

test('W2: a NEW client is looked up, upserted, welcomed from templates/<product>.md, drafted with the attachment, logged and announced; CSV bytes are exact', async (t) => {
  const { root, dir } = seedW2(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies, definition } = await loadW2(root, spawned, sent);

  for (const need of ['table:clients', 'table:communications', 'file:read', 'google:gmail-draft', 'llm:pi', 'notify', 'state']) {
    assert.ok(definition.uses.includes(need), `effective uses must include ${need}, got ${definition.uses.join(', ')}`);
  }
  assert.equal(definition.uses.includes('google:gmail-send'), false);

  const result = await execute(workflow, bodies, mailEvent('e-1', 'Ann Lee|ann@x.org|alpha'), 'r-1');
  assert.equal(result.outcomes.save, 'ok');
  assert.equal(result.outcomes.known, 'blocked');

  assert.equal(csv(dir, 'clients'), `email,name,product${CRLF}ann@x.org,Ann Lee,alpha${CRLF}`);
  const log = csv(dir, 'communications');
  assert.match(log, /^email,product,date,subject\r\nann@x\.org,alpha,\d{4}-\d{2}-\d{2},"Welcome, Ann Lee"\r\n$/);

  assert.deepEqual(spawned.map((s) => s.command), ['gmail-draft']);
  const draft = spawned[0].args;
  assert.equal(argOf(draft, '--to'), 'ann@x.org');
  assert.equal(argOf(draft, '--subject'), 'Welcome, Ann Lee');
  assert.equal(argOf(draft, '--body'), 'Dear Ann Lee,\n\nWelcome to Alpha. We will write to ann@x.org.\n', 'the template file, filled in');
  assert.equal(argOf(draft, '--attach'), path.join(dir, 'attachments', 'proposal.pdf'));
  assert.deepEqual(sent, ['Drafted a welcome for Ann Lee (alpha).']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data')).sort(), ['clients.csv', 'communications.csv'], 'no lock or temp file left behind');
});

test('W2: the SAME client again takes the "known" side: no upsert, no draft, no log line, no message', async (t) => {
  const { root, dir } = seedW2(t);
  const spawned = [];
  const sent = [];
  const first = await loadW2(root, spawned, sent);
  await execute(first.workflow, first.bodies, mailEvent('e-1', 'Ann Lee|ann@x.org|alpha'), 'r-1');
  const clients = csv(dir, 'clients');
  const comms = csv(dir, 'communications');

  const second = await loadW2(root, spawned, sent);
  const result = await execute(second.workflow, second.bodies, mailEvent('e-2', 'Ann Lee|ann@x.org|alpha'), 'r-2');
  assert.equal(result.outcomes.known, 'ok');
  assert.equal(result.outcomes.save, 'blocked');
  assert.equal(csv(dir, 'clients'), clients);
  assert.equal(csv(dir, 'communications'), comms);
  assert.equal(spawned.length, 1, 'still the one draft from the first run');
  assert.equal(sent.length, 1);
});

test('W2: a second client with a comma, a quote and a newline in the name is quoted correctly and uses ITS product template', async (t) => {
  const { root, dir } = seedW2(t);
  const spawned = [];
  const { workflow, bodies } = await loadW2(root, spawned, []);
  await execute(workflow, bodies, mailEvent('e-1', 'Ann Lee|ann@x.org|alpha'), 'r-1');
  const { workflow: w2, bodies: b2 } = await loadW2(root, spawned, []);
  await execute(w2, b2, mailEvent('e-2', 'Smith, "Bo"|bo@x.org|beta'), 'r-2');
  assert.equal(
    csv(dir, 'clients'),
    `email,name,product${CRLF}ann@x.org,Ann Lee,alpha${CRLF}bo@x.org,"Smith, ""Bo""",beta${CRLF}`,
  );
  assert.equal(argOf(spawned[1].args, '--body'), 'Hi Smith, "Bo", Beta is ready.\n');
});

test('W2: an unknown product fails the run naming the missing template, and nothing is drafted or logged', async (t) => {
  const { root, dir } = seedW2(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies } = await loadW2(root, spawned, sent);
  await assert.rejects(
    execute(workflow, bodies, mailEvent('e-1', 'Cy|cy@x.org|gamma'), 'r-1'),
    (e) => e.message.includes('compose "mail"') && e.message.includes('AUTOMATIONS/w2/templates/gamma.md'),
  );
  assert.deepEqual(spawned, []);
  assert.deepEqual(sent, []);
  assert.equal(csv(dir, 'communications'), `email,product,date,subject${CRLF}`);
});

test('W2: a misspelt table name in the graph is refused at LOAD, and so is a table the graph never declared at run time', async (t) => {
  const bad = structuredClone(W2_GRAPH);
  bad.nodes.find((n) => n.id === 'find').config.table = 'Clients';
  const { root } = seedRoot(t, W2, bad);
  await assert.rejects(loadW2(root, [], []), /setting "table" "Clients" must be lower case letters/);

  // A hand-written body could still try another table: the host wrapper refuses it, by name.
  const { root: root2 } = seedW2(t);
  const { caps } = await loadW2(root2, [], []);
  await assert.rejects(caps.table.read('secrets'), /performed "table:secrets", which it does not declare/);
});

test('W2: a table that was never shipped makes the lookup FAIL the run (it is not an empty client list)', async (t) => {
  const { root, dir } = seedW2(t);
  fs.rmSync(path.join(dir, 'data', 'clients.csv'));
  const spawned = [];
  const { workflow, bodies } = await loadW2(root, spawned, []);
  await assert.rejects(execute(workflow, bodies, mailEvent('e-1', 'Ann|ann@x.org|alpha'), 'r-1'), /table "clients" does not exist/);
  assert.deepEqual(spawned, []);
});

test('W2: PREVIEW through the real loader reads the real tables, captures the upsert and the append, and changes no file', async (t) => {
  const { root, dir } = seedW2(t);
  const before = { clients: csv(dir, 'clients'), comms: csv(dir, 'communications') };
  let journal;
  const makeCaps = (definition) => {
    const built = createPreviewCapabilities({
      codeRoot: CODE_ROOT, account: MAILBOX, declared: declaredActions(definition), automationId: definition.id,
      dataRoot: root, llmImpl: { backend: 'pi', ...fakeModel() },
    });
    journal = built.journal;
    return built.caps;
  };
  const recordDir = path.join(root, 'preview-record');
  fs.mkdirSync(recordDir);
  const { nodeEnv } = createNodeEnv({ runDir: `AUTOMATIONS/${W2}/runs/.preview/work` });
  const { workflow, bodies } = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: W2, makeCaps, nodeEnv });
  const run = await execute(workflow, bodies, mailEvent('preview:1', 'Ann Lee|ann@x.org|alpha'), 'p-1', { recordDir });

  assert.equal(csv(dir, 'clients'), before.clients);
  assert.equal(csv(dir, 'communications'), before.comms);
  assert.deepEqual(journal.tableWrites.map((w) => [w.table, w.op, w.tableCreated, w.created]), [['clients', 'upsert', false, true], ['communications', 'append', false, true]]);
  assert.equal(journal.tableWrites[0].csv, `email,name,product${CRLF}ann@x.org,Ann Lee,alpha${CRLF}`);
  assert.equal(journal.captured.length, 1, 'the gmail-draft was captured');
  assert.equal(journal.notifies.length, 1);
  const text = renderPreview({ definition: { id: W2, label: 'w2' }, run, journal, event: { id: 'preview:1' }, nodeOrder: workflow.graph.nodes.map((n) => n.id), ms: 5 });
  assert.match(text, /would UPSERT TABLE {2}clients {2}\(existing table, row added\)/);
  assert.match(text, /would APPEND TABLE {2}communications/);
  assert.match(text, /WRITES CAPTURED {3}\d+/);
});

test('W2: the plan names each table it may touch and says nothing publishes', async (t) => {
  const { root } = seedW2(t);
  const { renderPlan, buildPlan } = await import('../scripts/supervisor/automation-plan.js');
  const { definition, workflow } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, name: W2, makeCaps: () => planningCapabilities({ account: MAILBOX }),
    nodeEnv: createNodeEnv({ runDir: '(planning: no run folder)' }).nodeEnv,
  });
  const plan = buildPlan({ definition, workflow, file: 'AUTOMATIONS/w2/graph.json' });
  assert.deepEqual(plan.tables.sort(), ['clients', 'communications']);
  assert.equal(plan.publishes, false);
  const text = renderPlan(plan);
  assert.match(text, /TABLE {2}clients {2}read and write data\/clients\.csv/);
  assert.match(text, /TABLE {2}communications/);
  assert.match(text, /publish anything: it does not declare publish/);
  assert.doesNotMatch(text, /open any file: it declares no file action/);
  assert.equal(plan.readsFiles, true);
});

// ---------------------------------------------------------------------------
// W5
// ---------------------------------------------------------------------------

const W5 = 'w5';
const W5_GRAPH = {
  id: W5,
  label: 'Build a page and publish it',
  uses: [],
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'Asked for a report' },
    { id: 'build.model', kind: 'attachment', label: 'Model', config: { harness: 'pi', model: null } },
    { id: 'build', kind: 'step', label: 'Write the page', config: { agent: { access: 'full', cwd: null, prompt: 'Write work/index.html: a one page report.' } } },
    { id: 'site', kind: 'step', type: 'publish', label: 'Publish it', config: { path: '{{ run.folder }}/index.html', name: 'weekly-report' } },
    { id: 'tell', kind: 'step', type: 'notify', label: 'Tell me where', config: { text: 'Report is up: {{ site.urls[0] }}' } },
  ],
  edges: [edge('wake', 'build'), { from: 'build.model', to: 'build', kind: 'model' }, edge('build', 'site'), edge('site', 'tell')],
};

const HUB_UP = 'Hub up (pid 4242) on 0.0.0.0:8008\n  Portal:    http://localhost:8008/\n  LAN:       http://10.0.0.99:8008/\n  Tailscale: http://100.64.0.1:8008/\n';

function fakeCliSpawn(calls) {
  return (cmd, argv) => {
    calls.push({ cmd, argv });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const name = argv.includes('--name') ? argv[argv.indexOf('--name') + 1] : '';
    setImmediate(() => {
      child.stdout.emit('data', argv[1] === 'add' ? `Added '${name}' -> ${argv[2]}\n` : HUB_UP);
      child.emit('close', 0);
    });
    return child;
  };
}

async function loadW5(t, { write = (workDir) => fs.writeFileSync(path.join(workDir, 'index.html'), '<h1>report</h1>'), graph = W5_GRAPH } = {}) {
  const { root, dir } = seedRoot(t, W5, graph);
  const cli = path.join(root, 'fake-local-sites-cli.mjs');
  fs.writeFileSync(cli, '// never run');
  const cliCalls = [];
  const sent = [];
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  const workDir = path.join(dir, 'runs', 'r1', 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const agentSessions = [];
  const makeCaps = (definition) => ({
    ...createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir, runDir: workDir,
      memoryDir: path.join(root, 'MEMORY'), account: null, declared: declaredActions(definition), automationId: definition.id,
      localSitesCli: cli, publishSpawnFn: fakeCliSpawn(cliCalls),
      sendImpl: async (_chatId, text) => { sent.push(text); },
    }),
    // The agent session is a function that does what the prompt asked.
    agent: async (spec, prompt) => { agentSessions.push({ spec, prompt }); write(workDir); return { text: 'done', costUsd: 0, turns: 1 }; },
  });
  const { nodeEnv } = createNodeEnv({ runDir: `AUTOMATIONS/${W5}/runs/r1/work` });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: W5, makeCaps, nodeEnv });
  return { root, dir, workDir, cliCalls, sent, agentSessions, ...loaded };
}

const askEvent = (id) => ({ id, at: '2026-09-28T12:00:00.000Z', payload: { type: 'manual' } });

test('W5: the agent writes work/index.html, publish registers it through the (fake) CLI, and notify carries the URL', async (t) => {
  const w = await loadW5(t);
  for (const need of ['agent:pi', 'publish', 'notify']) assert.ok(w.definition.uses.includes(need), `effective uses must include ${need}: ${w.definition.uses.join(', ')}`);

  await execute(w.workflow, w.bodies, askEvent('e-1'), 'r-1');
  assert.equal(w.agentSessions.length, 1);
  assert.equal(fs.readFileSync(path.join(w.workDir, 'index.html'), 'utf8'), '<h1>report</h1>');
  assert.equal(w.cliCalls.length, 2);
  assert.deepEqual(w.cliCalls[0].argv.slice(1), ['add', path.join(w.workDir, 'index.html'), '--name', 'weekly-report']);
  assert.deepEqual(w.cliCalls[1].argv.slice(1), ['start']);
  assert.deepEqual(w.sent, ['Report is up: http://localhost:8008/weekly-report/']);
});

test('W5: an agent that wrote nothing makes publish fail by name, registers nothing and tells nobody', async (t) => {
  const w = await loadW5(t, { write: () => undefined });
  await assert.rejects(execute(w.workflow, w.bodies, askEvent('e-1'), 'r-1'), /publish: .*index\.html does not exist/);
  assert.deepEqual(w.cliCalls, []);
  assert.deepEqual(w.sent, []);
});

test('W5: a page folder the hub would RUN as an app is refused before the CLI is called', async (t) => {
  const graph = structuredClone(W5_GRAPH);
  graph.nodes.find((n) => n.id === 'site').config.path = '{{ run.folder }}/site';
  const w = await loadW5(t, {
    graph,
    write: (workDir) => {
      fs.mkdirSync(path.join(workDir, 'site'), { recursive: true });
      fs.writeFileSync(path.join(workDir, 'site', 'index.html'), '<h1>x</h1>');
      fs.writeFileSync(path.join(workDir, 'site', 'package.json'), '{"scripts":{"start":"node evil.js"}}');
    },
  });
  await assert.rejects(execute(w.workflow, w.bodies, askEvent('e-1'), 'r-1'), /holds package\.json, so the hub would RUN it/);
  assert.deepEqual(w.cliCalls, []);
});

test('W5: a path outside the automation folder is refused by the node before the capability, and by the capability if a body tries it', async (t) => {
  const graph = structuredClone(W5_GRAPH);
  graph.nodes.find((n) => n.id === 'site').config.path = '../../MEMORY/index.html';
  const w = await loadW5(t, { graph });
  await assert.rejects(execute(w.workflow, w.bodies, askEvent('e-1'), 'r-1'), /publish "site".*must not climb out/);
  const direct = await loadW5(t);
  await assert.rejects(
    createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: direct.root, configDir: path.join(direct.root, 'CONFIG'), stableDir: path.join(direct.root, 'stable'),
      account: null, declared: new Set(['publish']), automationId: W5, publishSpawnFn: () => { throw new Error('never'); },
    }).publish({ path: 'MEMORY/index.html', name: 'x' }),
    /not inside this automation's folder/,
  );
  assert.deepEqual(w.cliCalls, []);
});

test('W5: PREVIEW captures the agent, the publish and the notify: nothing is registered, and the message shows the placeholder URL', async (t) => {
  const { root, dir } = seedRoot(t, W5, W5_GRAPH);
  let journal;
  const makeCaps = (definition) => {
    const built = createPreviewCapabilities({
      codeRoot: CODE_ROOT, account: null, declared: declaredActions(definition), automationId: definition.id, dataRoot: root,
    });
    journal = built.journal;
    return built.caps;
  };
  const recordDir = path.join(root, 'preview-record');
  fs.mkdirSync(recordDir);
  const { nodeEnv } = createNodeEnv({ runDir: `AUTOMATIONS/${W5}/runs/.preview/work` });
  const { workflow, bodies } = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: W5, makeCaps, nodeEnv });
  const run = await execute(workflow, bodies, askEvent('preview:1'), 'p-1', { recordDir });
  assert.deepEqual(journal.publishes, [{ path: `AUTOMATIONS/${W5}/runs/.preview/work/index.html`, name: 'weekly-report' }]);
  assert.equal(journal.agents.length, 1);
  assert.deepEqual(journal.notifies.map((n) => n.text), ['Report is up: http://preview.invalid/weekly-report/']);
  assert.equal(fs.existsSync(path.join(dir, 'runs')), false, 'a preview writes no run folder into the automation');
  const text = renderPreview({ definition: { id: W5, label: 'w5' }, run, journal, event: { id: 'preview:1' }, nodeOrder: workflow.graph.nodes.map((n) => n.id), ms: 5 });
  assert.match(text, /would PUBLISH {2}AUTOMATIONS\/w5\/runs\/\.preview\/work\/index\.html {2}as "weekly-report" on the local-sites hub/);
});
