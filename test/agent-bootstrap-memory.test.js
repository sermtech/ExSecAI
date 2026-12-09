/**
 * Regression test for buildMemoryContext -- the live-memory (knowledge-graph +
 * self-evolution insight) block extracted from bootstrapAgentSession so council
 * 'full' seats can reuse the exact chat memory path. The memory index is injected.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { buildMemoryContext, MEMORY_CALL_DEADLINE_MS } from '../scripts/dashboard/server/lib/agent-bootstrap.js';

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'mem-ctx-')); }

test('buildMemoryContext: self-evolution insights inject by default; KG off by default', async () => {
  const memIdx = {
    graphSearch: async () => ({ entities: [], relationships: [] }),
    search: async () => [{ source: 'evolution/insights.md', text: 'always profile before optimizing' }],
  };
  const ctx = await buildMemoryContext(tmpRoot(), 'council_full', { memIdx });
  assert.match(ctx, /Learned Insights/, 'SE insights injected (auto_inject default is on)');
  assert.match(ctx, /profile before optimizing/);
  assert.doesNotMatch(ctx, /Knowledge Graph/, 'KG stays off unless explicitly enabled');
});

test('buildMemoryContext: returns empty when the index has nothing', async () => {
  const memIdx = { graphSearch: async () => ({ entities: [], relationships: [] }), search: async () => [] };
  assert.equal(await buildMemoryContext(tmpRoot(), 'council_full', { memIdx }), '');
});

test('buildMemoryContext: only includes evolution-sourced chunks', async () => {
  const memIdx = {
    graphSearch: async () => ({ entities: [], relationships: [] }),
    search: async () => [
      { source: 'MEMORY/core.md', text: 'not an insight' },
      { source: 'evolution/x.md', text: 'real insight' },
    ],
  };
  const ctx = await buildMemoryContext(tmpRoot(), 'council_full', { memIdx });
  assert.match(ctx, /real insight/);
  assert.doesNotMatch(ctx, /not an insight/);
});

// --- deadlines (memory-robustness plan, section A) -------------------------
// A memory index busy with a rebuild answers nothing for minutes. A chat start
// awaits buildMemoryContext, so without a deadline the whole conversation hangs.

const never = () => new Promise(() => {});

function kgRoot() {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    knowledge_graph: { enabled: true, auto_inject: { council_full: true } },
  }));
  return root;
}

function captureWarn(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => { lines.push(a.join(' ')); };
  return fn(lines).finally(() => { console.warn = orig; });
}

test('buildMemoryContext: exports ONE deadline constant of 3000 ms', () => {
  assert.equal(MEMORY_CALL_DEADLINE_MS, 3000);
});

test('buildMemoryContext: an index that never answers returns within the deadline with no block', async () => {
  const memIdx = { graphSearch: never, search: never };
  await captureWarn(async (lines) => {
    const t0 = Date.now();
    const ctx = await buildMemoryContext(kgRoot(), 'council_full', { memIdx, deadlineMs: 40, logPrefix: '[T]' });
    assert.equal(ctx, '', 'no KG and no insight block');
    assert.ok(Date.now() - t0 < 1500, 'returned promptly, not after the default 3s x2');
    assert.ok(lines.includes('[T] memory context skipped: graphSearch exceeded 40ms'), lines.join(' | '));
    assert.ok(lines.includes('[T] memory context skipped: search exceeded 40ms'), lines.join(' | '));
  });
});

test('buildMemoryContext: one slow call does not cost the other block', async () => {
  const memIdx = {
    graphSearch: never,
    search: async () => [{ source: 'evolution/i.md', text: 'keep the insight' }],
  };
  const ctx = await captureWarn(async () => buildMemoryContext(kgRoot(), 'council_full', { memIdx, deadlineMs: 40 }));
  assert.match(ctx, /keep the insight/);
  assert.doesNotMatch(ctx, /Knowledge Graph/);
});

test('buildMemoryContext: a call that rejects AFTER its deadline is not an unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    const memIdx = {
      graphSearch: async () => ({ entities: [], relationships: [] }),
      search: () => new Promise((_, reject) => setTimeout(() => reject(new Error('late boom')), 80)),
    };
    await captureWarn(async () => buildMemoryContext(tmpRoot(), 'council_full', { memIdx, deadlineMs: 20 }));
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(unhandled.map(e => e.message), []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
