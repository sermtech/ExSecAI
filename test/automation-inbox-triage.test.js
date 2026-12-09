/**
 * `inbox-triage` through the REAL host: the copier, the loader, the effective
 * `uses`, real capability wrappers (declaration enforced, real state file) and
 * the `plan-automation.js` CLI against a throwaway data root.
 *
 * The behavioural equivalence with `priority-inbox` is in
 * `scripts/automation/test/inbox-triage.test.ts`; this file proves the parts only
 * the host can show. Never a real model, never the real google CLI, never the
 * live data root.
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
const TEMPLATE = 'inbox-triage';
const CALENDAR = 'proposed-cal@group.calendar.google.com';
const MAILBOX = 'owner@example.com';

const LINDA = { id: 'm1', threadId: 't1', from: 'Linda Jones <lj.jones7@example.net>', subject: 'Speaker', date: 'Fri', snippet: 's' };
const event = (id, messages) => ({ id, at: '2026-09-16T12:00:00.000Z', payload: { type: 'email', messages } });

const VOICE_TEXT = 'He signs off with his name on its own line.';

/**
 * A temp data root holding a COPY of the template, the calendar filled in the way a
 * person would and his voice profile where priority-inbox reads it. `placeholder`
 * keeps the shipped calendar id; `voice: false` leaves the profile out.
 */
function seed(t, { placeholder = false, voice = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-triage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'MEMORY', 'voice'), { recursive: true });
  if (voice) fs.writeFileSync(path.join(root, 'MEMORY', 'voice', 'email-voice.md'), VOICE_TEXT);
  // A channel that is switched on, or the notify capability reports telegram-disabled and sends nothing.
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
  }));
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: 'approval_required' } }));
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: TEMPLATE });
  const dir = resolveAutomationSplitDir(root, TEMPLATE);
  // Nothing is copied by hand: the copier brings rules/ along with graph.json.
  if (!placeholder) {
    const graphFile = path.join(dir, 'graph.json');
    const graph = JSON.parse(fs.readFileSync(graphFile, 'utf8'));
    graph.nodes.find((n) => n.id === 'settings').config.fields.calendarId = CALENDAR;
    fs.writeFileSync(graphFile, JSON.stringify(graph, null, 2), 'utf8');
  }
  return root;
}

function fakeSpawn(spawned) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    const command = argv[i + 1];
    spawned.push({ command, args: argv.slice(i + 2) });
    const data = command === 'gmail-thread' ? { threadId: 't1', subject: 'Speaker', messageCount: 1, messages: [{ id: 'x', from: 'y', date: 'd', subject: 'Speaker', body: 'b' }] }
      : command === 'gmail-search' ? { messages: [], nextPageToken: null }
        : command === 'gmail-draft' ? { draftId: 'd-1', messageId: 'msg-1' }
          : { id: 'ev-1', summary: 'Call', htmlLink: 'https://calendar.example/ev-1', start: '2026-09-18T14:00:00-04:00', end: '2026-09-18T15:00:00-04:00' };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => { child.stdout.emit('data', JSON.stringify({ status: 'success', data })); child.emit('close', 0); });
    return child;
  };
}

async function load(root, spawned, sent) {
  const stableDir = path.join(root, 'stable');
  fs.mkdirSync(stableDir, { recursive: true });
  let caps;
  const makeCaps = (definition) => {
    const built = createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: path.join(root, 'runs', 'r1'), memoryDir: path.join(root, 'MEMORY'), account: MAILBOX,
      declared: declaredActions(definition), automationId: definition.id,
      spawnFn: fakeSpawn(spawned),
      sendImpl: async (_chatId, text) => { sent.push(text); },
    });
    // The model is the one thing faked whole: what is under test is that the loader wired it.
    caps = {
      ...built,
      llm: {
        ask: async (prompt) => JSON.stringify(prompt.startsWith('Write the triage')
          ? { summary: 'Asks you to confirm.', reply: 'Confirmed.', event: { title: 'Call', start: '2026-09-18T14:00:00' } }
          : 'x'),
        choose: async (_p, choices) => ({ choice: choices[0], why: 'first' }),
      },
    };
    return caps;
  };
  const { nodeEnv, callbacks } = createNodeEnv({ runDir: 'runs/r1' });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: TEMPLATE, makeCaps, nodeEnv });
  return { ...loaded, caps, callbacks };
}

test('inbox-triage copies without a bodies.ts but WITH its rules, and loads through the real loader with derived uses', async (t) => {
  const root = seed(t);
  const dir = resolveAutomationSplitDir(root, TEMPLATE);
  assert.equal(fs.existsSync(path.join(dir, 'bodies.ts')), false, 'typed nodes only: no code copied');
  assert.equal(
    fs.readFileSync(path.join(dir, 'rules', 'important.md'), 'utf8'),
    fs.readFileSync(path.join(TEMPLATES_DIR, TEMPLATE, 'rules', 'important.md'), 'utf8'),
    'the copier brought the rules folder along',
  );
  assert.equal(fs.existsSync(path.join(dir, 'rules', 'voice.md')), false, 'no shipped voice fallback');
  const { definition } = await load(root, [], []);
  const uses = new Set(definition.uses);
  for (const need of ['google:gmail-thread', 'google:gmail-search', 'google:gmail-read', 'google:gmail-draft', 'google:calendar-create', 'llm:pi', 'notify', 'state', 'file:read']) {
    assert.ok(uses.has(need), `effective uses must include ${need}, got ${[...uses].join(', ')}`);
  }
  assert.equal(uses.has('google:gmail-send'), false);
  assert.equal(uses.has('file:write'), false);
});

