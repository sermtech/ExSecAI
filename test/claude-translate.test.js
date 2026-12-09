import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  createClaudeTranslator,
  toolOutputText,
  CLAUDE_ACTIVITY_CAPABILITIES,
} from '../scripts/dashboard/server/lib/backends/claude-translate.js';

const FIX = path.join(
  path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-activity', 'claude-code',
);

/** Raw claude CLI stdout lines from a P0 fixture, one parsed JSON object per line. */
function rawLines(name) {
  return readFileSync(path.join(FIX, name), 'utf8')
    .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function translateAll(lines) {
  const translator = createClaudeTranslator();
  return lines.flatMap((line) => translator.translate(line));
}

const multi = rawLines('multi-tool-run.jsonl');

test('capabilities: thinking redacted, tool input/output known, no progress', () => {
  assert.deepEqual(CLAUDE_ACTIVITY_CAPABILITIES, {
    thinking: 'redacted', toolInput: true, toolOutput: true, toolProgress: false,
  });
});

test('multi-tool-run: two thinking blocks, each thinking_start then thinking_end{redacted:true, tokens}', () => {
  const events = translateAll(multi);
  const starts = events.filter((e) => e.type === 'thinking_start');
  const ends = events.filter((e) => e.type === 'thinking_end');
  assert.equal(starts.length, 2, 'two thinking blocks in the fixture');
  assert.equal(ends.length, 2);
  for (const end of ends) {
    assert.equal(end.redacted, true);
    assert.equal(typeof end.tokens, 'number', 'a numeric token estimate was measured before each block closed');
  }
  // Measured from the fixture's system:thinking_tokens lines: the LATEST
  // estimate seen before each thinking block's content_block_stop.
  assert.deepEqual(ends.map((e) => e.tokens), [178, 222]);
  // thinking_start precedes its own thinking_end, per block.
  const startIdx = events.map((e, i) => (e.type === 'thinking_start' ? i : -1)).filter((i) => i >= 0);
  const endIdx = events.map((e, i) => (e.type === 'thinking_end' ? i : -1)).filter((i) => i >= 0);
  assert.ok(startIdx[0] < endIdx[0] && startIdx[1] < endIdx[1]);
});

test('multi-tool-run: exactly 4 tool_start events, no duplicates from the assistant echo, with complete input', () => {
  const events = translateAll(multi);
  const starts = events.filter((e) => e.type === 'tool_start');
  assert.equal(starts.length, 4, 'the assistant echo (which carries the same tool_use blocks) must not duplicate these');
  assert.deepEqual(starts, [
    {
      type: 'tool_start', stepId: 'toolu_01N7gfKBc1vfqDZTief3VhGH', tool: 'Bash',
      input: { command: 'ping -n 3 127.0.0.1', description: 'Ping localhost three times' },
    },
    {
      type: 'tool_start', stepId: 'toolu_01MTqcnX2tYqdxmSbQ2L4LuA', tool: 'Bash',
      input: { command: 'ls -la', description: 'List files in current directory' },
    },
    {
      type: 'tool_start', stepId: 'toolu_019gpE7Hx49C4dAAL7Z5XoaT', tool: 'Read',
      input: { file_path: 'E:\\tmp-exsecai-repro-vv6j\\capture\\claude-ws\\notes.txt' },
    },
    {
      type: 'tool_start', stepId: 'toolu_01NZmhaQrDGjn8s8hSpDewnR', tool: 'Read',
      input: { file_path: 'E:\\tmp-exsecai-repro-vv6j\\capture\\claude-ws\\missing-file.txt' },
    },
  ]);
});

test('multi-tool-run: exactly 4 tool_end events, outputs match the tool_result content, missing file is an error', () => {
  const events = translateAll(multi);
  const ends = events.filter((e) => e.type === 'tool_end');
  assert.equal(ends.length, 4);
  const byId = Object.fromEntries(ends.map((e) => [e.stepId, e]));

  assert.equal(byId.toolu_01N7gfKBc1vfqDZTief3VhGH.outcome, 'ok');
  assert.match(byId.toolu_01N7gfKBc1vfqDZTief3VhGH.output, /Pinging 127\.0\.0\.1/);

  assert.equal(byId.toolu_01MTqcnX2tYqdxmSbQ2L4LuA.outcome, 'ok');
  assert.match(byId.toolu_01MTqcnX2tYqdxmSbQ2L4LuA.output, /notes\.txt/);

  assert.equal(byId.toolu_019gpE7Hx49C4dAAL7Z5XoaT.outcome, 'ok', 'no is_error field on this tool_result means ok');
  assert.equal(byId.toolu_019gpE7Hx49C4dAAL7Z5XoaT.output, '1\talpha\n2\tbeta\n3\t');

  assert.equal(byId.toolu_01NZmhaQrDGjn8s8hSpDewnR.outcome, 'error');
  assert.match(byId.toolu_01NZmhaQrDGjn8s8hSpDewnR.output, /File does not exist/);
});

test('multi-tool-run: every tool_end follows its own tool_start', () => {
  const events = translateAll(multi);
  const startIndex = new Map();
  events.forEach((e, i) => { if (e.type === 'tool_start') startIndex.set(e.stepId, i); });
  events.forEach((e, i) => {
    if (e.type === 'tool_end') {
      assert.ok(startIndex.has(e.stepId), `tool_end for unknown step ${e.stepId}`);
      assert.ok(startIndex.get(e.stepId) < i, `tool_start for ${e.stepId} must precede its tool_end`);
    }
  });
});

test('multi-tool-run: text_delta concatenation equals what the old code produced (join of every text_delta.text)', () => {
  const events = translateAll(multi);
  const actual = events.filter((e) => e.type === 'text_delta').map((e) => e.delta).join('');

  // What the OLD code produced: it emitted a text_delta for every
  // stream_event content_block_delta whose delta.type is text_delta, verbatim.
  const expected = multi
    .filter((l) => l.type === 'stream_event' && l.event?.type === 'content_block_delta'
      && l.event.delta?.type === 'text_delta')
    .map((l) => l.event.delta.text || '')
    .join('');

  assert.ok(expected.length > 0, 'fixture has text');
  assert.equal(actual, expected);
});

// ---------------------------------------------------------------------------
// Unit cases (not from the fixture): the fallback chain and toolOutputText.
// ---------------------------------------------------------------------------

test('tool_start input falls back to the block\'s start input when partial_json is unparseable, never throws', () => {
  const translator = createClaudeTranslator();
  translator.translate({
    type: 'stream_event',
    event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'x1', name: 'Weird', input: { foo: 1 } } },
  });
  translator.translate({
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{not valid json' } },
  });
  let events;
  assert.doesNotThrow(() => {
    events = translator.translate({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  });
  assert.deepEqual(events, [{ type: 'tool_start', stepId: 'x1', tool: 'Weird', input: { foo: 1 } }]);
});

test('tool_start input falls back to null when there is no accumulation and no start input', () => {
  const translator = createClaudeTranslator();
  translator.translate({
    type: 'stream_event',
    event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'x2', name: 'Bare' } },
  });
  const events = translator.translate({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  assert.deepEqual(events, [{ type: 'tool_start', stepId: 'x2', tool: 'Bare', input: null }]);
});

test('toolOutputText: string as is, array joins text parts and tags non-text, null/undefined -> empty', () => {
  assert.equal(toolOutputText('plain'), 'plain');
  assert.equal(toolOutputText(null), '');
  assert.equal(toolOutputText(undefined), '');
  assert.equal(
    toolOutputText([{ type: 'text', text: 'a' }, { type: 'image', source: {} }, { type: 'text', text: 'b' }]),
    'a[image]b',
  );
  assert.equal(toolOutputText([{ type: 'text' }]), '', 'a text part with no text field contributes nothing');
});
