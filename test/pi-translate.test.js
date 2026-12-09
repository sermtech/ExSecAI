import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  translatePiEvent,
  toolOutputText,
  PI_ACTIVITY_CAPABILITIES,
} from '../scripts/dashboard/server/lib/backends/pi-translate.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-activity', 'pi');

/** Raw Pi SDK events from a P0 fixture (each line is `{t, event}`). */
function rawEvents(name) {
  return readFileSync(path.join(FIX, name), 'utf8')
    .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l).event);
}

function translateAll(raw) {
  return raw.flatMap((e) => translatePiEvent(e));
}

const multi = rawEvents('multi-tool-run.jsonl');
const errorRun = rawEvents('tool-error.jsonl');

test('thinking_delta text concatenates to each block\'s raw thinking_end content', () => {
  for (const raw of [multi, errorRun]) {
    const expected = raw
      .filter((e) => e.type === 'message_update' && e.assistantMessageEvent?.type === 'thinking_end')
      .map((e) => e.assistantMessageEvent.content);
    assert.ok(expected.length > 0, 'fixture has thinking blocks');

    const blocks = [];
    let open = null;
    for (const ev of translateAll(raw)) {
      if (ev.type === 'thinking_start') open = '';
      else if (ev.type === 'thinking_delta') { assert.notEqual(open, null, 'delta inside a block'); open += ev.delta; }
      else if (ev.type === 'thinking_end') { blocks.push(open); open = null; }
    }
    assert.deepEqual(blocks, expected);
  }
});

test('multi-tool-run: four tool_starts with the SDK ids, tools and args', () => {
  const starts = translateAll(multi).filter((e) => e.type === 'tool_start');
  assert.deepEqual(starts, [
    { type: 'tool_start', stepId: 'call_00_405sJNwdJxNKQdJEhmlW3412', tool: 'bash', input: { command: 'ping -n 3 127.0.0.1' } },
    { type: 'tool_start', stepId: 'call_01_gUlDucU5UxZSl8DBsG6h9511', tool: 'ls', input: { path: '.' } },
    { type: 'tool_start', stepId: 'call_00_EY8urs0KfC5iSvWhh7Zj7858', tool: 'read', input: { path: 'CONFIG/advanced-settings.json' } },
    { type: 'tool_start', stepId: 'call_00_EN7JJ8tFdgfqfUH6PBTP4196', tool: 'bash', input: { command: 'python -c "import json;print(len(json.load(open(\'CONFIG/advanced-settings.json\'))))"' } },
  ]);
});

test('tool_update output is cumulative for the ping step and ends at the final output', () => {
  const pingId = 'call_00_405sJNwdJxNKQdJEhmlW3412';
  const out = translateAll(multi);
  const updates = out.filter((e) => e.type === 'tool_update' && e.stepId === pingId).map((e) => e.output);
  assert.equal(updates.length, 5);
  for (let i = 1; i < updates.length; i++) {
    assert.ok(updates[i].startsWith(updates[i - 1]), `update ${i} extends update ${i - 1}`);
  }
  const end = out.find((e) => e.type === 'tool_end' && e.stepId === pingId);
  assert.ok(end.output.startsWith(updates[updates.length - 1]));
});

test('tool_end output equals the raw result text; outcome follows isError', () => {
  for (const raw of [multi, errorRun]) {
    const rawEnds = raw.filter((e) => e.type === 'tool_execution_end');
    const ends = translateAll(raw).filter((e) => e.type === 'tool_end');
    assert.equal(ends.length, rawEnds.length);
    ends.forEach((ev, i) => {
      const r = rawEnds[i];
      assert.equal(ev.stepId, r.toolCallId);
      assert.equal(ev.output, r.result.content.map((p) => p.text).join(''));
      assert.equal(ev.outcome, r.isError ? 'error' : 'ok');
    });
  }
});

test('tool-error: the failed read ends with outcome error and the ENOENT text', () => {
  const ends = translateAll(errorRun).filter((e) => e.type === 'tool_end');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].outcome, 'error');
  assert.match(ends[0].output, /^ENOENT: no such file or directory/);
});

test('every tool_update / tool_end follows its tool_start', () => {
  for (const raw of [multi, errorRun]) {
    const started = new Set();
    for (const ev of translateAll(raw)) {
      if (ev.type === 'tool_start') started.add(ev.stepId);
      if (ev.type === 'tool_update' || ev.type === 'tool_end') {
        assert.ok(started.has(ev.stepId), `${ev.type} for ${ev.stepId} after its start`);
      }
    }
  }
});

test('text_delta: textDelta or delta, empty skipped; untranslated events yield []', () => {
  const tx = (ame) => translatePiEvent({ type: 'message_update', assistantMessageEvent: ame });
  assert.deepEqual(tx({ type: 'text_delta', textDelta: 'a' }), [{ type: 'text_delta', delta: 'a' }]);
  assert.deepEqual(tx({ type: 'text_delta', delta: 'b' }), [{ type: 'text_delta', delta: 'b' }]);
  assert.deepEqual(tx({ type: 'text_delta', delta: '' }), []);
  assert.deepEqual(tx({ type: 'thinking_delta', delta: '' }), []);
  assert.deepEqual(tx({ type: 'toolcall_delta', delta: 'x' }), []);
  for (const type of ['turn_end', 'agent_end', 'agent_start', 'message_end', 'turn_start']) {
    assert.deepEqual(translatePiEvent({ type }), [], type);
  }
  // The fixture's answer text survives translation exactly.
  const rawText = multi
    .filter((e) => e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta')
    .map((e) => e.assistantMessageEvent.delta).join('');
  const text = translateAll(multi).filter((e) => e.type === 'text_delta').map((e) => e.delta).join('');
  assert.equal(text, rawText);
});

test('tool_start: tool defaults to unknown, input falls back to input then null', () => {
  assert.deepEqual(translatePiEvent({ type: 'tool_execution_start', toolCallId: 'c' }),
    [{ type: 'tool_start', stepId: 'c', tool: 'unknown', input: null }]);
  assert.deepEqual(translatePiEvent({ type: 'tool_execution_start', toolCallId: 'c', toolName: 't', input: 'raw' })[0].input, 'raw');
});

test('toolOutputText: string, array text/non-text parts, null', () => {
  assert.equal(toolOutputText('plain'), 'plain');
  assert.equal(toolOutputText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'ab');
  assert.equal(toolOutputText([{ type: 'text', text: 'see ' }, { type: 'image', data: 'xx' }]), 'see [image]');
  assert.equal(toolOutputText([]), '');
  assert.equal(toolOutputText(null), '');
  assert.equal(toolOutputText(undefined), '');
});

test('PI_ACTIVITY_CAPABILITIES is the measured, frozen declaration', () => {
  assert.deepEqual(PI_ACTIVITY_CAPABILITIES, { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true });
  assert.ok(Object.isFrozen(PI_ACTIVITY_CAPABILITIES));
});
