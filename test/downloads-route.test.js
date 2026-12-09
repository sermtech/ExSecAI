import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import downloadsRouter, { sweepDownloads } from '../scripts/dashboard/server/routes/content/downloads.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';

// Spin the /dl router over a temp DOWNLOADS dir. Covers that audio (mp3/m4a)
// files are listed, served, guarded, and swept exactly like video files.
const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-route-'));
fs.writeFileSync(path.join(dlDir, 'song-abcd1234.mp3'), 'audio-bytes');
fs.writeFileSync(path.join(dlDir, 'song-abcd1234.mp3.json'), JSON.stringify({ title: 'A Song' }));
fs.writeFileSync(path.join(dlDir, 'clip-ef567890.mp4'), 'video-bytes');

const app = express();
app.use('/dl', downloadsRouter(dlDir));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); fs.rmSync(dlDir, { recursive: true, force: true }); });

// list.json returned a flat ARRAY of media files until 2026-08-21. It now
// returns a directory node with `children`, because the portal browses
// subfolders. The only consumer was the inline page in downloads.js, which
// changed with it.
test('GET /dl/list.json includes mp3 audio files', async () => {
  const res = await fetch(`${base()}/dl/list.json`);
  assert.equal(res.status, 200);
  const { children } = await res.json();
  assert.ok(children.find((f) => f.name === 'song-abcd1234.mp3'), 'mp3 file should be listed');
  assert.ok(children.find((f) => f.name === 'clip-ef567890.mp4'), 'mp4 file should be listed');
});

test('GET /dl/:name serves an mp3 as an attachment', async () => {
  const res = await fetch(`${base()}/dl/song-abcd1234.mp3`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  assert.equal(await res.text(), 'audio-bytes');
});

test('GET /dl/:name rejects a disallowed extension', async () => {
  const res = await fetch(`${base()}/dl/evil-abcd1234.exe`);
  assert.equal(res.status, 400);
});

test('sweepDownloads removes an old mp3 and its sidecar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-'));
  const p = path.join(dir, 'old-abcd1234.mp3');
  fs.writeFileSync(p, 'a');
  fs.writeFileSync(p + '.json', '{}');
  const oldTime = new Date(Date.now() - 48 * 3600 * 1000);
  fs.utimesSync(p, oldTime, oldTime);
  sweepDownloads(dir, 24);
  assert.ok(!fs.existsSync(p), 'old mp3 removed');
  assert.ok(!fs.existsSync(p + '.json'), 'sidecar removed');
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- Retention: 30 days, plus the two hygiene classes the old sweep ignored
// (interrupted yt-dlp *.part files, and sidecars whose media file is gone). ---

// Age `p` by `hours` so the sweep sees it as stale.
function ageFile(p, hours) {
  const t = new Date(Date.now() - hours * 3600 * 1000);
  fs.utimesSync(p, t, t);
}

test('downloads retention defaults to 30 days', () => {
  assert.equal(DEFAULT_SETTINGS.downloads_retention_days, 30);
});

test('sweepDownloads keeps a media file newer than the cutoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-keep-'));
  const p = path.join(dir, 'fresh-abcd1234.mp4');
  fs.writeFileSync(p, 'a');
  fs.writeFileSync(p + '.json', '{}');
  ageFile(p, 24 * 29); // 29 days old, retention is 30 days
  sweepDownloads(dir, 30 * 24);
  assert.ok(fs.existsSync(p), 'media file inside the retention window survives');
  assert.ok(fs.existsSync(p + '.json'), 'its sidecar survives');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweepDownloads removes a media file past the 30-day cutoff with its sidecar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-old-'));
  const p = path.join(dir, 'stale-abcd1234.mp4');
  fs.writeFileSync(p, 'a');
  fs.writeFileSync(p + '.json', '{}');
  ageFile(p, 24 * 31); // 31 days old
  sweepDownloads(dir, 30 * 24);
  assert.ok(!fs.existsSync(p), 'media file past the cutoff removed');
  assert.ok(!fs.existsSync(p + '.json'), 'sidecar removed with it');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweepDownloads removes an orphaned sidecar past the cutoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-orphan-'));
  const orphan = path.join(dir, 'gone-abcd1234.mp4.json'); // media deleted by hand
  fs.writeFileSync(orphan, '{}');
  ageFile(orphan, 24 * 31);
  // A sidecar whose media file still exists must not be touched.
  const live = path.join(dir, 'live-ef567890.mp4');
  fs.writeFileSync(live, 'a');
  fs.writeFileSync(live + '.json', '{}');
  ageFile(live + '.json', 24 * 31); // old sidecar, but its media is fresh
  sweepDownloads(dir, 30 * 24);
  assert.ok(!fs.existsSync(orphan), 'orphaned sidecar removed');
  assert.ok(fs.existsSync(live), 'live media file untouched');
  assert.ok(fs.existsSync(live + '.json'), 'sidecar with a live media file untouched');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweepDownloads keeps a fresh orphaned sidecar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-orphan-new-'));
  const orphan = path.join(dir, 'gone-abcd1234.mp4.json');
  fs.writeFileSync(orphan, '{}');
  ageFile(orphan, 24 * 29);
  sweepDownloads(dir, 30 * 24);
  assert.ok(fs.existsSync(orphan), 'orphaned sidecar inside the window survives');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweepDownloads removes a .part file past the cutoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-part-'));
  const p = path.join(dir, 'interrupted-abcd1234.mp4.part');
  fs.writeFileSync(p, 'partial');
  ageFile(p, 24 * 31);
  sweepDownloads(dir, 30 * 24);
  assert.ok(!fs.existsSync(p), 'stale .part file removed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweepDownloads keeps a .part file newer than the cutoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-part-new-'));
  const p = path.join(dir, 'downloading-abcd1234.mp4.part');
  fs.writeFileSync(p, 'partial');
  ageFile(p, 24 * 29);
  sweepDownloads(dir, 30 * 24);
  assert.ok(fs.existsSync(p), 'in-flight .part file survives');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// General file portal (2026-08-21). /dl stopped being a YouTube-only chute:
// it now browses subdirectories and serves every file type in DOWNLOADS/.
// The flat `/dl/<name>` route above is UNCHANGED and stays pinned, because
// every link the yti skill ever printed is that shape.
// ---------------------------------------------------------------------------

// A second dir with the mixed content a real DOWNLOADS/ holds: a hand-placed
// document, a subfolder, and a file whose inline rendering would be dangerous.
const pDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-portal-'));
fs.writeFileSync(path.join(pDir, 'report.pdf'), '%PDF-1.4 fake');
fs.writeFileSync(path.join(pDir, 'clip-ef567890.mp4'), 'video-bytes');
fs.writeFileSync(path.join(pDir, 'evil.html'), '<script>alert(1)</script>');
fs.writeFileSync(path.join(pDir, 'notes.md'), '# notes');
// A yti metadata sidecar (hidden), and a standalone .json that is real content.
fs.writeFileSync(path.join(pDir, 'clip-ef567890.mp4.json'), JSON.stringify({ title: 'A Clip' }));
fs.writeFileSync(path.join(pDir, 'data.json'), '{"real":true}');
fs.mkdirSync(path.join(pDir, 'sub'));
fs.writeFileSync(path.join(pDir, 'sub', 'inner.txt'), 'inner');

const pApp = express();
pApp.use('/dl', downloadsRouter(pDir));
const pServer = pApp.listen(0);
const pBase = () => `http://127.0.0.1:${pServer.address().port}`;
after(() => {
  pServer.close();
  fs.rmSync(pDir, { recursive: true, force: true });
  // The router stages uploads in a SIBLING of the downloads dir (same volume,
  // so the rename is atomic; outside the served root, so it is never listed).
  fs.rmSync(path.join(path.dirname(pDir), '.dl-upload-tmp'), { recursive: true, force: true });
});

test('portal: list.json returns a directory node with mixed-type children', async () => {
  const res = await fetch(`${pBase()}/dl/list.json`);
  assert.equal(res.status, 200);
  const node = await res.json();
  assert.equal(node.type, 'directory');
  const byName = Object.fromEntries(node.children.map((c) => [c.name, c]));
  assert.ok(byName['report.pdf'], 'a hand-placed pdf is listed');
  assert.equal(byName['report.pdf'].type, 'file');
  assert.ok(byName['report.pdf'].size > 0, 'files carry a size');
  assert.equal(byName['sub'].type, 'directory', 'subfolders are listed');
});

// Regression seen live: widening the listing exposed nine `<video>.mp4.json`
// metadata sidecars that the old media-extension filter had hidden, so the real
// DOWNLOADS/ folder rendered as pairs of rows. A sidecar is yti's bookkeeping,
// not the owner's file; a .json with no matching sibling IS the owner's file.
test('portal: list.json hides metadata sidecars but keeps real .json files', async () => {
  const res = await fetch(`${pBase()}/dl/list.json`);
  const names = (await res.json()).children.map((c) => c.name);
  assert.ok(!names.includes('clip-ef567890.mp4.json'), 'the sidecar is hidden');
  assert.ok(names.includes('clip-ef567890.mp4'), 'its media file is still listed');
  assert.ok(names.includes('data.json'), 'a standalone .json is still listed');
});

test('portal: a hidden sidecar is still downloadable by direct link', async () => {
  const res = await fetch(`${pBase()}/dl/f/clip-ef567890.mp4.json`);
  assert.equal(res.status, 200, 'hiding it from the list must not unserve it');
});

test('portal: list.json descends into a subfolder', async () => {
  const res = await fetch(`${pBase()}/dl/list.json?path=sub`);
  assert.equal(res.status, 200);
  const node = await res.json();
  assert.deepEqual(node.children.map((c) => c.name), ['inner.txt']);
});

test('portal: GET /dl/f/<path> serves any type as an attachment', async () => {
  const res = await fetch(`${pBase()}/dl/f/report.pdf`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await res.text(), '%PDF-1.4 fake');
});

test('portal: GET /dl/f/<path> reaches into a subfolder', async () => {
  const res = await fetch(`${pBase()}/dl/f/sub/inner.txt`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'inner');
});

