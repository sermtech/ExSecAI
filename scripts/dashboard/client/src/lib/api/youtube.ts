import { BASE, JSON_HEADERS, fetchJSON } from './base';

export type YtAction = 'transcript' | 'summarize' | 'watch' | 'kb' | 'download';
export type JobStatus = 'running' | 'done' | 'failed';

export interface YtVideo {
  videoId: string;
  title: string | null;
  url: string;
  thumbnail: string;
}

export interface ResolveResult {
  kind: 'video' | 'playlist';
  playlistId?: string;
  videos: YtVideo[];
}

export interface YtJobResult {
  resultPath: string | null;
  servedUrl: string | null;
  // A RELATIVE path ('/dl/<name>'), so it resolves against whatever origin the
  // page is open on - localhost, the LAN IP, Tailscale, or HTTPS on :3002.
  downloadUrl?: string | null;
  servedName?: string | null;
  resolution?: string | null;
  format?: string | null;
  backend?: string;
  model?: string | null;
  /**
   * Everything needed to file this note, and nothing filed yet. `summarize` and
   * `kb` both produce one; the write happens only when the user confirms via
   * saveKbNote, which is the rule the old kb action broke by writing on click.
   */
  kbProposal?: KbProposal;
}

export interface KbProposal {
  videoId: string;
  url: string;
  title: string | null;
  author: string | null;
  summary: string | null;
  transcript: string;
  /** The folders that already exist. A theme outside this list is refused. */
  themes: string[];
  /** The model's pick, but only when it named an existing folder. */
  theme: string | null;
  filename: string;
}

export interface YtJob {
  id: string;
  action: YtAction;
  url: string;
  videoId: string;
  title: string | null;
  status: JobStatus;
  result: YtJobResult | null;
  error: string | null;
  createdAt?: number;
}

export function resolveYouTube(input: string): Promise<ResolveResult> {
  return fetchJSON(`${BASE}/youtube/resolve`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ input }),
  });
}

export function startYouTubeAction(
  action: YtAction,
  url: string,
  title?: string | null,
): Promise<{ jobId: string; status: JobStatus }> {
  return fetchJSON(`${BASE}/youtube/action`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action, url, title }),
  });
}

export function getYouTubeJob(id: string): Promise<YtJob> {
  return fetchJSON(`${BASE}/youtube/job/${encodeURIComponent(id)}`);
}

// Download a muxed video (default) or an audio-only mp3 (format 'mp3'). For
// mp3 the resolution is ignored server-side.
export function startDownload(
  url: string,
  resolution: string,
  title?: string | null,
  format?: 'video' | 'mp3',
): Promise<{ jobId: string; status: JobStatus }> {
  return fetchJSON(`${BASE}/youtube/action`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action: 'download', url, resolution, title, format }),
  });
}

// ---- Downloads (shared DOWNLOADS/ dir) ----

export interface YtDownload {
  name: string;
  size: number;
  mtime: number;
  videoId: string | null;
  title: string | null;
  url: string | null;
  resolution: string | null;
}

export function getDownloads(): Promise<YtDownload[]> {
  return fetchJSON(`${BASE}/youtube/downloads`);
}

