/**
 * The `publish` capability: host a page an automation made on the local-sites hub.
 *
 * THE REAL local-sites CLI IS NEVER RUN HERE. It would register a site on the
 * owner's hub. Every test injects a fake spawn and a fake `cli.mjs` path; the one
 * test that touches the default location does so under a temp "home".
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { createPreviewCapabilities } from '../scripts/supervisor/automation-preview.js';
import {
  checkPublishRequest, createPublisher, parseHubUrls, resolveLocalSitesCli,
} from '../scripts/supervisor/automation-publish.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUTOMATION = 'demo';
const RUN = `AUTOMATIONS/${AUTOMATION}/runs/r1/work`;

const HUB_UP = [
  'Hub up (pid 4242) on 0.0.0.0:8008',
  '  Portal:    http://localhost:8008/',
  '  LAN:       http://10.0.0.99:8008/',
  '  Tailscale: http://100.64.0.1:8008/',
  '',
].join('\n');

function seed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, 'AUTOMATIONS', AUTOMATION, 'runs', 'r1', 'work');
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, 'index.html'), '<h1>hi</h1>');
  const cli = path.join(root, 'fake-cli.mjs');
  fs.writeFileSync(cli, '// never run: a fake spawn stands in for it');
  return { root, work, cli };
}

/** A fake spawn that records every call and answers per CLI command. */
function fakeSpawn(calls, answers = {}) {
  return (cmd, argv) => {
    const command = argv[1];
    calls.push({ cmd, argv });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const answer = answers[command] ?? {};
    const name = argv.includes('--name') ? argv[argv.indexOf('--name') + 1] : '';
    const stdout = answer.stdout ?? (command === 'add' ? `Added '${name}' -> ${argv[2]}\nWill appear at http://localhost:8008/${name}/ within ~5s.\n` : HUB_UP);
    setImmediate(() => {
      if (answer.stderr) child.stderr.emit('data', answer.stderr);
      child.stdout.emit('data', stdout);
      child.emit('close', answer.code ?? 0);
    });
    return child;
  };
}

const publisher = (root, cli, calls, answers) => createPublisher({
  dataRoot: root, automation: AUTOMATION, localSitesCli: cli, spawnFn: fakeSpawn(calls, answers),
});

test('publishes an .html file: add then start, and returns localhost, LAN and Tailscale URLs in that order', async (t) => {
  const { root, work, cli } = seed(t);
  fs.writeFileSync(path.join(work, 'report.html'), '<p>x</p>');
  const calls = [];
  const result = await publisher(root, cli, calls)({ path: `${RUN}/report.html`, name: 'my-report' });
  assert.deepEqual(result, {
    name: 'my-report',
    urls: ['http://localhost:8008/my-report/', 'http://10.0.0.99:8008/my-report/', 'http://100.64.0.1:8008/my-report/'],
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].argv, [cli, 'add', path.join(work, 'report.html'), '--name', 'my-report']);
  assert.deepEqual(calls[1].argv, [cli, 'start']);
  assert.equal(calls[0].cmd, process.execPath, 'runs the CLI with node, not through a shell');
});

test('publishes a folder that has an index.html', async (t) => {
  const { root, work, cli } = seed(t);
  const calls = [];
  const result = await publisher(root, cli, calls)({ path: RUN, name: 'site' });
  assert.equal(result.urls[0], 'http://localhost:8008/site/');
  assert.equal(calls[0].argv[2], work);
});

test('an already-running hub ("Hub already running") is accepted; a hub with no Tailscale gives two URLs', async (t) => {
  const { root, cli } = seed(t);
  const start = 'Hub already running (pid 7) on port 8008.\n  Portal:    http://localhost:8008/\n  LAN:       http://10.0.0.99:8008/\n';
  const result = await publisher(root, cli, [], { start: { stdout: start } })({ path: RUN, name: 'site' });
  assert.deepEqual(result.urls, ['http://localhost:8008/site/', 'http://10.0.0.99:8008/site/']);
});

test('parseHubUrls reads the three labels and refuses an output with no Portal line', () => {
  assert.deepEqual(parseHubUrls(HUB_UP), ['http://localhost:8008/', 'http://10.0.0.99:8008/', 'http://100.64.0.1:8008/']);
  assert.throws(() => parseHubUrls('Hub up\nsomething else\n'), /no "Portal:" URL/);
  assert.throws(() => parseHubUrls('  LAN:       http://10.0.0.99:8008/\n'), /no "Portal:" URL/);
});

