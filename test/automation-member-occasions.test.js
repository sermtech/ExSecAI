/**
 * `member-occasions` through the REAL host: the copier, the loader, real capability wrappers (declaration
 * enforced), the real table store (CSV bytes asserted on disk), the real notify ledger and the
 * `plan-automation.js` CLI against a throwaway data root. Faked: the model (canned JSON derived from the
 * prompt), the google CLI (fake spawn), Telegram. Never the real google CLI, never the live data root.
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
import { createNodeEnv, runSuccessCallbacks } from '../scripts/supervisor/automation-node-env.js';
import { declaredActions } from '../scripts/automation/src/graph/define.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = 'member-occasions';
const MAILBOX = 'professor@example.invalid';
const VOICE_TEXT = 'He signs off with his first name on its own line.';
const CRLF = '\r\n';
const MEMBERS_HEADER = `name,email,birthday,anniversary,member_since${CRLF}`;
const COMMS_HEADER = `date,name,email,occasion,channel,subject,message${CRLF}`;

/** A data root holding a COPY of the template, the voice profile and (optionally) member rows. */
function seed(t, { rows = null, voice = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'member-occ-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'MEMORY', 'voice'), { recursive: true });
  if (voice) fs.writeFileSync(path.join(root, 'MEMORY', 'voice', 'email-voice.md'), VOICE_TEXT);
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
  }));
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: 'approval_required' } }));
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: TEMPLATE });
  const dir = resolveAutomationSplitDir(root, TEMPLATE);
  if (rows !== null) fs.writeFileSync(path.join(dir, 'data', 'members.csv'), MEMBERS_HEADER + rows.map((r) => r + CRLF).join(''));
  return { root, dir };
}

function fakeSpawn(spawned) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    const command = argv[i + 1];
    spawned.push({ command, args: argv.slice(i + 2) });
    const data = command === 'gmail-search' ? { messages: [{ id: 'h1', from: 'x', subject: 'Earlier note', snippet: 'thanks for the visit' }], nextPageToken: null }
      : command === 'gmail-draft' ? { draftId: `d-${spawned.length}`, messageId: 'msg-1' }
        : {};
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => { child.stdout.emit('data', JSON.stringify({ status: 'success', data })); child.emit('close', 0); });
    return child;
  };
}

const NOW = '2026-09-28T16:00:00.000Z'; // 12:00 in New York

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Names the occasion the way the prompt asks: whichever of the row's dates has today's month and day. */
function fakeModel(asked) {
  return {
    ask: async (prompt) => {
      asked.push(prompt);
      const row = JSON.parse(/THE MEMBER[^\n]*\n(\{[^}]*\})/.exec(prompt)[1]);
      const today = /Today is (\d{4})-(\d\d)-(\d\d)\./.exec(prompt);
      const monthDay = (v) => {
        if (v === '') return null;
        const us = /^(\d\d)\/(\d\d)\/\d{4}$/.exec(v);
        return us ? `${us[1]}-${us[2]}` : v.slice(5, 10);
      };
      const todayMd = `${today[2]}-${today[3]}`;
      const hit = (v) => {
        const m = monthDay(v);
        return m === todayMd || (m === '02-29' && todayMd === '02-28' && !isLeap(Number(today[1])));
      };
      const occasion = hit(row.birthday) ? 'birthday' : hit(row.anniversary) ? 'wedding-anniversary' : 'membership-anniversary';
      return JSON.stringify({ occasion, subject: `Happy ${occasion}, ${row.name}`, message: `Dear ${row.name}, God bless you today.` });
    },
    choose: async (_p, choices) => ({ choice: choices[0], why: 'first' }),
  };
}

async function load(root, spawned, sent, asked = [], now = NOW) {
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  const makeCaps = (definition) => ({
    ...createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: path.join(root, 'runs', 'r1'), memoryDir: path.join(root, 'MEMORY'), account: MAILBOX,
      declared: declaredActions(definition), automationId: definition.id,
      spawnFn: fakeSpawn(spawned),
      sendImpl: async (_chatId, text) => { sent.push(text); },
    }),
    llm: fakeModel(asked),
  });
  const { nodeEnv, callbacks } = createNodeEnv({ runDir: 'AUTOMATIONS/member-occasions/runs/r1/work', timeZone: 'America/New_York', now: () => new Date(now) });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: TEMPLATE, makeCaps, nodeEnv });
  return { ...loaded, callbacks };
}

