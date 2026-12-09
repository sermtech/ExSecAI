/**
 * THE WEB CHAT NO LONGER ROUND-TRIPS A SCANNED PDF AS BASE64.
 *
 * The `pdf-fallback` attachment existed because a browser had no way to put a
 * file on disk: the client base64'd the PDF into the prompt message and
 * `routes/realtime/chat.js` wrote it into a `.dashboard-uploads/` temp dir with a
 * 1-hour TTL. Dropping a file on a composer now SAVES it through the upload
 * routes and references the real path, so that branch is gone (acceptance
 * criterion B7).
 *
 * What must NOT change with it: Telegram and WhatsApp receive their documents
 * over their own APIs, never over this socket, and `savePdfUpload` is still
 * their only way onto disk.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';

const OPEN = 1;
const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'dashboard', 'server');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(data); },
  };
}

function fakeChannelRouter() {
  const prompts = [];
  return {
    prompts,
    registerChannel() {},
    getActivitySnapshot() { return null; },
    onResponseComplete() {},
    async prompt(channel, text, options, meta) {
      prompts.push({ channel, text, options, meta });
    },
  };
}

/** A throwaway data root with the model-calling factory stages switched off. */
function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-pdf-retired-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'CONFIG', 'advanced-settings.json'),
    JSON.stringify({
      factory_enable_multiagent_injection: false,
      factory_enable_pre_execution_planning: false,
      factory_enable_evaluation: false,
      factory_enable_checkpoints: false,
      factory_enable_skill_extraction: false,
      factory_enable_model_per_role: false,
    }, null, 2),
  );
  return root;
}

/** The chat the server says this socket shows; every prompt names it (2026-10-15). */
const shownChatOf = (ws) => [...ws.sent].map((s) => (typeof s === 'string' ? JSON.parse(s) : s))
  .reverse().find((m) => m.type === 'chat_history')?.chatId;

async function promptOverWs(root, message) {
  const channelRouter = fakeChannelRouter();
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => channelRouter, reflect: null }), {});
  const ws = createFakeWs();
  wss.emit('connection', ws);
  ws.emit('message', Buffer.from(JSON.stringify({ chatId: shownChatOf(ws), ...message })), false);
  for (let i = 0; i < 20 && channelRouter.prompts.length === 0; i++) await sleep(20);
  return { channelRouter, ws };
}

const BASE64_PDF = Buffer.from('%PDF-1.4 not really a pdf').toString('base64');

test('a legacy pdfFallbacks field writes nothing to disk and adds nothing to the prompt', async () => {
  const root = tempRoot();
  const { channelRouter } = await promptOverWs(root, {
    type: 'prompt',
    text: 'summarise this',
    pdfFallbacks: [{ type: 'pdf-fallback', name: 'scan.pdf', data: BASE64_PDF, mimeType: 'application/pdf' }],
  });

  assert.equal(channelRouter.prompts.length, 1);
  assert.equal(
    channelRouter.prompts[0].text,
    'summarise this',
    'the retired branch must not inject a [PDF saved to ...] block any more',
  );
  assert.equal(
    fs.existsSync(path.join(root, '.dashboard-uploads')),
    false,
    'the 1-hour temp upload dir must no longer be created by the web chat',
  );
});

test('a prompt carrying only the legacy field is empty, and is refused as such', async () => {
  const root = tempRoot();
  const { channelRouter, ws } = await promptOverWs(root, {
    type: 'prompt',
    text: '',
    pdfFallbacks: [{ type: 'pdf-fallback', name: 'scan.pdf', data: BASE64_PDF, mimeType: 'application/pdf' }],
  });

  assert.equal(channelRouter.prompts.length, 0);
  const errors = ws.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'error');
  assert.deepEqual(errors.map((e) => e.error), ['Empty prompt']);
});

test('savePdfUpload is gone from the web chat and still wired into Telegram and WhatsApp', () => {
  const chat = fs.readFileSync(path.join(SERVER, 'routes', 'realtime', 'chat.js'), 'utf-8');
  assert.equal(/savePdfUpload/.test(chat), false, 'chat.js must not reach for the temp-dir PDF saver');
  assert.equal(/pdfFallbacks/.test(chat), false, 'the pdfFallbacks branch must be gone, not merely unused');

  for (const channel of ['telegram.js', 'whatsapp.js']) {
    const src = fs.readFileSync(path.join(SERVER, 'channels', channel), 'utf-8');
    assert.ok(
      /savePdfUpload/.test(src),
      `${channel} still has no other way to get a document onto disk`,
    );
  }
});
