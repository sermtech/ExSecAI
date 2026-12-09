/**
 * Phase 3 A.3: an automation's authored files (`/files`, `/file`) and a run's
 * `work/` files (`/runs/:id/files`, `/runs/:id/work/*`), plus the runs list now
 * reading the folder layout with legacy runs labelled.
 *
 * WHAT IS AT STAKE: every path here is client-supplied. The tests attack the rule
 * with the shapes that actually work against Windows -- a trailing dot, an
 * alternate data stream, an 8.3 short name, a different case, a directory junction --
 * and each refusal is asserted to leave the disk unchanged.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { CODE_ROOT, NOTIFY_GRAPH, closeServers, seedSplit, seedTask, serve, tempRoot } from './helpers/automation-api.js';
import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';

after(closeServers);

function setup(t) {
  const root = tempRoot(t);
  const dir = seedSplit(root, 'demo', NOTIFY_GRAPH('demo'), 'export default () => ({});\n');
  const put = (rel, text) => {
    const file = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    return file;
  };
  return { root, dir, put, api: serve(root) };
}

/** A junction inside `dir` pointing at a folder OUTSIDE the data root. */
function outsideJunction(t, dir, linkRel) {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'secret.md'), 'TOP SECRET', 'utf8');
  const link = path.join(dir, ...linkRel.split('/'));
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(outside, link, 'junction');
  // `rmSync` of the temp root must not follow the link into `outside`.
  t.after(() => { try { fs.rmdirSync(link); } catch { /* already gone */ } });
  return outside;
}

// ---------------------------------------------------------------------------
// authored files
// ---------------------------------------------------------------------------

test('PUT file with createOnly creates, and REFUSES (409, disk unchanged) to replace an existing file', async (t) => {
  const { dir, put, api } = setup(t);
  put('rules/voice.md', 'mine');
  const clash = await api.put('/demo/file', { path: 'rules/voice.md', content: 'theirs', createOnly: true });
  assert.equal(clash.status, 409);
  assert.match((await clash.json()).error, /already exists/);
  assert.equal(fs.readFileSync(path.join(dir, 'rules', 'voice.md'), 'utf8'), 'mine');

  const fresh = await api.put('/demo/file', { path: 'rules/other.md', content: '', createOnly: true });
  assert.equal(fresh.status, 201);
  assert.equal(fs.readFileSync(path.join(dir, 'rules', 'other.md'), 'utf8'), '');
  assert.equal((await api.put('/demo/file', { path: 'rules/x.md', content: 'x', createOnly: 'yes' })).status, 400, 'createOnly must be a boolean');
});

test('GET files lists authored TEXT files recursively, and hides wiring, code, engine folders and dot-files', async (t) => {
  const { dir, put, api } = setup(t);
  put('rules/important.md', 'r');
  put('templates/deep/er/t.md', 't');
  put('data/clients.csv', 'a,b');
  put('notes.txt', 'n');
  put('runs/INDEX.md', 'engine');
  put('state/slot/automation-state.json', '{}');
  put('layout.json', '{}');
  put('rules/tool.exe', 'bin');
  put('rules/script.ts', 'code');
  put('.hidden/x.md', 'dot');
  put('node_modules/x/readme.md', 'dep');
  assert.ok(fs.existsSync(path.join(dir, 'graph.json')));

  const all = await (await api.get('/demo/files')).json();
  assert.deepEqual(all.files.map((f) => f.path), ['data/clients.csv', 'notes.txt', 'rules/important.md', 'templates/deep/er/t.md']);
  for (const f of all.files) {
    assert.equal(typeof f.size, 'number');
    assert.equal(typeof f.mtimeMs, 'number');
  }
  const rules = await (await api.get('/demo/files?dir=rules')).json();
  assert.deepEqual(rules.files.map((f) => f.path), ['rules/important.md'], 'paths stay relative to the AUTOMATION folder');
  assert.deepEqual((await (await api.get('/demo/files?dir=missing')).json()).files, []);
});

test('files refuses a dir that escapes, is absolute, or is the engine\'s', async (t) => {
  const { api } = setup(t);
  for (const dir of ['..', '../x', 'rules/../..', '/etc', 'C:\\x', 'C:x', 'runs', 'state', 'a\\b', '.hidden', 'rules/.git']) {
    assert.equal((await api.get(`/demo/files?dir=${encodeURIComponent(dir)}`)).status, 400, `dir ${dir}`);
  }
});

