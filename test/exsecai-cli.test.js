/**
 * scripts/exsecai.js -- the command-line face of the capability registry, driven against
 * the REAL /api/capabilities router and the REAL registry with a fake module, so a
 * contract change on the server side fails here instead of drifting silently.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import express from 'express';
import capabilitiesRouter from '../scripts/dashboard/server/routes/system/capabilities.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { createLoopbackApi } from '../scripts/dashboard/server/lib/capabilities/api.js';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { main, EXIT } from '../scripts/exsecai.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'exsecai.js');

let server;
let base;
const ran = [];

const NONE = { type: 'object', properties: {}, additionalProperties: false };

function thingModule() {
  return {
    id: 'thing',
    title: 'Thing',
    description: 'Fake capability',
    actions: {
      list: { risk: 'read', summary: 'List things', params: NONE, run: async () => ({ text: 'a,b' }) },
      echo: {
        risk: 'write',
        summary: 'Echo typed params',
        params: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1 },
            count: { type: 'integer', minimum: 0 },
            loud: { type: 'boolean' },
            tags: { type: 'array', items: { type: 'string' } },
          },
          required: ['name'],
          additionalProperties: false,
        },
        run: async (p) => { ran.push({ action: 'echo', p }); return { text: `echo ${JSON.stringify(p)}` }; },
      },
      start: {
        risk: 'spend',
        summary: 'Start a thing',
        describe: (p) => `start ${p.id}`,
        params: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false },
        run: async (p) => { ran.push({ action: 'start', p }); return { text: 'started', job: { id: `run-${p.id}` } }; },
      },
      boom: {
        risk: 'spend',
        summary: 'Fails when confirmed',
        describe: () => 'boom',
        params: NONE,
        run: async () => { throw new Error('upstream exploded'); },
      },
    },
    job: { snapshot: async (id) => ({ capability: 'thing', id }), watch: () => [] },
  };
}

before(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-cli-'));
  ensureWorkspace(root);
  const app = express();
  app.use(express.json());
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const registry = createCapabilityRegistry({
    modules: [thingModule()],
    api: createLoopbackApi({ baseUrl: base }),
    cardStore: createCardStore({ dir: createWorkspaceContext(root).capabilitiesDir }),
    projectRoot: root,
    dataRoot: root,
  });
  app.use('/api/capabilities', capabilitiesRouter({ registry }));
});

after(() => server && server.close());

/** Run the CLI in-process against the test server; capture both streams. */
async function run(...args) {
  let out = '';
  let err = '';
  const code = await main(args, {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    env: { EXSECAI_URL: base },
  });
  return { code, out, err };
}

test('list prints every capability action with its risk', async () => {
  const r = await run('list');
  assert.equal(r.code, EXIT.OK, r.err);
  assert.match(r.out, /thing list \(read\)/);
  assert.match(r.out, /thing start \(spend\)/);
});

test('list --json prints the server body unchanged', async () => {
  const r = await run('list', '--json');
  assert.equal(r.code, EXIT.OK, r.err);
  assert.deepEqual(JSON.parse(r.out).capabilities.map((c) => c.id), ['thing']);
});

test('a read action runs and prints its text', async () => {
  const r = await run('thing', 'list');
  assert.equal(r.code, EXIT.OK, r.err);
  assert.equal(r.out.trim(), 'a,b');
});

test('key=value params are coerced from the schema list returns', async () => {
  ran.length = 0;
  const r = await run('thing', 'echo', 'name=bob', 'count=3', 'loud=true', 'tags=x,y');
  assert.equal(r.code, EXIT.OK, r.err);
  assert.deepEqual(ran[0].p, { name: 'bob', count: 3, loud: true, tags: ['x', 'y'] });
});

test('--params takes a JSON object', async () => {
  ran.length = 0;
  const r = await run('thing', 'echo', '--params', '{"name":"amy","count":0}');
  assert.equal(r.code, EXIT.OK, r.err);
  assert.deepEqual(ran[0].p, { name: 'amy', count: 0 });
});

