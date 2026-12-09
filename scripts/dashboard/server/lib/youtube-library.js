/**
 * Persistent YouTube library: saved playlists (with their item lists cached on
 * disk) and saved single-video bookmarks. Follows the repo's CONFIG/*.json +
 * CONFIG/<kind>/<id>.json convention (as in CONFIG/ralph-loops/).
 *
 *   CONFIG/youtube-library.json          -- small index: { playlists:[meta], videos:[meta] }
 *   CONFIG/youtube-playlists/<id>.json    -- cached items for one playlist { items:[...] }
 *
 * Keeping the (potentially 1000-item) item arrays out of the index file keeps
 * add/rename/delete cheap and avoids rewriting a large blob on every metadata
 * change.
 *
 * The network fetchers are injected so the store is unit-tested without hitting
 * YouTube; routes wire the real yt-dlp-backed fetchers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseYouTubeInput, extractPlaylistId, thumbnailUrl } from './youtube-parse.js';

export function makeLibrary(configDir, deps = {}) {
  const indexPath = path.join(configDir, 'youtube-library.json');
  const cacheDir = path.join(configDir, 'youtube-playlists');
  const fetchPlaylistItems = deps.fetchPlaylistItems;
  const fetchVideoMeta = deps.fetchVideoMeta;

  function readIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      return { playlists: raw.playlists || [], videos: raw.videos || [] };
    } catch {
      return { playlists: [], videos: [] };
    }
  }

  function writeIndex(idx) {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify(idx, null, 2), 'utf8');
  }

  function cacheFile(id) {
    return path.join(cacheDir, `${id}.json`);
  }

  function writeCache(id, items) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile(id), JSON.stringify({ items }, null, 2), 'utf8');
  }

  function readCache(id) {
    const raw = JSON.parse(fs.readFileSync(cacheFile(id), 'utf8'));
    return raw.items || [];
  }

  function listLibrary() {
    return readIndex();
  }

  async function addPlaylist(url, label) {
    const playlistId = extractPlaylistId(url);
    if (!playlistId) throw new Error('not a playlist URL (no list= id found)');
    const playlistUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
    const { title, items } = await fetchPlaylistItems(playlistUrl);
    const now = Date.now();
    const meta = {
      id: randomUUID(),
      playlistId,
      url: playlistUrl,
      label: label || null,
      title: title || playlistId,
      count: items.length,
      addedAt: now,
      refreshedAt: now,
    };
    writeCache(meta.id, items);
    const idx = readIndex();
    idx.playlists.push(meta);
    writeIndex(idx);
    return meta;
  }

  function findPlaylist(idx, id) {
    const meta = idx.playlists.find((p) => p.id === id);
    if (!meta) throw new Error('playlist not found');
    return meta;
  }

  function renamePlaylist(id, label) {
    const idx = readIndex();
    const meta = findPlaylist(idx, id);
    meta.label = label || null;
    writeIndex(idx);
    return meta;
  }

  function deletePlaylist(id) {
    const idx = readIndex();
    const before = idx.playlists.length;
    idx.playlists = idx.playlists.filter((p) => p.id !== id);
    writeIndex(idx);
    try { fs.rmSync(cacheFile(id)); } catch { /* already gone */ }
    return idx.playlists.length < before;
  }

  async function refreshPlaylist(id) {
    const idx = readIndex();
    const meta = findPlaylist(idx, id);
    const { title, items } = await fetchPlaylistItems(meta.url);
    writeCache(id, items);
    meta.title = title || meta.title;
    meta.count = items.length;
    meta.refreshedAt = Date.now();
    writeIndex(idx);
    return meta;
  }

  function getPlaylistMeta(id) {
    return findPlaylist(readIndex(), id);
  }

  // Drop one video from a playlist's cached item list (called after a real
  // YouTube-side removal succeeds) and update the stored count. Returns false if
  // the video was not in the cache.
  function removeCachedItem(id, videoId) {
    const idx = readIndex();
    const meta = findPlaylist(idx, id);
    const items = readCache(id);
    const next = items.filter((it) => it.videoId !== videoId);
    if (next.length === items.length) return false;
    writeCache(id, next);
    meta.count = next.length;
    writeIndex(idx);
    return true;
  }

  function getItems(id, { offset = 0, limit = 50, q = '' } = {}) {
    // Confirm the playlist exists (throws a clean "not found" if not).
    findPlaylist(readIndex(), id);
    let items = readCache(id);
    const query = String(q || '').trim().toLowerCase();
    if (query) items = items.filter((it) => (it.title || '').toLowerCase().includes(query));
    const total = items.length;
    const start = Math.max(0, offset);
    const window = items.slice(start, start + Math.max(0, limit));
    return {
      total,
      offset: start,
      limit,
      items: window.map((it) => ({ ...it, thumbnail: thumbnailUrl(it.videoId) })),
    };
  }

  async function addVideo(url, label) {
    const parsed = parseYouTubeInput(url);
    if (parsed.kind !== 'video') throw new Error('not a video URL or id');
    const { title } = await fetchVideoMeta(parsed.url);
    const meta = {
      id: randomUUID(),
      videoId: parsed.videoId,
      url: parsed.url,
      label: label || null,
      title: title || parsed.videoId,
      addedAt: Date.now(),
    };
    const idx = readIndex();
    idx.videos.push(meta);
    writeIndex(idx);
    return meta;
  }

  function findVideo(idx, id) {
    const meta = idx.videos.find((v) => v.id === id);
    if (!meta) throw new Error('video not found');
    return meta;
  }

  function renameVideo(id, label) {
    const idx = readIndex();
    const meta = findVideo(idx, id);
    meta.label = label || null;
    writeIndex(idx);
    return meta;
  }

  function deleteVideo(id) {
    const idx = readIndex();
    const before = idx.videos.length;
    idx.videos = idx.videos.filter((v) => v.id !== id);
    writeIndex(idx);
    return idx.videos.length < before;
  }

  return {
    listLibrary,
    addPlaylist,
    renamePlaylist,
    deletePlaylist,
    refreshPlaylist,
    getPlaylistMeta,
    removeCachedItem,
    getItems,
    addVideo,
    renameVideo,
    deleteVideo,
  };
}