test('GET file reads text with its mtime; a missing file is 404; a directory, binary and oversize are refused', async (t) => {
  const { put, api } = setup(t);
  put('rules/a.md', 'héllo');
  fs.mkdirSync(path.join(path.dirname(put('rules/x.md', 'x')), 'sub.md'));
  put('data/bin.csv', 'a\u0000b');
  put('data/big.txt', 'x'.repeat(1024 * 1024 + 1));
  const ok = await (await api.get('/demo/file?path=rules/a.md')).json();
  assert.equal(ok.content, 'héllo');
  assert.equal(ok.path, 'rules/a.md');
  assert.equal(typeof ok.mtimeMs, 'number');
  assert.equal((await api.get('/demo/file?path=rules/none.md')).status, 404);
  assert.equal((await api.get('/demo/file?path=rules/sub.md')).status, 400);
  assert.equal((await api.get('/demo/file?path=data/bin.csv')).status, 415);
  assert.equal((await api.get('/demo/file?path=data/big.txt')).status, 413);
  assert.equal((await api.get('/demo/file')).status, 400);
});

test('PUT file creates (with folders), replaces, and returns the file; expectedMtimeMs guards a stale edit', async (t) => {
  const { dir, api } = setup(t);
  const made = await api.put('/demo/file', { path: 'templates/new/mail.md', content: 'v1' });
  assert.equal(made.status, 201, 'created');
  const first = await made.json();
  assert.equal(first.content, 'v1');
  assert.equal(fs.readFileSync(path.join(dir, 'templates', 'new', 'mail.md'), 'utf8'), 'v1');

  const stale = await api.put('/demo/file', { path: 'templates/new/mail.md', content: 'v2', expectedMtimeMs: first.mtimeMs - 5000 });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).current.content, 'v1', 'the 409 carries the file as it is now');
  assert.equal(fs.readFileSync(path.join(dir, 'templates', 'new', 'mail.md'), 'utf8'), 'v1');

  const good = await api.put('/demo/file', { path: 'templates/new/mail.md', content: 'v2', expectedMtimeMs: first.mtimeMs });
  assert.equal(good.status, 200, 'replaced');
  const saved = await good.json();
  assert.equal(saved.content, 'v2');
  assert.equal(saved.path, 'templates/new/mail.md');
  assert.equal(typeof saved.mtimeMs, 'number', 'the new token the next save must carry');
  assert.equal(saved.created, false);
  assert.equal((await api.put('/demo/file', { path: 'templates/none.md', content: 'x', expectedMtimeMs: 1 })).status, 409, 'a new file cannot carry a token');
});

