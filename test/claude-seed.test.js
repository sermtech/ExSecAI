/**
 * Tests for backends/claude-seed.js -- the shared Claude re-seed helper used by
 * council seats AND the rewind/fork paths (main chat + workspace agent). It owns
 * ONE copy of writeAppendPromptFile (append-system-prompt file) and the transcript
 * renderer that turns a {role,content}[] into a readable "prior conversation" seed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { writeAppendPromptFile, renderTranscriptForSeed } from '../scripts/dashboard/server/lib/backends/claude-seed.js';

test('writeAppendPromptFile writes the text to a real file and returns its path', () => {
  const p = writeAppendPromptFile('hello seed body');
  assert.ok(fs.existsSync(p), 'file exists on disk');
  assert.equal(fs.readFileSync(p, 'utf8'), 'hello seed body');
});

test('writeAppendPromptFile returns a unique path per call', () => {
  const a = writeAppendPromptFile('a');
  const b = writeAppendPromptFile('b');
  assert.notEqual(a, b);
});

test('renderTranscriptForSeed renders a rewind header + User/Assistant lines', () => {
  const out = renderTranscriptForSeed([
    { role: 'user', content: 'what is 2+2' },
    { role: 'assistant', content: 'four' },
  ]);
  assert.match(out, /rewind/i, 'mentions the rewind context');
  assert.match(out, /User: what is 2\+2/);
  assert.match(out, /Assistant: four/);
  // Natural chronological order: user before assistant.
  assert.ok(out.indexOf('what is 2+2') < out.indexOf('four'));
});

test('renderTranscriptForSeed returns empty string for no messages', () => {
  assert.equal(renderTranscriptForSeed([]), '');
  assert.equal(renderTranscriptForSeed(null), '');
});

test('renderTranscriptForSeed caps length (~12k chars) keeping the most recent turns', () => {
  const many = [];
  for (let i = 0; i < 400; i++) {
    many.push({ role: 'user', content: `Q${i} ` + 'x'.repeat(100) });
    many.push({ role: 'assistant', content: `A${i} ` + 'y'.repeat(100) });
  }
  const out = renderTranscriptForSeed(many);
  assert.ok(out.length <= 12400, `capped output (${out.length} chars)`);
  // The most-recent turn survives; the very first is dropped.
  assert.ok(out.includes('A399'), 'keeps the newest turn');
  assert.ok(!out.includes('Q0 '), 'drops the oldest turn');
});
