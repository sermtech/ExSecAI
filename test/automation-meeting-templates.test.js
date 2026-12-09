/**
 * `meeting-prep` (backlog W4, copied for W6) and `board-call-for-items` (W6's
 * Tuesday call) through the REAL host: the copier, the loader, the effective
 * `uses`, real capability wrappers (declaration enforced, real state file, real
 * CSV tables under a throwaway data root) and the `plan-automation.js` CLI.
 *
 * Faked whole, because they are the outside world: the google CLI (a fake spawn
 * that answers by command), the model (`llm.ask`), the read-only agent
 * (`caps.agent`) and the Telegram send. Never the live data root, never a real
 * model, never the real google CLI.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAutomation } from '../scripts/new-automation.js';
import { resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { loadAutomation } from '../scripts/supervisor/automation-module.js';
import { createNodeEnv, runSuccessCallbacks } from '../scripts/supervisor/automation-node-env.js';
import { declaredActions } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAILBOX = 'owner@example.com';
const NOW = new Date('2026-09-28T12:00:00Z'); // Monday; "tomorrow" is 2026-09-29
const ZONE = 'America/New_York';
const FOLDER = 'folder-id-123';

const event = (id) => ({ id, at: '2026-09-28T12:00:00.000Z', payload: {} });
const flag = (args, name) => args[args.indexOf(`--${name}`) + 1];

const ELDERS = {
  id: 'ev-elders-1', summary: 'Elders Meeting', start: '2026-09-29T19:00:00-04:00', end: '2026-09-29T20:30:00-04:00',
  location: 'Fellowship hall', description: 'Monthly',
  attendees: [
    { email: 'Anna@Example.org', responseStatus: 'accepted', organizer: true, optional: false },
    { email: 'bob@example.org', responseStatus: 'accepted', organizer: false, optional: false },
  ],
};
const TODAY_ONE = { ...ELDERS, id: 'ev-today', summary: 'Elders Meeting (today)', start: '2026-09-28T19:00:00-04:00' };
const OTHER_TOMORROW = { ...ELDERS, id: 'ev-other', summary: 'Dentist', start: '2026-09-29T09:00:00-04:00' };

const FILES = [
  { id: 'doc-new', name: 'Minutes Aug', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-08-30T10:00:00Z' },
  { id: 'pdf-1', name: 'Scan.pdf', mimeType: 'application/pdf', modifiedTime: '2026-09-01T10:00:00Z' },
  { id: 'doc-old', name: 'Minutes Jul', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-07-30T10:00:00Z' },
  { id: 'doc-older', name: 'Minutes Jun', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-06-30T10:00:00Z' },
];

function makeRoot(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // A channel that is switched on, or notify reports telegram-disabled and sends nothing.
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
  }));
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: 'approval_required' } }));
  return root;
}

function editGraph(dir, edit) {
  const file = path.join(dir, 'graph.json');
  const graph = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(graph);
  fs.writeFileSync(file, JSON.stringify(graph, null, 2), 'utf8');
}

/** A COPY of `meeting-prep` with the two placeholders filled in (unless `placeholders`). */
function seedPrep(t, { placeholders = false, themes } = {}) {
  const root = makeRoot(t, 'meeting-prep');
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'meeting-prep' });
  const dir = resolveAutomationSplitDir(root, 'meeting-prep');
  if (!placeholders) {
    editGraph(dir, (g) => {
      const f = g.nodes.find((n) => n.id === 'settings').config.fields;
      f.calendarKeyword = 'elders';
      f.minutesFolderId = FOLDER;
    });
  }
  if (themes) fs.writeFileSync(path.join(dir, 'data', 'themes.csv'), themes);
  return { root, dir };
}

const THEMES = 'theme,description\nGrace,About grace\nHope,About hope\n';

function fakeSpawn(spawned, { events = [ELDERS], files = FILES } = {}) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    const command = argv[i + 1];
    const args = argv.slice(i + 2);
    spawned.push({ command, args });
    const data = {
      'calendar-list': { events },
      'drive-list': { files, count: files.length, folder_id: FOLDER },
      'docs-get': { document_id: flag(args, 'document-id'), title: `Title of ${flag(args, 'document-id')}`, content: `Body of ${flag(args, 'document-id')}`, link: 'https://docs.example/x' },
      'gmail-search': { messages: [{ id: 'm1', threadId: 't1', subject: 'Budget', from: 'anna@example.org', date: 'Fri', snippet: 's' }], nextPageToken: null },
      'gmail-draft': { draftId: 'draft-1', messageId: 'msg-1' },
    }[command];
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      if (data === undefined) {
        child.stdout.emit('data', JSON.stringify({ status: 'error', error: `fake: no answer for ${command}` }));
        child.emit('close', 1);
      } else {
        child.stdout.emit('data', JSON.stringify({ status: 'success', data }));
        child.emit('close', 0);
      }
    });
    return child;
  };
}

