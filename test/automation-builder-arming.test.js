/**
 * Phase 3 A.3: arming (`GET|PUT /:name/arming`), the plan and its approval
 * (`GET /:name/plan`, `POST /:name/approve`).
 *
 * What is at stake, in the order it would hurt:
 *   1. an arming task nothing scans -- the repo's most-repeated defect. The test
 *      asks the REAL scanner (`scanEnabledTasks`) whether it sees the created task;
 *   2. approving a plan nobody read, or approving for a task that arms something else;
 *   3. a client writing `Approved Plan` itself.
 * Every refusal below also asserts the task file is BYTE-IDENTICAL afterwards.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { automationSlot } from '../scripts/core/automation-paths.js';
import { parseTaskField, updateFieldInContent } from '../scripts/core/parse-task.js';
import { scanEnabledTasks } from '../scripts/core/task-scanner.js';
import {
  CODE_ROOT, NOTIFY_GRAPH, closeServers, registerProject, seedSplit, seedTask, serve, tempRoot,
} from './helpers/automation-api.js';

after(closeServers);

const read = (file) => fs.readFileSync(file, 'utf8');
const taskFile = (root, rel) => path.join(root, 'TASKS', rel);

function setup(t, options) {
  const root = tempRoot(t);
  seedSplit(root, 'demo', NOTIFY_GRAPH('demo'));
  seedSplit(root, 'other', NOTIFY_GRAPH('other'));
  return { root, api: serve(root, options) };
}

test('PUT arming with a slug CREATES a Paused task the real scanner discovers, and registers the project', async (t) => {
  const { root, api } = setup(t);
  const res = await api.put('/demo/arming', { slug: 'morning', fields: { Schedule: 'daily at 7:00', 'Automation Account': 'me@example.com' } });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.created, true);
  assert.equal(body.task, 'Automations/demo__morning.md');
  assert.equal(body.scanned, true);
  assert.equal(body.approved, false);
  assert.match(body.planHash, /^[0-9a-f]{64}$/);

  const content = read(taskFile(root, 'Automations/demo__morning.md'));
  assert.equal(parseTaskField(content, 'Type'), 'automation');
  assert.equal(parseTaskField(content, 'Automation'), 'demo');
  assert.equal(parseTaskField(content, 'Status'), 'Paused');
  assert.equal(parseTaskField(content, 'Schedule'), 'daily at 7:00');
  assert.equal(parseTaskField(content, 'Approved Plan'), null, 'only an approval writes this');

  // THE POINT: a task nothing scans is the defect. Ask the scanner the scheduler and the
  // trigger daemon use, with the config dir they use.
  const seen = scanEnabledTasks(path.join(root, 'TASKS'), path.join(root, 'CONFIG')).map((x) => x.name);
  assert.ok(seen.includes('Automations/demo__morning.md'), `scanner saw: ${seen.join(', ')}`);
  assert.ok(JSON.parse(read(path.join(root, 'CONFIG', 'projects-config.json'))).Automations.enabled);

  // The state slot the run will need must be derivable from this name.
  assert.doesNotThrow(() => automationSlot('Automations/demo__morning.md'));
});

test('the `--` file name the plan first suggested would arm a task whose every run refuses (why `__` is used)', () => {
  assert.throws(() => automationSlot('Automations/demo--morning.md'), /--/);
});

test('a name whose slot cannot be derived is refused at CREATE, before any file exists', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'a--b', NOTIFY_GRAPH('a--b'));
  const api = serve(root);
  const res = await api.put('/a--b/arming', { slug: 'x', fields: {} });
  assert.equal(res.status, 422);
  assert.equal(fs.existsSync(path.join(root, 'TASKS', 'Automations')), false, 'nothing written');
});

test('GET arming lists every task naming the automation, with the plan hash and `approved`', async (t) => {
  const { root, api } = setup(t);
  seedTask(root, 'Personal/mine.md', { Status: 'Paused', Type: 'automation', Automation: 'demo', 'Trigger': 'email', 'Trigger Account': 'a@b.co', 'Trigger Match': 'from:x', 'Trigger Poll': '5m' });
  seedTask(root, 'Work/theirs.md', { Status: 'Paused', Type: 'automation', Automation: 'other' });
  seedTask(root, 'Work/plain.md', { Status: 'Paused' });
  const body = await (await api.get('/demo/arming')).json();
  assert.match(body.planHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(body.tasks.map((x) => x.task), ['Personal/mine.md']);
  assert.equal(body.tasks[0].fields.Trigger, 'email');
  assert.equal(body.tasks[0].fields['Trigger Match'], 'from:x');
  assert.equal(body.tasks[0].fields.Schedule, null);
  assert.equal(body.tasks[0].approved, false);
  assert.equal(body.tasks[0].scanned, false, 'Personal is not a registered project here, so nothing scans it');
  registerProject(root, 'Personal');
  assert.equal((await (await api.get('/demo/arming')).json()).tasks[0].scanned, true);
});

test('a project the owner DISABLED stays disabled, and the task says scanned: false', async (t) => {
  const { root, api } = setup(t);
  registerProject(root, 'Automations', false);
  const body = await (await api.put('/demo/arming', { slug: 'x', fields: {} })).json();
  assert.equal(body.scanned, false);
  assert.equal(JSON.parse(read(path.join(root, 'CONFIG', 'projects-config.json'))).Automations.enabled, false);
});

test('PUT arming edits an existing task: fields change, others stay, and the scheduler hears about it', async (t) => {
  const written = [];
  const root = tempRoot(t);
  seedSplit(root, 'demo', NOTIFY_GRAPH('demo'));
  const api = serve(root, { scheduler: { reloadTask: (task) => written.push(task) } });
  await api.put('/demo/arming', { slug: 'morning', fields: {} });
  assert.deepEqual(written, ['Automations/demo__morning.md']);

  const res = await api.put('/demo/arming', { task: 'Automations/demo__morning.md', fields: { Status: 'Pending', Schedule: 'every 2 hours' } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).created, false);
  const content = read(taskFile(root, 'Automations/demo__morning.md'));
  assert.equal(parseTaskField(content, 'Status'), 'Pending');
  assert.equal(parseTaskField(content, 'Schedule'), 'every 2 hours');
  assert.equal(parseTaskField(content, 'Automation'), 'demo');
  assert.deepEqual(written, ['Automations/demo__morning.md', 'Automations/demo__morning.md']);

  // null removes a removable field; an unchanged save writes nothing and tells no one.
  await api.put('/demo/arming', { task: 'Automations/demo__morning.md', fields: { Schedule: null } });
  assert.equal(parseTaskField(read(taskFile(root, 'Automations/demo__morning.md')), 'Schedule'), null);
  const count = written.length;
  await api.put('/demo/arming', { task: 'Automations/demo__morning.md', fields: { Schedule: null } });
  assert.equal(written.length, count);
});

test('an email trigger needs its account and query: the parser the daemon runs refuses the save first', async (t) => {
  const { root, api } = setup(t);
  await api.put('/demo/arming', { slug: 'inbox', fields: {} });
  const file = taskFile(root, 'Automations/demo__inbox.md');
  const before = read(file);
  assert.equal((await api.put('/demo/arming', { task: 'Automations/demo__inbox.md', fields: { Trigger: 'email' } })).status, 422);
  assert.equal(read(file), before);
  const ok = await api.put('/demo/arming', {
    task: 'Automations/demo__inbox.md',
    fields: { Trigger: 'email', 'Trigger Account': 'me@example.com', 'Trigger Match': 'from:(a@b.co) is:unread', 'Trigger Poll': '2m' },
  });
  assert.equal(ok.status, 200);
  assert.equal(parseTaskField(read(file), 'Trigger Match'), 'from:(a@b.co) is:unread');
});

test('every refusal leaves the task file byte-identical', async (t) => {
  const { root, api } = setup(t);
  await api.put('/demo/arming', { slug: 'x', fields: {} });
  const file = taskFile(root, 'Automations/demo__x.md');
  const before = read(file);
  const task = 'Automations/demo__x.md';
  const bad = [
    ['Approved Plan', { fields: { 'Approved Plan': 'a'.repeat(64) } }, 422],
    ['unknown field', { fields: { Type: 'prompt' } }, 422],
    ['Automation field', { fields: { Automation: 'other' } }, 422],
    ['newline in value', { fields: { 'Trigger Match': 'a\nStatus: Pending' } }, 422],
    ['bad schedule', { fields: { Schedule: 'whenever' } }, 422],
    ['status Completed', { fields: { Status: 'Completed' } }, 422],
    ['status null', { fields: { Status: null } }, 422],
    ['non-string value', { fields: { Schedule: 5 } }, 422],
    ['fields not an object', { fields: [] }, 400],
    ['bad poll', { fields: { Trigger: 'email', 'Trigger Account': 'a@b.co', 'Trigger Match': 'x', 'Trigger Poll': 'soon' } }, 422],
    ['weak webhook token', { fields: { Trigger: 'webhook', 'Trigger Token': 'short' } }, 422],
    ['bad account', { fields: { 'Automation Account': 'not an email' } }, 422],
    ['huge value', { fields: { 'Trigger Match': 'x'.repeat(1001) } }, 422],
  ];
  for (const [label, extra, status] of bad) {
    const res = await api.put('/demo/arming', { task, ...extra });
    assert.equal(res.status, status, label);
    assert.equal(read(file), before, `${label}: file changed`);
  }
});

test('PUT arming refuses a task that names ANOTHER automation, a missing one, and a traversal', async (t) => {
  const { root, api } = setup(t);
  const theirs = seedTask(root, 'Work/theirs.md', { Status: 'Paused', Type: 'automation', Automation: 'other' });
  const plain = seedTask(root, 'Work/plain.md', { Status: 'Paused' });
  const outside = path.join(root, 'outside.md');
  fs.writeFileSync(outside, 'Status: Paused\nType: automation\nAutomation: demo\n', 'utf8');
  const snap = [theirs, plain, outside].map((f) => read(f));

  assert.equal((await api.put('/demo/arming', { task: 'Work/theirs.md', fields: { Status: 'Pending' } })).status, 409);
  assert.equal((await api.put('/demo/arming', { task: 'Work/plain.md', fields: { Status: 'Pending' } })).status, 409);
  assert.equal((await api.put('/demo/arming', { task: 'Work/nope.md', fields: { Status: 'Pending' } })).status, 404);
  for (const task of ['../outside.md', '..\\outside.md', 'Work/../../outside.md', '/etc/passwd', 'C:\\x.md', 'noext', '', 7]) {
    const res = await api.put('/demo/arming', { task, fields: { Status: 'Pending' } });
    assert.ok([400, 404, 409].includes(res.status), `task ${JSON.stringify(task)} -> ${res.status}`);
    assert.notEqual(res.status, 200);
  }
  assert.deepEqual([theirs, plain, outside].map((f) => read(f)), snap, 'no foreign file was touched');
});

test('PUT arming needs exactly one of task and slug, and a sane slug; a new task starts Paused; a slug is unique', async (t) => {
  const { root, api } = setup(t);
  assert.equal((await api.put('/demo/arming', { fields: {} })).status, 400);
  assert.equal((await api.put('/demo/arming', { task: 'a.md', slug: 'b', fields: {} })).status, 400);
  for (const slug of ['Bad', '../x', 'a--b', 'a b', '-a', 'a'.repeat(41), '']) {
    assert.equal((await api.put('/demo/arming', { slug, fields: {} })).status, 422, `slug ${JSON.stringify(slug)}`);
  }
  assert.equal((await api.put('/demo/arming', { slug: 'ok', fields: { Status: 'Pending' } })).status, 422, 'armed before approved would fail its first run');
  assert.equal((await api.put('/demo/arming', { slug: 'ok', fields: {} })).status, 201);
  assert.equal((await api.put('/demo/arming', { slug: 'ok', fields: {} })).status, 409);
  assert.deepEqual(fs.readdirSync(path.join(root, 'TASKS', 'Automations')), ['demo__ok.md']);
});

test('arming for an unknown or malformed automation name is 404 / 400', async (t) => {
  const { api } = setup(t);
  assert.equal((await api.get('/nope/arming')).status, 404);
  assert.equal((await api.put('/nope/arming', { slug: 'x', fields: {} })).status, 404);
  assert.equal((await api.get('/..bad/arming')).status, 400);
});

test('a value with $ replacement patterns is written LITERALLY (updateFieldInContent used to expand them)', async (t) => {
  const { root, api } = setup(t);
  await api.put('/demo/arming', { slug: 'x', fields: {} });
  const match = 'subject:(price $& $1 $\') has:attachment';
  const res = await api.put('/demo/arming', {
    task: 'Automations/demo__x.md',
    fields: { Trigger: 'email', 'Trigger Account': 'a@b.co', 'Trigger Match': match },
  });
  assert.equal(res.status, 200);
  assert.equal(parseTaskField(read(taskFile(root, 'Automations/demo__x.md')), 'Trigger Match'), match);
  assert.equal(updateFieldInContent('Status: A\nX: 1\n', 'X', '$&$&'), 'Status: A\nX: $&$&\n');
  assert.equal(updateFieldInContent('Status: A\n', 'Y', "$'"), "Status: A\nY: $'\n");
});

// ---------------------------------------------------------------------------
// plan and approve -- child processes, so each of these takes a couple of seconds
// ---------------------------------------------------------------------------

test('GET plan returns the text, the hash arming reports, and the effective uses', async (t) => {
  const { api } = setup(t);
  const plan = await (await api.get('/demo/plan')).json();
  assert.match(plan.text, /notify/i);
  assert.match(plan.hash, /^[0-9a-f]{64}$/);
  assert.ok(plan.uses.includes('notify'), 'derived from the typed notify node, though the file declares nothing');
  assert.equal((await (await api.get('/demo/arming')).json()).planHash, plan.hash, 'one hash everywhere');
  assert.equal((await api.get('/nope/plan')).status, 404);
});

test('POST approve writes the CURRENT hash into that task, and only that task; arming then says approved', async (t) => {
  const { root, api } = setup(t);
  await api.put('/demo/arming', { slug: 'a', fields: {} });
  await api.put('/demo/arming', { slug: 'b', fields: {} });
  const bFile = taskFile(root, 'Automations/demo__b.md');
  const bBefore = read(bFile);

  const plan = await (await api.get('/demo/plan')).json();
  const res = await api.post('/demo/approve', { task: 'Automations/demo__a.md', hash: plan.hash });
  assert.equal(res.status, 200);
  const done = await res.json();
  assert.equal(done.hash, plan.hash);
  assert.equal(done.changed, true);
  assert.equal(parseTaskField(read(taskFile(root, 'Automations/demo__a.md')), 'Approved Plan'), plan.hash);
  assert.equal(read(bFile), bBefore, 'the other arming task was not approved');

  const arming = await (await api.get('/demo/arming')).json();
  assert.deepEqual(arming.tasks.map((x) => [x.task, x.approved]), [['Automations/demo__a.md', true], ['Automations/demo__b.md', false]]);

  const again = await (await api.post('/demo/approve', { task: 'Automations/demo__a.md' })).json();
  assert.equal(again.changed, false, 'idempotent');
});

test('POST approve refuses a FOREIGN task, a missing one, a traversal, and a stale hash -- writing nothing', async (t) => {
  const { root, api } = setup(t);
  const theirs = seedTask(root, 'Work/theirs.md', { Status: 'Paused', Type: 'automation', Automation: 'other' });
  await api.put('/demo/arming', { slug: 'a', fields: {} });
  const mine = taskFile(root, 'Automations/demo__a.md');
  const snap = [read(theirs), read(mine)];

  assert.equal((await api.post('/demo/approve', { task: 'Work/theirs.md' })).status, 409);
  assert.equal((await api.post('/demo/approve', { task: 'Work/none.md' })).status, 404);
  assert.equal((await api.post('/demo/approve', { task: '../x.md' })).status, 400);
  assert.equal((await api.post('/demo/approve', { task: 'Automations/demo__a.md', hash: 'f'.repeat(64) })).status, 409, 'a plan that is not the one shown');
  assert.equal((await api.post('/demo/approve', { task: 'Automations/demo__a.md', hash: 'nothex' })).status, 400);
  assert.equal((await api.post('/demo/approve', {})).status, 400);
  assert.equal((await api.post('/nope/approve', { task: 'x.md' })).status, 404);
  assert.deepEqual([read(theirs), read(mine)], snap);
});

test('changing the graph after approval makes the task unapproved again (the hash moved)', async (t) => {
  const { root, api } = setup(t);
  await api.put('/demo/arming', { slug: 'a', fields: {} });
  await api.post('/demo/approve', { task: 'Automations/demo__a.md' });
  assert.equal((await (await api.get('/demo/arming')).json()).tasks[0].approved, true);

  const svc = new AutomationService(root, CODE_ROOT);
  const doc = await svc.graph('demo');
  const { id, ...rest } = { id: 'demo', label: doc.label, uses: doc.uses, nodes: doc.graph.nodes.map((n) => (n.id === 'tell' ? { ...n, config: { ...n.config, text: 'CHANGED' } } : n)), edges: doc.graph.edges };
  await svc.writeGraph('demo', { ...rest, expectedMtimeMs: doc.mtimeMs });
  assert.equal((await (await api.get('/demo/arming')).json()).tasks[0].approved, false);
});