test('REFUSES a site name that is not a slug, and never calls the CLI', async (t) => {
  const { root, cli } = seed(t);
  const calls = [];
  const publish = publisher(root, cli, calls);
  for (const name of ['My Site', 'UPPER', '-x', '', 'a/b', '../x', 'a_b', undefined, 7]) {
    await assert.rejects(publish({ path: RUN, name }), /not a usable site name/, JSON.stringify(name));
  }
  assert.equal(calls.length, 0);
});

test('REFUSES a path outside the automation folder, or the folder itself, and never calls the CLI', async (t) => {
  const { root, cli } = seed(t);
  fs.mkdirSync(path.join(root, 'AUTOMATIONS', 'other'), { recursive: true });
  fs.writeFileSync(path.join(root, 'AUTOMATIONS', 'other', 'index.html'), 'x');
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(root, 'MEMORY', 'index.html'), 'x');
  const calls = [];
  const publish = publisher(root, cli, calls);
  for (const bad of [
    'AUTOMATIONS/other/index.html', 'AUTOMATIONS/other', 'MEMORY', 'MEMORY/index.html', 'AUTOMATIONS', '.',
    `AUTOMATIONS/${AUTOMATION}`, `AUTOMATIONS/${AUTOMATION}/`, `AUTOMATIONS/${AUTOMATION}/../other/index.html`,
    `AUTOMATIONS/${AUTOMATION}x/index.html`, 'C:/Windows', '/etc', root, path.join(root, 'MEMORY'), '',
  ]) {
    await assert.rejects(publish({ path: bad, name: 'site' }), /not inside this automation's folder|a path is required/, JSON.stringify(bad));
  }
  assert.equal(calls.length, 0);
});

test('REFUSES an automation-folder junction that leaves it', async (t) => {
  const { root, cli } = seed(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'index.html'), 'x');
  fs.symlinkSync(outside, path.join(root, 'AUTOMATIONS', AUTOMATION, 'escape'), 'junction');
  const calls = [];
  await assert.rejects(publisher(root, cli, calls)({ path: `AUTOMATIONS/${AUTOMATION}/escape`, name: 'site' }), /resolves outside its root/);
  assert.equal(calls.length, 0);
});

test('REFUSES a page that does not exist, a non-html file, an index-less folder and a folder the hub would run', async (t) => {
  const { root, work, cli } = seed(t);
  const calls = [];
  const publish = publisher(root, cli, calls);
  fs.writeFileSync(path.join(work, 'data.csv'), 'a');
  fs.mkdirSync(path.join(work, 'empty'));
  fs.mkdirSync(path.join(work, 'app'));
  fs.writeFileSync(path.join(work, 'app', 'index.html'), 'x');
  await assert.rejects(publish({ path: `${RUN}/missing.html`, name: 's' }), /does not exist/);
  await assert.rejects(publish({ path: `${RUN}/data.csv`, name: 's' }), /not an \.html page/);
  await assert.rejects(publish({ path: `${RUN}/empty`, name: 's' }), /no index\.html/);
  for (const marker of ['package.json', 'local-site.json', 'requirements.txt', 'app.py', 'main.py', 'server.py']) {
    fs.writeFileSync(path.join(work, 'app', marker), '{}');
    await assert.rejects(publish({ path: `${RUN}/app`, name: 's' }), new RegExp(`holds ${marker.replace('.', '\\.')}`), marker);
    fs.rmSync(path.join(work, 'app', marker));
  }
  assert.equal(calls.length, 0, 'nothing was registered for any refused request');
});

test('FAILS FAST when the local-sites CLI is missing, naming where it looked, without spawning', async (t) => {
  const { root } = seed(t);
  const calls = [];
  const missing = path.join(root, 'nowhere', 'cli.mjs');
  await assert.rejects(
    publisher(root, missing, calls)({ path: RUN, name: 'site' }),
    (e) => e.message.includes('local-sites skill') && e.message.includes(missing),
  );
  assert.equal(calls.length, 0);
});

