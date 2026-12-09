import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  addFavorite,
  removeFavorite,
  reorderFavorites,
  listFavorites,
  updateFavorite,
  filePath,
} from '../scripts/core/favorites.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fav-'));
}

test('filePath resolves favorites.json inside the config dir', () => {
  const dir = tmpConfig();
  assert.equal(filePath(dir), path.join(dir, 'favorites.json'));
});

test('addFavorite creates a record and listFavorites returns it', () => {
  const dir = tmpConfig();
  const f = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'Daily standup' });
  assert.match(f.id, /^fav-/);
  assert.equal(f.type, 'prompt');
  assert.equal(f.ref, 'p-1');
  assert.equal(f.label, 'Daily standup');
  assert.equal(f.order, 0);
  assert.ok(typeof f.addedAt === 'number');
  const all = listFavorites(dir);
  assert.equal(all.length, 1);
  assert.equal(all[0].id, f.id);
});

test('addFavorite validates type, ref, label (fail fast)', () => {
  const dir = tmpConfig();
  assert.throws(() => addFavorite(dir, { type: 'bogus', ref: 'x', label: 'y' }), /invalid favorite type/);
  assert.throws(() => addFavorite(dir, { type: 'task', ref: '', label: 'y' }), /ref/);
  assert.throws(() => addFavorite(dir, { type: 'task', ref: 'x', label: '' }), /label/);
});

test('addFavorite is idempotent on (type, ref) dedup', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'file', ref: 'CLAUDE.md', label: 'CLAUDE.md' });
  const b = addFavorite(dir, { type: 'file', ref: 'CLAUDE.md', label: 'different label' });
  assert.equal(a.id, b.id);
  assert.equal(listFavorites(dir).length, 1);
});

test('listFavorites returns items sorted by order ascending', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  const b = addFavorite(dir, { type: 'task', ref: 't-1', label: 'B' });
  const c = addFavorite(dir, { type: 'file', ref: 'f-1', label: 'C' });
  const all = listFavorites(dir);
  assert.deepEqual(all.map((f) => f.id), [a.id, b.id, c.id]);
  assert.deepEqual(all.map((f) => f.order), [0, 1, 2]);
});

test('removeFavorite removes by id; missing id throws (fail fast)', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  const res = removeFavorite(dir, a.id);
  assert.deepEqual(res, { removed: true });
  assert.equal(listFavorites(dir).length, 0);
  assert.throws(() => removeFavorite(dir, 'fav-nope'), /favorite not found/);
});

test('reorderFavorites reassigns order by index; unknown id throws', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  const b = addFavorite(dir, { type: 'task', ref: 't-1', label: 'B' });
  const c = addFavorite(dir, { type: 'file', ref: 'f-1', label: 'C' });
  const out = reorderFavorites(dir, [c.id, a.id, b.id]);
  assert.deepEqual(out.map((f) => f.id), [c.id, a.id, b.id]);
  assert.deepEqual(out.map((f) => f.order), [0, 1, 2]);
  assert.throws(() => reorderFavorites(dir, ['fav-nope']), /unknown id/i);
});

test('reorderFavorites keeps unlisted favorites stably after the listed ones', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  const b = addFavorite(dir, { type: 'task', ref: 't-1', label: 'B' });
  const c = addFavorite(dir, { type: 'file', ref: 'f-1', label: 'C' });
  const out = reorderFavorites(dir, [c.id]);
  assert.equal(out[0].id, c.id);
  // a and b keep their relative order after c
  const rest = out.slice(1).map((f) => f.id);
  assert.deepEqual(rest, [a.id, b.id]);
});

test('favorites persist across a fresh read', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  const raw = JSON.parse(fs.readFileSync(filePath(dir), 'utf8'));
  assert.equal(raw.length, 1);
  assert.equal(raw[0].id, a.id);
});

test('page type: internal route accepted; external or protocol-relative rejected', () => {
  const dir = tmpConfig();
  const f = addFavorite(dir, { type: 'page', ref: '/automations', label: 'Automations' });
  assert.equal(f.type, 'page');
  assert.throws(() => addFavorite(dir, { type: 'page', ref: 'automations', label: 'x' }), /page ref/);
  assert.throws(() => addFavorite(dir, { type: 'page', ref: '//evil.com', label: 'x' }), /page ref/);
  assert.throws(() => addFavorite(dir, { type: 'page', ref: 'https://a.com', label: 'x' }), /page ref/);
});