const tick = (id = 'e-1', at = NOW) => ({ id, at, payload: { type: 'schedule' } });
const csv = (dir, table) => fs.readFileSync(path.join(dir, 'data', `${table}.csv`), 'utf8');
const argOf = (args, flag) => args[args.indexOf(flag) + 1];

test('member-occasions copies WITHOUT bodies.ts, WITH its rules and header-only tables, and derives uses with no send and no file write', async (t) => {
  const { root, dir } = seed(t);
  assert.equal(fs.existsSync(path.join(dir, 'bodies.ts')), false, 'typed nodes only');
  for (const f of ['rules/message.md', 'rules/README.md', 'data/members.csv', 'data/communications.csv']) {
    assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), fs.readFileSync(path.join(TEMPLATES_DIR, TEMPLATE, f), 'utf8'), f);
  }
  assert.equal(csv(dir, 'members'), MEMBERS_HEADER, 'the members table ships with a header only');
  assert.equal(csv(dir, 'communications'), COMMS_HEADER);
  const { definition } = await load(root, [], []);
  const uses = new Set(definition.uses);
  for (const need of ['table:members', 'table:communications', 'google:gmail-search', 'google:gmail-draft', 'llm:pi', 'notify', 'state', 'file:read']) {
    assert.ok(uses.has(need), `effective uses must include ${need}, got ${[...uses].join(', ')}`);
  }
  assert.equal(uses.has('google:gmail-send'), false);
  assert.equal(uses.has('file:write'), false);
});

test('a member whose member_since anniversary is TODAY (MM/dd/yyyy) is drafted, logged and announced; blank dates and other members are left alone', async (t) => {
  const rows = [
    'Ann Lee,ann@x.org,,,09/28/2001', // blank birthday and anniversary, membership anniversary today
    'Bob Roe,bob@x.org,1970-03-01,,05/05/1999', // nothing today
    'Cy Poe,cy@x.org,,,', // no dates at all
  ];
  const { root, dir } = seed(t, { rows });
  const spawned = [];
  const sent = [];
  const asked = [];
  const { workflow, bodies, callbacks } = await load(root, spawned, sent, asked);
  const result = await execute(workflow, bodies, tick(), 'r-1');
  await runSuccessCallbacks(callbacks);

  assert.deepEqual(spawned.map((s) => s.command), ['gmail-search', 'gmail-draft']);
  assert.equal(argOf(spawned[0].args, '--query'), '(from:ann@x.org OR to:ann@x.org) newer_than:365d');
  const draft = spawned[1].args;
  assert.equal(argOf(draft, '--to'), 'ann@x.org');
  assert.equal(argOf(draft, '--subject'), 'Happy membership-anniversary, Ann Lee');
  assert.equal(argOf(draft, '--body'), 'Dear Ann Lee, God bless you today.');
  assert.equal(argOf(draft, '--account'), MAILBOX);
  assert.equal(
    csv(dir, 'communications'),
    `${COMMS_HEADER}2026-09-28,Ann Lee,ann@x.org,membership-anniversary,email-draft,"Happy membership-anniversary, Ann Lee","Dear Ann Lee, God bless you today."${CRLF}`,
  );
  assert.equal(csv(dir, 'members'), MEMBERS_HEADER + rows.map((r) => r + CRLF).join(''), 'the members table is never written');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /1 member\(s\) today/);
  assert.match(sent[0], /Ann Lee \(membership-anniversary\): draft d-2 staged to ann@x\.org\./);
  assert.match(sent[0], /Dear Ann Lee, God bless you today\./);
  assert.equal(result.outcomes.digest, 'ok');

  // The model is told all three dates and today, and shown his voice and the rules file.
  assert.equal(asked.length, 1);
  assert.match(asked[0], /Today is 2026-09-28\./);
  assert.match(asked[0], /"birthday": "",\s+"anniversary": "",\s+"member_since": "09\/28\/2001"/);
  assert.ok(asked[0].includes(VOICE_TEXT));
  assert.ok(asked[0].includes('Never invent a family member'), 'rules/message.md is read in');
  assert.ok(asked[0].includes('Earlier note'), 'the mail history is in the evidence');
  assert.equal(spawned.some((s) => s.command === 'gmail-send'), false);
});

