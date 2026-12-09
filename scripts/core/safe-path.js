/**
 * `resolveWithin` -- the ONE containment rule: resolve a caller-supplied relative
 * path against a root, and refuse it unless it lands INSIDE that root.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS AN EXTRACTION AND NOT NEW SECURITY CODE
 * ---------------------------------------------------------------------------
 *
 * The rule was already written twice, identically and independently:
 * `dashboard/server/lib/workflow-file-ops.js` (in `readOutputFile` and again in
 * `writeOutputFile`) and `dashboard/server/routes/content/downloads.js`
 * (`resolveSafePath`). Both do `path.resolve` followed by
 * `startsWith(root + path.sep)`. Two copies of a security rule is exactly the
 * drift the root rail warns about, and a third was about to be written for the
 * `file` capability.
 *
 * A fourth copy still exists at `dashboard/server/lib/path-security.js`
 * (`validateFilePath`). It is deliberately NOT folded in here: it permits the
 * ROOT ITSELF, returns a `{normalized, absolute}` pair, and has five callers
 * including `FileService` and the sandbox runtime, so folding it would change
 * behaviour at each of them rather than merely deduplicate a rule. Fold it only
 * with those callers' tests in hand.
 *
 * ---------------------------------------------------------------------------
 * WHERE THIS IS STRONGER THAN WHAT IT REPLACES: REALPATH
 * ---------------------------------------------------------------------------
 *
 * Neither existing copy resolves links before comparing, and on THIS machine that
 * is a real hole rather than a theoretical one: the skills tree is built out of
 * Windows directory junctions, and `scripts/dashboard/server/lib/AGENTS.md`
 * records that a junction is created here as a routine operation. A junction
 * inside the root pointing outside it defeats a pure string comparison completely
 * -- `path.resolve` is textual and knows nothing about the filesystem.
 *
 * So both sides are resolved through `fs.realpathSync.native` before comparing.
 * The path being checked usually does NOT exist yet (a write creates it), so the
 * DEEPEST EXISTING ANCESTOR is realpath'd and the missing tail re-appended: a
 * link can only be traversed where a link exists.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT REFUSES, AND WHAT IT DELIBERATELY ALLOWS
 * ---------------------------------------------------------------------------
 *
 *   '../../etc/passwd'      REFUSED -- resolves outside the root.
 *   '/etc/passwd', 'C:\\x'  REFUSED OUTRIGHT, before resolution. `path.resolve`
 *                           silently re-roots an absolute second argument, so a
 *                           caller passing one would get a path outside the root
 *                           that the containment test then catches by luck rather
 *                           than by design. `C:foo` (drive-relative, no
 *                           separator) is refused too: `path.isAbsolute` reports
 *                           false for it while `path.resolve` resolves it against
 *                           the CURRENT DIRECTORY OF DRIVE C.
 *   'a/../b.md'             ALLOWED. A `..` in the middle that still lands inside
 *                           is not an escape, and refusing every `..` is the
 *                           deny-list mistake `expert-profile.js` records.
 *   ''  and  '.'            REFUSED. Both name the root itself, which is not
 *                           inside the root -- the same boundary both replaced
 *                           copies drew with `startsWith(root + path.sep)`, kept
 *                           byte-for-byte so migrating them changes nothing.
 */

import fs from 'fs';
import path from 'path';

import { ServiceError } from './service-error.js';

/**
 * A path that would leave its root, or could not be checked.
 *
 * Extends `ServiceError` with status 400 so the two migrated dashboard call sites
 * keep answering 400 through `route-helpers.js#handleServiceError`, which
 * branches on `instanceof ServiceError`. `WorkflowError` is a bare subclass of
 * the same base, so nothing downstream can tell the difference.
 */
export class PathEscapeError extends ServiceError {
  constructor(message) {
    super(message, 400);
  }
}

/**
 * `fs.realpathSync` the deepest ANCESTOR that exists, then re-append the rest.
 *
 * A path that does not exist has no links to follow, so resolving what does exist
 * and treating the remainder as literal is both correct and the only thing
 * possible. `.native` is used rather than the JS implementation because it is the
 * one that resolves Windows junctions; it also normalises the drive letter's
 * case, which is why BOTH sides of the comparison go through this function.
 */
function realDeepest(target) {
  let current = path.resolve(target);
  const missing = [];
  for (;;) {
    try {
      return missing.length === 0
        ? fs.realpathSync.native(current)
        : path.join(fs.realpathSync.native(current), ...missing.slice().reverse());
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const parent = path.dirname(current);
      // A root that itself does not exist: nothing to resolve, so the textual
      // path is the best answer available and containment is still decided
      // against it consistently on both sides.
      if (parent === current) return path.resolve(target);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Resolve `relPath` against `root` and refuse anything that is not strictly
 * inside it.
 *
 * @param {string} root - an absolute directory. Realpath'd before comparison.
 * @param {string} relPath - RELATIVE, always. An absolute path is refused.
 * @returns {string} the resolved absolute path, as written (not realpath'd) --
 *   callers want the name they asked for; only the CHECK needs the real one.
 * @throws {PathEscapeError}
 */
export function resolveWithin(root, relPath) {
  if (typeof root !== 'string' || root.length === 0) {
    throw new PathEscapeError('resolveWithin needs a root directory');
  }
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new PathEscapeError('names no path -- a relative path inside the root is required');
  }
  // REFUSED BEFORE RESOLUTION, not caught by the containment test afterwards.
  // `path.parse` reports a non-empty `root` for '/x', 'C:\\x' AND for the
  // drive-relative 'C:x' that `path.isAbsolute` calls relative.
  if (path.parse(relPath).root !== '') {
    throw new PathEscapeError(
      `"${relPath}" is an absolute path. Paths are relative to the root and cannot name one of their own.`,
    );
  }

  // Resolved TWICE, against two different roots, on purpose. The returned path is
  // built from the root the caller named, so it points where the caller expects;
  // the CHECK is made against the realpath'd pair, where a junction cannot hide.
  const resolved = path.resolve(root, relPath);
  const realRoot = realDeepest(root);
  const realResolved = realDeepest(path.resolve(realRoot, relPath));

  if (!realResolved.startsWith(realRoot + path.sep)) {
    throw new PathEscapeError(
      `"${relPath}" resolves outside its root and is refused.`,
    );
  }
  return resolved;
}

/**
 * One plain path segment: a name, never a path.
 *
 * ALLOW-list, not a deny-list. A deny-list of `/ \ ..` looks sufficient and is
 * not: `health:Zone.Identifier` contains none of them, and on Windows
 * `fs.readFileSync(path.join(dir, 'f.md:Zone.Identifier'))` returns the NTFS
 * ALTERNATE DATA STREAM's bytes -- verified on this machine, 2026-08-19. Windows
 * path syntax has more such corners (wildcards, reserved device names, trailing
 * dots), so naming what is allowed is the only rule that stays correct.
 *
 * Exported because `GET /api/memory/knowledge/:domain` puts an untrusted value
 * on the same filesystem. One definition of the rule, not two that can drift.
 *
 * @param {unknown} v
 * @returns {boolean}
 */
export function isPlainSegment(v) {
  if (typeof v !== 'string' || v === '.' || v === '..') return false;
  return /^[A-Za-z0-9._-]+$/.test(v);
}