test('a non-numeric value for a number param is a usage error, nothing is sent', async () => {
  ran.length = 0;
  const r = await run('thing', 'echo', 'name=bob', 'count=lots');
  assert.equal(r.code, EXIT.USAGE);
  assert.match(r.err, /count/);
  assert.equal(ran.length, 0);
});

test('a spend action returns a pending card, runs nothing, exits PENDING', async () => {
  ran.length = 0;
  const r = await run('thing', 'start', 'id=7', '--json');
  assert.equal(r.code, EXIT.PENDING, r.err);
  const body = JSON.parse(r.out);
  assert.equal(body.card.kind, 'confirm');
  assert.equal(body.card.state, 'pending');
  assert.equal(ran.length, 0);
});

test('confirm runs the pending spend once; a second confirm is rejected', async () => {
  ran.length = 0;
  const pending = JSON.parse((await run('thing', 'start', 'id=9', '--json')).out);
  const first = await run('confirm', pending.card.id);
  assert.equal(first.code, EXIT.OK, first.err);
  assert.deepEqual(ran, [{ action: 'start', p: { id: '9' } }]);
  const second = await run('confirm', pending.card.id);
  assert.equal(second.code, EXIT.REJECTED);
  assert.match(second.err, /409/);
  assert.equal(ran.length, 1);
});

test('a confirmed action that fails exits REJECTED even though the server answers 200', async () => {
  const pending = JSON.parse((await run('thing', 'boom', '--json')).out);
  const r = await run('confirm', pending.card.id);
  assert.equal(r.code, EXIT.REJECTED);
  assert.match(r.err, /upstream exploded/);
});

test('card reads and cancel cancels a pending card', async () => {
  const pending = JSON.parse((await run('thing', 'start', 'id=11', '--json')).out);
  const read = await run('card', pending.card.id, '--json');
  // The exit code describes the card: still pending reads as PENDING, so a script can poll it.
  assert.equal(read.code, EXIT.PENDING, read.err);
  assert.equal(JSON.parse(read.out).state, 'pending');
  const cancel = await run('cancel', pending.card.id);
  assert.equal(cancel.code, EXIT.OK, cancel.err);
  assert.equal(JSON.parse((await run('card', pending.card.id, '--json')).out).state, 'canceled');
});

test('the server rejecting params exits REJECTED with its error on stderr', async () => {
  const r = await run('thing', 'echo', '--params', '{"name":""}');
  assert.equal(r.code, EXIT.REJECTED);
  assert.match(r.err, /400/);
  assert.equal(r.out, '');
});

test('an unknown capability is rejected by the server', async () => {
  const r = await run('nope', 'list');
  assert.equal(r.code, EXIT.REJECTED);
  assert.match(r.err, /nope/);
});

test('an unknown flag and a missing action are usage errors', async () => {
  assert.equal((await run('thing', 'list', '--bogus')).code, EXIT.USAGE);
  assert.equal((await run('thing')).code, EXIT.USAGE);
  assert.equal((await run()).code, EXIT.USAGE);
});

test('an unreachable server exits UNREACHABLE naming the url', async () => {
  let err = '';
  const code = await main(['list'], {
    stdout: { write: () => {} },
    stderr: { write: (s) => { err += s; } },
    env: { EXSECAI_URL: 'http://127.0.0.1:1' },
  });
  assert.equal(code, EXIT.UNREACHABLE);
  assert.match(err, /127\.0\.0\.1:1/);
});

test('--url beats EXSECAI_URL', async () => {
  let out = '';
  const code = await main(['list', '--url', base], {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: () => {} },
    env: { EXSECAI_URL: 'http://127.0.0.1:1' },
  });
  assert.equal(code, EXIT.OK);
  assert.match(out, /thing list/);
});

test('the real command file runs: --help prints usage and exits 0, data on stdout only', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^usage: exsecai/m);
});

test('the real command file exits with the verdict code', async () => {
  // Async spawn: spawnSync would block this process, and with it the server under test.
  const child = spawn(process.execPath, [CLI, 'thing', 'start', 'id=1'], {
    env: { ...process.env, EXSECAI_URL: base },
  });
  let stdout = '';
  child.stdout.on('data', (d) => { stdout += d; });
  const status = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(status, EXIT.PENDING);
  assert.match(stdout, /exsecai confirm /);
});
