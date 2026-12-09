/**
 * Shared directory-as-zip streaming for the file-browser style routes.
 */
import path from 'path';
import { ZipArchive } from 'archiver';

/**
 * Strip everything that would end the `filename="..."` parameter early or
 * corrupt the header. Directory names are user-created through the file
 * browser, so the basename reaching Content-Disposition is attacker-influenced
 * text: a quote closes the parameter and the remainder is then read as further
 * header parameters. Quotes, backslashes, semicolons and control characters go;
 * everything else is left alone so ordinary names stay readable.
 *
 * @param {string} name
 * @returns {string}
 */
export function safeHeaderName(name) {
  // eslint-disable-next-line no-control-regex
  return name.replace(/["\\;\r\n\x00-\x1f]/g, '');
}

/**
 * Stream a directory as a .zip attachment on `res`.
 *
 * Path resolution and traversal guarding are the caller's `fileSvc`'s job: a
 * bad path throws `FileError` out of here so the route's existing
 * `handleServiceError` maps it to the right status. A path that resolves but is
 * not a directory is answered with 400 directly.
 *
 * @param {import('express').Response} res
 * @param {import('./file-service.js').FileService} fileSvc
 * @param {string} relPath - Directory relative to the service root ('' = root)
 */
export function sendDirectoryZip(res, fileSvc, relPath) {
  const stat = fileSvc.stat(relPath);
  if (stat.type !== 'directory') {
    return res.status(400).json({ error: 'Path is not a directory' });
  }
  const { absolute } = fileSvc.resolvePath(relPath);
  const zipName = `${safeHeaderName(path.basename(absolute)) || 'files'}.zip`;

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

  const archive = new ZipArchive({ zlib: { level: 9 } });
  archive.on('error', (err) => { res.destroy(err); });
  // Abort the archive if the client disconnects mid-download so we stop
  // walking the directory and don't leak file I/O.
  res.on('close', () => { archive.abort(); });
  archive.pipe(res);
  // Mirror FileService.readDir's hard excludes so the archive matches the
  // file browser view and never bundles VCS/dep noise.
  archive.glob('**/*', { cwd: absolute, dot: true, ignore: ['.git/**', 'node_modules/**'] });
  // finalize() returns a promise; on abort/disconnect it rejects, so catch
  // it to avoid an unhandled rejection (the error handler above already
  // tore down the socket).
  archive.finalize().catch(() => { /* socket already destroyed */ });
}
