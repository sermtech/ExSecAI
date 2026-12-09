/**
 * `resolveWithin` -- the one containment rule, and every way out of a root.
 *
 * Each escape attempt is its OWN test, so a mutation that breaks one of them is
 * named by the failure rather than hidden inside a loop. The junction test is the
 * one the two copies this replaces would have failed: they compare strings, and a
 * string comparison knows nothing about a link.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PathEscapeError, resolveWithin } from '../scripts/core/safe-path.js';

function roots(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'safe-path-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'inside.md'), 'in', 'utf8');
  fs.writeFileSync(path.join(outside, 'secret.md'), 'out', 'utf8');
  return { base, root, outside };
}

/**
 * A DIRECTORY LINK inside the root pointing outside it.
 *
 * On Windows this is a junction, which needs no elevation -- and is exactly what
 * this machine's skill tree is built from, so it is the realistic case rather
 * than an exotic one. Returns false when the platform refuses to make one, so the
 * test SKIPS loudly instead of passing without having tested anything.
 */
function linkOut(root, name, target) {
  try {
    if (process.platform === 'win32') {
      execFileSync('cmd', ['/c', 'mklink', '/J', path.join(root, name), target], { stdio: 'ignore' });
    } else {
      fs.symlinkSync(target, path.join(root, name), 'dir');
    }
    return true;
  } catch {
    return false;
  }
}

test('a plain relative path inside the root resolves', (t) => {
  const { root } = roots(t);
  assert.equal(resolveWithin(root, 'inside.md'), path.join(root, 'inside.md'));
});

test('a nested path that does not exist yet resolves -- a write creates it', (t) => {
  const { root } = roots(t);
  assert.equal(resolveWithin(root, 'a/b/c.md'), path.join(root, 'a', 'b', 'c.md'));
});

test('".." IN THE MIDDLE is allowed when it still lands inside', (t) => {
  // Refusing every ".." is the deny-list mistake `expert-profile.js` records:
  // 10 of the live root's knowledge files depend on a ".." inside a name.
  const { root } = roots(t);
  assert.equal(resolveWithin(root, 'sub/../inside.md'), path.join(root, 'inside.md'));
});

test('"../../etc" is REFUSED', (t) => {
  const { root } = roots(t);
  assert.throws(() => resolveWithin(root, '../outside/secret.md'), PathEscapeError);
  assert.throws(() => resolveWithin(root, '../../etc/passwd'), /resolves outside its root/);
});

test('an ABSOLUTE path is refused outright, not silently re-rooted', (t) => {
  // `path.resolve(root, '/etc/passwd')` ignores the root entirely. Refusing the
  // shape says so; letting the containment test catch it would be luck.
  const { root, outside } = roots(t);
  const absolute = process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/passwd';
  assert.throws(() => resolveWithin(root, absolute), /is an absolute path/);
  assert.throws(() => resolveWithin(root, path.join(outside, 'secret.md')), /is an absolute path/);
});

test('a DRIVE-RELATIVE path is refused, though path.isAbsolute calls it relative', (t) => {
  // `C:foo` resolves against the current directory OF DRIVE C, which is not the
  // root and is not knowable from here.
  const { root } = roots(t);
  assert.equal(path.win32.isAbsolute('C:foo'), false, 'premise: node calls this relative');
  if (process.platform !== 'win32') return;
  assert.throws(() => resolveWithin(root, 'C:foo'), /is an absolute path/);
});

test('a LINK inside the root pointing OUTSIDE it is REFUSED', (t) => {
  // THE CASE THE TWO REPLACED COPIES MISS. `path.resolve` is textual:
  // `<root>/escape/secret.md` starts with `<root>` and always will, however far
  // the link actually goes. This machine's skill tree is built out of junctions,
  // so a directory link inside a data root is a routine object here.
  const { root, outside } = roots(t);
  if (!linkOut(root, 'escape', outside)) {
    t.skip('this platform would not create a directory link');
    return;
  }
  assert.equal(fs.existsSync(path.join(root, 'escape', 'secret.md')), true, 'premise: the link works');
  assert.throws(() => resolveWithin(root, 'escape/secret.md'), /resolves outside its root/);
});

test('a link inside the root pointing back INSIDE it is allowed', (t) => {
  // The realpath check must refuse an escape, not every link.
  const { root } = roots(t);
  const sub = path.join(root, 'sub');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'ok.md'), 'ok', 'utf8');
  if (!linkOut(root, 'alias', sub)) {
    t.skip('this platform would not create a directory link');
    return;
  }
  assert.equal(resolveWithin(root, 'alias/ok.md'), path.join(root, 'alias', 'ok.md'));
});

test('a root that is ITSELF a link still accepts its own contents', (t) => {
  // Realpath'ing only one side would refuse everything under a junctioned root.
  const { base, root } = roots(t);
  const aliasRoot = path.join(base, 'root-alias');
  try {
    if (process.platform === 'win32') {
      execFileSync('cmd', ['/c', 'mklink', '/J', aliasRoot, root], { stdio: 'ignore' });
    } else {
      fs.symlinkSync(root, aliasRoot, 'dir');
    }
  } catch {
    t.skip('this platform would not create a directory link');
    return;
  }
  assert.equal(resolveWithin(aliasRoot, 'inside.md'), path.join(aliasRoot, 'inside.md'));
});

test('the ROOT ITSELF is refused -- "" and "."', (t) => {
  // The boundary both replaced copies drew with `startsWith(root + path.sep)`,
  // kept exactly so migrating them changes no behaviour.
  const { root } = roots(t);
  assert.throws(() => resolveWithin(root, ''), /names no path/);
  assert.throws(() => resolveWithin(root, '.'), /resolves outside its root/);
});

test('a non-string path or root is refused rather than coerced', (t) => {
  const { root } = roots(t);
  for (const bad of [null, undefined, 7, {}, ['a']]) {
    assert.throws(() => resolveWithin(root, bad), PathEscapeError, `accepted ${JSON.stringify(bad ?? null)}`);
    assert.throws(() => resolveWithin(bad, 'x.md'), PathEscapeError, `accepted root ${JSON.stringify(bad ?? null)}`);
  }
});

test('a sibling whose name merely STARTS WITH the root name is refused', (t) => {
  // The classic off-by-one of a `startsWith` guard written without the separator:
  // `<base>/root-evil` starts with `<base>/root`.
  const { base, root } = roots(t);
  fs.mkdirSync(path.join(base, 'root-evil'));
  fs.writeFileSync(path.join(base, 'root-evil', 'x.md'), 'x', 'utf8');
  assert.throws(() => resolveWithin(root, '../root-evil/x.md'), /resolves outside its root/);
});

test('the refusal carries status 400, so the migrated routes still answer 400', (t) => {
  const { root } = roots(t);
  try {
    resolveWithin(root, '../outside/secret.md');
    assert.fail('should have thrown');
  } catch (err) {
    assert.equal(err.status, 400);
  }
});