/**
 * Load `name` from `root` with the fake outside world. `answer(prompt)` is the model's
 * reply to the `write` node; `asked` and `agents` record what it and the agent saw.
 */
async function load(root, name, { spawned, sent, asked = [], agents = [], answer, spawnOpts } = {}) {
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  let caps;
  const makeCaps = (definition) => {
    const built = createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: path.join(root, 'runs', 'r1'), memoryDir: path.join(root, 'MEMORY'), account: MAILBOX,
      declared: declaredActions(definition), automationId: definition.id,
      spawnFn: fakeSpawn(spawned, spawnOpts),
      sendImpl: async (_chatId, text) => { sent.push(text); },
    });
    caps = {
      ...built,
      llm: {
        ask: async (prompt) => { asked.push(prompt); return JSON.stringify(answer(prompt)); },
        choose: async (_p, choices) => ({ choice: choices[0], why: 'first' }),
      },
      agent: async (spec, prompt) => { agents.push({ spec, prompt }); return { text: '- Camp meeting announced (Sep 20), example.org/news', costUsd: 0, turns: 1 }; },
    };
    return caps;
  };
  const { nodeEnv, callbacks } = createNodeEnv({ runDir: 'runs/r1', timeZone: ZONE, now: () => NOW });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name, makeCaps, nodeEnv });
  return { ...loaded, callbacks, caps };
}

const PLAN = { agenda: '1. Follow up on the roof repair\n2. Budget', devotional: 'A short thought on hope.', theme: 'Hope' };

async function runPrep(t, opts = {}) {
  const seeded = seedPrep(t, opts);
  const ctx = { spawned: [], sent: [], asked: [], agents: [], answer: () => PLAN, ...opts.ctx };
  const loaded = await load(seeded.root, 'meeting-prep', ctx);
  const run = async (id = 'e-1') => {
    const result = await execute(loaded.workflow, loaded.bodies, event(id), `r-${id}`);
    await runSuccessCallbacks(loaded.callbacks);
    return result;
  };
  return { ...seeded, ...ctx, loaded, run };
}

// The table store writes CRLF (Excel's line ending); compare on LF.
const csv = (dir, name) => fs.readFileSync(path.join(dir, 'data', `${name}.csv`), 'utf8').split(String.fromCharCode(13)).join('');

// ---------------------------------------------------------------- meeting-prep

test('meeting-prep copies its data, loads through the real loader, and derives uses with no gmail-send', async (t) => {
  const { root, dir } = seedPrep(t);
  assert.equal(fs.existsSync(path.join(dir, 'bodies.ts')), false, 'typed nodes only: no code copied');
  assert.match(csv(dir, 'themes'), /EXAMPLE/, 'the shipped theme rows are marked EXAMPLE');
  assert.equal(csv(dir, 'themes-used'), 'eventId,month,theme,meeting,meetingDate,draftId\n');
  assert.ok(fs.existsSync(path.join(dir, 'rules', 'README.md')));
  const { definition } = await load(root, 'meeting-prep', { spawned: [], sent: [], answer: () => PLAN });
  const uses = new Set(definition.uses);
  for (const need of ['google:calendar-list', 'google:drive-list', 'google:docs-get', 'google:gmail-search', 'google:gmail-draft', 'agent:pi', 'llm:pi', 'table:themes', 'table:themes-used', 'notify', 'state']) {
    assert.ok(uses.has(need), `effective uses must include ${need}, got ${[...uses].join(', ')}`);
  }
  assert.equal(uses.has('google:gmail-send'), false);
  assert.equal(uses.has('file:write'), false);
});