test('url type: only http and https accepted', () => {
  const dir = tmpConfig();
  assert.equal(addFavorite(dir, { type: 'url', ref: 'https://example.com/a?b=1', label: 'Ex' }).type, 'url');
  assert.equal(addFavorite(dir, { type: 'url', ref: 'http://example.com', label: 'Ex2' }).type, 'url');
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'not a url', '/relative']) {
    assert.throws(() => addFavorite(dir, { type: 'url', ref: bad, label: 'x' }), /url ref/, bad);
  }
});

test('group: trimmed and stored; empty omits the key; bad values throw', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A', group: '  Work  ' });
  assert.equal(a.group, 'Work');
  const b = addFavorite(dir, { type: 'prompt', ref: 'p-2', label: 'B', group: '   ' });
  assert.ok(!('group' in b));
  const c = addFavorite(dir, { type: 'prompt', ref: 'p-3', label: 'C', group: null });
  assert.ok(!('group' in c));
  const raw = JSON.parse(fs.readFileSync(filePath(dir), 'utf8'));
  assert.ok(!('group' in raw[1]) && !('group' in raw[2]));
  assert.throws(() => addFavorite(dir, { type: 'prompt', ref: 'p-4', label: 'D', group: 5 }), /group/);
  assert.throws(() => addFavorite(dir, { type: 'prompt', ref: 'p-5', label: 'E', group: 'x'.repeat(41) }), /group/);
  assert.equal(addFavorite(dir, { type: 'prompt', ref: 'p-6', label: 'F', group: 'x'.repeat(40) }).group.length, 40);
});

test('updateFavorite changes label and group, keeps order, returns the record', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  const b = addFavorite(dir, { type: 'task', ref: 't-1', label: 'B' });
  const out = updateFavorite(dir, a.id, { label: 'A2', group: ' G ' });
  assert.equal(out.label, 'A2');
  assert.equal(out.group, 'G');
  assert.equal(out.order, 0);
  assert.deepEqual(listFavorites(dir).map((f) => f.id), [a.id, b.id]);
  const cleared = updateFavorite(dir, a.id, { group: null });
  assert.ok(!('group' in cleared));
  updateFavorite(dir, a.id, { group: 'G' });
  assert.ok(!('group' in updateFavorite(dir, a.id, { group: '' })));
  assert.ok(!('group' in listFavorites(dir)[0]));
});

test('updateFavorite validates: unknown field, non-object, bad label, bad group, unknown id', () => {
  const dir = tmpConfig();
  const a = addFavorite(dir, { type: 'prompt', ref: 'p-1', label: 'A' });
  assert.throws(() => updateFavorite(dir, a.id, { ref: 'x' }), /unknown field/);
  assert.throws(() => updateFavorite(dir, a.id, { type: 'task' }), /unknown field/);
  assert.throws(() => updateFavorite(dir, a.id, null), /patch/);
  assert.throws(() => updateFavorite(dir, a.id, 'x'), /patch/);
  assert.throws(() => updateFavorite(dir, a.id, [1]), /patch/);
  assert.throws(() => updateFavorite(dir, a.id, { label: '  ' }), /label/);
  assert.throws(() => updateFavorite(dir, a.id, { label: 3 }), /label/);
  assert.throws(() => updateFavorite(dir, a.id, { group: 'x'.repeat(41) }), /group/);
  assert.throws(() => updateFavorite(dir, 'fav-nope', { label: 'x' }), /favorite not found: fav-nope/);
  assert.equal(listFavorites(dir)[0].label, 'A');
});

test('page type: refs that browsers resolve off-origin are rejected', () => {
  const dir = tmpConfig();
  for (const ref of ['/\\evil.com', '/\t/evil.com', '/\n/evil.com', '/a\\b', '/a\x00b', '/a\x7fb']) {
    assert.throws(() => addFavorite(dir, { type: 'page', ref, label: 'x' }), /page ref/, JSON.stringify(ref));
  }
});

test('page type: ordinary in-app paths stay allowed', () => {
  const dir = tmpConfig();
  for (const ref of ['/workspaces/abc?x=1', '/%2F%2Fevil.com', '/files?path=a%20b']) {
    assert.equal(addFavorite(dir, { type: 'page', ref, label: 'x' }).ref, ref);
  }
});
