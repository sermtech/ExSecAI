// scripts/core/agent-memory.js: the MEMORY.md section check, the prompt block, the skeleton.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AGENT_MEMORY_SECTIONS, MEMORY_CAP_BYTES, REMEMBER_INSTRUCTION, RATING_INSTRUCTION, validateAgentMemory, renderMemoryBlock,
  newAgentMemoryText, loadProjectMemoryBlock,
} from '../scripts/core/agent-memory.js';

const skeleton = () => newAgentMemoryText('helper', 'Helps with tests.', '2026-11-17');

test('constants: eight titles in order, 16 KB cap', () => {
  assert.equal(AGENT_MEMORY_SECTIONS.length, 8);
  assert.deepEqual(AGENT_MEMORY_SECTIONS.map((t) => t.split('.')[0]), ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.equal(MEMORY_CAP_BYTES, 16384);
});

test('validateAgentMemory: null text is an error naming MEMORY.md', () => {
  const f = validateAgentMemory(null);
  assert.equal(f.length, 1);
  assert.equal(f[0].level, 'error');
  assert.equal(f[0].file, 'MEMORY.md');
  assert.match(f[0].message, /missing MEMORY\.md/);
});

test('validateAgentMemory: a BOM is one clear error, with or without a title line', () => {
  const bom = String.fromCharCode(0xfeff);
  const noTitle = skeleton().slice(skeleton().indexOf('## 1.'));
  assert.deepEqual(validateAgentMemory(noTitle), []);
  for (const text of [bom + skeleton(), bom + noTitle]) {
    const f = validateAgentMemory(text);
    assert.equal(f.length, 1);
    assert.equal(f[0].where, 'file');
    assert.match(f[0].message, /byte-order mark \(BOM\)/);
  }
});

test('validateAgentMemory: the skeleton validates clean, with LF or CRLF', () => {
  assert.deepEqual(validateAgentMemory(skeleton()), []);
  assert.deepEqual(validateAgentMemory(skeleton().replace(/\n/g, '\r\n')), []);
});

test('validateAgentMemory: the first missing section is named', () => {
  const text = skeleton().replace(/^## 4\. .*$/m, '');
  const f = validateAgentMemory(text);
  assert.equal(f.length, 1);
  assert.match(f[0].message, /missing section "## 4\. Open threads"/);
});

test('validateAgentMemory: sections out of order are an error naming the first one that moved', () => {
  const lines = skeleton().split('\n');
  const i2 = lines.findIndex((l) => l.startsWith('## 2.'));
  const i3 = lines.findIndex((l) => l.startsWith('## 3.'));
  [lines[i2], lines[i3]] = [lines[i3], lines[i2]];
  const f = validateAgentMemory(lines.join('\n'));
  assert.equal(f.length, 1);
  assert.match(f[0].message, /"## 3\. Decisions and lessons" is out of order|"## 2\. Current state" is out of order/);
});

test('validateAgentMemory: over the cap is NOT an error', () => {
  assert.deepEqual(validateAgentMemory(skeleton() + 'x'.repeat(MEMORY_CAP_BYTES + 10)), []);
});

test('renderMemoryBlock: wraps the text, no note under the cap', () => {
  const block = renderMemoryBlock('AGENTS/helper/MEMORY.md', 'HELLO');
  assert.equal(block, `\n--- Your memory (AGENTS/helper/MEMORY.md) ---\nHELLO\n${REMEMBER_INSTRUCTION}\n${RATING_INSTRUCTION}\n--- End memory ---\n`);
});

test('renderMemoryBlock: exactly at the cap has no note; one byte over has it, inside the block', () => {
  assert.doesNotMatch(renderMemoryBlock('l', 'a'.repeat(MEMORY_CAP_BYTES)), /NOTE:/);
  const over = renderMemoryBlock('l', 'a'.repeat(MEMORY_CAP_BYTES + 1));
  assert.match(over, /\nNOTE: this MEMORY\.md is 17 KB, over the 16 KB cap: move older entries into MEMORY\/ \(memory schema rule 7\) before adding new ones\.\n/);
  assert.ok(over.includes('a'.repeat(MEMORY_CAP_BYTES + 1)), 'never truncates');
});

test('renderMemoryBlock: an agent block holds, inside the block, the remember instruction', () => {
  const block = renderMemoryBlock('AGENTS/helper/MEMORY.md', 'HELLO');
  assert.ok(block.includes(`${REMEMBER_INSTRUCTION}\n`));
  assert.match(REMEMBER_INSTRUCTION, /memory_write.*scope "self".*op "remember".*verbatim.*never paraphrase/i);
  assert.equal(block.split(REMEMBER_INSTRUCTION).length - 1, 1, 'exactly one instruction line');
  const over = renderMemoryBlock('l', 'a'.repeat(MEMORY_CAP_BYTES + 1));
  assert.ok(over.indexOf('NOTE:') < over.indexOf(REMEMBER_INSTRUCTION), 'the over-cap note comes before it');
});

test('renderMemoryBlock: the cap counts bytes, not characters', () => {
  assert.match(renderMemoryBlock('l', '\u00e9'.repeat(MEMORY_CAP_BYTES / 2 + 1)), /NOTE:/);
});

test('newAgentMemoryText: header, date, job in section 1, all eight sections', () => {
  const t = skeleton();
  assert.match(t, /^# MEMORY -- helper\n\nLast refreshed: 2026-11-17\./);
  assert.match(t, /## 1\. What this is[^\n]*\n- Helps with tests\.\n/);
  assert.equal((t.match(/^## \d\. /gm) || []).length, 8);
});

test('loadProjectMemoryBlock: null without a MEMORY.md, the block with one, fresh each call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-mem-'));
  try {
    assert.equal(await loadProjectMemoryBlock(dir), null);
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'PROJECT-V1');
    assert.equal(await loadProjectMemoryBlock(dir), '\n--- Your memory (project MEMORY.md) ---\nPROJECT-V1\n--- End memory ---\n', 'a project block carries no remember line');
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'PROJECT-V2' + 'z'.repeat(MEMORY_CAP_BYTES));
    const second = await loadProjectMemoryBlock(dir);
    assert.match(second, /PROJECT-V2/);
    assert.match(second, /NOTE: this MEMORY\.md is/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('loadProjectMemoryBlock: an unreadable MEMORY.md (a directory) throws, it is not "none"', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-mem-'));
  try {
    fs.mkdirSync(path.join(dir, 'MEMORY.md'));
    await assert.rejects(loadProjectMemoryBlock(dir));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('renderMemoryBlock: an agent block carries the rating instruction once; a project block does not', () => {
  const block = renderMemoryBlock('AGENTS/helper/MEMORY.md', 'HELLO');
  assert.match(RATING_INSTRUCTION, /memory_write.*scope "self".*op "record_rating".*rating/i);
  assert.equal(block.split(RATING_INSTRUCTION).length - 1, 1, 'exactly one rating line');
  assert.ok(block.indexOf(REMEMBER_INSTRUCTION) < block.indexOf(RATING_INSTRUCTION), 'after the remember line');
  assert.ok(block.endsWith(`${RATING_INSTRUCTION}\n--- End memory ---\n`));
  assert.doesNotMatch(renderMemoryBlock('project MEMORY.md', 'P', { forAgent: false }), /record_rating/);
});
