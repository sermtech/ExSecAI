/**
 * Tests for agent-context.js -- the context-injection levels for the workspace
 * agent. Verifies the level -> sources mapping (none/minimal/standard/full),
 * that memorySearch is injectable, and that the full level requests a larger
 * memory budget (via the { full:true } flag).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { CONTEXT_LEVELS, buildAgentContextPrefix, buildDrawingGroundingNote } from '../scripts/dashboard/server/lib/agent-context.js';

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ctx-'));
}

function writeContext(dir, text) {
  const p = path.join(dir, '.exsecai');
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'context.md'), text, 'utf8');
}

test('CONTEXT_LEVELS exposes the four levels in order', () => {
  assert.deepEqual(CONTEXT_LEVELS, ['none', 'minimal', 'standard', 'full']);
});

test('none returns an empty string even when a context.md exists', async () => {
  const dir = tmpWs();
  writeContext(dir, 'some workspace context');
  const prefix = await buildAgentContextPrefix(dir, 'none', 'hello');
  assert.equal(prefix, '');
});

test('minimal with a context.md includes its content as a Workspace Context block', async () => {
  const dir = tmpWs();
  writeContext(dir, 'project uses ESM');
  const prefix = await buildAgentContextPrefix(dir, 'minimal', 'hello');
  assert.ok(prefix.includes('[Workspace Context]'));
  assert.ok(prefix.includes('project uses ESM'));
  assert.ok(prefix.endsWith('[Task]\n'));
});

test('minimal without a context.md returns an empty string', async () => {
  const dir = tmpWs();
  const prefix = await buildAgentContextPrefix(dir, 'minimal', 'hello');
  assert.equal(prefix, '');
});

test('standard with memorySearch returning 2 results includes a memory block AND the context.md', async () => {
  const dir = tmpWs();
  writeContext(dir, 'ctx-body');
  const memorySearch = async () => [{ text: 'mem one' }, { content: 'mem two' }];
  const prefix = await buildAgentContextPrefix(dir, 'standard', 'q', { memorySearch });
  assert.ok(prefix.includes('[Relevant memory]'));
  assert.ok(prefix.includes('- mem one'));
  assert.ok(prefix.includes('- mem two'));
  assert.ok(prefix.includes('[Workspace Context]'));
  assert.ok(prefix.includes('ctx-body'));
});

test('standard with memorySearch returning [] yields only the context.md (no memory block)', async () => {
  const dir = tmpWs();
  writeContext(dir, 'ctx-body');
  const memorySearch = async () => [];
  const prefix = await buildAgentContextPrefix(dir, 'standard', 'q', { memorySearch });
  assert.ok(!prefix.includes('[Relevant memory]'));
  assert.ok(prefix.includes('[Workspace Context]'));
  assert.ok(prefix.includes('ctx-body'));
});

test('standard without memorySearch omits the memory block', async () => {
  const dir = tmpWs();
  writeContext(dir, 'ctx-body');
  const prefix = await buildAgentContextPrefix(dir, 'standard', 'q');
  assert.ok(!prefix.includes('[Relevant memory]'));
  assert.ok(prefix.includes('ctx-body'));
});

test('full calls memorySearch with the full flag set true', async () => {
  const dir = tmpWs();
  const calls = [];
  const memorySearch = async (query, opts) => {
    calls.push({ query, opts });
    return [{ text: 'm' }];
  };
  const prefix = await buildAgentContextPrefix(dir, 'full', 'qq', { memorySearch });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, 'qq');
  assert.equal(calls[0].opts.full, true);
  assert.ok(prefix.includes('[Relevant memory]'));
});

test('standard calls memorySearch with the full flag set false', async () => {
  const dir = tmpWs();
  const calls = [];
  const memorySearch = async (query, opts) => { calls.push(opts); return []; };
  await buildAgentContextPrefix(dir, 'standard', 'q', { memorySearch });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].full, false);
});

// --- Drawing grounding (Excalidraw): a soft-default, skill-gated standing note ---

test('buildDrawingGroundingNote names the workspace drawings path, Excalidraw, a default, and avoiding share', () => {
  const dir = tmpWs();
  const note = buildDrawingGroundingNote(dir);
  const drawingsPath = path.join(dir, '.exsecai', 'drawings').replace(/\\/g, '/');
  assert.ok(note.includes(drawingsPath), 'includes the resolved drawings path');
  assert.ok(/excalidraw/i.test(note));
  assert.ok(/default/i.test(note), 'phrased as a default, not a hard rule');
  assert.ok(/share/i.test(note), 'warns off the share upload');
});

test('hasDrawingSkill injects the drawings grounding at standard, alongside the context.md', async () => {
  const dir = tmpWs();
  writeContext(dir, 'ctx-body');
  const prefix = await buildAgentContextPrefix(dir, 'standard', 'q', { hasDrawingSkill: true });
  assert.ok(prefix.includes('.exsecai/drawings'), 'grounding present');
  assert.ok(prefix.includes('[Workspace Context]'), 'context block still present');
});

test('hasDrawingSkill injects grounding at minimal even without a context.md', async () => {
  const dir = tmpWs();
  const prefix = await buildAgentContextPrefix(dir, 'minimal', 'q', { hasDrawingSkill: true });
  assert.ok(prefix.includes('.exsecai/drawings'));
});

test('without hasDrawingSkill no drawings grounding is injected (portability: default off)', async () => {
  const dir = tmpWs();
  writeContext(dir, 'ctx-body');
  const prefix = await buildAgentContextPrefix(dir, 'standard', 'q');
  assert.ok(!prefix.includes('.exsecai/drawings'));
});

test('level none injects nothing even with hasDrawingSkill true (respects the none contract)', async () => {
  const dir = tmpWs();
  writeContext(dir, 'ctx-body');
  const prefix = await buildAgentContextPrefix(dir, 'none', 'q', { hasDrawingSkill: true });
  assert.equal(prefix, '');
});
