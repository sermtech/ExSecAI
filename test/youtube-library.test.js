import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { makeLibrary } from '../scripts/dashboard/server/lib/youtube-library.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yt-lib-'));
}

// N fake items with searchable titles.
function makeItems(n, prefix = 'Video') {
  return Array.from({ length: n }, (_, i) => ({
    videoId: `id${String(i).padStart(6, '0')}`.slice(0, 11).padEnd(11, 'x'),
    title: `${prefix} ${i}`,
    url: `https://www.youtube.com/watch?v=vid${i}`,
  }));
}

function fakeDeps(overrides = {}) {
  return {
    fetchPlaylistItems: overrides.fetchPlaylistItems
      || (async () => ({ title: 'My List', items: makeItems(120) })),
    fetchVideoMeta: overrides.fetchVideoMeta
      || (async () => ({ title: 'A Single Video' })),
  };
}

test('addPlaylist caches all items and listLibrary shows meta with count', async () => {
  const dir = tmpDir();
  const lib = makeLibrary(dir, fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLabc123DEF456');
  assert.equal(meta.playlistId, 'PLabc123DEF456');
  assert.equal(meta.title, 'My List');
  assert.equal(meta.count, 120);
  const { playlists } = lib.listLibrary();
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].id, meta.id);
  // index + per-playlist cache exist on disk
  assert.ok(fs.existsSync(path.join(dir, 'youtube-library.json')));
  assert.ok(fs.existsSync(path.join(dir, 'youtube-playlists', `${meta.id}.json`)));
});

test('addPlaylist accepts a watch URL carrying list=', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLwatchlist99');
  assert.equal(meta.playlistId, 'PLwatchlist99');
});

test('addPlaylist throws when there is no playlist id', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  await assert.rejects(() => lib.addPlaylist('https://youtu.be/dQw4w9WgXcQ'), /playlist/i);
});

test('the library persists across store instances', async () => {
  const dir = tmpDir();
  const meta = await makeLibrary(dir, fakeDeps()).addPlaylist('https://www.youtube.com/playlist?list=PLpersist12345');
  const lib2 = makeLibrary(dir, fakeDeps());
  assert.equal(lib2.listLibrary().playlists[0].id, meta.id);
});

test('getItems paginates from the cache', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLpage1234567');
  const page = lib.getItems(meta.id, { offset: 50, limit: 50 });
  assert.equal(page.total, 120);
  assert.equal(page.items.length, 50);
  assert.equal(page.items[0].title, 'Video 50');
  assert.match(page.items[0].thumbnail, /ytimg/);
});

test('getItems filters by a title query', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLquery123456');
  const page = lib.getItems(meta.id, { q: 'Video 11' });
  // "Video 11", "Video 110".."Video 119", "Video 11" -> 11, 110-119 = 11 matches
  assert.ok(page.total >= 1);
  assert.ok(page.items.every((it) => it.title.includes('Video 11')));
});

test('getItems on an unknown id throws', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  assert.throws(() => lib.getItems('nope', {}), /not found/i);
});

test('renamePlaylist sets a custom label; unknown id throws', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLrename12345');
  const updated = lib.renamePlaylist(meta.id, 'My Favourites');
  assert.equal(updated.label, 'My Favourites');
  assert.equal(lib.listLibrary().playlists[0].label, 'My Favourites');
  assert.throws(() => lib.renamePlaylist('nope', 'x'), /not found/i);
});

test('deletePlaylist removes the meta and the cache file', async () => {
  const dir = tmpDir();
  const lib = makeLibrary(dir, fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLdelete12345');
  const cacheFile = path.join(dir, 'youtube-playlists', `${meta.id}.json`);
  assert.ok(fs.existsSync(cacheFile));
  lib.deletePlaylist(meta.id);
  assert.equal(lib.listLibrary().playlists.length, 0);
  assert.ok(!fs.existsSync(cacheFile));
});

test('refreshPlaylist re-fetches and updates the count', async () => {
  let n = 120;
  const deps = fakeDeps({ fetchPlaylistItems: async () => ({ title: 'My List', items: makeItems(n) }) });
  const lib = makeLibrary(tmpDir(), deps);
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLrefresh1234');
  assert.equal(meta.count, 120);
  n = 121; // the playlist grew
  const refreshed = await lib.refreshPlaylist(meta.id);
  assert.equal(refreshed.count, 121);
  assert.equal(lib.getItems(meta.id, {}).total, 121);
});

test('addVideo / renameVideo / deleteVideo manage single bookmarks', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const v = await lib.addVideo('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(v.videoId, 'dQw4w9WgXcQ');
  assert.equal(v.title, 'A Single Video');
  assert.equal(lib.listLibrary().videos.length, 1);
  const renamed = lib.renameVideo(v.id, 'Rickroll');
  assert.equal(renamed.label, 'Rickroll');
  lib.deleteVideo(v.id);
  assert.equal(lib.listLibrary().videos.length, 0);
});

test('addVideo throws on a non-video URL', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  await assert.rejects(() => lib.addVideo('https://www.youtube.com/playlist?list=PLx'), /video/i);
});

test('getPlaylistMeta returns the meta; unknown id throws', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLmeta1234567');
  assert.equal(lib.getPlaylistMeta(meta.id).playlistId, 'PLmeta1234567');
  assert.throws(() => lib.getPlaylistMeta('nope'), /not found/i);
});

test('removeCachedItem drops one video from the cache and decrements count', async () => {
  const lib = makeLibrary(tmpDir(), fakeDeps());
  const meta = await lib.addPlaylist('https://www.youtube.com/playlist?list=PLcacherm123');
  const before = lib.getItems(meta.id, {}).total;
  const target = lib.getItems(meta.id, { limit: 1 }).items[0].videoId;
  const removed = lib.removeCachedItem(meta.id, target);
  assert.equal(removed, true);
  assert.equal(lib.getItems(meta.id, {}).total, before - 1);
  assert.equal(lib.getPlaylistMeta(meta.id).count, before - 1);
  // removing a video that is not present returns false
  assert.equal(lib.removeCachedItem(meta.id, 'not-there-999'), false);
});
