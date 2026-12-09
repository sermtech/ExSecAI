/**
 * The main chat's Pi wire is UNCHANGED by moving channel-router.js onto
 * backends/pi-translate.js (agent-activity P1, 2026-09-28).
 *
 * `legacyWire` below is a FROZEN copy of the mapping channel-router.js did
 * inline before P1. The real P0 fixtures are replayed through a real
 * ChannelRouter and every broadcast of the four wire types must equal what the
 * old code produced, field for field -- including toolResult as the JSON of the
 * WHOLE result object, which the client summarizer reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ChannelRouter } from '../scripts/dashboard/server/lib/channel-router.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-activity', 'pi');
const rawEvents = (name) => readFileSync(path.join(FIX, name), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l).event);

/** Frozen pre-P1 channel-router mapping (text / thinking / tool events only). */
function legacyWire(event) {
  if (event.type === 'message_update' && event.assistantMessageEvent) {
    const ame = event.assistantMessageEvent;
    if (ame.type === 'text_delta') {
      const delta = ame.textDelta || ame.delta || '';
      return delta ? [{ type: 'text_delta', delta }] : [];
    }
    if (ame.type === 'thinking_start') return [{ type: 'thinking', isThinking: true }];
    if (ame.type === 'thinking_end') return [{ type: 'thinking', isThinking: false }];
    return [];
  }
  if (event.type === 'tool_execution_start') {
    return [{ type: 'tool_start', toolName: event.toolName, toolCallId: event.toolCallId, toolInput: event.input || event.args || null }];
  }
  if (event.type === 'tool_execution_end') {
    const toolResult = event.result != null
      ? (typeof event.result === 'string' ? event.result : JSON.stringify(event.result))
      : null;
    return [{ type: 'tool_end', toolName: event.toolName, toolCallId: event.toolCallId, isError: !!event.isError, toolResult }];
  }
  return [];
}

const WIRE_TYPES = new Set(['text_delta', 'thinking', 'tool_start', 'tool_end']);

function replay(raw) {
  let buf = '';
  let handler = null;
  const router = new ChannelRouter(process.cwd(), {
    piEvents: (fn) => { handler = fn; return () => {}; },
    laneActivity: () => {},
    appendHistory: () => {},
    streamText: { get: () => buf, set: (t) => { buf = t; }, clear: () => { buf = ''; } },
  });
  const seen = [];
  router.registerChannel('websocket', (e) => seen.push(e));
  router.activeChannel = 'websocket';
  for (const e of raw) handler(e);
  return seen;
}

for (const name of ['multi-tool-run.jsonl', 'tool-error.jsonl']) {
  test(`${name}: main-chat wire equals the pre-P1 mapping`, () => {
    const raw = rawEvents(name);
    const expected = raw.flatMap(legacyWire).map((e) => ({ ...e, sourceChannel: 'websocket' }));
    const actual = replay(raw).filter((e) => WIRE_TYPES.has(e.type));
    assert.ok(expected.some((e) => e.type === 'tool_end'), 'fixture exercises tools');
    assert.deepEqual(actual, expected);
  });

  test(`${name}: the raw thinking_* / tool_update events are never broadcast (they ride \`activity\`)`, () => {
    const types = new Set(replay(rawEvents(name)).map((e) => e.type));
    for (const t of ['thinking_start', 'thinking_delta', 'thinking_end', 'tool_update']) {
      assert.equal(types.has(t), false, t);
    }
  });
}
