import fs from 'node:fs';
import path from 'node:path';

/**
 * Content-hashed Vite assets under /assets/: cache for a year and serve the
 * .br/.gz copies made at build time (vite.config.ts) instead of compressing
 * the 2.5 MB entry chunk on every request.
 *
 * WHY the encoding is set before sendFile: compression() runs earlier in the
 * chain and skips a response that already carries Content-Encoding.
 */
export const ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * express.static options: immutable for files under <distDir>/assets only; every
 * other file keeps express.static's default headers.
 * @param {string} distDir the client dist folder
 */
export function staticOptions(distDir) {
  const assetsDir = path.resolve(distDir, 'assets') + path.sep;
  return {
    setHeaders(res, filePath) {
      if (path.resolve(filePath).startsWith(assetsDir)) res.setHeader('Cache-Control', ASSET_CACHE_CONTROL);
    },
  };
}

async function isFile(p) {
  try {
    return (await fs.promises.stat(p)).isFile();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    throw err;
  }
}

/**
 * Serve <file>.br / <file>.gz when the client accepts it; anything else (Range, no
 * pre-compressed copy, a path `resolveRaw` refuses) falls through to express.static.
 * `cacheControl` null keeps send's default, the same one express.static gives.
 */
function precompressed(resolveRaw, cacheControl) {
  return async (req, res, next) => {
    try {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range) return next();
      let rel;
      try {
        rel = decodeURIComponent(req.path);
      } catch {
        return next();
      }
      if (rel.includes('\0')) return next();
      const raw = resolveRaw(rel);
      if (!raw) return next();
      for (const [enc, ext] of [['br', '.br'], ['gzip', '.gz']]) {
        if (!req.acceptsEncodings(enc)) continue;
        if (!(await isFile(raw + ext)) || !(await isFile(raw))) continue;
        res.type(path.extname(raw));
        res.setHeader('Content-Encoding', enc);
        res.setHeader('Vary', 'Accept-Encoding');
        if (cacheControl) res.setHeader('Cache-Control', cacheControl);
        return res.sendFile(raw + ext, (err) => {
          if (!err) return;
          if (res.headersSent) return next(err);
          // The copy vanished (a rebuild) or failed: never answer with the year-long
          // cache or the encoding of a file that was not sent.
          for (const h of ['Content-Encoding', 'Cache-Control', 'Vary', 'Content-Type']) res.removeHeader(h);
          return err.code === 'ENOENT' ? next() : next(err);
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Mount at '/assets': the content-hashed Vite output, immutable for a year.
 * @param {string} distDir the client dist folder
 * @returns {import('express').RequestHandler}
 */
export function makePrecompressedAssets(distDir) {
  const assetsDir = path.resolve(distDir, 'assets');
  return precompressed((rel) => {
    const raw = path.resolve(assetsDir, '.' + path.sep + rel);
    return raw.startsWith(assetsDir + path.sep) ? raw : null;
  }, ASSET_CACHE_CONTROL);
}

/** The voice runtime and models (public/ -> dist): the build pre-compresses these too. */
export const VOICE_FILE_DIRS = ['ort', 'models'];
export const VOICE_ROOT_FILES = ['silero_vad_v5.onnx'];

/**
 * Mount at '/'. The voice runtime and models (10.6 MB wasm, the KWS pack, ONNX
 * models) were brotli-compressed per request: 2-6 s each on a first load. Their
 * names are not content-hashed, so they keep express.static's revalidating cache;
 * only the compression moves to build time.
 * @param {string} distDir the client dist folder
 * @returns {import('express').RequestHandler}
 */
export function makePrecompressedVoiceFiles(distDir) {
  const root = path.resolve(distDir);
  const dirs = VOICE_FILE_DIRS.map((d) => path.join(root, d) + path.sep);
  const files = new Set(VOICE_ROOT_FILES.map((f) => path.join(root, f)));
  return precompressed((rel) => {
    const raw = path.resolve(root, '.' + path.sep + rel);
    return files.has(raw) || dirs.some((d) => raw.startsWith(d)) ? raw : null;
  }, null);
}
