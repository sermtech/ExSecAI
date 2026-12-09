import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import express from 'express';
import promptsRouter from '../scripts/dashboard/server/routes/content/prompts.js';
import tasksRouter from '../scripts/dashboard/server/routes/task/tasks.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

// Schedule writes are refused when the scheduler cannot parse them (live example:
// "Weekly 8AM Thursday" saved fine and then never ran), and a prompt PUT patches the
// file instead of rebuilding it.

const BAD = 'Weekly 8AM Thursday';
const GOOD = 'weekly Thursday 9:00';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-val-'));
const tasksDir = path.join(root, 'TASKS');
const configDir = path.join(root, 'CONFIG');
for (const d of [tasksDir, configDir]) fs.mkdirSync(d);
fs.writeFileSync(path.join(configDir, 'projects-config.json'), JSON.stringify({ General: { enabled: true, order: 0 } }));

const app = express();
app.use(express.json());
app.use('/api/prompts', promptsRouter(tasksDir, configDir));
app.use('/api/tasks', tasksRouter(tasksDir, configDir, null, { taskChanges: new EventEmitter() }));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const send = (method, p, body) => fetch(`${base()}${p}`, {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const promptFile = (name) => fs.readFileSync(path.join(tasksDir, 'PROMPTS', name), 'utf8');
const mkPrompt = async (title) => (await send('POST', '/api/prompts', { title, text: 'body text' })).json();

test('POST /api/prompts/:id/schedule refuses an unparsable schedule, names it, writes nothing', async () => {
  const made = await mkPrompt('SchedPost');
  const before = promptFile(made.fileName);
  const res = await send('POST', `/api/prompts/${made.id}/schedule`, { schedule: BAD });
  assert.strictEqual(res.status, 400);
  assert.match((await res.json()).error, /Weekly 8AM Thursday/);
  assert.strictEqual(promptFile(made.fileName), before);
});

test('POST /api/prompts/:id/schedule saves a valid schedule; DELETE clears it', async () => {
  const made = await mkPrompt('SchedGood');
  const res = await send('POST', `/api/prompts/${made.id}/schedule`, { schedule: GOOD });
  assert.strictEqual(res.status, 200);
  assert.match(promptFile(made.fileName), /^Schedule: weekly Thursday 9:00$/m);
  assert.strictEqual((await send('DELETE', `/api/prompts/${made.id}/schedule`)).status, 200);
  assert.doesNotMatch(promptFile(made.fileName), /^Schedule:/m);
});

test('PUT /api/prompts/:id with a bad schedule is refused and writes nothing; valid saves; empty clears', async () => {
  const made = await mkPrompt('SchedPut');
  const before = promptFile(made.fileName);
  const res = await send('PUT', `/api/prompts/${made.id}`, { schedule: BAD });
  assert.strictEqual(res.status, 400);
  assert.match((await res.json()).error, /Weekly 8AM Thursday/);
  assert.strictEqual(promptFile(made.fileName), before);
  assert.strictEqual((await send('PUT', `/api/prompts/${made.id}`, { schedule: GOOD })).status, 200);
  assert.match(promptFile(made.fileName), /^Schedule: weekly Thursday 9:00$/m);
  assert.strictEqual((await send('PUT', `/api/prompts/${made.id}`, { schedule: '' })).status, 200);
  assert.doesNotMatch(promptFile(made.fileName), /^Schedule:/m);
});

test('POST /api/tasks refuses a Schedule header the scheduler cannot parse and writes nothing', async () => {
  const res = await send('POST', '/api/tasks', { name: 'bad-sched', content: `Status: Pending\nSchedule: ${BAD}\n\n# T\n\nbody\n` });
  assert.strictEqual(res.status, 400);
  assert.match((await res.json()).error, /Weekly 8AM Thursday/);
  assert.strictEqual(fs.existsSync(path.join(tasksDir, 'bad-sched.md')), false);
});

test('POST /api/tasks accepts a valid schedule and a task with none', async () => {
  const ok = await send('POST', '/api/tasks', { name: 'good-sched', content: `Status: Pending\nSchedule: ${GOOD}\n\n# T\n\nbody\n` });
  assert.strictEqual(ok.status, 201);
  const none = await send('POST', '/api/tasks', { name: 'no-sched', content: 'Status: Pending\n\n# T\n\nbody\n' });
  assert.strictEqual(none.status, 201);
});

test('PUT /api/tasks/:name refuses a bad schedule field and bad full content; clear and valid work', async () => {
  fs.writeFileSync(path.join(tasksDir, 'upd.md'), 'Status: Pending\nPriority: Medium\n\n# T\n\nbody\n');
  const file = () => fs.readFileSync(path.join(tasksDir, 'upd.md'), 'utf8');
  const before = file();
  const a = await send('PUT', '/api/tasks/upd.md', { schedule: BAD });
  assert.strictEqual(a.status, 400);
  assert.match((await a.json()).error, /Weekly 8AM Thursday/);
  const b = await send('PUT', '/api/tasks/upd.md', { content: `Status: Pending\nSchedule: ${BAD}\n\n# T\n` });
  assert.strictEqual(b.status, 400);
  assert.strictEqual(file(), before);
  assert.strictEqual((await send('PUT', '/api/tasks/upd.md', { schedule: GOOD })).status, 200);
  assert.match(file(), /^Schedule: weekly Thursday 9:00$/m);
  assert.strictEqual((await send('PUT', '/api/tasks/upd.md', { schedule: '' })).status, 200);
});

test('create_task tool returns the refusal as its error text and creates no file', async () => {
  const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-tool-'));
  try {
    fs.mkdirSync(path.join(toolRoot, 'CONFIG'), { recursive: true });
    const tool = createSharedAgentTools(toolRoot, { logFn: () => {} }).find((t) => t.name === 'create_task');
    const bad = await tool.execute('id', { title: 'Sched Tool', description: 'd', schedule: BAD });
    assert.match(bad.content[0].text, /^Error: .*Weekly 8AM Thursday/);
    assert.strictEqual(fs.existsSync(path.join(toolRoot, 'TASKS')), false);
    const good = await tool.execute('id', { title: 'Sched Tool', description: 'd', schedule: GOOD });
    assert.match(good.content[0].text, /Task created/);
    assert.match(fs.readFileSync(path.join(toolRoot, 'TASKS', 'GENERAL', 'sched-tool.md'), 'utf8'), /^Schedule: weekly Thursday 9:00$/m);
    const none = await tool.execute('id', { title: 'No Sched', description: 'd' });
    assert.match(none.content[0].text, /Task created/);
  } finally {
    fs.rmSync(toolRoot, { recursive: true, force: true });
  }
});

// --- PUT patches, never rebuilds -------------------------------------------------

const RICH = [
  'Status: Pending',
  'Type: prompt',
  'Priority: High',
  'Agent: general-manager',
  'Prompt ID: rich-1',
  'Folder: Ops',
  'Tags: a, b',
  'Active Hours: 07:00-22:00',
  'Catch Up: no',
  'X-Custom: keep',
  'Schedule: daily 07:00',
  'Last Run: 2026-11-01T07:00:00.000Z',
  '',
  '# Original title',
  '',
  'Original text',
  '',
].join('\n');

function seedRich(id) {
  const dir = path.join(tasksDir, 'PROMPTS');
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `prompt-${id}.md`;
  fs.writeFileSync(path.join(dir, fileName), RICH.replace('rich-1', id));
  return fileName;
}
const KEPT = ['Priority: High', 'Agent: general-manager', 'Active Hours: 07:00-22:00', 'Catch Up: no', 'X-Custom: keep', 'Schedule: daily 07:00', 'Last Run: 2026-11-01T07:00:00.000Z', 'Folder: Ops', 'Tags: a, b'];

test('PUT changing only the title keeps every other header line and the body', async () => {
  const fileName = seedRich('rich-t');
  const res = await send('PUT', '/api/prompts/rich-t', { title: 'New title' });
  assert.strictEqual(res.status, 200);
  const after = promptFile(fileName);
  for (const line of KEPT) assert.ok(after.split('\n').includes(line), `lost header line: ${line}`);
  assert.match(after, /^# New title$/m);
  assert.doesNotMatch(after, /Original title/);
  assert.match(after, /\nOriginal text\n/);
  assert.strictEqual(after, RICH.replace('rich-1', 'rich-t').replace('# Original title', '# New title'));
});

test('PUT changing only the text keeps every header line and the title', async () => {
  const fileName = seedRich('rich-x');
  const res = await send('PUT', '/api/prompts/rich-x', { text: 'Brand new text' });
  assert.strictEqual(res.status, 200);
  const after = promptFile(fileName);
  for (const line of KEPT) assert.ok(after.split('\n').includes(line), `lost header line: ${line}`);
  assert.match(after, /^# Original title$/m);
  assert.match(after, /\nBrand new text\n/);
  assert.doesNotMatch(after, /Original text/);
});

test('PUT changing folder, tags and description touches only those lines', async () => {
  const fileName = seedRich('rich-f');
  await send('PUT', '/api/prompts/rich-f', { folder: 'Home', tags: ['z'], description: 'why' });
  const after = promptFile(fileName);
  assert.match(after, /^Folder: Home$/m);
  assert.match(after, /^Tags: z$/m);
  assert.match(after, /^Description: why$/m);
  for (const line of KEPT.filter((l) => !/^(Folder|Tags):/.test(l))) assert.ok(after.split('\n').includes(line), `lost header line: ${line}`);
});