test('a run through the real loader and capabilities drafts, proposes, notifies once, and the host refuses gmail-send', async (t) => {
  const root = seed(t);
  const spawned = [];
  const sent = [];
  const { workflow, bodies, caps, callbacks } = await load(root, spawned, sent);

  const result = await execute(workflow, bodies, event('e-1', [LINDA]), 'r-1');
  await runSuccessCallbacks(callbacks);

  assert.deepEqual(spawned.map((s) => s.command), ['gmail-thread', 'gmail-search', 'gmail-search', 'gmail-draft', 'calendar-create']);
  const draft = spawned.find((s) => s.command === 'gmail-draft').args;
  assert.equal(draft[draft.indexOf('--thread-id') + 1], 't1');
  assert.equal(draft[draft.indexOf('--in-reply-to') + 1], 'm1');
  assert.equal(draft[draft.indexOf('--subject') + 1], 'Re: Speaker');
  assert.equal(draft[draft.indexOf('--to') + 1], 'lj.jones7@example.net', 'the bare address, not the From header');
  assert.equal(draft[draft.indexOf('--account') + 1], MAILBOX);
  const searches = spawned.filter((s) => s.command === 'gmail-search').map((s) => s.args[s.args.indexOf('--query') + 1]);
  assert.deepEqual(searches, ['from:lj.jones7@example.net newer_than:30d', 'from:me to:lj.jones7@example.net'], 'history, then the sent-mail samples (the shared library function)');
  const cal = spawned.find((s) => s.command === 'calendar-create').args;
  assert.equal(cal[cal.indexOf('--calendar-id') + 1], CALENDAR);
  assert.equal(cal[cal.indexOf('--end') + 1], '2026-09-18T15:00:00', 'the end is computed from the start');
  assert.match(cal[cal.indexOf('--description') + 1], /from mail in owner@example\.com: Speaker/);
  assert.equal(result.outcomes['digest'], 'ok');
  assert.equal(sent.length, 1);

  await assert.rejects(caps.google('gmail-send', []), /gmail-send/);
  assert.equal(spawned.some((s) => s.command === 'gmail-send'), false);
});

test('the seen set and the once-ledgers persist in the real state file: the same event again does nothing', async (t) => {
  const root = seed(t);
  const spawned = [];
  const sent = [];
  const first = await load(root, spawned, sent);
  await execute(first.workflow, first.bodies, event('e-1', [LINDA]), 'r-1');
  await runSuccessCallbacks(first.callbacks);
  const before = spawned.length;

  const second = await load(root, spawned, sent);
  await execute(second.workflow, second.bodies, event('e-1', [LINDA]), 'r-2');
  assert.equal(spawned.length, before, 'no google call at all on the second run');
  assert.equal(sent.length, 1);
  const state = JSON.parse(fs.readFileSync(path.join(root, 'stable', 'automation-state.json'), 'utf8'));
  assert.deepEqual(state.newOnly.fresh, ['m1']);
  assert.ok(state.once.draft.length === 1 && state.once['make-event'].length === 1);
});

test('plan-automation.js against a temp data root shows the draft and the calendar write, and no send', async (t) => {
  const root = seed(t);
  const run = spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'plan-automation.js'), TEMPLATE], {
    cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: root },
  });
  assert.equal(run.status, 0, `plan-automation.js failed:\n${run.stderr}`);
  assert.match(run.stdout, /WRITE\s+google-all gmail-draft/);
  assert.match(run.stdout, /WRITE\s+google-all calendar-create/);
  assert.doesNotMatch(run.stdout, /gmail-send/);
  assert.doesNotMatch(run.stdout, /WRITE\s+google-all (calendar-delete|calendar-update)/);
});

test('through the real loader and capabilities the voice comes from MEMORY/voice/email-voice.md under the data root', async (t) => {
  const root = seed(t);
  const asked = [];
  const { workflow, bodies, caps } = await load(root, [], []);
  const ask = caps.llm.ask;
  caps.llm.ask = async (prompt, opts) => { asked.push(prompt); return ask(prompt, opts); };
  await execute(workflow, bodies, event('e-1', [LINDA]), 'r-1');
  assert.ok(asked.some((p) => p.startsWith('Write the triage') && p.includes(VOICE_TEXT)));
});

test('a missing voice profile fails the run by name through the real capabilities, and drafts nothing', async (t) => {
  const root = seed(t, { voice: false });
  const spawned = [];
  const sent = [];
  const { workflow, bodies } = await load(root, spawned, sent);
  await assert.rejects(execute(workflow, bodies, event('e-1', [LINDA]), 'r-1'), /file "\/MEMORY\/voice\/email-voice\.md" could not be read/);
  assert.equal(spawned.some((s) => s.command === 'gmail-draft'), false);
  assert.equal(sent.length, 0);
});

test('the shipped placeholder calendar stops a run through the real loader before any google call', async (t) => {
  const root = seed(t, { placeholder: true });
  const spawned = [];
  const sent = [];
  const { workflow, bodies } = await load(root, spawned, sent);
  await assert.rejects(execute(workflow, bodies, event('e-1', [LINDA]), 'r-1'), /guard "calendar-ok" stopped the run/);
  assert.deepEqual(spawned, []);
  assert.equal(sent.length, 0);
});
