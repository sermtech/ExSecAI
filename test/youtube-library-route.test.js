import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import youtubeRouter from '../scripts/dashboard/server/routes/content/youtube.js';
import { makeLibrary } from '../scripts/dashboard/server/lib/youtube-library.js';

const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-libroute-'));
const configDir = path.join(projectRoot, 'CONFIG');

let playlistCount = 75;
const library = makeLibrary(configDir, {
  fetchPlaylistItems: async () => ({
    title: 'Fake Playlist',
    items: Array.from({ length: playlistCount }, (_, i) => ({
      videoId: `vid${i}`.padEnd(11, '0'),
      title: `Item ${i}`,
      url: `https://www.youtube.com/watch?v=vid${i}`,
    })),
  }),
  fetchVideoMeta: async () => ({ title: 'Bookmarked Video' }),
});

const removeCalls = [];
const account = {
  listOwnedPlaylistIds: async () => ['PLownedroute1', 'PLownedroute2'],
  removeItem: async (playlistId, videoId) => {
    removeCalls.push({ playlistId, videoId });
    if (videoId === 'vid9') throw new Error('insufficientPermissions');
    return { removed: true, video_id: videoId };
  },
};

const app = express();
app.use(express.json());
app.use('/api/youtube', youtubeRouter(projectRoot, { library, account }));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); fs.rmSync(projectRoot, { recursive: true, force: true }); });

function req(method, urlPath, body) {
  return fetch(`${base()}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('POST /library/playlists saves a playlist and GET /library lists it', async () => {
  const res = await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLroute123456' });
  assert.equal(res.status, 201);
  const meta = await res.json();
  assert.equal(meta.count, 75);
  const lib = await (await req('GET', '/api/youtube/library')).json();
  assert.equal(lib.playlists.length, 1);
  assert.equal(lib.playlists[0].id, meta.id);
});

test('POST /library/playlists with a non-playlist URL returns 400', async () => {
  const res = await req('POST', '/api/youtube/library/playlists', { url: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(res.status, 400);
});

test('GET /library/playlists/:id/items paginates and filters', async () => {
  const meta = await (await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLpageroute99' })).json();
  const page = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items?offset=10&limit=20`)).json();
  assert.equal(page.total, 75);
  assert.equal(page.items.length, 20);
  assert.equal(page.items[0].title, 'Item 10');

  const filtered = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items?q=Item%205`)).json();
  assert.ok(filtered.items.every((it) => it.title.includes('Item 5')));
});

test('GET items on an unknown id returns 404', async () => {
  const res = await req('GET', '/api/youtube/library/playlists/nope/items');
  assert.equal(res.status, 404);
});

test('PATCH rename works; unknown id returns 404', async () => {
  const meta = await (await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLnameroute12' })).json();
  const res = await req('PATCH', `/api/youtube/library/playlists/${meta.id}`, { label: 'Renamed' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).label, 'Renamed');
  assert.equal((await req('PATCH', '/api/youtube/library/playlists/nope', { label: 'x' })).status, 404);
});

test('POST refresh re-fetches and updates the count', async () => {
  const meta = await (await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLrefreshrt12' })).json();
  playlistCount = 76;
  const res = await req('POST', `/api/youtube/library/playlists/${meta.id}/refresh`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).count, 76);
  playlistCount = 75;
});

test('DELETE removes a playlist', async () => {
  const meta = await (await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLdelroute123' })).json();
  const res = await req('DELETE', `/api/youtube/library/playlists/${meta.id}`);
  assert.equal(res.status, 200);
  const items = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items`)).json();
  // now gone -> items endpoint 404s; assert via a fresh GET
  const check = await req('GET', `/api/youtube/library/playlists/${meta.id}/items`);
  assert.equal(check.status, 404);
  assert.ok(items); // sanity
});

test('video bookmarks: POST create, PATCH rename, DELETE', async () => {
  const created = await req('POST', '/api/youtube/library/videos', { url: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(created.status, 201);
  const v = await created.json();
  assert.equal(v.videoId, 'dQw4w9WgXcQ');
  const renamed = await req('PATCH', `/api/youtube/library/videos/${v.id}`, { label: 'Fav' });
  assert.equal((await renamed.json()).label, 'Fav');
  assert.equal((await req('DELETE', `/api/youtube/library/videos/${v.id}`)).status, 200);
});

test('POST /library/videos with a playlist URL returns 400', async () => {
  const res = await req('POST', '/api/youtube/library/videos', { url: 'https://www.youtube.com/playlist?list=PLx1234567890' });
  assert.equal(res.status, 400);
});

test('GET /library/owned returns the account owned playlist ids', async () => {
  const res = await req('GET', '/api/youtube/library/owned');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.ids, ['PLownedroute1', 'PLownedroute2']);
});

test('DELETE item removes from YouTube and drops it from the cache', async () => {
  const meta = await (await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLremoveitem1' })).json();
  const before = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items`)).json();
  const target = before.items[0].videoId; // "vid0..."
  const res = await req('DELETE', `/api/youtube/library/playlists/${meta.id}/items/${target}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).removed, true);
  // it called the YouTube-side remove with the playlist's real playlistId
  assert.ok(removeCalls.some((c) => c.playlistId === 'PLremoveitem1' && c.videoId === target));
  // and it is gone from our cache
  const after = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items`)).json();
  assert.equal(after.total, before.total - 1);
});

test('DELETE item surfaces a YouTube API error as 502 and keeps the cache', async () => {
  const meta = await (await req('POST', '/api/youtube/library/playlists', { url: 'https://www.youtube.com/playlist?list=PLremovefail1' })).json();
  const before = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items`)).json();
  const res = await req('DELETE', `/api/youtube/library/playlists/${meta.id}/items/vid9`);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /insufficientPermissions/);
  const after = await (await req('GET', `/api/youtube/library/playlists/${meta.id}/items`)).json();
  assert.equal(after.total, before.total); // unchanged
});

test('DELETE item on an unknown playlist returns 404', async () => {
  const res = await req('DELETE', '/api/youtube/library/playlists/nope/items/vid0');
  assert.equal(res.status, 404);
});