test('the default CLI location is the canonical skills folder under the home directory, decided in one place', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.throws(() => resolveLocalSitesCli({ homedir: home }), (e) => e.message.includes(path.join(home, '.pi', 'agent', 'skills', 'local-sites', 'cli.mjs')));
  const dir = path.join(home, '.pi', 'agent', 'skills', 'local-sites');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cli.mjs'), '//');
  assert.equal(resolveLocalSitesCli({ homedir: home }), path.join(dir, 'cli.mjs'));
});

test('a non-zero exit from the CLI is an error carrying its message; the hub start failure surfaces too', async (t) => {
  const { root, cli } = seed(t);
  await assert.rejects(
    publisher(root, cli, [], { add: { code: 1, stderr: '[fatal] could not derive a name' } })({ path: RUN, name: 'site' }),
    /local-sites add exited 1: \[fatal\] could not derive a name/,
  );
  await assert.rejects(
    publisher(root, cli, [], { start: { code: 1, stderr: '[fatal] port 8008 is in use.' } })({ path: RUN, name: 'site' }),
    /local-sites start exited 1: \[fatal\] port 8008 is in use/,
  );
});

test('REFUSES when the CLI registers a different name than asked (its address would not be the one returned)', async (t) => {
  const { root, cli } = seed(t);
  await assert.rejects(
    publisher(root, cli, [], { add: { stdout: "Added 'a-b' -> x\n" } })({ path: RUN, name: 'a--b' }),
    /registered the site as "a-b", not "a--b"/,
  );
  await assert.rejects(
    publisher(root, cli, [], { add: { stdout: 'nothing useful\n' } })({ path: RUN, name: 'site' }),
    /registered the site as undefined/,
  );
});

test('the declared capability: `publish` must be in uses, and then it runs through the injected spawn only', async (t) => {
  const { root, cli } = seed(t);
  const calls = [];
  const build = (declared) => createAutomationCapabilities({
    codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir: path.join(root, 'stable'),
    account: null, declared: new Set(declared), automationId: AUTOMATION, localSitesCli: cli, publishSpawnFn: fakeSpawn(calls),
  });
  await assert.rejects(build([]).publish({ path: RUN, name: 'site' }), /performed "publish", which it does not declare/);
  assert.equal(calls.length, 0);
  const result = await build(['publish']).publish({ path: RUN, name: 'site' });
  assert.equal(result.name, 'site');
  assert.equal(calls.length, 2);
});

test('PREVIEW: publish is captured, returns one .invalid placeholder URL, spawns nothing, still checks the request, and needs no page to exist yet', async (t) => {
  const { root } = seed(t);
  const { caps, journal } = createPreviewCapabilities({
    codeRoot: CODE_ROOT, account: null, declared: new Set(['publish']), automationId: AUTOMATION, dataRoot: root,
  });
  const result = await caps.publish({ path: `${RUN}/not-written-yet.html`, name: 'later' });
  assert.deepEqual(result, { name: 'later', urls: ['http://preview.invalid/later/'], preview: true });
  assert.deepEqual(journal.publishes, [{ path: `${RUN}/not-written-yet.html`, name: 'later' }]);
  await assert.rejects(caps.publish({ path: RUN, name: 'Bad Name' }), /not a usable site name/);
  await assert.rejects(caps.publish({ path: 'MEMORY/x.html', name: 'ok' }), /not inside this automation's folder/);
  assert.equal(journal.publishes.length, 1, 'a refused request is not journaled as a capture');
  const undeclared = createPreviewCapabilities({ codeRoot: CODE_ROOT, account: null, declared: new Set(), automationId: AUTOMATION, dataRoot: root });
  await assert.rejects(undeclared.caps.publish({ path: RUN, name: 'ok' }), /does not declare/);
});

test('checkPublishRequest is what both paths share: same refusals, existence only when asked', (t) => {
  const { root } = seed(t);
  assert.doesNotThrow(() => checkPublishRequest({ dataRoot: root, automation: AUTOMATION, request: { path: `${RUN}/nope.html`, name: 'x' }, mustExist: false }));
  assert.throws(() => checkPublishRequest({ dataRoot: root, automation: AUTOMATION, request: { path: `${RUN}/nope.html`, name: 'x' }, mustExist: true }), /does not exist/);
});
