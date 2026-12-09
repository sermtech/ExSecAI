/**
 * `form-fulfilment` through the REAL host: the copier, the loader, real capability wrappers (declaration
 * enforced), the real table store (CSV bytes asserted on disk), the real notify ledger and the
 * `plan-automation.js` CLI against a throwaway data root. Faked: the model (reads `name|email|product`
 * from the mail body), the google CLI (a fake spawn whose drive-download WRITES the file where the argv
 * says, as the real one does) and Telegram. Never the real google CLI, never the live data root.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TEMPLATES_DIR, createAutomation } from '../scripts/new-automation.js';
import { resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { loadAutomation } from '../scripts/supervisor/automation-module.js';
import { createNodeEnv, dataRootRelative, runSuccessCallbacks } from '../scripts/supervisor/automation-node-env.js';
import { declaredActions } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = 'form-fulfilment';
const MAILBOX = 'owner@example.invalid';
const CRLF = '\r\n';
const CLIENTS_HEADER = `email,name,last_product,last_seen${CRLF}`;
const COMMS_HEADER = `date,email,name,product,subject,attachment,channel${CRLF}`;
const PRODUCTS_HEADER = `product,drive_file_id,template,attachment_name,subject${CRLF}`;

/** The mail bodies the fake model reads: `name|email|product`. */
const BODIES = {
  m1: 'Ann Lee|ann@x.org|alpha',
  m2: 'Ann Lee|ann@x.org|beta',
  m3: 'Cy Poe|cy@x.org|gamma',
  m4: 'Bo Roe|bo@x.org|alpha',
  m5: 'Di Fox|di@x.org|example-product',
  m6: 'Ed Ray||alpha',
  m7: '"Lee, Ann ""AJ"""|aj@x.org|alpha',
};
const mail = (id) => ({ id, threadId: `t-${id}`, from: 'forms@site.example', subject: 'New form entry', date: 'Mon', snippet: 's' });

/** Real products rows the tests may use. */
const PRODUCTS = [
  'alpha,DRIVE-ALPHA,alpha,Alpha-Guide.pdf,Your Alpha guide',
  'beta,DRIVE-BETA,beta,Beta-Guide.pdf,Your Beta guide',
];

function seed(t, { products = PRODUCTS, templates = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'form-ful-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
  }));
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: 'approval_required' } }));
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: TEMPLATE });
  const dir = resolveAutomationSplitDir(root, TEMPLATE);
  if (products !== null) fs.writeFileSync(path.join(dir, 'data', 'products.csv'), PRODUCTS_HEADER + products.map((r) => r + CRLF).join(''));
  if (templates) {
    fs.writeFileSync(path.join(dir, 'templates', 'alpha.md'), 'Dear {{ extract.name }},\n\nHere is {{ product.product }} for {{ extract.email }}.\n');
    fs.writeFileSync(path.join(dir, 'templates', 'beta.md'), 'Hi {{ extract.name }}, Beta is attached.\n');
  }
  return { root, dir };
}

