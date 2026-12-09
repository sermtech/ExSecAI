// Lesson block generation parsing + stub parity. Mirrors space-generator.test.js
// (stub returns [] without runAgentTurn). Target:
// scripts/dashboard/server/lib/lesson-generator.js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeBlockGenerator, parseBlocksBlock } from '../scripts/dashboard/server/lib/lesson-generator.js';

test('parseBlocksBlock extracts a fenced json {blocks:[...]} block', () => {
  const text = 'Sure, here you go:\n```json\n{"blocks":[{"kind":"paragraph","text":"a"},{"kind":"heading","text":"b","level":2}]}\n```\nDone.';
  const blocks = parseBlocksBlock(text);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, 'paragraph');
});

test('parseBlocksBlock returns [] when there is no json block', () => {
  assert.deepEqual(parseBlocksBlock('just prose, no code fence'), []);
});

test('parseBlocksBlock returns [] on junk json', () => {
  assert.deepEqual(parseBlocksBlock('```json\nnot valid json {{\n```'), []);
});

test('parseBlocksBlock hard-caps at 20 blocks', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ kind: 'paragraph', text: 'p' + i }));
  const text = '```json\n' + JSON.stringify({ blocks: many }) + '\n```';
  assert.equal(parseBlocksBlock(text).length, 20);
});

test('makeBlockGenerator without runAgentTurn yields [] (stub parity)', async () => {
  const gen = makeBlockGenerator({});
  const out = await gen({ workspaceDir: '/x', lesson: { blocks: [] }, prompt: 'hi', contextTable: '' });
  assert.deepEqual(out, []);
});

test('makeBlockGenerator with a fake runAgentTurn parses the fenced blocks', async () => {
  const runAgentTurn = async () => '```json\n{"blocks":[{"kind":"paragraph","text":"x"},{"kind":"quiz","question":"q","options":[{"text":"a","correct":true},{"text":"b"}]}]}\n```';
  const gen = makeBlockGenerator({ runAgentTurn });
  const out = await gen({ workspaceDir: '/x', lesson: { blocks: [] }, prompt: 'build', contextTable: '' });
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, 'paragraph');
  assert.equal(out[1].kind, 'quiz');
});

test('makeBlockGenerator forwards workspaceDir/model/agent/prompt into runAgentTurn', async () => {
  let seen = null;
  const runAgentTurn = async (arg) => { seen = arg; return '```json\n{"blocks":[]}\n```'; };
  const gen = makeBlockGenerator({ runAgentTurn });
  await gen({ workspaceDir: '/ws/x', lesson: { blocks: [] }, prompt: 'author a lesson', contextTable: 'CTX', model: 'claude-opus-4-8', agent: 'research-analyst' });
  assert.ok(seen, 'runAgentTurn was invoked');
  assert.equal(seen.workspaceDir, '/ws/x');
  assert.equal(seen.model, 'claude-opus-4-8');
  assert.equal(seen.agent, 'research-analyst');
  assert.match(seen.prompt, /author a lesson/);
});
