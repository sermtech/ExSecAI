/**
 * Live Assist and `show_ui` (docs/plans/2026-10-08-generative-ui.md 4.3-4.4): the session
 * is booted WITH the tool, a block the agent shows during a turn lands on that turn's card
 * (emitted on card_end and saved in the session file), and a NOOP turn shows nothing.
 *
 * The Pi session is faked at the bootstrap seam; its events are the SDK's own shapes
 * (`tool_execution_end` with `result.content`, `message_update` text deltas).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { LiveAssistSession } from '../scripts/dashboard/server/lib/live-assist-session.js';
import { uiEnvelope } from '../scripts/core/agent-activity.js';

const BLOCK = { id: 'ui-call-7', title: 'Q3 numbers', source: 'root = Stack([s])\ns = Stat("Revenue", "1.2M")' };

/** A fake Pi session whose prompt() replays `events` to its subscribers. */
function fakeSession(events) {
  const subs = new Set();
  return {
    model: { api: 'fake' },
    isStreaming: false,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    async prompt() { for (const e of events) for (const fn of subs) fn(e); },
  };
}

const toolEnd = (text) => ({ type: 'tool_execution_end', toolCallId: 'call-7', toolName: 'show_ui', isError: false, result: { content: [{ type: 'text', text }] } });
const say = (text) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });

async function runTurn(events) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-ui-'));
  const boots = [];
  const s = new LiveAssistSession(root, { agentName: 't', sessionMode: 'full' }, null, {
    bootstrap: async (_root, opts) => { boots.push(opts); return { session: fakeSession(events) }; },
    disposeSession: async () => {},
  });
  s._resolveModel = () => null;
  const emitted = [];
  await s.processChunk('chunk-1', 'what were the Q3 numbers?', Date.now(), (e) => emitted.push(e));
  const saved = JSON.parse(fs.readFileSync(s.filePath, 'utf8'));
  return { boots, emitted, saved };
}

test('the Live Assist agent is booted with show_ui', async () => {
  const { boots } = await runTurn([say('LIVE_ASSIST_NOOP')]);
  assert.equal(boots.length, 1);
  assert.deepEqual(boots[0].customTools.map((t) => t.name), ['show_ui']);
});

test('a block shown during the turn lands on its card, on card_end and in the session file', async () => {
  const { emitted, saved } = await runTurn([
    toolEnd(`Shown.\n${uiEnvelope(BLOCK)}`),
    say('TITLE: Q3 revenue\nSUMMARY: Revenue was 1.2M.\nCONTENT:\nRevenue was 1.2M in Q3.'),
  ]);
  const end = emitted.find((e) => e.type === 'card_end');
  assert.ok(end, 'a card was made');
  assert.deepEqual(end.ui, [{ v: 1, ...BLOCK }]);
  assert.deepEqual(saved.runs[0].cards[0].ui, [{ v: 1, ...BLOCK }]);
});

test('a card without a block carries no ui field', async () => {
  const { emitted, saved } = await runTurn([say('TITLE: Hi\nSUMMARY: s\nCONTENT:\nbody')]);
  assert.equal('ui' in emitted.find((e) => e.type === 'card_end'), false);
  assert.equal('ui' in saved.runs[0].cards[0], false);
});

test('a NOOP turn makes no card even when a block was shown', async () => {
  const { emitted, saved } = await runTurn([toolEnd(`Shown.\n${uiEnvelope(BLOCK)}`), say('LIVE_ASSIST_NOOP')]);
  assert.equal(emitted.some((e) => e.type === 'card_end'), false);
  assert.equal(saved.runs[0].cards.length, 0);
});
