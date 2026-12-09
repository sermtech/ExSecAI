/**
 * Phase 3 A.3: `GET /node-catalog` and `POST /` (create). What is at stake: the
 * catalog the canvas draws its palette from is the committed file, never a guess;
 * and creating is refused -- with nothing written -- for a name that is taken in
 * EITHER form, a name that could escape AUTOMATIONS/, or a `from` that is not a
 * shipped template (a path-shaped one must not reach the copier).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { CODE_ROOT, closeServers, seedSplit, serve, tempRoot } from './helpers/automation-api.js';

after(closeServers);

const CATALOG_FILE = path.join(CODE_ROOT, 'scripts', 'automation', 'schema', 'node-catalog.json');

test('GET /node-catalog serves the committed catalog file, byte for byte in content', async (t) => {
  const api = serve(tempRoot(t));
  const res = await api.get('/node-catalog');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8')));
  assert.ok(body.types.some((x) => x.type === 'agent' && x.group === 'think'));
  assert.deepEqual(Object.keys(body).sort(), ['conditionOps', 'filters', 'library', 'referenceRoots', 'types']);
});

test('a code root with no catalog file is a 500 naming the generator, not an empty palette', (t) => {
  const fakeCode = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-nocatalog-'));
  t.after(() => fs.rmSync(fakeCode, { recursive: true, force: true }));
  const svc = new AutomationService(tempRoot(t), fakeCode);
  assert.throws(() => svc.nodeCatalog(), (e) => e.status === 500 && /gen-node-catalog\.js/.test(e.message));
});

test('GET /templates lists every shipped template with a label and its form, from the CLI\'s own list', async (t) => {
  const api = serve(tempRoot(t));
  const res = await api.get('/templates');
  assert.equal(res.status, 200);
  const { templates } = await res.json();
  const { listTemplates } = await import('../scripts/new-automation.js');
  assert.deepEqual(templates.map((x) => x.name), listTemplates(), 'one list, not a copy');
  for (const x of templates) {
    assert.ok(typeof x.label === 'string' && x.label.trim() !== '', `${x.name} has a label`);
    assert.ok(['split', 'module'].includes(x.form), `${x.name}: ${x.form}`);
  }
  const byName = Object.fromEntries(templates.map((x) => [x.name, x]));
  assert.equal(byName['inbox-triage'].form, 'split');
  assert.equal(byName['daily-brief'].form, 'module');
  assert.equal(byName['daily-brief'].label, 'Daily brief');
  // ...and `from` accepts exactly these names.
  const create = await api.post('/', { name: 'from-list', label: 'x', from: templates[0].name });
  assert.equal(create.status, 201);
});

test('POST / creates a BLANK automation: one trigger node, uses [], loadable, listed', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  const res = await api.post('/', { name: 'fresh', label: 'Fresh one' });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { name: 'fresh' });

  const graph = await (await api.get('/fresh/graph')).json();
  assert.equal(graph.label, 'Fresh one');
  assert.deepEqual(graph.uses, []);
  assert.equal(graph.graph.nodes.length, 1);
  assert.equal(graph.graph.nodes[0].kind, 'trigger');
  assert.notEqual(graph.graph.nodes[0].id, 'trigger', 'a node id equal to the reserved root "trigger" would make {{ trigger }} ambiguous');
  assert.equal(graph.editable, true);

  const onDisk = fs.readFileSync(path.join(resolveAutomationSplitDir(root, 'fresh'), 'graph.json'), 'utf8');
  assert.match(onDisk, /"\$schema": "\.\.\/automation-graph\.schema\.json"/);
  assert.ok(fs.existsSync(path.join(root, 'AUTOMATIONS', 'automation-graph.schema.json')), 'the scaffold the $schema points at exists');
  assert.deepEqual((await (await api.get('/')).json()).map((a) => a.name), ['fresh']);
});

test('POST / with `from` copies a split template through the shared copier and applies the label', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  const res = await api.post('/', { name: 'my-triage', label: 'My triage', from: 'inbox-triage' });
  assert.equal(res.status, 201);
  const graph = await (await api.get('/my-triage/graph')).json();
  assert.equal(graph.name, 'my-triage');
  assert.equal(graph.label, 'My triage');
  assert.ok(graph.graph.nodes.length > 3, 'the template graph, not a blank one');
  assert.ok(fs.existsSync(path.join(resolveAutomationSplitDir(root, 'my-triage'), 'rules')), 'support files were copied by createAutomation');
});

test('POST / with a MODULE template copies it (its label is source text and stays)', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  const res = await api.post('/', { name: 'my-brief', label: 'Ignored for a module', from: 'daily-brief' });
  assert.equal(res.status, 201);
  assert.ok(fs.existsSync(path.join(root, 'AUTOMATIONS', 'my-brief.ts')));
});

test('POST / refuses a taken name in EITHER form with 409 and touches nothing', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  seedSplit(root, 'taken', { id: 'taken', label: 'T', uses: [], nodes: [{ id: 'a', kind: 'trigger' }], edges: [] });
  fs.writeFileSync(path.join(root, 'AUTOMATIONS', 'modtaken.ts'), '// module\n', 'utf8');
  const before = fs.readFileSync(path.join(resolveAutomationSplitDir(root, 'taken'), 'graph.json'), 'utf8');

  assert.equal((await api.post('/', { name: 'taken', label: 'x' })).status, 409);
  assert.equal((await api.post('/', { name: 'modtaken', label: 'x' })).status, 409);
  assert.equal((await api.post('/', { name: 'taken', label: 'x', from: 'inbox-triage' })).status, 409);
  assert.equal(fs.readFileSync(path.join(resolveAutomationSplitDir(root, 'taken'), 'graph.json'), 'utf8'), before);
  assert.equal(fs.existsSync(resolveAutomationSplitDir(root, 'modtaken')), false, 'a module name must not gain a folder');
});

test('POST / is 422 for a name that could escape or that is reserved, and creates nothing', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  for (const name of ['../evil', '..', '.hidden', 'a/b', 'a\\b', 'engine', '', 'x y']) {
    const res = await api.post('/', { name, label: 'x' });
    assert.equal(res.status, 422, `name ${JSON.stringify(name)}`);
  }
  assert.equal((await api.post('/', { label: 'x' })).status, 422, 'a missing name');
  assert.deepEqual(fs.readdirSync(path.join(root, 'AUTOMATIONS')), [], 'nothing was created, not even the scaffold');
});

test('POST / validates the label and `from`', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  assert.equal((await api.post('/', { name: 'a', label: '' })).status, 400);
  assert.equal((await api.post('/', { name: 'a', label: 'two\nlines' })).status, 400);
  assert.equal((await api.post('/', { name: 'a' })).status, 400, 'label is required');
  assert.equal((await api.post('/', { name: 'a', label: 'x', from: 7 })).status, 400);
  assert.equal((await api.post('/', { name: 'a', label: 'x', from: 'no-such-template' })).status, 422);
  assert.equal((await api.post('/', 'not json')).status, 400, 'a malformed body never reaches the service as an object');
});

test('POST / never lets `from` name a folder outside the templates (allow-list, not a path join)', async (t) => {
  const root = tempRoot(t);
  const api = serve(root);
  // A real folder with a graph.json that IS NOT a template, reachable by ../ from the templates dir.
  const decoy = seedSplit(root, 'decoy', { id: 'decoy', label: 'D', uses: [], nodes: [{ id: 'a', kind: 'trigger' }], edges: [] });
  const rel = path.relative(path.join(CODE_ROOT, 'scripts', 'automation', 'src', 'automations'), decoy).replaceAll('\\', '/');
  for (const from of [rel, '../inbox-triage', 'inbox-triage/../inbox-triage']) {
    const res = await api.post('/', { name: 'stolen', label: 'x', from });
    assert.equal(res.status, 422, `from ${from}`);
  }
  assert.equal(fs.existsSync(resolveAutomationSplitDir(root, 'stolen')), false);
});
