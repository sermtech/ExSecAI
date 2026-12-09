/**
 * The ONE content-read handler and the ONE download helper for every file
 * explorer surface (contract: docs/plans/2026-10-01-one-file-system.md).
 *
 * Routes keep their OWN root and containment: each resolves the request to an
 * absolute path inside its root and hands it here. This module decides only how
 * a contained file is answered, so the four explorers cannot disagree about it.
 */
import path from 'path';
import { FileError, describeFileAt, statFile } from './file-service.js';
import { fileKindAt } from './file-sniff.js';
import { extOf, isEditableKind, kindOf, mimeOf } from './file-types.js';
import { handleServiceError, withErrorHandler } from './route-helpers.js';

/**
 * Stream the bytes inline. `res.sendFile` answers Range with 206, which is what
 * lets a `<video>` seek. Text kinds go out as text/plain whatever their
 * extension, so an .html or .xml is never rendered on the dashboard's origin;
 * SVG (an image that can carry script) is sandboxed.
 * @param {import('express').Response} res
 * @param {string} absolute - already contained by the caller
 */
export function sendRawFile(res, absolute) {
  statFile(absolute);
  const kind = fileKindAt(absolute);
  let contentType;
  if (isEditableKind(kind)) contentType = 'text/plain; charset=utf-8';
  else if (kind === 'binary' && kindOf(absolute) !== 'binary') contentType = 'application/octet-stream';
  else contentType = mimeOf(absolute);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Set BEFORE sendFile: express only infers a type when one is absent.
  res.setHeader('Content-Type', contentType);
  if (extOf(absolute) === 'svg') res.setHeader('Content-Security-Policy', 'sandbox');
  // dotfiles 'allow': containment is the caller's, and the explorers list
  // hidden files when asked to.
  res.sendFile(absolute, { dotfiles: 'allow' }, (err) => {
    if (err && !res.headersSent) res.status(err.status || 500).json({ error: err.message });
  });
}

/**
 * Answer a content read for a contained file: `?raw=1` streams the bytes,
 * anything else is the JSON contract from `describeFileAt` (`?lines=N` gives a
 * partial text read; `?meta=1`, which workflows callers still send, is the
 * default now and changes nothing). Throws `ServiceError`s for the caller.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {string} absolute
 * @param {string} displayPath
 */
export function sendFileContent(req, res, absolute, displayPath) {
  if (req.query.raw === '1' || req.query.raw === 'true') return sendRawFile(res, absolute);
  res.json(describeFileAt(absolute, displayPath, { lines: req.query.lines }));
}

/**
 * Build a content-read route handler. `resolveTarget(req, res)` returns
 * `{ absolute, displayPath }` for a path inside the route's own root, or null
 * when it has already answered (e.g. an unknown workspace).
 * @param {string} action
 * @param {(req: import('express').Request, res: import('express').Response) => ({ absolute: string, displayPath: string } | null)} resolveTarget
 */
export function fileContentHandler(action, resolveTarget) {
  return withErrorHandler(action, (req, res) => {
    try {
      const target = resolveTarget(req, res);
      if (!target) return;
      sendFileContent(req, res, target.absolute, target.displayPath);
    } catch (err) {
      handleServiceError(res, err);
    }
  });
}

/**
 * `{ absolute, displayPath }` for a relative path through a pre-rooted
 * FileService (its `validateFilePath` is the containment).
 * @param {import('./file-service.js').FileService} fileSvc
 * @param {unknown} relPath
 */
export function fileServiceTarget(fileSvc, relPath) {
  if (typeof relPath !== 'string' || !relPath) throw new FileError('path query parameter required', 400);
  const { absolute, normalized } = fileSvc.resolvePath(relPath);
  return { absolute, displayPath: normalized.replace(/\\/g, '/') };
}

/**
 * Send a contained file as an attachment. `res.download` answers Range, so a
 * dropped download can resume; nosniff on every one.
 * @param {import('express').Response} res
 * @param {string} absolute
 * @param {string} [name]
 */
export function sendDownload(res, absolute, name = path.basename(absolute)) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.download(absolute, name);
}

/**
 * Download a relative path through a pre-rooted FileService: 404 when missing,
 * 400 when it is not a file. Throws `FileError` for the caller to map.
 * @param {import('express').Response} res
 * @param {import('./file-service.js').FileService} fileSvc
 * @param {string} relPath
 */
export function sendFileServiceDownload(res, fileSvc, relPath) {
  if (fileSvc.stat(relPath).type !== 'file') throw new FileError('Path is not a file', 400);
  return sendDownload(res, fileSvc.resolvePath(relPath).absolute);
}