export function deleteDownload(name: string): Promise<{ deleted: boolean }> {
  return fetchJSON(`${BASE}/youtube/downloads/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export const RESOLUTIONS = ['360', '480', '720', '1080'] as const;

// ---- Library ----

export interface SavedPlaylist {
  id: string;
  playlistId: string;
  url: string;
  label: string | null;
  title: string;
  count: number;
  addedAt: number;
  refreshedAt: number;
}

export interface SavedVideo {
  id: string;
  videoId: string;
  url: string;
  label: string | null;
  title: string;
  addedAt: number;
}

export interface Library {
  playlists: SavedPlaylist[];
  videos: SavedVideo[];
}

export interface PlaylistItemsPage {
  total: number;
  offset: number;
  limit: number;
  items: YtVideo[];
}

const j = JSON.stringify;

export function getLibrary(): Promise<Library> {
  return fetchJSON(`${BASE}/youtube/library`);
}

export function addLibraryPlaylist(url: string, label?: string): Promise<SavedPlaylist> {
  return fetchJSON(`${BASE}/youtube/library/playlists`, { method: 'POST', headers: JSON_HEADERS, body: j({ url, label }) });
}

export function renameLibraryPlaylist(id: string, label: string): Promise<SavedPlaylist> {
  return fetchJSON(`${BASE}/youtube/library/playlists/${encodeURIComponent(id)}`, { method: 'PATCH', headers: JSON_HEADERS, body: j({ label }) });
}

export function deleteLibraryPlaylist(id: string): Promise<{ deleted: boolean }> {
  return fetchJSON(`${BASE}/youtube/library/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function refreshLibraryPlaylist(id: string): Promise<SavedPlaylist> {
  return fetchJSON(`${BASE}/youtube/library/playlists/${encodeURIComponent(id)}/refresh`, { method: 'POST' });
}

export function getLibraryPlaylistItems(
  id: string,
  opts: { offset?: number; limit?: number; q?: string } = {},
): Promise<PlaylistItemsPage> {
  const params = new URLSearchParams();
  if (opts.offset != null) params.set('offset', String(opts.offset));
  if (opts.limit != null) params.set('limit', String(opts.limit));
  if (opts.q) params.set('q', opts.q);
  return fetchJSON(`${BASE}/youtube/library/playlists/${encodeURIComponent(id)}/items?${params.toString()}`);
}

export function addLibraryVideo(url: string, label?: string): Promise<SavedVideo> {
  return fetchJSON(`${BASE}/youtube/library/videos`, { method: 'POST', headers: JSON_HEADERS, body: j({ url, label }) });
}

export function renameLibraryVideo(id: string, label: string): Promise<SavedVideo> {
  return fetchJSON(`${BASE}/youtube/library/videos/${encodeURIComponent(id)}`, { method: 'PATCH', headers: JSON_HEADERS, body: j({ label }) });
}

export function deleteLibraryVideo(id: string): Promise<{ deleted: boolean }> {
  return fetchJSON(`${BASE}/youtube/library/videos/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// YouTube playlist ids the account OWNS (removal is only possible for these).
// The route answers 200 with an empty `ids` plus an `error` string when the
// stored OAuth token cannot list them (e.g. missing YouTube scopes), so the UI
// can say WHY removal is unavailable instead of silently hiding the control.
export interface OwnedPlaylists {
  ids: string[];
  error?: string | null;
}

export function getOwnedPlaylistIds(): Promise<OwnedPlaylists> {
  return fetchJSON(`${BASE}/youtube/library/owned`);
}

// Really remove a video from an owned YouTube playlist (then it drops from our cache).
export function removePlaylistItem(playlistInternalId: string, videoId: string): Promise<{ removed: boolean }> {
  return fetchJSON(
    `${BASE}/youtube/library/playlists/${encodeURIComponent(playlistInternalId)}/items/${encodeURIComponent(videoId)}`,
    { method: 'DELETE' },
  );
}

/** The themes a note may be filed under -- the folders that already exist. */
export async function fetchKbThemes(): Promise<{ themes: string[] }> {
  return fetchJSON(`${BASE}/youtube/kb/themes`);
}

/**
 * Write the note. The server re-derives the filename and whitelists the theme,
 * so this is a request to save rather than a description of where to write.
 */
export async function saveKbNote(body: {
  theme: string;
  url: string;
  videoId: string;
  title?: string | null;
  author?: string | null;
  summary?: string | null;
  transcript?: string | null;
  overwrite?: boolean;
}): Promise<{ saved: boolean; path: string; theme: string; name: string }> {
  return fetchJSON(`${BASE}/youtube/kb/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
