import express from 'express';
import fs from 'fs';
import path from 'path';
import { resolveWithin } from '../../../../core/safe-path.js';
import { FileService, FileError } from '../../lib/file-service.js';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { makeDiskUploadMiddleware, LARGE_FILE_UPLOAD_LIMITS } from '../../lib/upload-middleware.js';
import { sendDirectoryZip } from '../../lib/zip-download.js';
import { sendDownload, sendFileServiceDownload } from '../../lib/file-content-route.js';
import { extOf, isEditableKind, kindOf, mimeOf } from '../../lib/file-types.js';

// The DOWNLOADS/ portal: browse, preview, download, upload and delete ANYTHING
// in the shared DOWNLOADS/ dir, at any depth.
//
// It began as a delivery chute for the yt-intelligence skill and served exactly
// five media extensions from one flat directory. That left files the owner put
// there by hand invisible AND unservable -- a pdf sitting in DOWNLOADS/ 404'd,
// and a subfolder could not be reached at all, because the name regex had no
// path separator in its character class. Widened 2026-08-21.
//
// Two contracts this file owes the rest of the system:
//
//  1. THE FLAT LINK IS FOREVER. `${PUBLIC_BASE_URL}/dl/<filename>` is the shape
//     the yti skill prints, youtube-executor.js:150 builds, and every Telegram
//     message ever sent carries. `GET /dl/:name` and `DELETE /dl/:name` below
//     are unchanged and declared LAST so the literal routes win; the general
//     tree lives under /dl/f/<path> instead of replacing them.
//
//  2. PREVIEW NEVER RENDERS ACTIVE CONTENT. /dl is unauthenticated and, since
//     2026-08-21, writable (owner's explicit choice). An uploaded .html or .svg
//     served inline would execute on the dashboard's OWN origin, where it can
//     read localStorage and call every unauthenticated /api/* route -- turning
//     "someone can drop a file" into "someone owns the dashboard". The preview
//     route therefore serves an allowlist of inert types and 415s everything
//     else; the download route always sets Content-Disposition: attachment.
//     Do not let previewTypeOf serve markup (html, svg) inline.
//
// Path safety is FileService's `_resolvePath` (the project's one implementation,
// shared with /api/files) rather than a second regex maintained here.

// Interrupted yt-dlp downloads leave <name>.<ext>.part behind. Never served
// (it is not in any preview allowlist and downloads go through FileService),
// only swept.
const PART_EXT_RE = /\.part$/i;

// What the SWEEP is allowed to delete: the `<slug>-<8hex>.<mediaext>` shape that
// `yti download` generates, and nothing else. This used to be a bare media-
// extension test, which was safe only while DOWNLOADS/ held nothing but
// generated files. Now that the owner parks documents there, a bare extension
// test would delete them at 30 days. The rule is legible: what ExSecAI
// downloaded expires, what you put there does not.
// The extensions `yti download` produces. Shared by the sweep's shape test and
// the legacy flat route's name rule -- a naming rule, not a file kind.
const YTI_MEDIA_EXTS = 'mp4|mkv|webm|mp3|m4a';
const GENERATED_RE = new RegExp(`-[0-9a-f]{8}\\.(${YTI_MEDIA_EXTS})$`, 'i');

// Kinds safe to hand a browser inline, from the one table (lib/file-types.js):
// no scripting engine, no external fetch. SVG is an image that executes script,
// so it is refused here even though its kind is image; office formats are kind
// binary and no browser renders them anyway. Matroska is kind binary in the
// table (Chrome cannot be relied on to play it) but has always been previewable
// here, so it is kept as the one named exception.
const INERT_PREVIEW_KINDS = new Set(['image', 'pdf', 'video', 'audio']);
const INERT_EXTRA_EXTS = new Set(['mkv']);
// Text kinds are served as text/plain -- EXCEPT markup a browser would render.
// Handing .html/.htm back as text/plain would in fact be safe, but only because
// the browser honours X-Content-Type-Options -- and the blast radius if it does
// not is the whole dashboard origin. Refusing to serve them inline at all costs
// nothing (the download route still works) and does not depend on a header.
// Component templates and PHP are refused for the same reason: their content is
// markup.
const MARKUP_EXTS = new Set(['html', 'htm', 'vue', 'svelte', 'astro', 'php']);

/**
 * The Content-Type an inline preview is served as, or null when the file has
 * no inline preview. Extension only, never sniffed: an unknown type 415s.
 * @param {string} name
 * @returns {string | null}
 */
export function previewTypeOf(name) {
  const ext = extOf(name);
  const kind = kindOf(name);
  if ((INERT_PREVIEW_KINDS.has(kind) && ext !== 'svg') || INERT_EXTRA_EXTS.has(ext)) return mimeOf(name);
  if (isEditableKind(kind) && !MARKUP_EXTS.has(ext)) return 'text/plain; charset=utf-8';
  return null;
}

// Drop `<file>.json` entries whose `<file>` is a sibling in the same listing.
// Those are `yti download` metadata sidecars -- bookkeeping, not the owner's
// content -- and the old media-extension filter hid them by accident. Widening
// the listing rendered the real DOWNLOADS/ as nine pairs of rows.
//
// The test is a matching SIBLING, not the `.json` extension: a `data.json` the
// owner dropped in has no partner and stays visible. Hidden from the LISTING
// only -- `/dl/f/<name>.json` still serves, because the sidecar is real data and
// something may already link to it.
/**
 * The upload staging dir: a SIBLING of DOWNLOADS/, so it sits on the same volume
 * (the move into place is an atomic rename, not an EXDEV failure -- os.tmpdir()
 * is on C: while a DATA_ROOT usually is not) and outside the served root (a
 * half-written upload is never listed or zipped).
 *
 * ONE definition site: the router and the sweeper both derived this path, and
 * two copies of a rule are how the two copies start disagreeing -- a sweeper
 * pointed one directory away from the writer silently never reclaims anything.
 *
 * @param {string} downloadsDir
 * @returns {string}
 */
export function uploadStagingDir(downloadsDir) {
  return path.join(path.dirname(path.resolve(downloadsDir)), '.dl-upload-tmp');
}