test('a member with NO email is not drafted and gets no history search, but is listed with the message and logged as manual', async (t) => {
  const { root, dir } = seed(t, { rows: ['Dee Fox,,03/14/1980,,'] });
  const spawned = [];
  const sent = [];
  const now = '2026-03-14T16:00:00.000Z';
  const { workflow, bodies, callbacks } = await load(root, spawned, sent, [], now);
  await execute(workflow, bodies, tick('e-9', now), 'r-1');
  await runSuccessCallbacks(callbacks);
  assert.deepEqual(spawned, [], 'no gmail-search (nobody to search for) and no gmail-draft');
  assert.equal(csv(dir, 'communications'), `${COMMS_HEADER}2026-03-14,Dee Fox,,birthday,manual,"Happy birthday, Dee Fox","Dear Dee Fox, God bless you today."${CRLF}`);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Dee Fox \(birthday\): NO EMAIL ADDRESS, nothing drafted\. Paste into WhatsApp or SMS:\nDear Dee Fox, God bless you today\./);
});

test('one run with an emailed member and a member without: both are handled, in one message', async (t) => {
  const { root, dir } = seed(t, { rows: ['Ann Lee,ann@x.org,,,09/28/2001', 'Dee Fox,,1980-09-28,,'] });
  const spawned = [];
  const sent = [];
  const { workflow, bodies, callbacks } = await load(root, spawned, sent);
  await execute(workflow, bodies, tick(), 'r-1');
  await runSuccessCallbacks(callbacks);
  assert.equal(spawned.filter((s) => s.command === 'gmail-draft').length, 1, 'only the member with an address');
  assert.equal(csv(dir, 'communications').trim().split(CRLF).length, 3, 'header plus one line each');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /2 member\(s\) today/);
  assert.match(sent[0], /Ann Lee/);
  assert.match(sent[0], /Dee Fox/);
});

test('a Feb 29 birthday fires on Feb 28 in a non-leap year, on Feb 29 in a leap year, and not on Feb 28 in a leap year', async (t) => {
  const cases = [
    ['2027-02-28T17:00:00.000Z', true, 'Feb 28 2027 (not a leap year)'],
    ['2027-03-01T17:00:00.000Z', false, 'Mar 1 2027'],
    ['2028-02-28T17:00:00.000Z', false, 'Feb 28 2028 (leap year: the real day is tomorrow)'],
    ['2028-02-29T17:00:00.000Z', true, 'Feb 29 2028'],
  ];
  for (const [now, expectDraft, label] of cases) {
    const { root, dir } = seed(t, { rows: ['Eve Ray,eve@x.org,02/29/2000,,'] });
    const spawned = [];
    const sent = [];
    const { workflow, bodies, callbacks } = await load(root, spawned, sent, [], now);
    await execute(workflow, bodies, tick(`e-${now}`, now), 'r-1');
    await runSuccessCallbacks(callbacks);
    assert.equal(spawned.some((s) => s.command === 'gmail-draft'), expectDraft, label);
    assert.equal(sent.length, expectDraft ? 1 : 0, label);
    assert.equal(csv(dir, 'communications').trim().split(CRLF).length, expectDraft ? 2 : 1, label);
  }
});

