import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseGoogleAllResult, makeYoutubeAccount } from '../scripts/dashboard/server/lib/youtube-account.js';

test('account resolves from CONFIG/advanced-settings.json youtube_account (committed config, survives .env)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-acct-cfg-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ youtube_account: 'cfg@example.com' }));
  const acct = makeYoutubeAccount(dir, { run: async () => '{"status":"success","data":{"playlists":[]}}' });
  assert.equal(acct.account, 'cfg@example.com');
});

test('parseGoogleAllResult returns data on success', () => {
  const data = parseGoogleAllResult('{"status":"success","data":{"playlists":[{"id":"PL1"}],"count":1}}');
  assert.equal(data.count, 1);
  assert.equal(data.playlists[0].id, 'PL1');
});

test('parseGoogleAllResult throws the error message on status error', () => {
  assert.throws(() => parseGoogleAllResult('{"status":"error","error":"insufficient scope"}'), /insufficient scope/);
});

test('parseGoogleAllResult ignores leading non-JSON log lines and reads the last JSON line', () => {
  const data = parseGoogleAllResult('WARNING: something\n{"status":"success","data":{"ok":true}}');
  assert.equal(data.ok, true);
});

test('parseGoogleAllResult throws on non-JSON output', () => {
  assert.throws(() => parseGoogleAllResult('not json at all'), /non-JSON|JSON/i);
});

test('listOwnedPlaylistIds returns the ids from google-all', async () => {
  const acct = makeYoutubeAccount('/root', {
    account: 'me@gmail.com',
    run: async () => '{"status":"success","data":{"playlists":[{"id":"PLa"},{"id":"PLb"}],"count":2}}',
  });
  assert.deepEqual(await acct.listOwnedPlaylistIds(), ['PLa', 'PLb']);
});

test('listOwnedPlaylistIds returns [] when no account is configured (feature off)', async () => {
  let called = false;
  const acct = makeYoutubeAccount('/root', { account: null, run: async () => { called = true; return '{}'; } });
  assert.deepEqual(await acct.listOwnedPlaylistIds(), []);
  assert.equal(called, false);
});

test('removeItem passes account/playlist/video and returns data', async () => {
  const calls = [];
  const acct = makeYoutubeAccount('/root', {
    account: 'me@gmail.com',
    run: async (args) => { calls.push(args); return '{"status":"success","data":{"removed":true}}'; },
  });
  const res = await acct.removeItem('PLx', 'vid123');
  assert.equal(res.removed, true);
  const args = calls[0];
  assert.ok(args.includes('youtube-playlist-item-remove'));
  assert.ok(args.includes('PLx') && args.includes('vid123') && args.includes('me@gmail.com'));
});

test('removeItem surfaces a google-all error (e.g. insufficient scope / not owned)', async () => {
  const acct = makeYoutubeAccount('/root', {
    account: 'me@gmail.com',
    run: async () => '{"status":"error","error":"insufficientPermissions"}',
  });
  await assert.rejects(() => acct.removeItem('PLx', 'vid'), /insufficientPermissions/);
});

test('removeItem throws when no account is configured', async () => {
  const acct = makeYoutubeAccount('/root', { account: null });
  await assert.rejects(() => acct.removeItem('PLx', 'vid'), /account/i);
});