function hideSidecars(node) {
  const present = new Set((node.children || []).map((c) => c.name));
  return {
    ...node,
    children: (node.children || []).filter(
      (c) => !(c.type === 'file' && c.name.endsWith('.json') && present.has(c.name.slice(0, -'.json'.length)))
    ),
  };
}

export default function downloadsRouter(downloadsDir) {
  const router = express.Router();
  const root = path.resolve(downloadsDir);
  const fileSvc = new FileService(root);
  const SAFE = new RegExp(`^[A-Za-z0-9._-]+\\.(${YTI_MEDIA_EXTS})$`);

  // Uploads stream to disk, not memory: the ceiling is 500MB per file and
  // buffering that per concurrent request is how the server dies. The staging
  // dir is a SIBLING of DOWNLOADS/ for two reasons -- it is on the same volume,
  // so the move into place is an atomic rename rather than an EXDEV failure
  // (os.tmpdir() is on C: while a DATA_ROOT usually is not), and it is outside
  // the served root, so a half-written upload is never listed or zipped.
  const uploadMiddleware = makeDiskUploadMiddleware({ ...LARGE_FILE_UPLOAD_LIMITS, tmpDir: uploadStagingDir(root) });

  // Translate FileError (thrown by every FileService call) to its HTTP status.
  function handleFileError(res, err) {
    if (err instanceof FileError) return res.status(err.status).json({ error: err.message });
    throw err;
  }

  // Validate a legacy :name param and resolve it to a path inside downloadsDir.
  // Returns the safe absolute path, or null if the name is malformed or would
  // escape the directory. Containment is `core/safe-path.js#resolveWithin`, the
  // one definition of "inside this root" -- it throws where this returned null, so
  // the throw is converted back here rather than at the two call sites. The
  // `SAFE` regex stays: it is a narrower rule about which FILENAMES this legacy
  // route serves at all, not a second traversal guard.
  function resolveSafePath(name) {
    if (!SAFE.test(name)) return null;
    try {
      return resolveWithin(root, name);
    } catch {
      return null;
    }
  }

  // GET /dl -- the browsable portal (self-contained, no build step).
  router.get('/', (req, res) => {
    res.type('html').send(LISTING_PAGE.replaceAll('__BASE__', req.baseUrl || '/dl'));
  });

  // GET /dl/list.json?path=sub/dir -- one directory level, folders first.
  // Defined before /:name so the literal path wins over the param route.
  router.get('/list.json', withErrorHandler('list downloads', (req, res) => {
    // A DOWNLOADS/ that does not exist yet is an empty portal, not a 404 --
    // the old listing tolerated this and a fresh install depends on it.
    if (!fs.existsSync(root)) {
      return res.json({ name: path.basename(root), path: '', type: 'directory', children: [] });
    }
    try {
      return res.json(hideSidecars(fileSvc.readDir(req.query.path || '')));
    } catch (err) {
      return handleFileError(res, err);
    }
  }));

  // GET /dl/zip?path=sub/dir -- stream a folder as a .zip attachment.
  router.get('/zip', withErrorHandler('zip downloads folder', (req, res) => {
    try {
      return sendDirectoryZip(res, fileSvc, req.query.path || '');
    } catch (err) {
      return handleFileError(res, err);
    }
  }));

  // POST /dl/upload?path=sub/dir -- multipart field `files`.
  router.post('/upload', uploadMiddleware, withErrorHandler('upload downloads', (req, res) => {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'No files in the request' });
    const saved = [];
    try {
      for (const f of files) saved.push(fileSvc.writeUploadFile(req.query.path || '', f.originalname, f.path));
    } catch (err) {
      // A rejected upload must not leave half a gigabyte in the staging dir.
      for (const f of files) { try { fs.unlinkSync(f.path); } catch { /* moved or gone */ } }
      return handleFileError(res, err);
    }
    return res.json({ ok: true, files: saved });
  }));

  // POST /dl/folder -- body { path }. express.json() is applied here rather
  // than router-wide so it never touches the multipart upload route.
  router.post('/folder', express.json(), withErrorHandler('create downloads folder', (req, res) => {
    const target = req.body?.path;
    if (!target || typeof target !== 'string') return res.status(400).json({ error: 'path is required' });
    try {
      fileSvc.createEntry(target, 'directory');
      return res.json({ ok: true });
    } catch (err) {
      return handleFileError(res, err);
    }
  }));

  // GET /dl/f/<path> -- download any file, at any depth, as a resumable
  // attachment. res.download() sets Content-Disposition: attachment AND
  // natively answers HTTP Range requests, so a dropped connection can resume.
  router.get('/f/*', withErrorHandler('download file', (req, res) => {
    try {
      return sendFileServiceDownload(res, fileSvc, req.params[0]);
    } catch (err) {
      return handleFileError(res, err);
    }
  }));

  // GET /dl/preview/<path> -- inline rendering for inert types only. See
  // contract 2 in the file header before widening this.
  router.get('/preview/*', withErrorHandler('preview file', (req, res) => {
    try {
      const rel = req.params[0];
      const stat = fileSvc.stat(rel);
      if (stat.type !== 'file') return res.status(400).json({ error: 'Path is not a file' });
      const { absolute } = fileSvc.resolvePath(rel);
      const mime = previewTypeOf(absolute);
      if (!mime) return res.status(415).json({ error: 'No inline preview for this file type' });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Set BEFORE sendFile: express only infers a type when one is absent, so
      // this is what keeps an .html served as text/plain instead of markup.
      res.setHeader('Content-Type', mime);
      return res.sendFile(absolute);
    } catch (err) {
      return handleFileError(res, err);
    }
  }));

  // DELETE /dl/f/<path> -- remove a file or a folder.
  router.delete('/f/*', withErrorHandler('delete download', (req, res) => {
    try {
      const rel = req.params[0];
      const { absolute } = fileSvc.resolvePath(rel);
      fileSvc.remove(rel);
      // Remove the YouTube-page sidecar too (written by `yti download`), if any.
      try { fs.unlinkSync(absolute + '.json'); } catch { /* no sidecar */ }
      return res.json({ ok: true });
    } catch (err) {
      return handleFileError(res, err);
    }
  }));

  // --- Legacy flat routes. Declared last so every literal above wins. ---

  // GET /:name -- serve the file as a resumable attachment download.
  router.get('/:name', (req, res) => {
    const name = req.params.name;
    if (!SAFE.test(name)) return res.status(400).send('bad name');
    const p = resolveSafePath(name);
    if (!p || !fs.existsSync(p)) return res.status(404).send('gone');
    sendDownload(res, p, name);
  });

  // DELETE /:name -- remove a download.
  //
  // THIS USED TO BE `GET /:name/del`, a "one-tap delete link". A GET that
  // destroys a file is reachable by anything that follows a URL without being
  // asked: a link preview in a chat app, a browser prefetcher, a crawler, an
  // agent probing the API. It also defeats method-based reasoning for every
  // consumer -- risk tooling that treats GET as safe is right to, and was
  // wrong here only because of this route.
  //
  // Delete links already shared in old messages now 404 instead of deleting,
  // which is the failure worth having.
  router.delete('/:name', withErrorHandler('delete download', (req, res) => {
    const p = resolveSafePath(req.params.name);
    if (!p) return res.status(400).send('bad name');
    if (fs.existsSync(p)) fs.unlinkSync(p);
    // Remove the YouTube-page sidecar too (written by `yti download`), if any.
    try { fs.unlinkSync(p + '.json'); } catch { /* no sidecar */ }
    res.send('Deleted. You can close this tab.');
  }));

  return router;
}

