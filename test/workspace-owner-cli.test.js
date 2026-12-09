/**
 * scripts/workspace-owner.js: list, set, refuse an unknown pack, usage exit 2. Runs the real
 * script against a temp data root (--data-root); never the live root.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WorkspaceManager } from '../scripts/dashboard/server/lib/workspace-manager.js';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'workspace-owner.js');

function root() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-owner-cli-'));
  fs.mkdirSync(path.join(r, 'CONFIG'));
  fs.mkdirSync(path.join(r, 'AGENTS', 'studies-career'), { recursive: true });
  const m = new WorkspaceManager(path.join(r, 'CONFIG', 'workspaces.json'));
  const a = m.create({ name: 'CRS201', directory: path.join(r, 'psy') });
  const b = m.create({ name: 'Anita', directory: path.join(r, 'anita') });
  return { r, a, b, registry: () => JSON.parse(fs.readFileSync(path.join(r, 'CONFIG', 'workspaces.json'), 'utf8')).workspaces };
}

function run(r, ...args) {
  // EXSECAI_DATA_DIR is cleared so only the --data-root flag can name the root.
  const env = { ...process.env, EXSECAI_DATA_DIR: '' };
  return spawnSync(process.execPath, [script, ...args, `--data-root=${r}`], { encoding: 'utf8', env });
}

test('no arguments lists every workspace with its owner', () => {
  const e = root();
  const out = run(e.r);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.includes(`${e.a.id}  CRS201  (none)`));
  assert.ok(out.stdout.includes(`${e.b.id}  Anita  (none)`));
});

test('set an owner, then the list shows it and routing.md has the owners block', () => {
  const e = root();
  const set = run(e.r, e.a.id, 'studies-career');
  assert.equal(set.status, 0, set.stderr);
  assert.equal(e.registry()[e.a.id].owner, 'studies-career');
  assert.ok(run(e.r).stdout.includes(`${e.a.id}  CRS201  studies-career`));
  const routing = fs.readFileSync(path.join(e.r, 'MEMORY', 'routing.md'), 'utf8');
  assert.ok(routing.includes(`- CRS201 | workspace/${e.a.id} | owner studies-career`));
});

test('none clears the owner; --private=true sets private', () => {
  const e = root();
  run(e.r, e.a.id, 'studies-career');
  const clear = run(e.r, e.a.id, 'none', '--private=true');
  assert.equal(clear.status, 0, clear.stderr);
  assert.equal(e.registry()[e.a.id].owner, undefined);
  assert.equal(e.registry()[e.a.id].private, true);
});

test('an unknown pack is refused (exit 1, slug named, nothing written)', () => {
  const e = root();
  const out = run(e.r, e.a.id, 'ghost');
  assert.equal(out.status, 1);
  assert.match(out.stderr, /ghost/);
  assert.equal(e.registry()[e.a.id].owner, undefined);
});

test('an unknown workspace id is refused (exit 1)', () => {
  const e = root();
  const out = run(e.r, 'fw-nope', 'studies-career');
  assert.equal(out.status, 1);
  assert.match(out.stderr, /not found/i);
});

test('usage mistakes exit 2 on stderr: one positional, three positionals, a bad flag, bad --private', () => {
  const e = root();
  for (const args of [[e.a.id], [e.a.id, 'a', 'b'], ['--bogus'], [e.a.id, 'studies-career', '--private=maybe']]) {
    const out = run(e.r, ...args);
    assert.equal(out.status, 2, `${args.join(' ')} -> ${out.stderr}`);
    assert.match(out.stderr, /^usage:/m);
    assert.equal(out.stdout, '');
  }
});

test('--private alone (no owner change) needs a workspace id and an owner argument', () => {
  const e = root();
  assert.equal(run(e.r, '--private=true').status, 2);
});

test('--help prints usage on stdout, exit 0', () => {
  const out = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^usage:/i);
});
