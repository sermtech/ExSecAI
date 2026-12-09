/**
 * LIBB-20: a Live Assist card's streamed text and its final content.
 *
 *  - The server holds text back until it can rule out a NOOP. It used to send
 *    only the delta that crossed that line, so everything buffered before it --
 *    the first ~22 characters -- never reached the card.
 *  - `card_end` carried no parsed content, so the client kept the raw streamed
 *    text, "TITLE:/SUMMARY:/CONTENT:" markers and all. It now carries `content`,
 *    the parsed body the session file also stores.
 *
 * The Pi session is faked at the bootstrap seam, as in live-assist-ui.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { LiveAssistSession } from '../scripts/dashboard/server/lib/live-assist-session.js';

function fakeSession(events) {
  const subs = new Set();
  return {
    model: { api: 'fake' },
    isStreaming: false,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    async prompt() { for (const e of events) for (const fn of subs) fn(e); },
  };
}

const say = (text) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });

async function runTurn(deltas) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-card-'));
  const s = new LiveAssistSession(root, { agentName: 't', sessionMode: 'full' }, null, {
    bootstrap: async () => ({ session: fakeSession(deltas.map(say)) }),
    disposeSession: async () => {},
  });
  s._resolveModel = () => null;
  const emitted = [];
  await s.processChunk('chunk-1', 'remind me to call Bob', Date.now(), (e) => emitted.push(e));
  const saved = JSON.parse(fs.readFileSync(s.filePath, 'utf8'));
  return { emitted, saved };
}

const RESPONSE = 'TITLE: Reminder captured\nSUMMARY: Call Bob tomorrow.\nCONTENT:\nReminder captured - call Bob tomorrow at 9.';

test('the streamed deltas add up to the whole response, the text held back for the NOOP check included', async () => {
  // Small deltas, so several arrive before the NOOP check can pass.
  const deltas = RESPONSE.match(/.{1,4}/gs);
  const { emitted } = await runTurn(deltas);
  const streamed = emitted.filter((e) => e.type === 'card_delta').map((e) => e.text).join('');
  assert.equal(streamed, RESPONSE);
  const start = emitted.findIndex((e) => e.type === 'card_start');
  const firstDelta = emitted.findIndex((e) => e.type === 'card_delta');
  assert.ok(start >= 0 && start < firstDelta, 'card_start precedes the first delta');
});

test('card_end carries the parsed content, with no markers, the same text the session file stores', async () => {
  const { emitted, saved } = await runTurn([RESPONSE]);
  const end = emitted.find((e) => e.type === 'card_end');
  assert.equal(end.content, 'Reminder captured - call Bob tomorrow at 9.');
  assert.equal(end.title, 'Reminder captured');
  assert.equal(end.summary, 'Call Bob tomorrow.');
  assert.equal(saved.runs[0].cards[0].fullContent, end.content);
});

test('a NOOP streamed in small pieces still makes no card', async () => {
  const { emitted } = await runTurn('LIVE_ASSIST_NOOP -- nothing actionable here.'.match(/.{1,3}/gs));
  assert.equal(emitted.some((e) => e.type === 'card_start' || e.type === 'card_delta' || e.type === 'card_end'), false);
  assert.ok(emitted.some((e) => e.type === 'chunk_noop'));
});
