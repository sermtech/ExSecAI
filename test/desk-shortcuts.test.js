/**
 * Desk terminal shortcuts: the row validator, the closed agent table and the
 * wt.exe argv (docs/plans/2026-10-16-desk-terminal-shortcuts.md).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  TERMINAL_AGENTS, DESK_SHORTCUTS_FILE, ShortcutError,
  validateShortcuts, terminalArgv, readShortcuts, writeShortcuts,
} from '../scripts/core/desk-shortcuts.js';

const ROW = { id: 'ds-abc12345', label: 'ExSecAI', path: 'E:/PROJECTS/exsecai', agent: 'cmd', chord: 'ctrl+alt+1' };

test('a valid document is returned with canonical chords', () => {
  const doc = validateShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'Alt+CTRL+1' }] });
  assert.deepEqual(doc, { enabled: true, rows: [{ ...ROW, chord: 'ctrl+alt+1' }] });
});

test('a row without an id is given one', () => {
  const { rows } = validateShortcuts({ enabled: true, rows: [{ ...ROW, id: undefined }] });
  assert.match(rows[0].id, /^ds-[a-z0-9]{8}$/);
});

test('claude starts with --dangerously-skip-permissions, as its own argv element', () => {
  assert.deepEqual(TERMINAL_AGENTS.claude, ['claude', '--dangerously-skip-permissions']);
  assert.deepEqual(terminalArgv({ ...ROW, agent: 'claude' }),
    ['-d', 'E:/PROJECTS/exsecai', 'cmd', '/k', 'claude', '--dangerously-skip-permissions']);
});

test('plain cmd opens cmd with no /k', () => {
  assert.deepEqual(terminalArgv(ROW), ['-d', 'E:/PROJECTS/exsecai', 'cmd']);
});

test('an agent outside the closed table is refused', () => {
  assert.throws(() => validateShortcuts({ enabled: true, rows: [{ ...ROW, agent: 'powershell' }] }),
    (e) => e instanceof ShortcutError && /powershell/.test(e.message));
});

test('a bare key that is not bare-safe is refused with the parser reason', () => {
  assert.throws(() => validateShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'a' }] }), /needs a modifier/);
});

test('two rows on one chord are refused, naming the row that owns it', () => {
  const rows = [ROW, { ...ROW, id: 'ds-other000', label: 'Other', chord: 'alt+ctrl+1' }];
  assert.throws(() => validateShortcuts({ enabled: true, rows }), /ctrl\+alt\+1 already opens "ExSecAI"/);
});

test('a chord equal to the dictation hotkey is refused', () => {
  assert.throws(() => validateShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'numpad_multiply' }] },
    { dictationHotkey: 'numpad_multiply' }), /numpad_multiply already starts dictation/);
  assert.throws(() => validateShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'Ctrl+Numpad_Multiply' }] },
    { dictationHotkey: 'numpad_multiply', chatHotkey: 'ctrl+numpad_multiply' }), /already talks to the agent/);
  // chatHotkey null (desk chat off): the chord is free.
  assert.equal(validateShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'ctrl+numpad_multiply' }] },
    { chatHotkey: null }).rows.length, 1);
});

test('paths: relative, empty and shell metacharacters are refused', () => {
  for (const bad of ['', 'relative/dir', 'E:/a;b', 'E:/a&b', 'E:/a|b', 'E:/a^b', 'E:/a<b', 'E:/a>b', 'E:/a"b', 'E:/a%b', 'E:/a\nb']) {
    assert.throws(() => validateShortcuts({ enabled: true, rows: [{ ...ROW, path: bad }] }), ShortcutError, JSON.stringify(bad));
  }
});

test('a path with spaces is allowed', () => {
  const { rows } = validateShortcuts({ enabled: true, rows: [{ ...ROW, path: 'E:/My Projects/x' }] });
  assert.equal(rows[0].path, 'E:/My Projects/x');
});

test('enabled must be a boolean and rows an array', () => {
  assert.throws(() => validateShortcuts({ enabled: 'yes', rows: [] }), /enabled/);
  assert.throws(() => validateShortcuts({ enabled: true, rows: {} }), /rows/);
});

test('read: a missing file is an empty enabled table', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ds-'));
  assert.deepEqual(await readShortcuts(dir), { enabled: true, rows: [], problems: [] });
});

test('read: a bad hand-edited row is skipped and named, the good ones survive', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ds-'));
  await fs.writeFile(path.join(dir, DESK_SHORTCUTS_FILE), JSON.stringify({
    enabled: true,
    rows: [ROW, { ...ROW, id: 'ds-bad00000', label: 'Bad', agent: 'bash' }, { ...ROW, id: 'ds-dup00000', label: 'Dup' }],
  }));
  const doc = await readShortcuts(dir);
  assert.deepEqual(doc.rows.map((r) => r.id), ['ds-abc12345']);
  assert.equal(doc.problems.length, 2);
  assert.match(doc.problems[0], /Bad/);
  assert.match(doc.problems[1], /already opens/);
});

test('read: unparseable JSON fails loudly rather than reading as empty', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ds-'));
  await fs.writeFile(path.join(dir, DESK_SHORTCUTS_FILE), '{not json');
  await assert.rejects(readShortcuts(dir), /desk-shortcuts\.json/);
});

test('write then read round-trips', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ds-'));
  const saved = await writeShortcuts(dir, { enabled: false, rows: [ROW] });
  assert.deepEqual(saved, { enabled: false, rows: [ROW] });
  assert.deepEqual(await readShortcuts(dir), { enabled: false, rows: [ROW], problems: [] });
});

test('read skips a row on the chat chord and write refuses it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ds-'));
  const onChat = { ...ROW, id: 'ds-chat0000', label: 'Chat', chord: 'ctrl+numpad_multiply' };
  await assert.rejects(writeShortcuts(dir, { enabled: true, rows: [onChat] }, { chatHotkey: 'ctrl+numpad_multiply' }),
    /already talks to the agent/);
  await fs.writeFile(path.join(dir, DESK_SHORTCUTS_FILE), JSON.stringify({ enabled: true, rows: [ROW, onChat] }));
  const doc = await readShortcuts(dir, { chatHotkey: 'ctrl+numpad_multiply' });
  assert.deepEqual(doc.rows.map((r) => r.id), ['ds-abc12345']);
  assert.match(doc.problems[0], /already talks to the agent/);
});
