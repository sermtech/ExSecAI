/**
 * Read the shared DOWNLOADS/ directory (where `yti download` and the download
 * button both write muxed videos) and merge each media file with its optional
 * sidecar metadata `<file>.json` = {videoId, url, title, resolution, at}. The
 * sidecar is what lets the YouTube page show a "Downloaded" badge on the exact
 * card, for downloads triggered from here OR from the youtube-download skill.
 */

import fs from 'node:fs';
import path from 'node:path';

// Video containers (mux downloads) plus audio (mp3/m4a) from `yti download --audio`.
const MEDIA_RE = /\.(mp4|mkv|webm|mp3|m4a)$/i;
// Same safe-name shape the /dl route enforces (separator-free, media ext).
const SAFE_NAME_RE = /^[A-Za-z0-9._-]+\.(mp4|mkv|webm|mp3|m4a)$/;

function readSidecar(dir, name) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));
    return {
      videoId: raw.videoId || null,
      title: raw.title || null,
      url: raw.url || null,
      resolution: raw.resolution || null,
    };
  } catch {
    return { videoId: null, title: null, url: null, resolution: null };
  }
}

/** @returns {Array<{name,size,mtime,videoId,title,url,resolution}>} newest first. */
export function listDownloadsWithMeta(downloadsDir) {
  if (!fs.existsSync(downloadsDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(downloadsDir)) {
    if (!MEDIA_RE.test(name)) continue; // skips .json sidecars and other files
    try {
      const st = fs.statSync(path.join(downloadsDir, name));
      if (!st.isFile()) continue;
      out.push({ name, size: st.size, mtime: st.mtimeMs, ...readSidecar(downloadsDir, name) });
    } catch {
      // file vanished mid-scan
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/**
 * Delete a downloaded media file and its sidecar. Separator-bounded name guard
 * (mirrors the /dl route) so a crafted name cannot escape the directory.
 * @returns {boolean} true if the media file existed and was removed.
 */
export function deleteDownload(downloadsDir, name) {
  if (!SAFE_NAME_RE.test(name)) return false;
  const root = path.resolve(downloadsDir);
  const file = path.resolve(root, name);
  if (!file.startsWith(root + path.sep)) return false;
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  try { fs.rmSync(`${file}.json`); } catch { /* no sidecar */ }
  return true;
}
