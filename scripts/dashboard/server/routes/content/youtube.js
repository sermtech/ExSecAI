/**
 * /api/youtube -- paste a YouTube video or playlist URL, then run per-video
 * actions (transcript / summarize / watch / save-to-KB) that shell out to the
 * yt-intelligence CLI. Jobs run in the background; the client polls /job/:id.
 *
 * The impure work is injectable (executor, expandPlaylist) so the route's
 * validation + job lifecycle are unit-tested without spawning Python. Defaults
 * wire up the real yti.cmd executor.
 */

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseYouTubeInput, thumbnailUrl, ACTIONS } from '../../lib/youtube-parse.js';
import { makeRealExecutor } from '../../lib/youtube-executor.js';
import { makeLibrary } from '../../lib/youtube-library.js';
import { makeRealFetchers } from '../../lib/youtube-fetchers.js';
import { listDownloadsWithMeta, deleteDownload } from '../../lib/youtube-downloads.js';
import { makeYoutubeAccount } from '../../lib/youtube-account.js';
import { listThemes, safeThemePath, buildKbNote, kbNoteFilename } from '../../lib/youtube-kb.js';

const PLAYLIST_CAP = 25;

// Cheap playlist listing via yt-dlp's flat mode (metadata only, no download).
// Run through `uvx yt-dlp@latest` (see youtube-fetchers.js): an outdated yt-dlp
// silently truncates large playlists. Returns [{videoId, title, url}].
function realExpandPlaylist(ytiDir) {
  return (playlistUrl, limit) => new Promise((resolve, reject) => {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const args = ['/c', 'uvx', 'yt-dlp@latest', '--flat-playlist', '--dump-json', '--playlist-end', String(limit), playlistUrl];
    const child = spawn(comspec, args, { cwd: ytiDir, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`yt-dlp exited ${code}: ${err.trim().slice(-300)}`));
      const videos = [];
      for (const line of out.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          const j = JSON.parse(t);
          if (j.id) videos.push({ videoId: j.id, title: j.title || j.id, url: `https://www.youtube.com/watch?v=${j.id}` });
        } catch { /* skip non-JSON progress lines */ }
      }
      resolve(videos);
    });
  });
}

