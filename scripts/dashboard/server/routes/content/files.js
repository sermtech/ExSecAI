import { Router } from 'express';
import { FileService, FileError } from '../../lib/file-service.js';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { makeUploadMiddleware, FILE_UPLOAD_LIMITS } from '../../lib/upload-middleware.js';
import { sendDirectoryZip } from '../../lib/zip-download.js';
import { fileContentHandler, fileServiceTarget, sendFileServiceDownload } from '../../lib/file-content-route.js';

export default function filesRouter(projectRoot) {
  const router = Router();
  const fileSvc = new FileService(projectRoot);

  // In-memory upload buffers (validated + written through FileService, so the
  // path guard runs before anything touches disk). Limited per file + per batch.
  const uploadMiddleware = makeUploadMiddleware(FILE_UPLOAD_LIMITS);

  // Helper: translate FileError to HTTP response
  function handleFileError(res, err) {
    if (err instanceof FileError) {
      // A 409 from a conditional write carries the file's current state, so
      // the client can offer "load theirs" without a second round trip.
      const body = { error: err.message };
      if (err.current) body.current = err.current;
      return res.status(err.status).json(body);
    }
    throw err;
  }

  // GET /api/files/tree?path=relative/path
  router.get('/tree', withErrorHandler('list directory', (req, res) => {
    const reqPath = req.query.path || '';
    const showHidden = req.query.showHidden === 'true';
    try {
      const result = fileSvc.readDir(reqPath, { showHidden });
      res.json(result);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // GET /api/files/search?q=term&showHidden=true
  router.get('/search', withErrorHandler('search files', (req, res) => {
    const q = req.query.q || '';
    const showHidden = req.query.showHidden === 'true';
    try {
      res.json(fileSvc.search(q, { showHidden }));
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // GET /api/files/content?path=relative/path
  // JSON per kind (text/markdown carry content, every other kind is metadata);
  // ?raw=1 streams the bytes. The contract is lib/file-content-route.js.
  router.get('/content', fileContentHandler('get file content',
    (req) => fileServiceTarget(fileSvc, req.query.path)));

  // GET /api/files/download?path=relative/path
  router.get('/download', withErrorHandler('download file', (req, res) => {
    const reqPath = req.query.path;
    if (!reqPath) return res.status(400).json({ error: 'path query parameter required' });

    try {
      return sendFileServiceDownload(res, fileSvc, reqPath);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // GET /api/files/download-zip?path=relative/dir - stream a directory as a .zip
  // attachment. Excludes .git/ and node_modules/ so the archive matches the
  // browser view.
  router.get('/download-zip', withErrorHandler('download folder zip', (req, res) => {
    const reqPath = req.query.path || '';
    try {
      return sendDirectoryZip(res, fileSvc, reqPath);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // POST /api/files/reveal - open this path in Explorer on the host.
  // Containment is FileService's, the same guard download/preview/zip use.
  router.post('/reveal', withErrorHandler('reveal in explorer', (req, res) => {
    try {
      res.json(fileSvc.revealPath(req.body?.path || ''));
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // POST /api/files/content - Save file content
  router.post('/content', withErrorHandler('save file content', (req, res) => {
    const { path: filePath, content, expectedModified } = req.body;
    if (!filePath) return res.status(400).json({ error: 'path is required' });
    if (content === undefined) return res.status(400).json({ error: 'content is required' });

    try {
      // expectedModified is optional: callers that did not read the file first
      // (scripts, the ralph routes) keep writing unconditionally.
      const result = fileSvc.writeFile(filePath, content, { expectedModified });
      res.json(result);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // POST /api/files/create - Create new file or directory
  router.post('/create', withErrorHandler('create file', (req, res) => {
    const { path: filePath, type, content } = req.body;
    if (!filePath) return res.status(400).json({ error: 'path is required' });

    try {
      const result = fileSvc.createEntry(filePath, type, content);
      res.status(201).json(result);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // POST /api/files/upload - Upload one or more files (multipart) into a directory
  router.post('/upload', uploadMiddleware, withErrorHandler('upload files', (req, res) => {
    const dir = req.body?.path || '';
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json({ error: 'no files uploaded' });

    try {
      const saved = files.map(f => fileSvc.writeUpload(dir, f.originalname, f.buffer));
      res.status(201).json({ ok: true, saved });
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // PUT /api/files/rename - Rename a file or directory
  router.put('/rename', withErrorHandler('rename file', (req, res) => {
    const { oldPath, newPath } = req.body;
    if (!oldPath || !newPath) {
      return res.status(400).json({ error: 'oldPath and newPath are required' });
    }

    try {
      const result = fileSvc.rename(oldPath, newPath);
      res.json(result);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  // DELETE /api/files?path=relative/path
  router.delete('/', withErrorHandler('delete file', (req, res) => {
    const reqPath = req.query.path;
    if (!reqPath) return res.status(400).json({ error: 'path query parameter required' });

    try {
      const result = fileSvc.remove(reqPath);
      res.json(result);
    } catch (err) {
      handleFileError(res, err);
    }
  }));

  return router;
}
