/**
 * Where a typed node may touch the filesystem: THIS automation's folder or THIS
 * run's folder, nothing else -- with one READ-ONLY exception, the data root.
 *
 * The `file` capability is already bounded by the data root (and by realpath).
 * That bound is far wider than a canvas node needs -- the data root holds the
 * owner's tasks, memory and `.env` -- so a node's path is narrowed further here,
 * before the capability sees it. Shared by `file` and `google --attach`, so the
 * two cannot disagree about what "inside the automation" means.
 *
 * A path that STARTS WITH "/" means "relative to the data root" and may only be
 * READ: `{{ file "/MEMORY/voice/email-voice.md" }}`, the `file` node's read and
 * list. Shared owner data (his voice profile) lives there, and copying it into
 * every automation would leave the copies to drift. Writes and attachments
 * (`folderPath`) refuse it, so a data-root file can be looked at but never
 * changed, and never sent out as an attachment.
 *
 * Imports only TYPES from `node-type.ts`: that file imports this one (the
 * template pre-read needs `readPath`), so a value import back would be a cycle.
 */

import path from 'node:path';

import type { NodeEnv } from './node-type.ts';

/** A path a template or setting may name inside the automation folder: no escapes, not absolute. */
export function relativePathProblem(p: string): string | null {
  if (p.length === 0) return 'is empty';
  if (/^([A-Za-z]:|[\\/])/.test(p)) return 'must be relative to the automation folder, not absolute';
  if (p.split(/[\\/]/).includes('..')) return 'must not climb out of the automation folder with ".."';
  return null;
}

/** "/x/y" (one slash) is a data-root path; "//x" looks like a UNC path and stays refused. */
export const isDataRootPath = (p: string): boolean => p.startsWith('/') && !p.startsWith('//');

function dataRootPathProblem(p: string): string | null {
  const rest = p.slice(1);
  if (rest.length === 0) return 'names the data root itself, not a file or folder in it';
  if (/^([A-Za-z]:|[\\/])/.test(rest)) return 'is not a data-root path (a drive letter or a second separator follows the "/")';
  const segments = rest.split(/[\\/]/);
  if (segments.includes('..')) return 'must not climb out of the data root with ".."';
  // A read lands in a prompt and a prompt leaves the machine, so a secret is
  // refused by shape: `.env` (API keys), `ssl/` (the private key), and every dot
  // segment (`.git`, `.lancedb`), which is never content.
  if (segments.some((s) => s.startsWith('.') && s !== '.') || segments[0]?.toLowerCase() === 'ssl') {
    return 'names a secret (a dot file or folder, or ssl/), which is never read into a prompt';
  }
  return null;
}

/** What is wrong with a path that will be READ (data-root or automation-relative), or null. */
export function readPathProblem(p: string): string | null {
  return isDataRootPath(p) ? dataRootPathProblem(p) : relativePathProblem(p);
}

/**
 * A path that will be READ, as a data-root-relative path for `caps.file`:
 * `/MEMORY/a.md` -> `MEMORY/a.md`; anything else is `folderPath`'s.
 */
export function readPath(env: NodeEnv, raw: unknown, what: string): string {
  if (typeof raw !== 'string' || !isDataRootPath(raw)) return folderPath(env, raw, what);
  const problem = dataRootPathProblem(raw);
  if (problem !== null) throw new Error(`${what}: path ${JSON.stringify(raw)} ${problem}`);
  return path.posix.normalize(raw.slice(1).replaceAll('\\', '/')).replace(/\/$/, '');
}

/**
 * A node's path setting for a WRITE or an attachment, resolved, to a data-root-relative path.
 *
 *   `notes/a.md`                     -> `<automationDir>/notes/a.md`
 *   `{{ run.folder }}/out.txt`       -> the run folder, kept as printed
 *   `{{ automation.folder }}/a.md`   -> the automation folder, kept as printed
 *
 * A data-root path ("/x") is refused with its own message: it is read-only.
 * Other absolute paths and any `..` segment are refused outright (a `..` that would
 * land back inside is still refused: a path a template computes should never
 * need one, and a deny of every `..` cannot be argued with).
 */
export function folderPath(env: NodeEnv, raw: unknown, what: string): string {
  if (typeof raw !== 'string') {
    throw new Error(`${what}: a path must resolve to text, not ${raw === null ? 'null' : typeof raw}`);
  }
  if (isDataRootPath(raw)) {
    throw new Error(
      `${what}: path ${JSON.stringify(raw)} starts with "/", which means a data-root path and is read-only; ` +
      'a write or attachment path must be relative to the automation folder, not absolute',
    );
  }
  const problem = relativePathProblem(raw);
  if (problem !== null) throw new Error(`${what}: path ${JSON.stringify(raw)} ${problem}`);
  const clean = path.posix.normalize(raw.replaceAll('\\', '/'));
  const inside = (dir: string): boolean => clean === dir || clean.startsWith(`${dir}/`);
  if (inside(env.runDir) || inside(env.automationDir)) return clean;
  return `${env.automationDir}/${clean}`;
}
