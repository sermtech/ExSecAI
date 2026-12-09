/**
 * Shared multipart upload middleware for the dashboard's file-upload routes.
 *
 * Uploads are buffered in memory so the request never touches disk before the
 * FileService path guard has run; the caller writes them through
 * `FileService.writeUpload`, which sanitizes the name and refuses traversal.
 */
import fs from 'fs';
import multer from 'multer';

/**
 * The ceilings every file-browser style upload route agrees on: 50MB per file,
 * 20 files per request. Named once so the project browser, the workspace rail
 * and the workflow context drop zone cannot drift apart; a route that needs
 * different ceilings still passes its own object.
 */
export const FILE_UPLOAD_LIMITS = Object.freeze({
  maxBytes: 50 * 1024 * 1024,
  maxFiles: 20,
});

/**
 * The ceiling for the DOWNLOADS portal, which exists to move genuinely large
 * files between devices (the videos already in DOWNLOADS/ run 60-90MB). Kept
 * beside FILE_UPLOAD_LIMITS so both ceilings are visible in one place rather
 * than one of them being an inline number in a route.
 *
 * Only usable with `makeDiskUploadMiddleware`: 500MB through the memory-backed
 * middleware would hold half a gigabyte per file in RSS.
 */
export const LARGE_FILE_UPLOAD_LIMITS = Object.freeze({
  maxBytes: 500 * 1024 * 1024,
  maxFiles: 20,
});

/**
 * Build an express middleware that parses a `files` multipart field into
 * `req.files` (memory buffers) and turns multer's limit errors into a clean
 * 413 (file too big) or 400 (any other limit) instead of a 500.
 *
 * Both limits are required: an omitted limit would silently mean "unlimited",
 * which is exactly the kind of fallback this codebase forbids.
 *
 * @param {{ maxBytes: number, maxFiles: number }} limits
 * @returns {import('express').RequestHandler}
 */
export function makeUploadMiddleware({ maxBytes, maxFiles } = {}) {
  if (!maxBytes) throw new Error('makeUploadMiddleware requires maxBytes');
  if (!maxFiles) throw new Error('makeUploadMiddleware requires maxFiles');

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: maxFiles },
  });

  return (req, res, next) => {
    upload.array('files')(req, res, (err) => {
      if (err) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res.status(tooBig ? 413 : 400).json({ error: err.message || 'Upload failed' });
      }
      next();
    });
  };
}

/**
 * Same contract as `makeUploadMiddleware`, but the parts stream to disk in
 * `tmpDir` instead of being buffered in memory. `req.files[].path` is the
 * staged file; the caller moves it into place with
 * `FileService.writeUploadFile` and is responsible for nothing else -- a
 * request that fails a limit is cleaned up here.
 *
 * `tmpDir` MUST be on the same volume as the final destination, because the
 * move is an `fs.renameSync` and that throws EXDEV across volumes on Windows.
 * It must also sit OUTSIDE any directory the app serves or lists, so a
 * half-written upload is never browsable.
 *
 * @param {{ maxBytes: number, maxFiles: number, tmpDir: string }} options
 * @returns {import('express').RequestHandler}
 */
export function makeDiskUploadMiddleware({ maxBytes, maxFiles, tmpDir } = {}) {
  if (!maxBytes) throw new Error('makeDiskUploadMiddleware requires maxBytes');
  if (!maxFiles) throw new Error('makeDiskUploadMiddleware requires maxFiles');
  if (!tmpDir) throw new Error('makeDiskUploadMiddleware requires tmpDir');

  const upload = multer({
    storage: multer.diskStorage({
      destination(req, file, cb) {
        try {
          fs.mkdirSync(tmpDir, { recursive: true });
          cb(null, tmpDir);
        } catch (err) {
          cb(err);
        }
      },
    }),
    limits: { fileSize: maxBytes, files: maxFiles },
  });

  return (req, res, next) => {
    upload.array('files')(req, res, (err) => {
      if (err) {
        // Multer removes what it wrote on most error paths, but a partial file
        // from a size-limit abort is exactly the case worth being sure about:
        // an unswept staging dir grows by half a gigabyte per rejected upload.
        for (const f of req.files || []) {
          try { fs.unlinkSync(f.path); } catch { /* already gone */ }
        }
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res.status(tooBig ? 413 : 400).json({ error: err.message || 'Upload failed' });
      }
      next();
    });
  };
}
