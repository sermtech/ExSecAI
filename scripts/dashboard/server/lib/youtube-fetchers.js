/**
 * Real (network) fetchers for the YouTube library, backed by yt-dlp. Injected
 * into makeLibrary in production; unit tests pass fakes instead. Covered by live
 * smoke, not unit tests.
 *
 * yt-dlp is invoked as `uvx yt-dlp@latest`, NOT the global yt-dlp on PATH nor
 * the skill venv's pinned copy. Reason (verified on a 1316-item playlist): an
 * outdated yt-dlp silently truncates a large playlist -- the global 2025.x copy
 * returned 0 entries and the venv's 2026.03 copy stopped after the first 100 of
 * 1316, because it no longer follows YouTube's continuation pages. `@latest`
 * pulls a maintained build (uvx caches it) that extracts all 1316 and self-heals
 * as YouTube changes its format. Only canonical https URLs reach the command
 * line, so no user-controlled shell metacharacters are passed.
 */

import { spawn } from 'node:child_process';

function runJson(args, cwd) {
  return new Promise((resolve, reject) => {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const child = spawn(comspec, ['/c', 'uvx', 'yt-dlp@latest', ...args], { cwd, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`yt-dlp exited ${code}: ${err.trim().slice(-300)}`));
      resolve(out);
    });
  });
}

// Build the fetchers bound to a working directory (the yti skill dir).
export function makeRealFetchers(cwd) {
  return {
    // Flat, metadata-only listing of an entire playlist (no per-video extraction,
    // so 1000 items return in seconds). --dump-single-json yields one object with
    // the playlist title and an entries[] array.
    async fetchPlaylistItems(playlistUrl) {
      const raw = await runJson(['--flat-playlist', '--dump-single-json', playlistUrl], cwd);
      const j = JSON.parse(raw);
      const items = (j.entries || [])
        .filter((e) => e && e.id)
        .map((e) => ({
          videoId: e.id,
          title: e.title || e.id,
          url: e.url || `https://www.youtube.com/watch?v=${e.id}`,
        }));
      return { title: j.title || j.id || 'Playlist', items };
    },

    async fetchVideoMeta(videoUrl) {
      const raw = await runJson(['--dump-single-json', '--skip-download', videoUrl], cwd);
      const j = JSON.parse(raw);
      return { title: j.title || j.id || videoUrl };
    },
  };
}