test('a meeting tomorrow that matches the keyword: the full path, exact draft args, theme recorded, one notify', async (t) => {
  const c = await runPrep(t, { themes: THEMES, ctx: { spawnOpts: { events: [TODAY_ONE, OTHER_TOMORROW, ELDERS] } } });
  const result = await c.run();
  assert.equal(result.outcomes['tell'], 'ok');

  assert.deepEqual(c.spawned.map((s) => s.command), [
    'calendar-list', 'drive-list', 'docs-get', 'docs-get', 'gmail-search', 'gmail-draft',
  ]);
  const cal = c.spawned[0].args;
  assert.equal(flag(cal, 'account'), MAILBOX);
  assert.equal(flag(cal, 'calendar-id'), 'primary');
  assert.equal(flag(cal, 'time-min'), '2026-09-28');
  assert.equal(flag(cal, 'time-max'), '2026-10-01', 'today through today+3 covers every hour of tomorrow in any zone');
  assert.equal(flag(c.spawned[1].args, 'folder-id'), FOLDER);
  assert.deepEqual(
    c.spawned.filter((s) => s.command === 'docs-get').map((s) => flag(s.args, 'document-id')),
    ['doc-new', 'doc-old'],
    'the first two Google Docs, not the pdf and not a third',
  );
  assert.equal(
    flag(c.spawned.find((s) => s.command === 'gmail-search').args, 'query'),
    '(Anna@Example.org OR bob@example.org) newer_than:30d',
    'attendee addresses through pluck, casing as the calendar gave it (Gmail matches case-insensitively)',
  );

  const draft = c.spawned.find((s) => s.command === 'gmail-draft').args;
  assert.equal(flag(draft, 'account'), MAILBOX);
  assert.equal(flag(draft, 'to'), 'professor@example.org');
  assert.equal(flag(draft, 'subject'), 'Agenda: Elders Meeting, Tuesday, September 29');
  assert.match(flag(draft, 'body'), /^1\. Follow up on the roof repair\n2\. Budget\n\nDevotional: Hope\n\nA short thought on hope\.$/);

  assert.equal(c.agents.length, 1);
  assert.equal(c.agents[0].spec.access, 'read-only');
  assert.equal(c.agents[0].spec.harness, 'pi');
  assert.match(c.agents[0].prompt, /READ-ONLY TASK[\s\S]*https:\/\/example\.org/);
  const prompt = c.asked[0];
  assert.match(prompt, /Body of doc-new/);
  assert.match(prompt, /Body of doc-old/);
  assert.doesNotMatch(prompt, /Body of doc-older/, 'only two minutes reach the model');
  assert.match(prompt, /Camp meeting announced/, 'the church news reaches the model');
  assert.match(prompt, /Grace[\s\S]*Hope/, 'the available themes reach the model');

  assert.equal(csv(c.dir, 'themes-used'),
    'eventId,month,theme,meeting,meetingDate,draftId\nev-elders-1,2026-09,Hope,Elders Meeting,2026-09-29,draft-1\n');
  assert.equal(c.sent.length, 1);
  assert.match(c.sent[0], /Elders Meeting/);
  assert.match(c.sent[0], /Nothing was sent/);
});

test('no meeting tomorrow: nothing is drafted, no model, no agent, no notify (a quiet day)', async (t) => {
  const c = await runPrep(t, { themes: THEMES, ctx: { spawnOpts: { events: [TODAY_ONE, OTHER_TOMORROW] } } });
  await c.run();
  assert.deepEqual(c.spawned.map((s) => s.command), ['calendar-list']);
  assert.equal(c.asked.length, 0);
  assert.equal(c.agents.length, 0);
  assert.equal(c.sent.length, 0);
  assert.equal(csv(c.dir, 'themes-used'), 'eventId,month,theme,meeting,meetingDate,draftId\n');
});

test('the keyword matches case-insensitively and an all-day event tomorrow counts', async (t) => {
  const allDay = { ...ELDERS, summary: 'ELDERS retreat', start: '2026-09-29', end: '2026-09-30' };
  const c = await runPrep(t, { themes: THEMES, ctx: { spawnOpts: { events: [allDay] } } });
  await c.run();
  assert.equal(c.spawned.at(-1).command, 'gmail-draft');
});

test('a theme already used THIS month is not offered, and one used last month is', async (t) => {
  const c = await runPrep(t, { themes: 'theme,description\nGrace,g\nHope,h\nFaith,f\n' });
  fs.writeFileSync(path.join(c.dir, 'data', 'themes-used.csv'),
    'eventId,month,theme,meeting,meetingDate,draftId\nx1,2026-09,Grace,Elders Meeting,2026-09-08,d0\nx2,2026-08,Faith,Elders Meeting,2026-08-11,d00\n');
  await c.run();
  const offered = c.asked[0].split('AVAILABLE THEMES (json')[1];
  assert.doesNotMatch(offered, /Grace/, 'used in 2026-09');
  assert.match(offered, /Hope/);
  assert.match(offered, /Faith/, 'used in 2026-08, so free again');
});

