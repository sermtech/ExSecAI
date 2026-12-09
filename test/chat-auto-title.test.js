/**
 * Auto-titles (docs/plans/2026-11-06-chat-nav-findability.md AC15, AC16).
 *
 * 96 of 109 live chats had no title, so the navigator named them by their first
 * message and many read alike. lib/chat-auto-title.js names an untitled chat in
 * 2-4 words once it has a reply, with ONE model call, for both chat kinds. A user
 * rename always wins, including one that lands while the call is in flight.
 * The model is faked at `ask`; no provider is ever called here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createChatAutoTitler, sanitizeTitle, titlePrompt } from '../scripts/dashboard/server/lib/chat-auto-title.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import {
  createAgentChat, appendAgentEvent, readAgentChat, updateAgentChat, agentChatTitle,
} from '../scripts/dashboard/server/lib/agent-store.js';
import { createLlmRunner } from '../scripts/supervisor/automation-llm.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function env() {
  const root = tmp('auto-title-root-');
  const wsDir = tmp('auto-title-ws-');
  const wsManager = { get: (id) => (id === 'ws1' ? { id, name: 'One', directory: wsDir } : null) };
  return { root, wsDir, wsManager };
}

function generalChat(root, { replied = true, title = null, titleSource } = {}) {
  const messages = [{ id: 'msg-1', role: 'user', content: 'Please read my memories and plan the Weekend program for Saturday' }];
  if (replied) messages.push({ id: 'msg-2', role: 'assistant', content: 'Here is a draft order of service for Saturday...' });
  return chatStore.createChat(root, { backend: 'pi', messages, title, ...(titleSource ? { titleSource } : {}) });
}

function workspaceChat(wsDir, { replied = true } = {}) {
  const chat = createAgentChat(wsDir, { backend: 'claude-code' });
  appendAgentEvent(wsDir, chat.id, { type: 'user_message', text: 'find the shared spreadsheet for Lakeside' });
  if (replied) appendAgentEvent(wsDir, chat.id, { type: 'assistant_message', text: 'Found it: Lakeside roster.xlsx in Drive.' });
  return chat;
}

// --- sanitize -------------------------------------------------------------

test('sanitizeTitle: first line, no quotes, no trailing punctuation, no "Title:", capped at a word', () => {
  assert.equal(sanitizeTitle('"Weekend program plan."\n\nThis names the chat.'), 'Weekend program plan');
  assert.equal(sanitizeTitle('Title: **Lakeside sheet**!'), 'Lakeside sheet');
  assert.equal(sanitizeTitle('  `Insurance check`  '), 'Insurance check');
  const long = sanitizeTitle('Comprehensive quarterly financial reconciliation and budgeting overview');
  assert.ok(long.length <= 40, long);
  assert.ok(!long.endsWith(' '));
  assert.equal(sanitizeTitle('   '), null);
  assert.equal(sanitizeTitle('""'), null);
});

test('titlePrompt asks for 2-4 words and carries both sides of the first exchange, bounded', () => {
  const p = titlePrompt({ user: 'u'.repeat(5000), assistant: 'a'.repeat(5000) });
  assert.match(p, /2 to 4 words/);
  assert.ok(p.length < 2500, `prompt is bounded (${p.length})`);
});

// --- General chats --------------------------------------------------------

test('general: an untitled chat with a reply is titled once, auto-llm, and onTitled fires', async () => {
  const e = env();
  const c = generalChat(e.root);
  const prompts = [];
  const titled = [];
  const t = createChatAutoTitler({
    dataRoot: e.root, wsManager: e.wsManager, delayMs: 0,
    ask: async (p) => { prompts.push(p); return 'Weekend program plan'; },
    onTitled: (ref, title) => titled.push([ref.chatId, title]),
  });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'titled');
  const after = chatStore.loadChat(e.root, c.id);
  assert.deepEqual([after.title, after.titleSource], ['Weekend program plan', 'auto-llm']);
  assert.deepEqual(titled, [[c.id, 'Weekend program plan']]);
  assert.match(prompts[0], /Weekend program/);
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'skipped', 'never twice');
  assert.equal(prompts.length, 1);
});

test('general: no reply yet = no call and NOT spent (the turn end asks again); a user title is never touched', async () => {
  const e = env();
  const fresh = generalChat(e.root, { replied: false });
  const named = generalChat(e.root, { title: 'Taxes 2026', titleSource: 'user' });
  let calls = 0;
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: async () => { calls++; return 'X y'; } });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: fresh.id }), 'skipped');
  assert.equal(await t.consider({ workspaceId: 'general', chatId: named.id }), 'skipped');
  assert.equal(calls, 0);
  chatStore.appendMessage(e.root, fresh.id, { id: 'msg-9', role: 'assistant', content: 'done' });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: fresh.id }), 'titled');
  assert.equal(chatStore.loadChat(e.root, named.id).title, 'Taxes 2026');
});

test('general: a rename that lands WHILE the call runs wins', async () => {
  const e = env();
  const c = generalChat(e.root);
  let release;
  const t = createChatAutoTitler({
    dataRoot: e.root, wsManager: e.wsManager, delayMs: 0,
    ask: () => new Promise((r) => { release = r; }),
  });
  const pending = t.consider({ workspaceId: 'general', chatId: c.id });
  await sleep(5);
  chatStore.renameChat(e.root, c.id, 'My own name');
  release('Model name here');
  assert.equal(await pending, 'skipped');
  const after = chatStore.loadChat(e.root, c.id);
  assert.deepEqual([after.title, after.titleSource], ['My own name', 'user']);
});

test('a failed call leaves the chat untitled, logs ONE line and is not retried', async () => {
  const e = env();
  const c = generalChat(e.root);
  const logs = [];
  let calls = 0;
  const t = createChatAutoTitler({
    dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, log: (m) => logs.push(m),
    ask: async () => { calls++; throw new Error('provider down'); },
  });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'failed');
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'skipped');
  assert.equal(calls, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /provider down/);
  assert.equal(chatStore.loadChat(e.root, c.id).title, null);
});

test('an answer that sanitizes to nothing is a failure, not an empty title', async () => {
  const e = env();
  const c = generalChat(e.root);
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, log: () => {}, ask: async () => '""' });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'failed');
  assert.equal(chatStore.loadChat(e.root, c.id).title, null);
});

// --- workspace chats ------------------------------------------------------

test('workspace: an untitled chat with a reply is titled; the list then reports the title (no longer null)', async () => {
  const e = env();
  const c = workspaceChat(e.wsDir);
  assert.equal(agentChatTitle(readAgentChat(e.wsDir, c.id).title), null, 'starts untitled');
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: async () => 'Lakeside sheet' });
  assert.equal(await t.consider({ workspaceId: 'ws1', chatId: c.id }), 'titled');
  const rec = readAgentChat(e.wsDir, c.id);
  assert.deepEqual([agentChatTitle(rec.title), rec.titleSource], ['Lakeside sheet', 'auto-llm']);
});

test('workspace: no reply = skipped; a renamed chat is never retitled; an unknown workspace is skipped', async () => {
  const e = env();
  const fresh = workspaceChat(e.wsDir, { replied: false });
  const renamed = workspaceChat(e.wsDir);
  updateAgentChat(e.wsDir, renamed.id, { title: 'Roster' });
  let calls = 0;
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: async () => { calls++; return 'A b'; } });
  assert.equal(await t.consider({ workspaceId: 'ws1', chatId: fresh.id }), 'skipped');
  assert.equal(await t.consider({ workspaceId: 'ws1', chatId: renamed.id }), 'skipped');
  assert.equal(await t.consider({ workspaceId: 'nope', chatId: 'x' }), 'skipped');
  assert.equal(calls, 0);
  assert.equal(readAgentChat(e.wsDir, renamed.id).title, 'Roster');
});

test('workspace: a rename during the call wins', async () => {
  const e = env();
  const c = workspaceChat(e.wsDir);
  let release;
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: () => new Promise((r) => { release = r; }) });
  const pending = t.consider({ workspaceId: 'ws1', chatId: c.id });
  await sleep(5);
  updateAgentChat(e.wsDir, c.id, { title: 'Mine' });
  release('Model title');
  assert.equal(await pending, 'skipped');
  assert.equal(readAgentChat(e.wsDir, c.id).title, 'Mine');
});

// --- the trigger ----------------------------------------------------------

test('settled() debounces per chat: a burst of activity changes is ONE consider after the quiet window', async () => {
  const e = env();
  const c = generalChat(e.root);
  let calls = 0;
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 30, ask: async () => { calls++; return 'One call'; } });
  for (let i = 0; i < 6; i++) { t.settled({ workspaceId: 'general', chatId: c.id }); await sleep(5); }
  assert.equal(calls, 0, 'still inside the window');
  await sleep(80);
  assert.equal(calls, 1);
  assert.equal(chatStore.loadChat(e.root, c.id).title, 'One call');
  t.stop();
});

// --- the real runner's seams: cost banked, model from its own resolution ---

test('wired to createLlmRunner: the turn text becomes the title and its cost is banked', async () => {
  const e = env();
  const c = generalChat(e.root);
  const banked = [];
  const runner = createLlmRunner({
    dataRoot: e.root,
    makeBackend: async () => {
      const subs = new Set();
      return {
        subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
        getOrCreateSession: async () => {},
        prompt: async () => {
          for (const fn of subs) fn({ type: 'turn_end', text: 'Weekend plan', cost: 0.0004 });
          for (const fn of subs) fn({ type: 'agent_end' });
        },
        abort: async () => {},
        dispose: async () => {},
      };
    },
    bankCost: async (usd) => { banked.push(usd); },
  });
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: (p) => runner.ask(p) });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'titled');
  assert.equal(chatStore.loadChat(e.root, c.id).title, 'Weekend plan');
  assert.deepEqual(banked, [0.0004]);
});

test('a title is not activity: updatedAt is unchanged in both kinds', async () => {
  const e = env();
  const g = generalChat(e.root);
  const w = workspaceChat(e.wsDir);
  const gBefore = chatStore.loadChat(e.root, g.id).updatedAt;
  const wBefore = readAgentChat(e.wsDir, w.id).updatedAt;
  await sleep(15);
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: async () => 'Some title' });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: g.id }), 'titled');
  assert.equal(await t.consider({ workspaceId: 'ws1', chatId: w.id }), 'titled');
  assert.equal(chatStore.loadChat(e.root, g.id).updatedAt, gBefore);
  assert.equal(readAgentChat(e.wsDir, w.id).updatedAt, wBefore);
});

// --- the backfill (AC16) --------------------------------------------------

import { backfillChatTitles } from '../scripts/dashboard/server/lib/chat-auto-title.js';
import { spawnSync } from 'child_process';

function backfillEnv() {
  const e = env();
  const wsManager = { ...e.wsManager, list: () => [{ id: 'ws1', name: 'One', directory: e.wsDir }] };
  const g1 = generalChat(e.root);
  const g2 = generalChat(e.root, { replied: false });          // no reply: not a candidate
  const g3 = generalChat(e.root, { title: 'Mine', titleSource: 'user' });
  const empty = chatStore.createChat(e.root, { backend: 'pi' }); // "New chat": not a candidate
  const w1 = workspaceChat(e.wsDir);
  return { ...e, wsManager, ids: { g1: g1.id, g2: g2.id, g3: g3.id, empty: empty.id, w1: w1.id } };
}

test('backfill dry run lists exactly the untitled chats with a reply, both kinds, and calls nothing', async () => {
  const e = backfillEnv();
  let calls = 0;
  const r = await backfillChatTitles({ dataRoot: e.root, wsManager: e.wsManager, dryRun: true, ask: async () => { calls++; return 'x y'; } });
  assert.deepEqual(r.candidates.map((c) => `${c.workspaceId}/${c.chatId}`).sort(), [`general/${e.ids.g1}`, `ws1/${e.ids.w1}`].sort());
  assert.deepEqual([r.titled.length, r.failed.length, calls], [0, 0, 0]);
  assert.equal(chatStore.loadChat(e.root, e.ids.g1).title, null);
});

test('backfill titles every candidate, reports failures, and leaves the rest alone', async () => {
  const e = backfillEnv();
  const r = await backfillChatTitles({
    dataRoot: e.root, wsManager: e.wsManager, log: () => {},
    ask: async (p) => { if (p.includes('Lakeside')) throw new Error('down'); return 'Weekend plan'; },
  });
  assert.deepEqual(r.titled.map((t) => t.title), ['Weekend plan']);
  assert.equal(r.failed.length, 1);
  assert.equal(chatStore.loadChat(e.root, e.ids.g1).title, 'Weekend plan');
  assert.equal(chatStore.loadChat(e.root, e.ids.g3).title, 'Mine');
  assert.equal(agentChatTitle(readAgentChat(e.wsDir, e.ids.w1).title), null);
});

const CLI = path.join('scripts', 'backfill-chat-titles.js');
const runCli = (args) => spawnSync(process.execPath, ['--import', 'tsx/esm', CLI, ...args], {
  encoding: 'utf8', env: { ...process.env, EXSECAI_DATA_DIR: path.join(os.tmpdir(), 'no-such-root-backfill') },
});

test('CLI: --dry-run against a temp root lists the candidates as JSON and writes nothing', () => {
  const e = backfillEnv();
  fs.mkdirSync(path.join(e.root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(e.root, 'CONFIG', 'workspaces.json'), JSON.stringify({ workspaces: { ws1: { id: 'ws1', name: 'One', directory: e.wsDir, createdAt: '2026-01-01T00:00:00.000Z' } } }));
  const r = runCli([`--data-root=${e.root}`, '--dry-run', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(out.dryRun, true);
  assert.equal(out.candidates.length, 2);
  assert.equal(chatStore.loadChat(e.root, e.ids.g1).title, null);
});

test('CLI: a real run needs --data-root= AND --yes; without them it refuses with exit 2', () => {
  const e = backfillEnv();
  const noYes = runCli([`--data-root=${e.root}`]);
  assert.equal(noYes.status, 2);
  assert.match(noYes.stderr, /--yes/);
  const noRoot = runCli(['--yes']);
  assert.equal(noRoot.status, 2);
  assert.match(noRoot.stderr, /--data-root=/);
});

// Review finding M5 (2026-11-06): a chat still running (a long tool call sends no
// activity change for minutes) must not be titled from its preamble.
test('a chat that is running or queued is skipped WITHOUT spending its one attempt; once idle it is titled', async () => {
  const e = env();
  const c = generalChat(e.root);
  let busy = true;
  let calls = 0;
  const t = createChatAutoTitler({
    dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, isBusy: () => busy,
    ask: async () => { calls++; return 'Done plan'; },
  });
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'skipped');
  assert.equal(calls, 0);
  busy = false;
  assert.equal(await t.consider({ workspaceId: 'general', chatId: c.id }), 'titled');
  assert.equal(calls, 1);
});

// Review finding (low): a workspace rename is the owner's title, whatever it says.
test('workspace: a rename marks the title the user\'s, even one equal to the default title, and it is never auto-titled', async () => {
  const e = env();
  const { DEFAULT_AGENT_CHAT_TITLE } = await import('../scripts/dashboard/server/lib/agent-store.js');
  const c = workspaceChat(e.wsDir);
  updateAgentChat(e.wsDir, c.id, { title: DEFAULT_AGENT_CHAT_TITLE });
  assert.equal(readAgentChat(e.wsDir, c.id).titleSource, 'user');
  let calls = 0;
  const t = createChatAutoTitler({ dataRoot: e.root, wsManager: e.wsManager, delayMs: 0, ask: async () => { calls++; return 'A b'; } });
  assert.equal(await t.consider({ workspaceId: 'ws1', chatId: c.id }), 'skipped');
  assert.equal(calls, 0);
});
