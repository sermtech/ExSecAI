/**
 * Replays recorded runs (test/fixtures/agent-activity) through the REAL backend
 * translator and the REAL reply speaker. The Claude backend emits turn_end only
 * on `result` (once per run), so a note written between tool calls is spoken at
 * the next tool_start or not until the end of the run (measured 2026-10-09: it
 * was glued to the final answer).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClaudeTranslator } from '../scripts/dashboard/server/lib/backends/claude-translate.js';
import { translatePiEvent } from '../scripts/dashboard/server/lib/backends/pi-translate.js';
import { createReplySpeaker } from '../scripts/dashboard/server/lib/reply-speaker.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-activity');
const readJsonl = (p) => fs.readFileSync(path.join(dir, p), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function makeSpeaker(log, mark) {
  const speaker = createReplySpeaker({
    dispatch: (m) => { if (m.op === 'push') log.push({ at: mark(), text: m.text }); },
    send: () => {},
  });
  speaker.configure({ live: true, backend: 'kokoro' });
  return speaker;
}

function replayClaude() {
  const lines = readJsonl('claude-code/multi-tool-run.jsonl');
  const log = [];
  const tools = [];   // fixture line of each tool_start
  const results = []; // fixture line of each tool_end
  let line = 0;
  const speaker = makeSpeaker(log, () => line);
  const translator = createClaudeTranslator();
  for (const m of lines) {
    line += 1;
    if (m.type === 'result') {
      speaker.observe({ type: 'turn_end', text: typeof m.result === 'string' ? m.result : '' });
      speaker.observe({ type: 'agent_end' });
      continue;
    }
    for (const out of translator.translate(m)) {
      if (out.type === 'tool_start') tools.push(line);
      if (out.type === 'tool_end') results.push(line);
      speaker.observe(out);
    }
  }
  return { log, tools, results };
}

test('Claude replay: the note before the tools is its own piece, spoken before any tool ends', () => {
  const { log, tools, results } = replayClaude();
  assert.ok(tools.length >= 2 && results.length >= 2, 'fixture has several tool calls');
  const note = log.find((p) => p.text.startsWith("I'll run the ping"));
  assert.ok(note, 'the note was spoken');
  assert.ok(note.at <= tools[0], `note pushed at line ${note.at}, first tool_start at line ${tools[0]}`);
  assert.ok(note.at < results[0], 'before the first tool result');
  assert.ok(note.text.endsWith('depend on each other.'), `note is whole and alone: ${note.text}`);
  const answer = log.filter((p) => p.at > results[results.length - 1]);
  assert.ok(answer.length >= 1, 'the final answer is spoken after the last tool result');
  assert.ok(answer[0].text.startsWith('Three of the four steps'), 'the answer starts a new piece');
});

test('Claude replay: no piece joins two sentences without a space', () => {
  const { log } = replayClaude();
  assert.ok(log.length >= 2);
  for (const p of log) assert.doesNotMatch(p.text, /[.!?][A-Z]/, `glued piece: ${p.text}`);
});

test('Pi replay: speech is unchanged by flushing at tool_start', () => {
  const lines = readJsonl('pi/multi-tool-run.jsonl');
  const run = (flushAtTool) => {
    const log = [];
    const speaker = makeSpeaker(log, () => 0);
    for (const { event } of lines) {
      for (const out of translatePiEvent(event)) {
        if (out.type === 'tool_start' && !flushAtTool) continue;
        speaker.observe(out);
      }
      if (event.type === 'turn_end') speaker.observe({ type: 'turn_end' });
      if (event.type === 'agent_end') speaker.observe({ type: 'agent_end' });
    }
    return log.map((p) => p.text);
  };
  const withTools = run(true);
  assert.ok(withTools.length > 0, 'the Pi run speaks');
  assert.deepEqual(withTools, run(false));
});
