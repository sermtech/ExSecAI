import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { listDownloadsWithMeta, deleteDownload } from '../scripts/dashboard/server/lib/youtube-downloads.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yt-dl-'));
}

function touch(dir, name, content = 'x') {
  fs.writeFileSync(path.join(dir, name), content);
}

test('listDownloadsWithMeta merges media files with their sidecar metadata', () => {
  const dir = tmp();
  touch(dir, 'talk-abcd1234.mp4', 'video-bytes');
  touch(dir, 'talk-abcd1234.mp4.json', JSON.stringify({ videoId: 'dQw4w9WgXcQ', title: 'A Talk', url: 'https://youtu.be/dQw4w9WgXcQ' }));
  touch(dir, 'nometa-ef567890.mp4', 'v');

  const list = listDownloadsWithMeta(dir);
  assert.equal(list.length, 2);
  const withMeta = list.find((d) => d.name === 'talk-abcd1234.mp4');
  assert.equal(withMeta.videoId, 'dQw4w9WgXcQ');
  assert.equal(withMeta.title, 'A Talk');
  assert.ok(withMeta.size > 0);
  const noMeta = list.find((d) => d.name === 'nometa-ef567890.mp4');
  assert.equal(noMeta.videoId, null);
});

test('listDownloadsWithMeta ignores sidecar json files and non-media files', () => {
  const dir = tmp();
  touch(dir, 'a-11112222.mp4');
  touch(dir, 'a-11112222.mp4.json', '{}');
  touch(dir, 'notes.txt', 'hi');
  const list = listDownloadsWithMeta(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'a-11112222.mp4');
});

test('listDownloadsWithMeta lists mp3/m4a audio files with their sidecar metadata', () => {
  const dir = tmp();
  touch(dir, 'song-abcd1234.mp3', 'audio-bytes');
  touch(dir, 'song-abcd1234.mp3.json', JSON.stringify({ videoId: 'dQw4w9WgXcQ', title: 'A Song', url: 'https://youtu.be/dQw4w9WgXcQ' }));
  touch(dir, 'track-ef567890.m4a', 'audio');
  const list = listDownloadsWithMeta(dir);
  assert.equal(list.length, 2);
  const mp3 = list.find((d) => d.name === 'song-abcd1234.mp3');
  assert.equal(mp3.videoId, 'dQw4w9WgXcQ');
  assert.equal(mp3.title, 'A Song');
  assert.ok(list.find((d) => d.name === 'track-ef567890.m4a'));
});

test('deleteDownload removes an mp3 file and its sidecar', () => {
  const dir = tmp();
  touch(dir, 'gone-abcd1234.mp3');
  touch(dir, 'gone-abcd1234.mp3.json', '{}');
  assert.equal(deleteDownload(dir, 'gone-abcd1234.mp3'), true);
  assert.ok(!fs.existsSync(path.join(dir, 'gone-abcd1234.mp3')));
  assert.ok(!fs.existsSync(path.join(dir, 'gone-abcd1234.mp3.json')));
});

test('listDownloadsWithMeta returns [] for a missing dir', () => {
  assert.deepEqual(listDownloadsWithMeta(path.join(os.tmpdir(), 'does-not-exist-zzz')), []);
});

test('deleteDownload removes the media file and its sidecar', () => {
  const dir = tmp();
  touch(dir, 'gone-abcd1234.mp4');
  touch(dir, 'gone-abcd1234.mp4.json', '{}');
  assert.equal(deleteDownload(dir, 'gone-abcd1234.mp4'), true);
  assert.ok(!fs.existsSync(path.join(dir, 'gone-abcd1234.mp4')));
  assert.ok(!fs.existsSync(path.join(dir, 'gone-abcd1234.mp4.json')));
});

test('deleteDownload rejects a traversal / bad name', () => {
  const dir = tmp();
  assert.equal(deleteDownload(dir, '../evil.mp4'), false);
  assert.equal(deleteDownload(dir, 'nope.exe'), false);
});

test('deleteDownload returns false when the file is absent', () => {
  assert.equal(deleteDownload(tmp(), 'missing-abcd1234.mp4'), false);
});