test('PUT file NEVER writes the wiring or code, whatever spelling reaches it', async (t) => {
  const { dir, api } = setup(t);
  const graphBefore = fs.readFileSync(path.join(dir, 'graph.json'), 'utf8');
  const bodiesBefore = fs.readFileSync(path.join(dir, 'bodies.ts'), 'utf8');
  const attacks = [
    'graph.json', 'GRAPH.JSON', 'Graph.Json', 'layout.json', 'rules/../graph.json', 'a/../graph.json',
    'graph.json.', 'graph.json ', 'graph.json::$DATA', 'graph.json:stream', 'GRAPH~1.JSO', 'graph~1.json',
    'bodies.ts', 'BODIES.TS', 'rules/evil.ts', 'engine.ts', 'rules/x.mts',
    'runs/INDEX.md', 'runs/x/y.md', 'state/a.md', 'STATE/a.md', 'Runs/a.md',
    '/etc/x.md', '\\etc\\x.md', 'C:\\x.md', 'C:x.md', '../x.md', '..\\x.md', 'rules\\..\\graph.json',
    '.env', 'rules/.env', 'rules/a b.md ', 'CON.md', 'rules/nul.txt', 'rules/x.exe', 'rules/noext',
    'rules//x.md', 'rules/./x.md', '',
  ];
  for (const p of attacks) {
    const res = await api.put('/demo/file', { path: p, content: 'PWNED' });
    assert.equal(res.status, 400, `path ${JSON.stringify(p)} -> ${res.status}`);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'graph.json'), 'utf8'), graphBefore);
  assert.equal(fs.readFileSync(path.join(dir, 'bodies.ts'), 'utf8'), bodiesBefore);
  assert.equal(fs.existsSync(path.join(dir, 'layout.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'runs')), false);
  assert.equal(fs.existsSync(path.join(dir, 'state')), false);
  assert.equal(fs.existsSync(path.join(dir, '..', 'x.md')), false);
});

test('PUT file validates the body: content type, NUL, size, token type', async (t) => {
  const { api } = setup(t);
  assert.equal((await api.put('/demo/file', { path: 'a.md', content: 5 })).status, 400);
  assert.equal((await api.put('/demo/file', { path: 'a.md', content: 'a\u0000b' })).status, 400);
  assert.equal((await api.put('/demo/file', { path: 'a.md', content: 'x'.repeat(1024 * 1024 + 1) })).status, 413);
  assert.equal((await api.put('/demo/file', { path: 'a.md', content: 'x', expectedMtimeMs: 'now' })).status, 400);
  assert.equal((await api.put('/demo/file', 'null')).status, 400);
  assert.equal((await api.put('/demo/file', { content: 'x' })).status, 400, 'no path');
});

test('a JUNCTION inside the folder that points outside is neither listed, read nor written through', async (t) => {
  const { dir, api } = setup(t);
  const outside = outsideJunction(t, dir, 'rules');

  assert.equal((await api.get('/demo/file?path=rules/secret.md')).status, 400, 'read through the link');
  assert.equal((await api.put('/demo/file', { path: 'rules/planted.md', content: 'x' })).status, 400, 'write through the link');
  assert.equal((await api.put('/demo/file', { path: 'rules/secret.md', content: 'x' })).status, 400, 'overwrite through the link');
  assert.equal((await api.put('/demo/file', { path: 'rules/new/deep.md', content: 'x' })).status, 400, 'mkdir through the link');
  assert.deepEqual((await (await api.get('/demo/files')).json()).files, [], 'the listing never follows a link');
  assert.equal((await api.get('/demo/files?dir=rules')).status, 400);
  assert.deepEqual(fs.readdirSync(outside), ['secret.md'], 'nothing was created outside');
  assert.equal(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'TOP SECRET');
});

test('a NESTED junction (templates/x -> outside) is refused the same way', async (t) => {
  const { dir, put, api } = setup(t);
  put('templates/keep.md', 'k');
  const outside = outsideJunction(t, dir, 'templates/linked');
  assert.equal((await api.get('/demo/file?path=templates/linked/secret.md')).status, 400);
  assert.equal((await api.put('/demo/file', { path: 'templates/linked/x.md', content: 'x' })).status, 400);
  assert.deepEqual((await (await api.get('/demo/files')).json()).files.map((f) => f.path), ['templates/keep.md']);
  assert.deepEqual(fs.readdirSync(outside), ['secret.md']);
});

test('files routes are 409 for a module automation and 404 for none; a bad name is 400', async (t) => {
  const root = tempRoot(t);
  fs.writeFileSync(path.join(root, 'AUTOMATIONS', 'modone.ts'), '// module\n', 'utf8');
  const api = serve(root);
  assert.equal((await api.get('/modone/files')).status, 409);
  assert.equal((await api.put('/modone/file', { path: 'a.md', content: 'x' })).status, 409);
  assert.equal((await api.get('/nope/files')).status, 404);
  assert.equal((await api.get('/..x/files')).status, 400);
});

// ---------------------------------------------------------------------------
// runs: folder layout, legacy label, INDEX.md, work files
// ---------------------------------------------------------------------------

/** A run folder in the Phase 2 layout, with an INDEX line. Returns its folder name. */
function seedFolderRun(root, name, { runId, stamp = '2026-10-02_0700', status = 'ok', startedAt = '2026-10-02T07:00:00.000Z', work = {}, indexLine } = {}) {
  const folder = `${stamp}_${runId}`;
  const dir = path.join(resolveAutomationSplitDir(root, name), 'runs', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify({
    runId, automationId: name, status: 'complete', startedAt, updatedAt: startedAt, nodes: {}, events: [],
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({
    runId, task: 'Automations/demo__a.md', slot: 'Automations--demo__a', event: { id: 'e1', at: startedAt },
    status, startedAt, endedAt: startedAt, routedFailures: {},
  }), 'utf8');
  for (const [rel, text] of Object.entries(work)) {
    const file = path.join(dir, 'work', ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const index = path.join(resolveAutomationSplitDir(root, name), 'runs', 'INDEX.md');
  fs.appendFileSync(index, `${indexLine ?? `- 2026-10-02 07:00 | Automations/demo__a.md | ${status} | 3 nodes | runs/${folder}/`}\n`, 'utf8');
  return { folder, dir };
}

test('runs() reads the folder layout (run.json, INDEX.md) and labels the older task-output runs legacy', async (t) => {
  const { root } = setup(t);
  const fresh = seedFolderRun(root, 'demo', { runId: 'demo-2000' });
  seedFolderRun(root, 'demo', { runId: 'demo-1000', stamp: '2026-10-01_0700', status: 'failed', startedAt: '2026-10-01T07:00:00.000Z' });
  // A LEGACY run: under the task's own _output.
  seedTask(root, 'Personal/old.md', { Status: 'Paused', Type: 'automation', Automation: 'demo' });
  const legacyDir = path.join(root, 'TASKS', 'Personal', 'old_output', 'runs', 'demo-500');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'run-record.json'), JSON.stringify({
    runId: 'demo-500', status: 'complete', startedAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', nodes: {}, events: [],
  }), 'utf8');

  const runs = await new AutomationService(root, CODE_ROOT).runs('demo');
  assert.deepEqual(runs.map((r) => [r.runId, r.legacy]), [['demo-2000', false], ['demo-1000', false], ['demo-500', true]]);
  const top = runs[0];
  assert.equal(top.source, 'live');
  assert.equal(top.folder, fresh.folder);
  assert.equal(top.outcome, 'ok');
  assert.equal(top.slot, 'Automations--demo__a');
  assert.deepEqual(top.index, { at: '2026-10-02 07:00', task: 'Automations/demo__a.md', outcome: 'ok', summary: '3 nodes', nodes: 3 });
  assert.equal(top.summary, '3 nodes');
  assert.equal(runs[2].summary, null, 'a legacy run has no index row');
  assert.equal(runs[1].outcome, 'failed');
  assert.equal(runs[2].folder, null);
  assert.equal(runs[2].index, null);
  assert.equal(runs[2].outcome, null);
  const detail = await new AutomationService(root, CODE_ROOT).run('demo', 'demo-2000');
  assert.equal(detail.legacy, false);
  assert.equal(detail.folder, fresh.folder);
  assert.equal(detail.runJson.slot, 'Automations--demo__a');
  assert.equal(detail.hasWork, false);
});

test('a malformed INDEX.md line is a 422 naming the line, not a run that quietly vanishes', async (t) => {
  const { root } = setup(t);
  seedFolderRun(root, 'demo', { runId: 'demo-1', indexLine: '- this is not an index line' });
  await assert.rejects(new AutomationService(root, CODE_ROOT).runs('demo'), (e) => e.status === 422 && /line 1/.test(e.message));
});

test('GET runs/:id/files lists work/, and work/* serves each file sandboxed with a safe content type', async (t) => {
  const { root, api } = setup(t);
  seedFolderRun(root, 'demo', {
    runId: 'demo-7',
    work: { 'index.html': '<h1>hi</h1>', 'games/a/game.js': 'x=1', 'games/a/level.json': '{}', 'note.md': '# n', 'blob.bin': 'zz', 'pic.png': 'png' },
  });
  const list = await (await api.get('/demo/runs/demo-7/files')).json();
  assert.deepEqual(list.files.map((f) => f.path), [
    'run-record.json', 'run.json',
    'work/blob.bin', 'work/games/a/game.js', 'work/games/a/level.json', 'work/index.html', 'work/note.md', 'work/pic.png',
  ], 'paths are relative to the RUN folder');
  for (const f of list.files) {
    assert.equal(typeof f.size, 'number');
    assert.equal(typeof f.mtimeMs, 'number');
  }

  // `?path=` (relative to the run folder) and `work/*` (by URL, for relative links) are one resolver.
  const viaQuery = await api.get('/demo/runs/demo-7/file?path=work/index.html');
  assert.equal(viaQuery.status, 200);
  assert.match(viaQuery.headers.get('content-type'), /^text\/html/);
  assert.equal(await viaQuery.text(), '<h1>hi</h1>');
  assert.equal((await api.get('/demo/runs/demo-7/file?path=run.json')).status, 200);
  assert.equal((await api.get('/demo/runs/demo-7/file')).status, 400, 'no path');

  const html = await api.get('/demo/runs/demo-7/work/index.html');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type'), /^text\/html/);
  assert.equal(html.headers.get('content-security-policy'), 'sandbox allow-scripts', 'an opaque origin: agent HTML may not read the dashboard');
  assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await html.text(), '<h1>hi</h1>');

  const js = await api.get('/demo/runs/demo-7/work/games/a/game.js');
  assert.match(js.headers.get('content-type'), /^text\/javascript/, 'a sibling script a page loads by relative URL');
  assert.match((await api.get('/demo/runs/demo-7/work/note.md')).headers.get('content-type'), /^text\/plain/, 'markdown is never sent as html');
  const bin = await api.get('/demo/runs/demo-7/file?path=work/blob.bin');
  assert.match(bin.headers.get('content-type'), /^text\/plain/, 'anything unlisted is TEXT, never a page');
  assert.equal(bin.headers.get('content-security-policy'), 'sandbox allow-scripts');
  assert.equal(bin.headers.get('x-content-type-options'), 'nosniff');
});

test('run files refuse traversal, absolute paths, dot-files, other runs and links; a preview run has no work/', async (t) => {
  const { root, api } = setup(t);
  const run = seedFolderRun(root, 'demo', { runId: 'demo-8', work: { 'ok.txt': 'fine', '.secret': 's' } });
  fs.writeFileSync(path.join(run.dir, 'run-record.json.bak'), 'sibling of work', 'utf8');
  const before = fs.readdirSync(run.dir).sort();

  for (const p of ['..%2Frun-record.json', '..%2F..%2Fgraph.json', '%2E%2E/run-record.json', 'a/..%2F..%2Frun.json', '%2Fetc%2Fpasswd', 'C%3A%5Cx', '.secret', '', 'ok.txt%20', 'ok.txt.']) {
    const res = await api.get(`/demo/runs/demo-8/work/${p}`);
    assert.ok([400, 404].includes(res.status), `work/${p} -> ${res.status}`);
    assert.doesNotMatch(await res.text(), /fine|sibling of work|"runId"/);
  }
  assert.equal((await api.get('/demo/runs/demo-8/work/nope.txt')).status, 404);
  for (const p of ['../run-record.json', '../../graph.json', 'work/../../run.json', '/etc/passwd', 'C:\\x', 'work\\..\\..\\run.json', 'work/.secret', 'run.json.', 'work/ok.txt ', 'work//ok.txt']) {
    const res = await api.get(`/demo/runs/demo-8/file?path=${encodeURIComponent(p)}`);
    assert.ok([400, 404].includes(res.status), `?path=${p} -> ${res.status}`);
    assert.notEqual(res.status, 200);
  }
  assert.equal((await api.get('/demo/runs/demo-8/file?path=work/ok.txt')).status, 200);
  assert.equal((await api.get('/demo/runs/demo-8/work/ok.txt')).status, 200);
  assert.equal((await api.get('/demo/runs/../work/ok.txt')).status, 404);
  assert.equal((await api.get('/demo/runs/bad%2Fid/files')).status, 400, 'a malformed run id');
  assert.equal((await api.get('/demo/runs/.x/files')).status, 400);
  assert.equal((await api.get('/other/runs/demo-8/files')).status, 404, 'another automation\'s run is not reachable through this name');
  assert.deepEqual(fs.readdirSync(run.dir).sort(), before);

  // a preview run (in .previews, no work/) lists nothing rather than failing
  const prev = path.join(root, 'AUTOMATIONS', '.previews', 'demo', 'preview-9');
  fs.mkdirSync(prev, { recursive: true });
  fs.writeFileSync(path.join(prev, 'run-record.json'), JSON.stringify({ runId: 'preview-9', status: 'complete', startedAt: '2026-10-03T00:00:00.000Z', updatedAt: '2026-10-03T00:00:00.000Z', nodes: {}, events: [] }), 'utf8');
  assert.deepEqual((await (await api.get('/demo/runs/preview-9/files')).json()).files.map((f) => f.path), ['run-record.json']);
  assert.equal((await api.get('/demo/runs/preview-9/work/x.txt')).status, 404);
});

test('a junction inside work/ that points outside is neither listed nor served', async (t) => {
  const { root, api } = setup(t);
  const run = seedFolderRun(root, 'demo', { runId: 'demo-10', work: { 'ok.txt': 'fine' } });
  const outside = outsideJunction(t, path.join(run.dir, 'work'), 'linked');

  assert.deepEqual((await (await api.get('/demo/runs/demo-10/files')).json()).files.map((f) => f.path), ['run-record.json', 'run.json', 'work/ok.txt']);
  const res = await api.get('/demo/runs/demo-10/work/linked/secret.md');
  assert.equal(res.status, 400);
  assert.doesNotMatch(await res.text(), /TOP SECRET/);
  const viaQuery = await api.get('/demo/runs/demo-10/file?path=work/linked/secret.md');
  assert.equal(viaQuery.status, 400);
  assert.doesNotMatch(await viaQuery.text(), /TOP SECRET/);
  assert.deepEqual(fs.readdirSync(outside), ['secret.md']);
});