test('a model that picks a theme it was not offered is refused before anything is drafted', async (t) => {
  const c = await runPrep(t, {
    themes: 'theme,description\nGrace,g\nHope,h\n',
    ctx: { answer: () => ({ ...PLAN, theme: 'Grace' }) },
  });
  fs.writeFileSync(path.join(c.dir, 'data', 'themes-used.csv'),
    'eventId,month,theme,meeting,meetingDate,draftId\nx1,2026-09,Grace,Elders Meeting,2026-09-08,d0\n');
  await assert.rejects(c.run(), /guard "theme-valid" stopped the run[\s\S]*"Grace"/);
  assert.equal(c.spawned.some((s) => s.command === 'gmail-draft'), false);
  assert.equal(c.sent.length, 0);
});

test('only the shipped EXAMPLE themes: the run refuses by name and drafts nothing', async (t) => {
  const c = await runPrep(t); // themes.csv as shipped
  await assert.rejects(c.run(), /guard "has-theme" stopped the run[\s\S]*EXAMPLE/);
  assert.equal(c.spawned.some((s) => s.command === 'gmail-draft'), false);
  assert.equal(c.asked.length, 0, 'the model is not asked when there is no theme to choose');
});

test('the shipped placeholders stop the run, each naming its setting, before any google call', async (t) => {
  const c = await runPrep(t, { placeholders: true, themes: THEMES });
  await assert.rejects(c.run(), /guard "keyword-set" stopped the run[\s\S]*calendarKeyword/);
  assert.deepEqual(c.spawned, []);

  // Keyword filled, folder still a placeholder.
  const d = await runPrep(t, { themes: THEMES });
  editGraph(d.dir, (g) => { g.nodes.find((n) => n.id === 'settings').config.fields.minutesFolderId = 'CHANGE-ME-FOLDER-ID'; });
  const again = await load(d.root, 'meeting-prep', { spawned: d.spawned, sent: d.sent, answer: () => PLAN });
  await assert.rejects(execute(again.workflow, again.bodies, event('e-2'), 'r-2'), /guard "folder-set" stopped the run[\s\S]*minutesFolderId/);
  assert.deepEqual(d.spawned, []);
  assert.equal(d.sent.length, 0);
});

test('a theme rule other than once-per-calendar-month is refused by name', async (t) => {
  const c = await runPrep(t, { themes: THEMES });
  editGraph(c.dir, (g) => { g.nodes.find((n) => n.id === 'settings').config.fields.themesMonthRule = 'replaced-monthly'; });
  const again = await load(c.root, 'meeting-prep', { spawned: c.spawned, sent: c.sent, answer: () => PLAN });
  await assert.rejects(execute(again.workflow, again.bodies, event('e-1'), 'r-1'), /guard "rule-known" stopped the run[\s\S]*themesMonthRule[\s\S]*replaced-monthly/);
  assert.deepEqual(c.spawned, []);
});

test('a meeting already prepared is not drafted again, even on another day and with another answer', async (t) => {
  const c = await runPrep(t, { themes: THEMES });
  await c.run('e-1');
  const drafts = () => c.spawned.filter((s) => s.command === 'gmail-draft').length;
  assert.equal(drafts(), 1);

  // A NEW trigger event (a different day's run), same calendar event tomorrow, a different model answer.
  const second = await load(c.root, 'meeting-prep', { spawned: c.spawned, sent: c.sent, answer: () => ({ ...PLAN, theme: 'Grace' }) });
  await execute(second.workflow, second.bodies, event('e-2'), 'r-2');
  assert.equal(drafts(), 1, 'the recorded meeting stops the second run before the model');
  assert.equal(c.sent.length, 1);
  assert.equal(csv(c.dir, 'themes-used').trim().split('\n').length, 2, 'header plus one row');
});

test('an event with no attendees is refused by name, with nothing read from Drive or drafted', async (t) => {
  const c = await runPrep(t, { themes: THEMES, ctx: { spawnOpts: { events: [{ ...ELDERS, attendees: [] }] } } });
  await assert.rejects(c.run(), /guard "has-attendees" stopped the run[\s\S]*Elders Meeting/);
  assert.deepEqual(c.spawned.map((s) => s.command), ['calendar-list']);
});