export default function youtubeRouter(projectRoot, deps = {}) {
  const router = express.Router();
  const ytiPath = deps.ytiPath || path.join(projectRoot, '.pi', 'skills', 'yt-intelligence', 'yti.cmd');
  const outputDir = deps.outputDir || path.join(projectRoot, 'TMP', 'yt-output');
  const knowledgeDir = deps.knowledgeDir || path.join(projectRoot, 'MEMORY', 'knowledge');
  const expandPlaylist = deps.expandPlaylist || realExpandPlaylist(path.dirname(ytiPath));
  // Shared with the /dl route + the yti skill: where muxed downloads land.
  // Resolved BEFORE the executor so the same dir is both written and listed --
  // the yti CLI's own default points at the repo, which /dl does not serve.
  const downloadsDir = deps.downloadsDir || process.env.EXSECAI_DOWNLOADS_DIR || path.join(projectRoot, 'DOWNLOADS');
  const executor = deps.executor || makeRealExecutor({ ytiPath, outputDir, knowledgeDir, projectRoot, downloadsDir });
  const library = deps.library
    || makeLibrary(path.join(projectRoot, 'CONFIG'), makeRealFetchers(path.dirname(ytiPath)));
  // YouTube OAuth account bridge (google-all) for owned-playlist removal.
  const account = deps.account || makeYoutubeAccount(projectRoot);

  // In-memory job registry. Jobs are ephemeral (lost on restart) by design --
  // they are short-lived transcript/summary runs, not durable work.
  const jobs = new Map();
  let seq = 0;

  // POST /resolve -- classify a pasted URL into a list of video cards.
  router.post('/resolve', async (req, res) => {
    const parsed = parseYouTubeInput(req.body?.input);
    if (parsed.kind === 'invalid') {
      return res.status(400).json({ error: 'invalid YouTube URL or video id' });
    }
    if (parsed.kind === 'video') {
      return res.json({
        kind: 'video',
        videos: [{ videoId: parsed.videoId, title: null, url: parsed.url, thumbnail: thumbnailUrl(parsed.videoId) }],
      });
    }
    // playlist
    try {
      const raw = await expandPlaylist(parsed.url, PLAYLIST_CAP);
      const videos = raw.slice(0, PLAYLIST_CAP).map((v) => ({
        videoId: v.videoId,
        title: v.title || null,
        url: v.url,
        thumbnail: thumbnailUrl(v.videoId),
      }));
      return res.json({ kind: 'playlist', playlistId: parsed.playlistId, videos });
    } catch (e) {
      return res.status(502).json({ error: `could not expand playlist: ${e.message}` });
    }
  });

  // POST /action -- start a background job for one video. `download` is an extra
  // action (not buildActionSpec-backed) that carries a resolution.
  const ALLOWED_ACTIONS = [...ACTIONS, 'download'];
  router.post('/action', (req, res) => {
    const { action, url, title, resolution, format } = req.body || {};
    if (!ALLOWED_ACTIONS.includes(action)) {
      return res.status(400).json({ error: `unknown action: ${action}` });
    }
    const parsed = parseYouTubeInput(url);
    if (parsed.kind !== 'video') {
      return res.status(400).json({ error: 'action requires a valid video URL or id' });
    }
    // Download can produce a muxed video (default) or an audio-only mp3.
    const dlFormat = format === 'mp3' ? 'mp3' : 'video';
    const id = `yt-${Date.now()}-${++seq}`;
    const job = {
      id,
      action,
      url: parsed.url,
      videoId: parsed.videoId,
      title: title || null,
      format: action === 'download' ? dlFormat : null,
      resolution: action === 'download' && dlFormat === 'video' ? String(resolution || '480') : null,
      status: 'running',
      result: null,
      error: null,
      createdAt: Date.now(),
    };
    jobs.set(id, job);

    Promise.resolve()
      .then(() => executor(job))
      .then((result) => { job.status = 'done'; job.result = result; })
      .catch((e) => { job.status = 'failed'; job.error = e.message; });

    return res.status(202).json({ jobId: id, status: 'running' });
  });

  // GET /kb/themes -- the folders a note may be filed under, read from disk.
  router.get('/kb/themes', (_req, res) => {
    res.json({ themes: listThemes(knowledgeDir) });
  });

  /**
   * POST /kb/save -- write a note the user has agreed to.
   *
   * Split from the job on purpose. The `kb` action used to write the instant it
   * was clicked, into the root of MEMORY/knowledge/, transcript only; the owner's
   * own prompt says not to save without being asked. So the job PROPOSES and this
   * is the only thing that writes.
   *
   * `theme` chooses the directory rather than sitting under one, so it is
   * whitelisted against the real folder list before it is ever joined
   * (safeThemePath), and the filename is re-derived here rather than trusted
   * from the client -- both are the same rule the workspace `?branch=` segment
   * needed.
   */
  router.post('/kb/save', (req, res) => {
    const { theme, url, videoId, title, author, summary, transcript, overwrite } = req.body || {};
    if (!videoId || !url) return res.status(400).json({ error: 'videoId and url are required' });

    let dir;
    try {
      dir = safeThemePath(knowledgeDir, theme, listThemes(knowledgeDir));
    } catch {
      return res.status(400).json({ error: `unknown theme: ${theme}` });
    }

    let note;
    try {
      note = buildKbNote({
        url, videoId, title, author,
        savedAt: new Date().toISOString(),
        summary, transcript,
      });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    // Never derived from a client-supplied path: a filename that is a path is a
    // write outside the knowledge base.
    const name = kbNoteFilename({ author, title, videoId });
    const notePath = path.join(dir, name);
    if (fs.existsSync(notePath) && !overwrite) {
      return res.status(409).json({ error: 'a note with this name already exists', path: notePath, name });
    }

    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(notePath, note, 'utf8');
    } catch (e) {
      return res.status(500).json({ error: `could not write the note: ${e.message}` });
    }
    return res.status(201).json({ saved: true, path: notePath, theme, name });
  });

  // GET /job/:id -- poll job status.
  router.get('/job/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'job not found' });
    return res.json(job);
  });

  // ---- Downloads (shared DOWNLOADS/ dir, surfaced on the page) ----

  // GET /downloads -- every muxed file + its sidecar metadata (videoId, title).
  router.get('/downloads', (req, res) => {
    res.json(listDownloadsWithMeta(downloadsDir));
  });

  // DELETE /downloads/:name -- remove a downloaded file and its sidecar.
  router.delete('/downloads/:name', (req, res) => {
    const deleted = deleteDownload(downloadsDir, req.params.name);
    res.status(deleted ? 200 : 404).json({ deleted });
  });

  // ---- Library (persistent saved playlists + video bookmarks) ----

  // Map a store error to an HTTP status: missing -> 404, bad input -> 400,
  // anything else (e.g. yt-dlp failure) -> 502.
  function statusFor(err) {
    if (/not found/i.test(err.message)) return 404;
    if (/not a (playlist|video)/i.test(err.message)) return 400;
    return 502;
  }

  router.get('/library', (req, res) => {
    res.json(library.listLibrary());
  });

  // GET /library/owned -- YouTube playlist ids the user OWNS (via google-all).
  // Drives whether the client shows a "Remove from playlist" control. Degrades
  // to [] (feature off, no controls) if the account/scope isn't set up.
  router.get('/library/owned', async (req, res) => {
    try {
      res.json({ ids: await account.listOwnedPlaylistIds() });
    } catch (e) {
      res.json({ ids: [], error: e.message });
    }
  });

  // DELETE /library/playlists/:id/items/:videoId -- really remove the video from
  // the YouTube playlist (owned only), then drop it from our cache. No hide.
  router.delete('/library/playlists/:id/items/:videoId', async (req, res) => {
    try {
      const meta = library.getPlaylistMeta(req.params.id); // 404 if unknown
      await account.removeItem(meta.playlistId, req.params.videoId); // 502 on API error
      library.removeCachedItem(req.params.id, req.params.videoId);
      res.json({ removed: true });
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.post('/library/playlists', async (req, res) => {
    try {
      const meta = await library.addPlaylist(req.body?.url, req.body?.label);
      res.status(201).json(meta);
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.patch('/library/playlists/:id', (req, res) => {
    try {
      res.json(library.renamePlaylist(req.params.id, req.body?.label));
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.delete('/library/playlists/:id', (req, res) => {
    const deleted = library.deletePlaylist(req.params.id);
    res.status(deleted ? 200 : 404).json({ deleted });
  });

  router.post('/library/playlists/:id/refresh', async (req, res) => {
    try {
      res.json(await library.refreshPlaylist(req.params.id));
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.get('/library/playlists/:id/items', (req, res) => {
    try {
      const offset = Number(req.query.offset) || 0;
      const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
      res.json(library.getItems(req.params.id, { offset, limit, q: req.query.q || '' }));
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.post('/library/videos', async (req, res) => {
    try {
      const meta = await library.addVideo(req.body?.url, req.body?.label);
      res.status(201).json(meta);
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.patch('/library/videos/:id', (req, res) => {
    try {
      res.json(library.renameVideo(req.params.id, req.body?.label));
    } catch (e) {
      res.status(statusFor(e)).json({ error: e.message });
    }
  });

  router.delete('/library/videos/:id', (req, res) => {
    const deleted = library.deleteVideo(req.params.id);
    res.status(deleted ? 200 : 404).json({ deleted });
  });

  return router;
}