// Remove three classes of stale file from downloadsDir, all against the same
// age cutoff (maxAgeHours; the caller derives it from downloads_retention_days,
// default 30 days):
//   1. GENERATED media files (the `yti` <slug>-<8hex>.<ext> shape), plus their
//      <file>.json sidecar
//   2. leftover *.part files from interrupted yt-dlp downloads (nothing else
//      ever cleaned these up)
//   3. orphaned <file>.json sidecars whose media file is gone (a hand-deleted
//      media file used to leave its sidecar behind forever)
//
// What it deliberately does NOT touch, since /dl became a general portal on
// 2026-08-21: anything the owner put in DOWNLOADS/ themselves, whatever its
// extension or age, and anything at all inside a subfolder (the sweep is FLAT
// and does not recurse). Retention that silently ate a parked document would be
// worse than a folder that grows.
//
// Defensive: returns early if the dir does not exist yet; each unlink is
// wrapped so one failure does not abort the whole sweep.
export function sweepDownloads(downloadsDir, maxAgeHours = 24) {
  if (!fs.existsSync(downloadsDir)) return;
  const cutoffMs = maxAgeHours * 3600 * 1000;
  const now = Date.now();
  let media = 0;
  let parts = 0;
  let orphans = 0;
  const names = fs.readdirSync(downloadsDir);
  // Snapshot of the dir taken before any unlink, so a sidecar counts as an
  // orphan only if its media file was already missing when the sweep began
  // (a sidecar whose media we remove in this same pass goes with the media).
  const present = new Set(names);
  for (const name of names) {
    const isMedia = GENERATED_RE.test(name);
    const isPart = PART_EXT_RE.test(name);
    const isOrphanSidecar = name.endsWith('.json') && !present.has(name.slice(0, -'.json'.length));
    if (!isMedia && !isPart && !isOrphanSidecar) continue;
    const p = path.join(downloadsDir, name);
    try {
      const stat = fs.statSync(p);
      // A folder can share the .part/.json suffix test only by accident, but
      // the sweep is flat by contract, so never recurse into one.
      if (stat.isDirectory()) continue;
      if (now - stat.mtimeMs <= cutoffMs) continue;
      fs.unlinkSync(p);
      if (isMedia) {
        try { fs.unlinkSync(p + '.json'); } catch { /* no sidecar */ }
        media++;
      } else if (isPart) {
        parts++;
      } else {
        orphans++;
      }
    } catch (err) {
      console.warn(`[downloads] sweep could not remove ${name}: ${err.message}`);
    }
  }
  const staged = sweepUploadStaging(downloadsDir, cutoffMs, now);
  const total = media + parts + orphans + staged;
  if (total > 0) {
    console.log(
      `[downloads] sweep removed ${total} file(s) older than ${maxAgeHours}h ` +
      `(${media} media, ${parts} partial, ${orphans} orphaned sidecar, ${staged} staged upload)`
    );
  }
}

// Clear abandoned upload parts from the staging sibling. The middleware unlinks
// what it staged when a request fails, so this only catches the case it cannot:
// a server killed mid-upload, which otherwise leaves up to 500MB per file on
// disk forever with nothing that would ever look at it again.
function sweepUploadStaging(downloadsDir, cutoffMs, now) {
  const stagingDir = uploadStagingDir(downloadsDir);
  if (!fs.existsSync(stagingDir)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(stagingDir)) {
    const p = path.join(stagingDir, name);
    try {
      const stat = fs.statSync(p);
      if (!stat.isFile() || now - stat.mtimeMs <= cutoffMs) continue;
      fs.unlinkSync(p);
      removed++;
    } catch (err) {
      console.warn(`[downloads] sweep could not remove staged upload ${name}: ${err.message}`);
    }
  }
  return removed;
}