test('portal: traversal out of the downloads dir is refused', async () => {
  for (const attempt of ['../../etc/passwd', '..%2f..%2fetc%2fpasswd', '/etc/passwd']) {
    const res = await fetch(`${pBase()}/dl/f/${attempt}`);
    assert.ok(res.status >= 400 && res.status < 500, `${attempt} -> ${res.status}, expected 4xx`);
  }
});

test('portal: preview serves inert media inline with range support', async () => {
  const res = await fetch(`${pBase()}/dl/preview/clip-ef567890.mp4`);
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.headers.get('content-disposition') || '', /attachment/);
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
});

// The reason this test exists: /dl is unauthenticated AND writable (owner's
// choice, 2026-08-21). An uploaded page served as inline text/html would run on
// the dashboard's own origin, where it could read localStorage and call every
// unauthenticated /api/* route. Preview therefore allows inert types ONLY.
test('portal: preview refuses to render html inline', async () => {
  const res = await fetch(`${pBase()}/dl/preview/evil.html`);
  assert.equal(res.status, 415);
  assert.doesNotMatch(res.headers.get('content-type') || '', /text\/html/);
});

test('portal: preview serves text as plain text, never as markup', async () => {
  const res = await fetch(`${pBase()}/dl/preview/notes.md`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /^text\/plain/);
});

test('portal: the legacy flat /dl/<name> link still works unchanged', async () => {
  const res = await fetch(`${pBase()}/dl/clip-ef567890.mp4`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  assert.equal(await res.text(), 'video-bytes');
});

test('portal: upload writes into a subfolder and dedupes a repeated name', async () => {
  const send = async () => {
    const form = new FormData();
    form.append('files', new Blob(['uploaded']), 'photo.png');
    return fetch(`${pBase()}/dl/upload?path=sub`, { method: 'POST', body: form });
  };
  const first = await send();
  assert.equal(first.status, 200);
  assert.ok(fs.existsSync(path.join(pDir, 'sub', 'photo.png')), 'file landed in the subfolder');
  const second = await send();
  assert.equal(second.status, 200);
  assert.ok(fs.existsSync(path.join(pDir, 'sub', 'photo (1).png')), 'repeat name deduped');
});

test('portal: upload leaves no file behind in the staging dir', () => {
  const tmp = path.join(path.dirname(pDir), '.dl-upload-tmp');
  const left = fs.existsSync(tmp) ? fs.readdirSync(tmp) : [];
  assert.deepEqual(left, [], 'staging dir is empty after a successful upload');
});

test('portal: new folder is created, and a traversing name is refused', async () => {
  const ok = await fetch(`${pBase()}/dl/folder`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'invoices' }),
  });
  assert.equal(ok.status, 200);
  assert.ok(fs.statSync(path.join(pDir, 'invoices')).isDirectory());

  const bad = await fetch(`${pBase()}/dl/folder`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: '../escaped' }),
  });
  assert.ok(bad.status >= 400 && bad.status < 500, `expected 4xx, got ${bad.status}`);
  assert.ok(!fs.existsSync(path.join(path.dirname(pDir), 'escaped')), 'nothing created outside the root');
});

test('portal: zip streams a folder', async () => {
  const res = await fetch(`${pBase()}/dl/zip?path=sub`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/zip/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK', 'body is a real zip');
});

test('portal: DELETE /dl/f/<path> removes a file in a subfolder', async () => {
  const target = path.join(pDir, 'sub', 'photo (1).png');
  assert.ok(fs.existsSync(target), 'precondition: the deduped upload exists');
  const res = await fetch(`${pBase()}/dl/f/sub/photo%20(1).png`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(target), 'file removed');
});

// Retention had to narrow when /dl started serving arbitrary files: the old
// rule deleted anything matching a media extension past the cutoff, which would
// have eaten documents parked in DOWNLOADS/ on purpose.
test('sweepDownloads never deletes a hand-placed file, however old', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-mine-'));
  const doc = path.join(dir, 'FNP-NewGrad-Market-Report-2026.pdf');
  const vid = path.join(dir, 'holiday-video.mp4'); // no -<8hex> token: not ours
  const gen = path.join(dir, 'yt-clip-abcd1234.mp4'); // generated by yti
  for (const p of [doc, vid, gen]) { fs.writeFileSync(p, 'x'); ageFile(p, 24 * 400); }
  sweepDownloads(dir, 30 * 24);
  assert.ok(fs.existsSync(doc), 'a document you put there survives forever');
  assert.ok(fs.existsSync(vid), 'a video you put there survives forever');
  assert.ok(!fs.existsSync(gen), 'a yti-generated download still expires');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweepDownloads does not recurse into folders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sweep-deep-'));
  fs.mkdirSync(path.join(dir, 'archive'));
  const nested = path.join(dir, 'archive', 'old-abcd1234.mp4');
  fs.writeFileSync(nested, 'x');
  ageFile(nested, 24 * 400);
  sweepDownloads(dir, 30 * 24);
  assert.ok(fs.existsSync(nested), 'a file inside a folder is never swept');
  fs.rmSync(dir, { recursive: true, force: true });
});
