import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  TerminalRegistry,
  TERMINAL_COLORS,
  REGISTRY_FILE,
  removeTabFromLayout,
} from '../scripts/dashboard/server/lib/terminal-registry.js';

/**
 * TERMINALS/registry.json -- the list of project terminals that outlives
 * their shells (docs/plans/2026-10-14-project-terminals-spec.md, phase 1).
 * Pure file I/O over a temp directory; no PTYs.
 */

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-registry-test-'));
}

const entry = (id, extra = {}) => ({
  id, workspaceId: null, name: `T-${id}`, color: null, cwd: 'C:/x', createdAt: 1, ...extra,
});

test('TERMINAL_COLORS is the contract list', () => {
  assert.deepStrictEqual([...TERMINAL_COLORS], ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);
});

test('a missing registry file loads as empty, not an error', async () => {
  const dir = tmpDir();
  try {
    const reg = new TerminalRegistry(dir);
    await reg.load();
    assert.deepStrictEqual(reg.list(), []);
    assert.strictEqual(reg.getLayout('general'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('round trip: entries and layouts survive save + a fresh load', async () => {
  const dir = tmpDir();
  try {
    const reg = new TerminalRegistry(dir);
    await reg.load();
    reg.set(entry('a', { workspaceId: 'ws-1', color: 'teal' }));
    reg.set(entry('b'));
    reg.setLayout('ws-1', { root: { kind: 'leaf', id: 'L1', tabIds: ['a'], activeTabId: 'a' }, focusedLeafId: 'L1', nextLeafId: 2 });
    await reg.save();

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY_FILE), 'utf8'));
    assert.strictEqual(onDisk.version, 1);
    assert.deepStrictEqual(Object.keys(onDisk.terminals), ['a', 'b']);
    assert.strictEqual(onDisk.terminals.a.color, 'teal');

    const again = new TerminalRegistry(dir);
    await again.load();
    assert.deepStrictEqual(again.list().map((e) => e.id), ['a', 'b']);
    assert.deepStrictEqual(again.get('a'), { ...entry('a', { workspaceId: 'ws-1', color: 'teal' }), createdBy: null });
    assert.strictEqual(again.getLayout('ws-1').focusedLeafId, 'L1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a corrupt registry file fails LOUDLY, naming the file', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, REGISTRY_FILE), '{ not json');
    const reg = new TerminalRegistry(dir);
    await assert.rejects(reg.load(), (err) => err.message.includes(REGISTRY_FILE));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saves are serialized: 50 overlapping saves leave the LAST state and no temp file', async () => {
  const dir = tmpDir();
  try {
    const reg = new TerminalRegistry(dir);
    await reg.load();
    const writes = [];
    for (let i = 0; i < 50; i++) {
      reg.set(entry(`t${i}`));
      writes.push(reg.save());
    }
    await Promise.all(writes);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY_FILE), 'utf8'));
    assert.strictEqual(Object.keys(onDisk.terminals).length, 50);
    assert.deepStrictEqual(fs.readdirSync(dir), [REGISTRY_FILE], 'no .tmp file left behind');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('delete removes the entry; save persists the removal', async () => {
  const dir = tmpDir();
  try {
    const reg = new TerminalRegistry(dir);
    await reg.load();
    reg.set(entry('a'));
    reg.set(entry('b'));
    reg.delete('a');
    await reg.save();
    const again = new TerminalRegistry(dir);
    await again.load();
    assert.deepStrictEqual(again.list().map((e) => e.id), ['b']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with no directory the registry is memory-only and save is a no-op', async () => {
  const reg = new TerminalRegistry(null);
  await reg.load();
  reg.set(entry('a'));
  await reg.save();
  assert.strictEqual(reg.get('a').id, 'a');
});

test('removeTabFromLayout drops the id from every leaf and repairs activeTabId', () => {
  const layout = {
    root: {
      kind: 'split', id: 'S1', orientation: 'row', children: [
        { kind: 'leaf', id: 'L1', tabIds: ['a', 'b'], activeTabId: 'a' },
        { kind: 'leaf', id: 'L2', tabIds: ['c'], activeTabId: 'c' },
      ],
    },
    focusedLeafId: 'L1',
    nextLeafId: 3,
  };
  const out = removeTabFromLayout(layout, 'a');
  assert.deepStrictEqual(out.root.children[0], { kind: 'leaf', id: 'L1', tabIds: ['b'], activeTabId: 'b' });
  const out2 = removeTabFromLayout(out, 'c');
  assert.deepStrictEqual(out2.root.children[1], { kind: 'leaf', id: 'L2', tabIds: [], activeTabId: null });
  assert.strictEqual(layout.root.children[0].tabIds.length, 2, 'the input is not mutated');
});