test('nobody has an occasion today: NOTHING happens -- no google call, no message, no log line', async (t) => {
  const { root, dir } = seed(t, { rows: ['Bob Roe,bob@x.org,1970-03-01,,05/05/1999'] });
  const spawned = [];
  const sent = [];
  const asked = [];
  const { workflow, bodies, callbacks } = await load(root, spawned, sent, asked);
  const result = await execute(workflow, bodies, tick(), 'r-1');
  await runSuccessCallbacks(callbacks);
  assert.deepEqual(spawned, []);
  assert.deepEqual(asked, []);
  assert.deepEqual(sent, []);
  assert.equal(csv(dir, 'communications'), COMMS_HEADER);
  assert.notEqual(result.outcomes.digest, 'ok');
});

test('an EMPTY members table (the shipped state) is a quiet morning, not an error', async (t) => {
  const { root } = seed(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies } = await load(root, spawned, sent);
  await execute(workflow, bodies, tick(), 'r-1');
  assert.deepEqual([spawned, sent], [[], []]);
});

test('a non-blank date that is not a date STOPS the run naming the value, before any draft; a missing members table fails by path', async (t) => {
  const bad = seed(t, { rows: ['Ann Lee,ann@x.org,soon,,09/28/2001'] });
  const spawned = [];
  const sent = [];
  const first = await load(bad.root, spawned, sent);
  await assert.rejects(execute(first.workflow, first.bodies, tick(), 'r-1'), /"soon"/);
  assert.deepEqual([spawned, sent], [[], []]);

  const gone = seed(t);
  fs.rmSync(path.join(gone.dir, 'data', 'members.csv'));
  const second = await load(gone.root, [], []);
  await assert.rejects(execute(second.workflow, second.bodies, tick(), 'r-1'), /members/);
});

test('a missing voice profile fails the run by name and drafts nothing', async (t) => {
  const { root } = seed(t, { rows: ['Ann Lee,ann@x.org,,,09/28/2001'], voice: false });
  const spawned = [];
  const sent = [];
  const { workflow, bodies } = await load(root, spawned, sent);
  await assert.rejects(execute(workflow, bodies, tick(), 'r-1'), /file "\/MEMORY\/voice\/email-voice\.md" could not be read/);
  assert.equal(spawned.some((s) => s.command === 'gmail-draft'), false);
  assert.equal(sent.length, 0);
});

test('the same tick again drafts once: the draft is at-most-once per trigger', async (t) => {
  const { root } = seed(t, { rows: ['Ann Lee,ann@x.org,,,09/28/2001'] });
  const spawned = [];
  const sent = [];
  const first = await load(root, spawned, sent);
  await execute(first.workflow, first.bodies, tick(), 'r-1');
  await runSuccessCallbacks(first.callbacks);
  const second = await load(root, spawned, sent);
  await execute(second.workflow, second.bodies, tick(), 'r-2');
  assert.equal(spawned.filter((s) => s.command === 'gmail-draft').length, 1);
  assert.equal(sent.length, 1, 'and the message is once-per-key');
});

test('plan-automation.js against a temp data root shows the draft, the table writes and no send', async (t) => {
  const { root } = seed(t);
  const run = spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'plan-automation.js'), TEMPLATE], {
    cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: root },
  });
  assert.equal(run.status, 0, `plan-automation.js failed:\n${run.stderr}`);
  assert.match(run.stdout, /WRITE\s+google-all gmail-draft/);
  assert.match(run.stdout, /TABLE\s+communications/);
  assert.doesNotMatch(run.stdout, /gmail-send/);
});

test('the same member a YEAR later is announced again: the once-per-key ledger must not swallow an identical message', async (t) => {
  const { root } = seed(t, { rows: ['Ann Lee,ann@x.org,,,09/28/2001'] });
  const spawned = [];
  const sent = [];
  for (const [year, runId] of [['2026', 'r-1'], ['2027', 'r-2']]) {
    const now = `${year}-09-28T16:00:00.000Z`;
    const loaded = await load(root, spawned, sent, [], now);
    await execute(loaded.workflow, loaded.bodies, tick(`e-${year}`, now), runId);
    await runSuccessCallbacks(loaded.callbacks);
  }
  assert.equal(sent.length, 2, 'two years, two messages');
  assert.match(sent[1], /2027-09-28/);
});
