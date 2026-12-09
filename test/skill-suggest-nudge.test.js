/**
 * The chat "Skill Extract" toggle, made real and light.
 *
 * It used to be wired to nothing (setting, menu, chip, HUD label, no reader). Now a
 * single short hint rides the turn text -- no extra model call -- telling the agent
 * to offer ONE line at the end of a genuinely multi-step turn, once per
 * conversation, and to write nothing without a yes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SKILL_SUGGEST_BLOCK, resolveSkillSuggest } from '../scripts/core/skill-suggest.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';

test('the setting is ON by default', () => {
  assert.equal(DEFAULT_SETTINGS.factory_enable_skill_extraction, true);
});

test('resolve: a per-session boolean beats the setting both ways; absent inherits it', () => {
  assert.equal(resolveSkillSuggest(null, { factory_enable_skill_extraction: true }), true);
  assert.equal(resolveSkillSuggest({}, { factory_enable_skill_extraction: false }), false);
  assert.equal(resolveSkillSuggest({ skill_extraction: false }, { factory_enable_skill_extraction: true }), false);
  assert.equal(resolveSkillSuggest({ skill_extraction: true }, { factory_enable_skill_extraction: false }), true);
});

test('the block is light and carries every guard the owner asked for', () => {
  assert.ok(SKILL_SUGGEST_BLOCK.length < 900, `block is ${SKILL_SUGGEST_BLOCK.length} chars`);
  assert.match(SKILL_SUGGEST_BLOCK, /ONE short line/);
  assert.match(SKILL_SUGGEST_BLOCK, /already (made|offered)/i);
  assert.match(SKILL_SUGGEST_BLOCK, /multi-step|4 or more/i);
  assert.match(SKILL_SUGGEST_BLOCK, /do not wait|never block|not a question/i);
  assert.match(SKILL_SUGGEST_BLOCK, /knowledge\/skills\.md/);
  assert.match(SKILL_SUGGEST_BLOCK, /only after the user (says|agrees)/i);
  assert.ok(!/[^\x00-\x7f]/.test(SKILL_SUGGEST_BLOCK), 'ASCII only');
});

// --- through the real chat handler -----------------------------------------

const OPEN = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeWs() {
  const handlers = {};
  return {
    readyState: OPEN, sent: [],
    on(e, h) { handlers[e] = h; },
    emit(e, ...a) { return handlers[e]?.(...a); },
    send(d) { this.sent.push(JSON.parse(d)); },
  };
}
function fakeRouter() {
  const prompts = [];
  return {
    prompts, registerChannel() {}, getActivitySnapshot() { return null; }, onResponseComplete() {},
    async prompt(channel, text) { prompts.push(text); },
  };
}
/** The chat the server says this socket shows; every prompt names it (2026-10-15). */
const shownChatOf = (ws) => [...ws.sent].map((s) => (typeof s === 'string' ? JSON.parse(s) : s))
  .reverse().find((m) => m.type === 'chat_history')?.chatId;

/** settings: extra advanced-settings keys; nothing about skill extraction unless given. */
async function promptText(settings, extraMsg = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-suggest-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ chat_backend: 'pi', ...settings }));
  const router = fakeRouter();
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => router, reflect: null }), {});
  const ws = fakeWs();
  wss.emit('connection', ws);
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'prompt', text: 'rename these invoices', chatId: shownChatOf(ws), ...extraMsg })), false);
  for (let i = 0; i < 40 && router.prompts.length === 0; i++) await sleep(20);
  assert.equal(router.prompts.length, 1, 'the prompt reached the Pi lane');
  return { text: router.prompts[0], ws };
}

test('chat turn on an unconfigured root (default ON) carries the hint, user text last', async () => {
  const { text } = await promptText({});
  assert.ok(text.includes(SKILL_SUGGEST_BLOCK.trim()));
  assert.ok(text.endsWith('rename these invoices'));
});

test('chat turn with the setting OFF is sent clean', async () => {
  const { text } = await promptText({ factory_enable_skill_extraction: false });
  assert.equal(text, 'rename these invoices');
});

test('the chat payload shows the EFFECTIVE config so the menu toggle is truthful', async () => {
  const { ws } = await promptText({});
  const hist = ws.sent.find((m) => m.type === 'chat_history');
  assert.equal(hist.factoryConfig.skill_extraction, true);
});
