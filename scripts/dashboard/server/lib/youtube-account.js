/**
 * Bridge to the google-all skill's YouTube commands (OAuth Data API v3). Used
 * to list the playlists the user OWNS and to remove a video from an owned
 * playlist -- the only playlists the API can modify.
 *
 * Removal needs the youtube.force-ssl scope; if the stored token only has
 * youtube.readonly (or the playlist isn't owned), google-all returns a status
 * error which we surface verbatim. No local "hide" fallback: removal is either
 * a real YouTube-side delete or it fails.
 *
 * The `run` (spawn google-all) is injected so this is unit-testable; the default
 * shells `uv --directory <google-all> run python google_cli.py ...`.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { readJsonFile } from '../../../core/file-ops.js';

// The account is read from committed config (CONFIG/advanced-settings.json
// `youtube_account`) so it survives .env rewrites; EXSECAI_YOUTUBE_ACCOUNT
// remains an optional env override/fallback.
function resolveConfiguredAccount(projectRoot) {
  const settings = readJsonFile(path.join(projectRoot, 'CONFIG', 'advanced-settings.json'), {}) || {};
  return settings.youtube_account || process.env.EXSECAI_YOUTUBE_ACCOUNT || null;
}

/** Parse google-all CLI stdout ({status,data}|{status,error}) -> data, or throw. */
export function parseGoogleAllResult(stdout) {
  const lines = String(stdout || '').trim().split('\n').filter((l) => l.trim());
  const last = lines[lines.length - 1] || '';
  let obj;
  try {
    obj = JSON.parse(last);
  } catch {
    throw new Error(`google-all: non-JSON output: ${last.slice(0, 200)}`);
  }
  if (obj && obj.status === 'error') throw new Error(obj.error || 'google-all error');
  return obj && obj.data !== undefined ? obj.data : obj;
}

function defaultRun(googleAllDir) {
  return (args) => new Promise((resolve, reject) => {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const full = ['/c', 'uv', '--directory', googleAllDir, 'run', 'python', 'google_cli.py', ...args];
    const child = spawn(comspec, full, { cwd: googleAllDir, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    // google_cli.py prints its JSON result even on handled errors (exit 0/!=0);
    // resolve with stdout and let parseGoogleAllResult decide, unless there is
    // no stdout at all (hard failure) -> reject with stderr.
    child.on('close', () => {
      if (out.trim()) resolve(out);
      else reject(new Error(`google-all failed: ${err.trim().slice(-300) || 'no output'}`));
    });
  });
}

export function makeYoutubeAccount(projectRoot, deps = {}) {
  const googleAllDir = deps.googleAllDir || path.join(projectRoot, '.pi', 'skills', 'google-all');
  // Which Google account to act as. Overridable via env; unset -> feature off.
  const account = deps.account !== undefined
    ? deps.account
    : resolveConfiguredAccount(projectRoot);
  const run = deps.run || defaultRun(googleAllDir);

  async function listOwnedPlaylistIds() {
    if (!account) return [];
    // High cap so the owned set covers ALL of the user's playlists (accounts can
    // have hundreds); a lower cap would false-negative the Remove control on
    // owned playlists past the limit. google-all stops paging at the real end.
    const data = parseGoogleAllResult(await run(['youtube-playlists', '--account', account, '--max-results', '2000']));
    return (data.playlists || []).map((p) => p.id);
  }

  async function removeItem(playlistId, videoId) {
    if (!account) throw new Error('no YouTube account configured (set EXSECAI_YOUTUBE_ACCOUNT)');
    return parseGoogleAllResult(await run([
      'youtube-playlist-item-remove',
      '--account', account,
      '--playlist-id', playlistId,
      '--video-id', videoId,
    ]));
  }

  return { account, listOwnedPlaylistIds, removeItem };
}