test('a minutes folder with no Google Docs still prepares, and the model is told the folder was empty', async (t) => {
  const c = await runPrep(t, { themes: THEMES, ctx: { spawnOpts: { files: [FILES[1]] } } });
  await c.run();
  assert.equal(c.spawned.some((s) => s.command === 'docs-get'), false);
  assert.match(c.asked[0], /PREVIOUS MINUTES[^\n]*\n\[\]/);
  assert.equal(c.spawned.at(-1).command, 'gmail-draft');
});

test('the host refuses gmail-send even if asked', async (t) => {
  const c = await runPrep(t, { themes: THEMES });
  await c.run();
  await assert.rejects(c.loaded.caps.google('gmail-send', []), /gmail-send/);
  assert.equal(c.spawned.some((s) => s.command === 'gmail-send'), false);
});

test('plan-automation.js shows the draft, the tables and the read-only agent, and no send', (t) => {
  const { root } = seedPrep(t);
  const run = spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'plan-automation.js'), 'meeting-prep'], {
    cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: root },
  });
  assert.equal(run.status, 0, `plan-automation.js failed:\n${run.stderr}`);
  assert.match(run.stdout, /WRITE\s+google-all gmail-draft/);
  assert.doesNotMatch(run.stdout, /gmail-send/);
  assert.doesNotMatch(run.stdout, /WRITE\s+google-all (calendar-create|calendar-update|calendar-delete)/);
});

// ------------------------------------------------------------ board-call-for-items

function seedBoard(t) {
  const root = makeRoot(t, 'board-call');
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'board-call-for-items' });
  return { root, dir: resolveAutomationSplitDir(root, 'board-call-for-items') };
}

test('board-call-for-items drafts once to board@example.org, notifies once, and at most once per event', async (t) => {
  const { root, dir } = seedBoard(t);
  assert.ok(fs.existsSync(path.join(dir, 'templates', 'call-for-items.md')));
  assert.ok(fs.existsSync(path.join(dir, 'rules', 'README.md')));
  const ctx = { spawned: [], sent: [], answer: () => ({}) };
  const first = await load(root, 'board-call-for-items', ctx);
  const uses = new Set(first.definition.uses);
  for (const need of ['google:gmail-draft', 'notify', 'state', 'file:read']) assert.ok(uses.has(need), `uses must include ${need}`);
  for (const no of ['google:gmail-send', 'file:write', 'llm:pi', 'agent:pi']) assert.equal(uses.has(no), false, `uses must not include ${no}`);

  await execute(first.workflow, first.bodies, event('tue-1'), 'r-1');
  await runSuccessCallbacks(first.callbacks);
  assert.deepEqual(ctx.spawned.map((s) => s.command), ['gmail-draft']);
  const draft = ctx.spawned[0].args;
  assert.equal(flag(draft, 'account'), MAILBOX);
  assert.equal(flag(draft, 'to'), 'board@example.org');
  assert.equal(flag(draft, 'subject'), 'Agenda items for the September 2026 board meeting');
  assert.match(flag(draft, 'body'), /^Dear Board members,\n\nThe next board meeting is coming up\. Please reply[\s\S]*agenda for September 2026,/);
  assert.equal(ctx.sent.length, 1);

  // The same trigger event again (a retry): no second draft, no second message.
  const second = await load(root, 'board-call-for-items', ctx);
  await execute(second.workflow, second.bodies, event('tue-1'), 'r-2');
  assert.equal(ctx.spawned.length, 1, 'the write is at most once per event');
  assert.equal(ctx.sent.length, 1);
});

test('board-call-for-items refuses a recipient that is not an address, before any google call', async (t) => {
  const { root, dir } = seedBoard(t);
  editGraph(dir, (g) => { g.nodes.find((n) => n.id === 'settings').config.fields.draftTo = 'the board'; });
  const ctx = { spawned: [], sent: [], answer: () => ({}) };
  const loaded = await load(root, 'board-call-for-items', ctx);
  await assert.rejects(execute(loaded.workflow, loaded.bodies, event('tue-1'), 'r-1'), /guard "draft-to-set" stopped the run[\s\S]*the board/);
  assert.deepEqual(ctx.spawned, []);
});

test('plan-automation.js on board-call-for-items shows one draft write and no send', (t) => {
  const { root } = seedBoard(t);
  const run = spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'plan-automation.js'), 'board-call-for-items'], {
    cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: root },
  });
  assert.equal(run.status, 0, `plan-automation.js failed:\n${run.stderr}`);
  assert.match(run.stdout, /WRITE\s+google-all gmail-draft/);
  assert.doesNotMatch(run.stdout, /gmail-send/);
});