/** A google CLI stand-in: gmail-read serves BODIES, drive-download writes real bytes, gmail-draft answers. */
function fakeSpawn(spawned, { failDownload = false } = {}) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    const command = argv[i + 1];
    const args = argv.slice(i + 2);
    spawned.push({ command, args });
    const flag = (name) => args[args.indexOf(name) + 1];
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let data = {};
    let code = 0;
    if (command === 'gmail-read') {
      data = { id: flag('--message-id'), from: 'forms@site.example', subject: 'New form entry', body: BODIES[flag('--message-id')] };
    } else if (command === 'drive-download') {
      if (failDownload) code = 1;
      else {
        const target = flag('--output-path');
        assert.ok(path.isAbsolute(target), `the CLI must be handed an absolute destination, got ${target}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `PDF:${flag('--file-id')}`);
        data = { saved_path: target, name: path.basename(target), size_bytes: 10 };
      }
    } else if (command === 'gmail-draft') {
      data = { draftId: `d-${spawned.filter((s) => s.command === 'gmail-draft').length}`, messageId: 'msg-1' };
    }
    setImmediate(() => {
      if (code !== 0) { child.stderr.emit('data', 'download failed'); child.emit('close', code); return; }
      child.stdout.emit('data', JSON.stringify({ status: 'success', data }));
      child.emit('close', 0);
    });
    return child;
  };
}

/** The model reads the mail body the prompt embeds: `name|email|product` (a CSV-quoted name is honoured). */
function fakeModel(asked) {
  return {
    ask: async (prompt) => {
      asked.push(prompt);
      const body = prompt.split('BODY:\n')[1].split('\n')[0];
      const [, name, email, product] = /^("(?:[^"]|"")*"|[^|]*)\|([^|]*)\|(.*)$/.exec(body.trim());
      const clean = name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name;
      return JSON.stringify({ name: clean, email, product });
    },
    choose: async (_p, choices) => ({ choice: choices[0], why: 'first' }),
  };
}

async function load(root, spawned, sent, { asked = [], failDownload = false } = {}) {
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  const runFolder = path.join(root, 'AUTOMATIONS', TEMPLATE, 'runs', 'r1', 'work');
  const makeCaps = (definition) => ({
    ...createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: path.join(root, 'runs', 'r1'), memoryDir: path.join(root, 'MEMORY'), account: MAILBOX,
      declared: declaredActions(definition), automationId: definition.id,
      spawnFn: fakeSpawn(spawned, { failDownload }),
      sendImpl: async (_chatId, text) => { sent.push(text); },
    }),
    llm: fakeModel(asked),
  });
  const { nodeEnv, callbacks } = createNodeEnv({ runDir: dataRootRelative(root, runFolder), timeZone: 'America/New_York', now: () => new Date('2026-09-28T16:00:00.000Z') });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: TEMPLATE, makeCaps, nodeEnv });
  return { ...loaded, callbacks, runFolder };
}

const event = (id, ...ids) => ({ id, at: '2026-09-28T16:00:00.000Z', payload: { type: 'email', messages: ids.map(mail) } });
const csv = (dir, table) => fs.readFileSync(path.join(dir, 'data', `${table}.csv`), 'utf8');
const argOf = (args, flag) => args[args.indexOf(flag) + 1];
const commands = (spawned) => spawned.map((s) => s.command);

test('form-fulfilment copies WITHOUT bodies.ts, WITH rules, templates and header-only tables, and derives uses with no send', async (t) => {
  const { root, dir } = seed(t, { products: null, templates: false });
  assert.equal(fs.existsSync(path.join(dir, 'bodies.ts')), false, 'typed nodes only');
  for (const f of ['rules/README.md', 'rules/form.md', 'templates/example-product.md', 'data/clients.csv', 'data/communications.csv', 'data/products.csv']) {
    assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), fs.readFileSync(path.join(TEMPLATES_DIR, TEMPLATE, f), 'utf8'), f);
  }
  assert.equal(csv(dir, 'clients'), CLIENTS_HEADER);
  assert.equal(csv(dir, 'communications'), COMMS_HEADER);
  const shipped = csv(dir, 'products').split(CRLF).filter(Boolean);
  assert.equal(shipped.length, 2, 'header plus exactly one row');
  assert.match(shipped[1], /^example-product,EXAMPLE-/);
  assert.match(fs.readFileSync(path.join(dir, 'templates', 'example-product.md'), 'utf8'), /^EXAMPLE TEMPLATE/);
  const { definition } = await load(root, [], []);
  const uses = new Set(definition.uses);
  for (const need of ['table:clients', 'table:products', 'table:communications', 'google:gmail-read', 'google:drive-download', 'google:gmail-draft', 'llm:pi', 'notify', 'state', 'file:read']) {
    assert.ok(uses.has(need), `effective uses must include ${need}, got ${[...uses].join(', ')}`);
  }
  assert.equal(uses.has('google:gmail-send'), false);
  assert.equal(uses.has('file:write'), false);
});

test('a NEW client: mail read, product found, file downloaded into the run folder, draft WITH the attachment, client upserted, communication logged; CSV bytes exact', async (t) => {
  const { root, dir } = seed(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies, callbacks, runFolder } = await load(root, spawned, sent);
  const result = await execute(workflow, bodies, event('e-1', 'm1'), 'r-1');
  await runSuccessCallbacks(callbacks);

  assert.deepEqual(commands(spawned), ['gmail-read', 'drive-download', 'gmail-draft']);
  assert.equal(argOf(spawned[0].args, '--message-id'), 'm1');
  assert.equal(argOf(spawned[1].args, '--file-id'), 'DRIVE-ALPHA');
  assert.equal(argOf(spawned[1].args, '--output-path'), path.join(runFolder, 'Alpha-Guide.pdf'), 'downloaded INTO the run folder');
  assert.equal(fs.readFileSync(path.join(runFolder, 'Alpha-Guide.pdf'), 'utf8'), 'PDF:DRIVE-ALPHA');
  const draft = spawned[2].args;
  assert.equal(argOf(draft, '--to'), 'ann@x.org');
  assert.equal(argOf(draft, '--subject'), 'Your Alpha guide');
  assert.equal(argOf(draft, '--body'), 'Dear Ann Lee,\n\nHere is alpha for ann@x.org.\n', 'the product template, filled in');
  assert.equal(argOf(draft, '--attach'), path.join(runFolder, 'Alpha-Guide.pdf'), 'the downloaded file is attached');
  assert.equal(argOf(draft, '--account'), MAILBOX);

  assert.equal(csv(dir, 'clients'), `${CLIENTS_HEADER}ann@x.org,Ann Lee,alpha,2026-09-28${CRLF}`);
  assert.equal(csv(dir, 'communications'), `${COMMS_HEADER}2026-09-28,ann@x.org,Ann Lee,alpha,Your Alpha guide,Alpha-Guide.pdf,email-draft${CRLF}`);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /1 notification\(s\)/);
  assert.match(sent[0], /Ann Lee \(ann@x\.org\) asked for alpha: draft d-1 staged with Alpha-Guide\.pdf attached \(new client: true\)\./);
  assert.equal(result.outcomes.digest, 'ok');
  assert.equal(spawned.some((s) => s.command === 'gmail-send'), false);
});

test('a RETURNING client (a later mail, another product) gets that product and their row is UPDATED, never duplicated', async (t) => {
  const { root, dir } = seed(t);
  const spawned = [];
  const sent = [];
  const first = await load(root, spawned, sent);
  await execute(first.workflow, first.bodies, event('e-1', 'm1'), 'r-1');
  await runSuccessCallbacks(first.callbacks);
  const second = await load(root, spawned, sent);
  await execute(second.workflow, second.bodies, event('e-2', 'm2'), 'r-2');
  await runSuccessCallbacks(second.callbacks);

  assert.equal(csv(dir, 'clients'), `${CLIENTS_HEADER}ann@x.org,Ann Lee,beta,2026-09-28${CRLF}`, 'one row, the newest product');
  assert.equal(
    csv(dir, 'communications'),
    `${COMMS_HEADER}2026-09-28,ann@x.org,Ann Lee,alpha,Your Alpha guide,Alpha-Guide.pdf,email-draft${CRLF}`
    + `2026-09-28,ann@x.org,Ann Lee,beta,Your Beta guide,Beta-Guide.pdf,email-draft${CRLF}`,
  );
  assert.equal(spawned.filter((s) => s.command === 'gmail-draft').length, 2);
  assert.match(sent[1], /new client: false/);
});

test('the SAME notification twice is handled once: no second download, draft, row or message', async (t) => {
  const { root, dir } = seed(t);
  const spawned = [];
  const sent = [];
  const first = await load(root, spawned, sent);
  await execute(first.workflow, first.bodies, event('e-1', 'm1'), 'r-1');
  await runSuccessCallbacks(first.callbacks);
  const clients = csv(dir, 'clients');
  const comms = csv(dir, 'communications');
  const before = spawned.length;
  const second = await load(root, spawned, sent);
  await execute(second.workflow, second.bodies, event('e-1', 'm1'), 'r-2');
  assert.equal(spawned.length, before);
  assert.equal(csv(dir, 'clients'), clients);
  assert.equal(csv(dir, 'communications'), comms);
  assert.equal(sent.length, 1);
});

test('two notifications in one poll are both fulfilled, each with its own product file, and summarised in ONE message', async (t) => {
  const { root, dir } = seed(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies, callbacks, runFolder } = await load(root, spawned, sent);
  await execute(workflow, bodies, event('e-1', 'm1', 'm4'), 'r-1');
  await runSuccessCallbacks(callbacks);
  assert.equal(spawned.filter((s) => s.command === 'gmail-draft').length, 2);
  assert.deepEqual(spawned.filter((s) => s.command === 'gmail-draft').map((s) => argOf(s.args, '--to')).sort(), ['ann@x.org', 'bo@x.org']);
  assert.equal(csv(dir, 'clients').trim().split(CRLF).length, 3);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /2 notification\(s\)/);
  assert.ok(fs.existsSync(path.join(runFolder, 'Alpha-Guide.pdf')));
});

test('a name with a comma and a quote is written as valid CSV', async (t) => {
  const { root, dir } = seed(t);
  const { workflow, bodies } = await load(root, [], []);
  await execute(workflow, bodies, event('e-1', 'm7'), 'r-1');
  assert.equal(csv(dir, 'clients'), `${CLIENTS_HEADER}aj@x.org,"Lee, Ann ""AJ""",alpha,2026-09-28${CRLF}`);
});

test('an UNKNOWN product fails by name and drafts, downloads and records NOTHING; the mail is retried next poll', async (t) => {
  const { root, dir } = seed(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies, callbacks } = await load(root, spawned, sent);
  await assert.rejects(execute(workflow, bodies, event('e-1', 'm3'), 'r-1'), /guard "product-known" stopped the run.*gamma/s);
  await runSuccessCallbacks(callbacks).catch(() => undefined);
  assert.deepEqual(commands(spawned), ['gmail-read'], 'only the read happened');
  assert.equal(csv(dir, 'clients'), CLIENTS_HEADER);
  assert.equal(csv(dir, 'communications'), COMMS_HEADER);
  assert.equal(sent.length, 0);
});

test('PLACEHOLDER GUARD: a product still on the shipped EXAMPLE row cannot mail a client, and neither can a half-filled row', async (t) => {
  // The shipped products.csv, untouched: the one EXAMPLE row.
  const shipped = seed(t, { products: null, templates: false });
  const spawned = [];
  const sent = [];
  const first = await load(shipped.root, spawned, sent);
  await assert.rejects(execute(first.workflow, first.bodies, event('e-1', 'm5'), 'r-1'), /guard "product-ready" stopped the run.*placeholder/s);
  assert.deepEqual(commands(spawned), ['gmail-read']);
  assert.equal(csv(shipped.dir, 'clients'), CLIENTS_HEADER);
  assert.deepEqual(sent, []);

  // A row a person started and did not finish: template and attachment name empty.
  const half = seed(t, { products: ['alpha,DRIVE-ALPHA,,,Your Alpha guide'] });
  const spawned2 = [];
  const second = await load(half.root, spawned2, []);
  await assert.rejects(execute(second.workflow, second.bodies, event('e-1', 'm1'), 'r-1'), /guard "product-ready" stopped the run/);
  assert.deepEqual(commands(spawned2), ['gmail-read']);

  // The EXAMPLE file id alone, with a real template, attachment name and subject.
  const fileId = seed(t, { products: ['alpha,EXAMPLE-REPLACE-WITH-DRIVE-FILE-ID,alpha,Alpha-Guide.pdf,Your Alpha guide'] });
  const spawned4 = [];
  const fourth = await load(fileId.root, spawned4, []);
  await assert.rejects(execute(fourth.workflow, fourth.bodies, event('e-1', 'm1'), 'r-1'), /guard "product-ready" stopped the run/);
  assert.deepEqual(commands(spawned4), ['gmail-read']);

  // A real file id but the EXAMPLE attachment name still in place.
  const named = seed(t, { products: ['alpha,DRIVE-ALPHA,alpha,EXAMPLE-replace-me.pdf,Your Alpha guide'] });
  const spawned3 = [];
  const third = await load(named.root, spawned3, []);
  await assert.rejects(execute(third.workflow, third.bodies, event('e-1', 'm1'), 'r-1'), /guard "product-ready" stopped the run/);
  assert.deepEqual(commands(spawned3), ['gmail-read']);
});

test('an extracted email with no address stops the run before the product is even looked up', async (t) => {
  const { root, dir } = seed(t);
  const spawned = [];
  const { workflow, bodies } = await load(root, spawned, []);
  await assert.rejects(execute(workflow, bodies, event('e-1', 'm6'), 'r-1'), /guard "has-address" stopped the run/);
  assert.deepEqual(commands(spawned), ['gmail-read']);
  assert.equal(csv(dir, 'clients'), CLIENTS_HEADER);
});

test('a failed Drive download fails the run and drafts nothing; a missing template file fails by name', async (t) => {
  const failing = seed(t);
  const spawned = [];
  const { workflow, bodies } = await load(failing.root, spawned, [], { failDownload: true });
  await assert.rejects(execute(workflow, bodies, event('e-1', 'm1'), 'r-1'), /drive-download.*exited 1/s);
  assert.equal(spawned.some((s) => s.command === 'gmail-draft'), false);
  assert.equal(csv(failing.dir, 'clients'), CLIENTS_HEADER);

  const noTemplate = seed(t, { templates: false });
  const spawned2 = [];
  const second = await load(noTemplate.root, spawned2, []);
  await assert.rejects(execute(second.workflow, second.bodies, event('e-1', 'm1'), 'r-1'), /template file .*alpha\.md could not be read/);
  assert.equal(spawned2.some((s) => s.command === 'gmail-draft'), false);
  assert.equal(csv(noTemplate.dir, 'clients'), CLIENTS_HEADER);
});

test('plan-automation.js against a temp data root shows the draft, the download and the tables, and no send', async (t) => {
  const { root } = seed(t);
  const run = spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'plan-automation.js'), TEMPLATE], {
    cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: root },
  });
  assert.equal(run.status, 0, `plan-automation.js failed:\n${run.stderr}`);
  assert.match(run.stdout, /WRITE\s+google-all gmail-draft/);
  assert.match(run.stdout, /DOWNLOAD\s+google-all drive-download\s+-> into its own run folder/);
  assert.doesNotMatch(run.stdout, /read\s+google-all drive-download/, 'a download is not a plain read');
  assert.match(run.stdout, /except the downloads above/);
  assert.match(run.stdout, /TABLE\s+clients/);
  assert.match(run.stdout, /TABLE\s+communications/);
  assert.doesNotMatch(run.stdout, /gmail-send/);
});