// Self-contained portal page. __BASE__ is replaced with the router mount
// (e.g. /dl) at request time so all links work behind a path prefix. No
// external assets, no build step, no framework.
//
// Layout is one page at two shapes. Desktop (>900px) is three panes: a type
// rail, a sortable table, a detail pane. Under 900px the rail becomes a chip
// strip, the table rows fold to two lines so nothing scrolls sideways, and the
// SAME detail element becomes a bottom sheet. That is why there is one #detail
// in the markup rather than a desktop pane plus a mobile sheet -- two copies of
// a thing is how the two copies start disagreeing.
//
// Written with string concatenation and no template literals on purpose: the
// whole page lives inside a JS template literal, so a backtick or a dollar-brace
// here would terminate it. Regex escapes need doubling for the same reason.
const LISTING_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0f17">
<title>Downloads</title>
<style>
  :root{
    --bg:#0b0f17; --card:#141c2b; --card2:#182233; --line:#243044; --txt:#e8eef9;
    --muted:#8aa0bf; --accent:#5b8cff; --accent2:#7a5bff; --danger:#ff5b6e; --ok:#37d39b;
  }
  *{box-sizing:border-box}
  /* Every control here carries a class that sets display, and a class beats the
     UA sheet's [hidden]{display:none}. Without this the "0 selected" toolbar and
     the mobile-only sort button render permanently. */
  [hidden]{display:none!important}
  html,body{margin:0;height:100%}
  body{
    font:14.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
    color:var(--txt);background:var(--bg);-webkit-font-smoothing:antialiased;
    height:100vh;display:flex;flex-direction:column;overflow:hidden
  }
  header{border-bottom:1px solid var(--line);padding:12px 16px;flex:0 0 auto;
    background:linear-gradient(180deg,#101827,#0d131f)}
  .row1{display:flex;align-items:center;gap:12px}
  .logo{width:28px;height:28px;flex:0 0 auto;border-radius:8px;display:grid;place-items:center;
    background:linear-gradient(135deg,var(--accent),var(--accent2))}
  h1{font-size:17px;margin:0;white-space:nowrap}
  .grow{flex:1}
  .search{position:relative;width:280px}
  .search input{width:100%;padding:8px 12px 8px 32px;border-radius:9px;border:1px solid var(--line);
    background:var(--card);color:var(--txt);outline:none;font-size:14px}
  .search input:focus{border-color:var(--accent)}
  .search svg{position:absolute;left:10px;top:50%;transform:translateY(-50%);opacity:.5}
  .btn{border:1px solid var(--line);background:var(--card);color:var(--txt);padding:8px 12px;
    border-radius:9px;cursor:pointer;font-size:13.5px;font-weight:600;white-space:nowrap;
    text-decoration:none;display:inline-block;text-align:center}
  .btn:hover{background:var(--card2)}
  .btn.primary{background:linear-gradient(135deg,var(--accent),var(--accent2));border-color:transparent;color:#fff}
  .btn.danger{border-color:rgba(255,91,110,.4);color:var(--danger)}
  .btn[disabled]{opacity:.4;cursor:default}
  /* Declared AFTER .btn deliberately: same specificity, so source order decides,
     and .btn{display:inline-block} would otherwise win and show both. */
  .short{display:none}
  .mobile-only{display:none}
  .row2{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:13px;color:var(--muted);flex-wrap:wrap}
  .crumb{color:var(--accent);cursor:pointer}
  .crumb:hover{text-decoration:underline}
  .sel{margin-left:auto;display:flex;gap:8px;align-items:center}
  .selcount{color:#cfe0ff;font-weight:600}
  .chips{display:none;gap:8px;margin-top:10px;overflow-x:auto;padding-bottom:2px}
  .chips::-webkit-scrollbar{display:none}
  .chip{flex:0 0 auto;font-size:13.5px;padding:7px 13px;border-radius:999px;border:1px solid var(--line);
    background:var(--card);color:var(--muted);cursor:pointer;user-select:none;white-space:nowrap}
  .chip.on{background:rgba(91,140,255,.18);border-color:var(--accent);color:#cfe0ff;font-weight:600}

  main{flex:1;display:flex;min-height:0}
  .side{width:190px;flex:0 0 auto;border-right:1px solid var(--line);padding:12px 8px;
    overflow:auto;background:#0d131f}
  .side h3{font-size:11px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);
    margin:0 8px 6px;font-weight:700}
  .snav{display:flex;align-items:center;gap:9px;padding:7px 9px;border-radius:8px;cursor:pointer;
    color:var(--muted);font-size:13.5px}
  .snav:hover{background:var(--card)}
  .snav.on{background:rgba(91,140,255,.14);color:#cfe0ff;font-weight:600}
  .snav .n{margin-left:auto;font-size:11.5px;opacity:.7}

  .list{flex:1;min-width:0;overflow:auto;position:relative}
  table{width:100%;border-collapse:collapse}
  thead th{position:sticky;top:0;background:#0f1626;z-index:2;text-align:left;font-size:11.5px;
    text-transform:uppercase;letter-spacing:.6px;color:var(--muted);padding:9px 12px;
    border-bottom:1px solid var(--line);cursor:pointer;user-select:none;white-space:nowrap}
  thead th:hover{color:var(--txt)}
  thead th .ar{opacity:.55;font-size:10px}
  tbody td{padding:8px 12px;border-bottom:1px solid rgba(36,48,68,.6);white-space:nowrap}
  tbody tr{cursor:pointer}
  tbody tr:hover{background:rgba(91,140,255,.06)}
  tbody tr.active{background:rgba(91,140,255,.14)}
  td.nm{white-space:normal;max-width:460px}
  .fname{display:flex;align-items:center;gap:10px}
  .ic{width:26px;height:26px;flex:0 0 auto;border-radius:7px;display:grid;place-items:center}
  .fname .t{min-width:0;word-break:break-word}
  .sub{display:none;color:var(--muted);font-size:12px;margin-top:1px}
  .k-video{background:rgba(91,140,255,.18);color:#9fb6e8}
  .k-audio{background:rgba(55,211,155,.16);color:#7fe3c0}
  .k-image{background:rgba(255,177,91,.16);color:#ffcb95}
  .k-pdf{background:rgba(255,91,110,.18);color:#ff9aa8}
  .k-doc{background:rgba(91,140,255,.14);color:#a8c4ff}
  .k-text{background:rgba(138,160,191,.14);color:#b9c9e2}
  .k-archive{background:rgba(200,160,90,.18);color:#e2c68e}
  .k-folder{background:rgba(122,91,255,.22);color:#c3b4ff}
  .k-other{background:rgba(255,255,255,.05);color:var(--muted)}
  .dim{color:var(--muted);font-size:13px}
  input[type=checkbox]{accent-color:var(--accent);width:16px;height:16px}
  .state{color:var(--muted);text-align:center;padding:56px 16px}
  .state .hint{font-size:13px;margin-top:8px}

  .prev{width:330px;flex:0 0 auto;border-left:1px solid var(--line);background:#0d131f;
    padding:16px;overflow:auto;display:flex;flex-direction:column;gap:14px}
  .prev .box{border:1px solid var(--line);border-radius:12px;min-height:180px;display:grid;
    place-items:center;color:var(--muted);text-align:center;padding:10px;font-size:13px;
    background:var(--card);overflow:hidden}
  .prev .box img,.prev .box video{max-width:100%;max-height:260px;border-radius:8px;display:block}
  .prev .box audio{width:100%}
  .prev .box iframe{width:100%;height:260px;border:0;border-radius:8px;background:#fff}
  .prev .box pre{margin:0;width:100%;max-height:260px;overflow:auto;text-align:left;font-size:12px;
    color:#cfe0ff;white-space:pre-wrap;word-break:break-word}
  .prev h2{font-size:15px;margin:0;word-break:break-word;line-height:1.35}
  .kv{display:grid;grid-template-columns:auto 1fr;gap:5px 12px;font-size:13px}
  .kv .k{color:var(--muted)}
  .kv .v{word-break:break-all}
  .btns{display:flex;flex-direction:column;gap:8px;margin-top:auto}
  .grab{display:none}

  .drop{position:absolute;inset:0;z-index:20;display:none;place-items:center;
    background:rgba(11,15,23,.88);border:2px dashed var(--accent);border-radius:12px;
    font-weight:700;color:#cfe0ff}
  .drop.on{display:grid}
  .prog{position:fixed;left:0;right:0;bottom:0;z-index:70;background:#101827;
    border-top:1px solid var(--line);padding:10px 16px;display:none}
  .prog.on{display:block}
  .prog .bar{height:6px;border-radius:99px;background:var(--card2);overflow:hidden;margin-top:6px}
  .prog .fill{height:100%;width:0;background:linear-gradient(90deg,var(--accent),var(--accent2))}
  .scrim{position:fixed;inset:0;z-index:55;background:rgba(2,5,12,.7);opacity:0;pointer-events:none;
    transition:opacity .25s ease}
  .scrim.open{opacity:1;pointer-events:auto}

  @media(max-width:900px){
    .side{display:none}
    .chips{display:flex}
    h1,.desktop-only{display:none}
    /* The four actions plus a search box do not fit across 390px, and the one
       that fell off the right edge was Upload. Search takes its own full-width
       line and the buttons keep short labels. */
    .row1{flex-wrap:wrap}
    .search{order:10;flex:1 0 100%;width:auto}
    .btn{padding:8px 11px;font-size:13px}
    .full{display:none}
    .short{display:inline}
    .mobile-only{display:inline-block}
    thead th.col-hide,tbody td.col-hide{display:none}
    tbody td{padding:11px 12px}
    .sub{display:block}
    td.nm{max-width:none}
    .prev{position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;z-index:60;
      max-height:82vh;border-left:0;border-top:1px solid var(--line);
      border-radius:20px 20px 0 0;transform:translateY(101%);
      transition:transform .25s cubic-bezier(.32,.72,0,1);box-shadow:0 -18px 50px rgba(0,0,0,.6)}
    .prev.open{transform:translateY(0)}
    .grab{display:block;width:38px;height:4px;border-radius:99px;background:#2e3d57;margin:0 auto 4px}
    .btns{margin-top:4px}
    .btns .btn{padding:13px}
  }
</style>
</head>
<body>
<header>
  <div class="row1">
    <div class="logo"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg></div>
    <h1>Downloads</h1>
    <div class="search">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="q" type="search" placeholder="Search this folder..." autocomplete="off">
    </div>
    <div class="grow desktop-only"></div>
    <button class="btn mobile-only" id="sortBtn">Newest</button>
    <button class="btn" id="mkdir"><span class="full">New folder</span><span class="short">Folder</span></button>
    <button class="btn" id="zipBtn"><span class="full">Zip folder</span><span class="short">Zip</span></button>
    <button class="btn primary" id="addBtn">Upload</button>
    <input type="file" id="picker" multiple hidden>
  </div>
  <div class="row2">
    <span id="crumbs"></span>
    <span class="sel" id="selbar" hidden>
      <span class="selcount" id="selcount"></span>
      <button class="btn danger" id="delSel">Delete</button>
    </span>
  </div>
  <div class="chips" id="chips"></div>
</header>

<main>
  <nav class="side" id="side"></nav>
  <div class="list" id="listwrap">
    <table>
      <thead><tr>
        <th style="width:36px"><input type="checkbox" id="all"></th>
        <th data-s="name">Name <span class="ar" id="ar-name"></span></th>
        <th data-s="kind" class="col-hide" style="width:90px">Kind <span class="ar" id="ar-kind"></span></th>
        <th data-s="size" class="col-hide" style="width:100px">Size <span class="ar" id="ar-size"></span></th>
        <th data-s="modified" class="col-hide" style="width:120px">Modified <span class="ar" id="ar-modified"></span></th>
      </tr></thead>
      <tbody id="rows"></tbody>
    </table>
    <div id="state" class="state">Loading...</div>
    <div class="drop" id="drop">Drop files to upload here</div>
  </div>
  <aside class="prev" id="detail"></aside>
</main>

<div class="scrim" id="scrim"></div>
<div class="prog" id="prog"><div id="progLabel">Uploading...</div><div class="bar"><div class="fill" id="progFill"></div></div></div>

<script>
var BASE = "__BASE__";
var KINDS = [
  ["video",   /\\.(mp4|mkv|webm|mov|avi)$/i],
  ["audio",   /\\.(mp3|m4a|wav|flac|ogg)$/i],
  ["image",   /\\.(png|jpe?g|gif|webp|avif|svg)$/i],
  ["pdf",     /\\.pdf$/i],
  ["doc",     /\\.(docx?|pptx?|xlsx?|odt|rtf|epub)$/i],
  ["text",    /\\.(txt|md|log|json|csv|ya?ml|js|mjs|cjs|ts|tsx|jsx|py|sh|bat|ps1|css|ini|toml|sql|xml|html?)$/i],
  ["archive", /\\.(zip|7z|rar|tar|gz|tgz)$/i]
];
// Must stay within previewTypeOf on the server (a subset is fine). The
// server is the enforcer; this only decides whether to ASK for a preview.
var INLINE = /\\.(mp4|webm|mkv|mov|mp3|m4a|wav|ogg|flac|png|jpe?g|gif|webp|avif|pdf|txt|md|log|json|csv|ya?ml|js|mjs|cjs|ts|tsx|jsx|py|sh|bat|ps1|css|ini|toml|sql|xml)$/i;
var TEXTY = /\\.(txt|md|log|json|csv|ya?ml|js|mjs|cjs|ts|tsx|jsx|py|sh|bat|ps1|css|ini|toml|sql|xml)$/i;
var ICON = {
  folder:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  video:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 9 5 3-5 3z" fill="currentColor" stroke="none"/>',
  audio:'<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.8"/><path d="m21 15-5-5L5 21"/>',
  pdf:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  doc:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>',
  text:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h8"/>',
  archive:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 3v6M10 6h4"/>',
  other:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>'
};
var NAV = [["all","All files"],["folder","Folders"],["video","Video"],["audio","Audio"],
  ["image","Images"],["pdf","PDF"],["doc","Documents"],["text","Text and data"],
  ["archive","Archives"],["other","Other"]];

var CWD = "";
var ENTRIES = [];
var filter = "all", query = "", sortKey = "modified", sortDir = -1, active = null;
var sel = {};

function kindOf(f){
  if(f.type === "directory") return "folder";
  for(var i=0;i<KINDS.length;i++) if(KINDS[i][1].test(f.name)) return KINDS[i][0];
  return "other";
}
function icon(k,sz){
  return '<svg width="'+sz+'" height="'+sz+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'+(ICON[k]||ICON.other)+'</svg>';
}
function esc(s){
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
function encPath(p){
  return String(p).split("/").map(encodeURIComponent).join("/");
}
function fmtSize(b){
  if(b === null || b === undefined) return "--";
  if(b < 1024) return b + " B";
  var u = ["KB","MB","GB","TB"], i = -1, n = b;
  do { n /= 1024; i++; } while(n >= 1024 && i < u.length-1);
  return n.toFixed(n < 10 ? 1 : 0) + " " + u[i];
}
function fmtAge(iso){
  if(!iso) return "--";
  var s = Math.max(0,(Date.now() - new Date(iso).getTime())/1000);
  if(s < 60) return "just now";
  var m = s/60; if(m < 60) return Math.floor(m)+"m ago";
  var h = m/60; if(h < 24) return Math.floor(h)+"h ago";
  return Math.floor(h/24)+"d ago";
}
function selCount(){ return Object.keys(sel).length; }
function isMobile(){ return window.matchMedia("(max-width:900px)").matches; }

function visible(){
  var out = ENTRIES.filter(function(f){
    if(filter !== "all" && kindOf(f) !== filter) return false;
    return !query || f.name.toLowerCase().indexOf(query) !== -1;
  });
  out.sort(function(a,b){
    // Folders always lead, whatever the sort: they are navigation, not content.
    if(a.type !== b.type) return a.type === "directory" ? -1 : 1;
    if(sortKey === "name") return sortDir * a.name.localeCompare(b.name);
    if(sortKey === "kind") return sortDir * kindOf(a).localeCompare(kindOf(b));
    if(sortKey === "size") return sortDir * ((a.size||0) - (b.size||0));
    return sortDir * (new Date(a.modified||0).getTime() - new Date(b.modified||0).getTime());
  });
  return out;
}

function renderCrumbs(){
  var html = '<span class="crumb" data-p="">DOWNLOADS</span>';
  var parts = CWD ? CWD.split("/") : [];
  var acc = "";
  for(var i=0;i<parts.length;i++){
    acc = acc ? acc + "/" + parts[i] : parts[i];
    html += ' <span>/</span> <span class="crumb" data-p="'+esc(acc)+'">'+esc(parts[i])+'</span>';
  }
  document.getElementById("crumbs").innerHTML = html;
}

function renderNav(){
  var side = document.getElementById("side"), chips = document.getElementById("chips");
  var navHtml = "", chipHtml = "";
  for(var i=0;i<NAV.length;i++){
    var k = NAV[i][0], label = NAV[i][1];
    var n = k === "all" ? ENTRIES.length : ENTRIES.filter(function(f){ return kindOf(f) === k; }).length;
    var on = k === filter ? " on" : "";
    navHtml += '<div class="snav'+on+'" data-k="'+k+'">'+icon(k === "all" ? "other" : k,15)+
      '<span>'+label+'</span><span class="n">'+n+'</span></div>';
    if(k === "all" || n > 0) chipHtml += '<div class="chip'+on+'" data-k="'+k+'">'+label+' '+n+'</div>';
  }
  side.innerHTML = '<h3>Library</h3>' + navHtml;
  chips.innerHTML = chipHtml;
}

function renderRows(){
  var list = visible();
  var tb = document.getElementById("rows"), state = document.getElementById("state");
  var arrow = sortDir < 0 ? "v" : "^";
  ["name","kind","size","modified"].forEach(function(k){
    var el = document.getElementById("ar-"+k);
    if(el) el.textContent = sortKey === k ? arrow : "";
  });
  if(!list.length){
    tb.innerHTML = "";
    state.style.display = "block";
    state.innerHTML = ENTRIES.length
      ? "Nothing matches."
      : '<div>This folder is empty.</div><div class="hint">Drop a file anywhere on the list, or use Upload.</div>';
    document.getElementById("all").checked = false;
    return;
  }
  state.style.display = "none";
  var html = "";
  for(var i=0;i<list.length;i++){
    var f = list[i], k = kindOf(f);
    var sub = f.type === "directory"
      ? "Folder - " + fmtAge(f.modified)
      : k.toUpperCase() + " - " + fmtSize(f.size) + " - " + fmtAge(f.modified);
    html += '<tr data-p="'+esc(f.path)+'"'+(active === f.path ? ' class="active"' : '')+'>'+
      '<td><input type="checkbox" data-c="'+esc(f.path)+'"'+(sel[f.path] ? " checked" : "")+'></td>'+
      '<td class="nm"><div class="fname"><div class="ic k-'+k+'">'+icon(k,15)+'</div>'+
        '<div class="t"><div>'+esc(f.name)+'</div><div class="sub">'+esc(sub)+'</div></div></div></td>'+
      '<td class="dim col-hide">'+k+'</td>'+
      '<td class="dim col-hide">'+(f.type === "directory" ? "--" : fmtSize(f.size))+'</td>'+
      '<td class="dim col-hide">'+fmtAge(f.modified)+'</td></tr>';
  }
  tb.innerHTML = html;
  var boxes = list.filter(function(f){ return sel[f.path]; }).length;
  document.getElementById("all").checked = boxes > 0 && boxes === list.length;
}

function renderSel(){
  var n = selCount();
  document.getElementById("selbar").hidden = n === 0;
  document.getElementById("selcount").textContent = n + " selected";
}

function renderDetail(){
  var el = document.getElementById("detail");
  var f = null;
  for(var i=0;i<ENTRIES.length;i++) if(ENTRIES[i].path === active) f = ENTRIES[i];
  if(!f){
    el.innerHTML = '<div class="grab"></div><div class="state">Select a file to preview it.</div>';
    closeSheet();
    return;
  }
  var k = kindOf(f), isDir = f.type === "directory";
  var url = BASE + "/f/" + encPath(f.path);
  var pv = BASE + "/preview/" + encPath(f.path);
  var box;
  if(isDir) box = icon("folder",34) + '<div style="margin-top:8px">Folder</div>';
  else if(!INLINE.test(f.name)) box = icon(k,34) + '<div style="margin-top:8px">No preview for this type.<br>Download it to open.</div>';
  else if(k === "video") box = '<video controls preload="metadata" src="'+pv+'"></video>';
  else if(k === "audio") box = '<audio controls preload="metadata" src="'+pv+'"></audio>';
  else if(k === "image") box = '<img alt="" src="'+pv+'">';
  else if(k === "pdf") box = '<iframe src="'+pv+'" title="PDF preview"></iframe>';
  else box = '<pre id="txt">Loading...</pre>';

  el.innerHTML =
    '<div class="grab"></div>' +
    '<div class="box">'+box+'</div>' +
    '<h2>'+esc(f.name)+'</h2>' +
    '<div class="kv">' +
      '<span class="k">Kind</span><span class="v">'+k+'</span>' +
      '<span class="k">Size</span><span class="v">'+(isDir ? "--" : fmtSize(f.size))+'</span>' +
      '<span class="k">Modified</span><span class="v">'+fmtAge(f.modified)+'</span>' +
    '</div>' +
    '<div class="btns">' +
      (isDir
        ? '<a class="btn primary" href="'+BASE+'/zip?path='+encodeURIComponent(f.path)+'">Download as .zip</a>' +
          '<button class="btn" id="openBtn">Open folder</button>'
        : '<a class="btn primary" href="'+url+'" download>Download</a>' +
          '<button class="btn" id="copyBtn">Copy link</button>') +
      '<button class="btn danger" id="delBtn">Delete</button>' +
    '</div>';

  // Text preview is fetched and written with textContent, never innerHTML: the
  // server hands it back as text/plain and it stays text here too.
  if(!isDir && TEXTY.test(f.name)){
    fetch(pv).then(function(r){ return r.text(); }).then(function(t){
      var pre = document.getElementById("txt");
      if(pre) pre.textContent = t.slice(0, 20000);
    }).catch(function(){
      var pre = document.getElementById("txt");
      if(pre) pre.textContent = "Could not load a preview.";
    });
  }
  var openBtn = document.getElementById("openBtn");
  if(openBtn) openBtn.addEventListener("click", function(){ navigate(f.path); });
  var copyBtn = document.getElementById("copyBtn");
  if(copyBtn) copyBtn.addEventListener("click", function(){
    var abs = location.origin + url;
    if(navigator.clipboard) navigator.clipboard.writeText(abs);
    copyBtn.textContent = "Copied";
    setTimeout(function(){ copyBtn.textContent = "Copy link"; }, 1200);
  });
  document.getElementById("delBtn").addEventListener("click", function(){
    var what = isDir ? 'Delete the folder "'+f.name+'" and everything in it?' : 'Delete "'+f.name+'"?';
    if(!confirm(what)) return;
    del([f.path]);
  });
}

function render(){
  renderCrumbs(); renderNav(); renderRows(); renderSel(); renderDetail();
}

function load(){
  fetch(BASE + "/list.json?path=" + encodeURIComponent(CWD)).then(function(r){
    if(!r.ok) throw new Error("list failed");
    return r.json();
  }).then(function(node){
    ENTRIES = node.children || [];
    // Drop selections that no longer exist, or Delete would target ghosts.
    var live = {};
    for(var i=0;i<ENTRIES.length;i++) if(sel[ENTRIES[i].path]) live[ENTRIES[i].path] = true;
    sel = live;
    if(active){
      var stillHere = false;
      for(var j=0;j<ENTRIES.length;j++) if(ENTRIES[j].path === active) stillHere = true;
      if(!stillHere) active = null;
    }
    render();
  }).catch(function(){
    document.getElementById("rows").innerHTML = "";
    var s = document.getElementById("state");
    s.style.display = "block";
    s.textContent = "Could not load this folder.";
  });
}

function navigate(p){
  CWD = p; active = null; sel = {}; query = "";
  document.getElementById("q").value = "";
  load();
}

function del(paths){
  var done = 0;
  paths.forEach(function(p){
    fetch(BASE + "/f/" + encPath(p), { method: "DELETE" }).then(function(){
      done++; if(done === paths.length){ active = null; sel = {}; load(); }
    }).catch(function(){
      done++; if(done === paths.length) load();
    });
  });
}

// XMLHttpRequest, not fetch: fetch cannot report upload progress, and this
// endpoint takes 500MB files. A silent 4-minute bar is not a usable upload.
function upload(files){
  if(!files || !files.length) return;
  var fd = new FormData();
  for(var i=0;i<files.length;i++) fd.append("files", files[i]);
  var prog = document.getElementById("prog");
  var fill = document.getElementById("progFill");
  var label = document.getElementById("progLabel");
  prog.classList.add("on");
  label.textContent = "Uploading " + files.length + (files.length === 1 ? " file..." : " files...");
  fill.style.width = "0%";
  var xhr = new XMLHttpRequest();
  xhr.open("POST", BASE + "/upload?path=" + encodeURIComponent(CWD));
  xhr.upload.onprogress = function(e){
    if(!e.lengthComputable) return;
    var pct = Math.round(e.loaded / e.total * 100);
    fill.style.width = pct + "%";
    label.textContent = "Uploading " + pct + "% (" + fmtSize(e.loaded) + " of " + fmtSize(e.total) + ")";
  };
  xhr.onload = function(){
    prog.classList.remove("on");
    if(xhr.status >= 200 && xhr.status < 300){ load(); return; }
    var msg = "Upload failed.";
    if(xhr.status === 413) msg = "That file is over the 500MB limit.";
    else { try { msg = JSON.parse(xhr.responseText).error || msg; } catch(e){} }
    alert(msg);
  };
  xhr.onerror = function(){ prog.classList.remove("on"); alert("Upload failed."); };
  xhr.send(fd);
}

function closeSheet(){
  document.getElementById("detail").classList.remove("open");
  document.getElementById("scrim").classList.remove("open");
}
function openSheet(){
  if(!isMobile()) return;
  document.getElementById("detail").classList.add("open");
  document.getElementById("scrim").classList.add("open");
}

// --- events ---
document.getElementById("crumbs").addEventListener("click", function(e){
  var c = e.target.closest(".crumb"); if(!c) return;
  navigate(c.getAttribute("data-p"));
});
document.getElementById("side").addEventListener("click", function(e){
  var el = e.target.closest(".snav[data-k]"); if(!el) return;
  filter = el.getAttribute("data-k"); render();
});
document.getElementById("chips").addEventListener("click", function(e){
  var el = e.target.closest(".chip[data-k]"); if(!el) return;
  filter = el.getAttribute("data-k"); render();
});
document.getElementById("q").addEventListener("input", function(e){
  query = e.target.value.trim().toLowerCase(); renderRows();
});
document.querySelectorAll("thead th[data-s]").forEach(function(th){
  th.addEventListener("click", function(){
    var k = th.getAttribute("data-s");
    if(sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === "name" ? 1 : -1; }
    renderRows();
  });
});
// Mobile hides the Kind/Size/Modified headers, so those sorts would be
// unreachable on a phone. One button cycles them instead, and says which one
// is active rather than making you remember.
var SORT_CYCLE = [
  ["modified",-1,"Newest"], ["modified",1,"Oldest"], ["name",1,"A-Z"],
  ["size",-1,"Largest"], ["kind",1,"Kind"]
];
var sortIdx = 0;
document.getElementById("sortBtn").addEventListener("click", function(){
  sortIdx = (sortIdx + 1) % SORT_CYCLE.length;
  sortKey = SORT_CYCLE[sortIdx][0];
  sortDir = SORT_CYCLE[sortIdx][1];
  this.textContent = SORT_CYCLE[sortIdx][2];
  renderRows();
});
document.getElementById("all").addEventListener("change", function(e){
  visible().forEach(function(f){ if(e.target.checked) sel[f.path] = true; else delete sel[f.path]; });
  renderRows(); renderSel();
});
document.getElementById("rows").addEventListener("click", function(e){
  var cb = e.target.closest("input[data-c]");
  if(cb){
    var p = cb.getAttribute("data-c");
    if(cb.checked) sel[p] = true; else delete sel[p];
    renderSel();
    return;
  }
  var tr = e.target.closest("tr[data-p]"); if(!tr) return;
  var path = tr.getAttribute("data-p");
  var entry = null;
  for(var i=0;i<ENTRIES.length;i++) if(ENTRIES[i].path === path) entry = ENTRIES[i];
  if(entry && entry.type === "directory" && !isMobile()){ navigate(path); return; }
  active = path;
  renderRows(); renderDetail(); openSheet();
});
document.getElementById("delSel").addEventListener("click", function(){
  var paths = Object.keys(sel);
  if(!paths.length) return;
  if(!confirm("Delete " + paths.length + " selected item(s)? Folders go with their contents.")) return;
  del(paths);
});
document.getElementById("zipBtn").addEventListener("click", function(){
  location.href = BASE + "/zip?path=" + encodeURIComponent(CWD);
});
document.getElementById("mkdir").addEventListener("click", function(){
  var name = prompt("New folder name");
  if(!name) return;
  fetch(BASE + "/folder", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: CWD ? CWD + "/" + name : name })
  }).then(function(r){
    if(!r.ok) return r.json().then(function(b){ throw new Error(b.error || "failed"); });
    load();
  }).catch(function(err){ alert("Could not create the folder: " + err.message); });
});
document.getElementById("addBtn").addEventListener("click", function(){
  document.getElementById("picker").click();
});
document.getElementById("picker").addEventListener("change", function(e){
  upload(e.target.files); e.target.value = "";
});
document.getElementById("scrim").addEventListener("click", closeSheet);
document.addEventListener("keydown", function(e){ if(e.key === "Escape") closeSheet(); });

// Drag-and-drop upload (desktop only; touch has no drag source for files).
var dropEl = document.getElementById("drop");
var dragDepth = 0;
["dragenter","dragover"].forEach(function(ev){
  document.addEventListener(ev, function(e){
    if(e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") === -1) return;
    e.preventDefault();
    if(ev === "dragenter") dragDepth++;
    dropEl.classList.add("on");
  });
});
document.addEventListener("dragleave", function(){
  dragDepth = Math.max(0, dragDepth - 1);
  if(dragDepth === 0) dropEl.classList.remove("on");
});
document.addEventListener("drop", function(e){
  e.preventDefault(); dragDepth = 0; dropEl.classList.remove("on");
  if(e.dataTransfer && e.dataTransfer.files.length) upload(e.dataTransfer.files);
});

load();
</script>
</body>
</html>`;
