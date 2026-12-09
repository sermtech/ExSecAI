import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import youtubeRouter from '../scripts/dashboard/server/routes/content/youtube.js';

const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-route-'));

// Injected fakes so the route is testable without spawning the Python yti CLI.
const executorCalls = [];
async function fakeExecutor(job) {
  executorCalls.push({ action: job.action, url: job.url, resolution: job.resolution, format: job.format });
  if (job.url.includes('BOOMBOOMBM')) throw new Error('yti blew up');
  if (job.action === 'download') {
    // Mirrors the real executor contract: a RELATIVE /dl link (so it resolves
    // against whatever origin the browser is on -- localhost, LAN, Tailscale,
    // HTTPS) plus the served filename. Every resolution downloads to disk.
    if (job.format === 'mp3') {
      return { resultPath: null, servedUrl: null, downloadUrl: '/dl/song-abcd1234.mp3', servedName: 'song-abcd1234.mp3', format: 'mp3' };
    }
    const name = `vid-${job.resolution}.mp4`;
    return { resultPath: null, servedUrl: null, downloadUrl: `/dl/${name}`, servedName: name, resolution: job.resolution };
  }
  return { resultPath: path.join(projectRoot, 'TMP', `${job.action}.txt`), servedUrl: null };
}
async function fakeExpandPlaylist() {
  return [
    { videoId: 'aaaaaaaaaaa', title: 'One', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' },
    { videoId: 'bbbbbbbbbbb', title: 'Two', url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' },
  ];
}

const app = express();
app.use(express.json());
app.use('/api/youtube', youtubeRouter(projectRoot, { executor: fakeExecutor, expandPlaylist: fakeExpandPlaylist }));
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

async function pollJob(id, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const res = await req('GET', `/api/youtube/job/${id}`);
    const body = await res.json();
    if (body.status !== 'running') return body;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('job did not settle');
}

test('POST /resolve rejects an invalid URL with 400', async () => {
  const res = await req('POST', '/api/youtube/resolve', { input: 'not-a-youtube-url' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /invalid/i);
});

test('POST /resolve returns one card with a thumbnail for a video', async () => {
  const res = await req('POST', '/api/youtube/resolve', { input: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.kind, 'video');
  assert.equal(body.videos.length, 1);
  assert.equal(body.videos[0].videoId, 'dQw4w9WgXcQ');
  assert.match(body.videos[0].thumbnail, /dQw4w9WgXcQ/);
});

test('POST /resolve expands a playlist into one card per video', async () => {
  const res = await req('POST', '/api/youtube/resolve', { input: 'https://www.youtube.com/playlist?list=PLxxxxxxxxxxxx' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.kind, 'playlist');
  assert.equal(body.videos.length, 2);
  assert.equal(body.videos[1].videoId, 'bbbbbbbbbbb');
});

test('POST /action rejects an unknown action with 400', async () => {
  const res = await req('POST', '/api/youtube/action', { action: 'rm-rf', url: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(res.status, 400);
});

test('POST /action rejects an invalid url with 400', async () => {
  const res = await req('POST', '/api/youtube/action', { action: 'transcript', url: 'garbage' });
  assert.equal(res.status, 400);
});

test('POST /action starts a job that settles to done with a result', async () => {
  const res = await req('POST', '/api/youtube/action', { action: 'transcript', url: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(res.status, 202);
  const { jobId, status } = await res.json();
  assert.ok(jobId);
  assert.equal(status, 'running');
  const done = await pollJob(jobId);
  assert.equal(done.status, 'done');
  assert.match(done.result.resultPath, /transcript\.txt$/);
});

test('POST /action job settles to failed when the executor throws', async () => {
  // craft a url whose canonical form still carries the sentinel id
  const res = await req('POST', '/api/youtube/action', { action: 'transcript', url: 'BOOMBOOMBM1' });
  assert.equal(res.status, 202);
  const { jobId } = await res.json();
  const done = await pollJob(jobId);
  assert.equal(done.status, 'failed');
  assert.match(done.error, /blew up/i);
});

test('GET /job on an unknown id returns 404', async () => {
  const res = await req('GET', '/api/youtube/job/nope-nope');
  assert.equal(res.status, 404);
});

test('POST /action download passes the resolution and returns a download link', async () => {
  const res = await req('POST', '/api/youtube/action', { action: 'download', url: 'https://youtu.be/dQw4w9WgXcQ', resolution: '720' });
  assert.equal(res.status, 202);
  const { jobId } = await res.json();
  const done = await pollJob(jobId);
  assert.equal(done.status, 'done');
  assert.match(done.result.downloadUrl, /dl\/vid-720\.mp4/);
  assert.ok(executorCalls.some((c) => c.action === 'download' && c.resolution === '720'));
});

test('POST /action download with format mp3 passes format to the executor and returns an mp3 link', async () => {
  const res = await req('POST', '/api/youtube/action', { action: 'download', url: 'https://youtu.be/dQw4w9WgXcQ', format: 'mp3' });
  assert.equal(res.status, 202);
  const { jobId } = await res.json();
  const done = await pollJob(jobId);
  assert.equal(done.status, 'done');
  assert.match(done.result.downloadUrl, /dl\/song-abcd1234\.mp3/);
  assert.ok(executorCalls.some((c) => c.action === 'download' && c.format === 'mp3'));
});

test('POST /action download defaults the resolution to 480', async () => {
  const res = await req('POST', '/api/youtube/action', { action: 'download', url: 'https://youtu.be/dQw4w9WgXcQ' });
  const { jobId } = await res.json();
  await pollJob(jobId);
  assert.ok(executorCalls.some((c) => c.action === 'download' && c.resolution === '480'));
});

test('GET /downloads lists files in DOWNLOADS with sidecar metadata', async () => {
  const dlDir = path.join(projectRoot, 'DOWNLOADS');
  fs.mkdirSync(dlDir, { recursive: true });
  fs.writeFileSync(path.join(dlDir, 'clip-abcd1234.mp4'), 'bytes');
  fs.writeFileSync(path.join(dlDir, 'clip-abcd1234.mp4.json'), JSON.stringify({ videoId: 'dQw4w9WgXcQ', title: 'Clip' }));
  const res = await req('GET', '/api/youtube/downloads');
  assert.equal(res.status, 200);
  const list = await res.json();
  const item = list.find((d) => d.name === 'clip-abcd1234.mp4');
  assert.equal(item.videoId, 'dQw4w9WgXcQ');
});

test('DELETE /downloads/:name removes the file and its sidecar', async () => {
  const dlDir = path.join(projectRoot, 'DOWNLOADS');
  fs.mkdirSync(dlDir, { recursive: true });
  fs.writeFileSync(path.join(dlDir, 'del-abcd1234.mp4'), 'bytes');
  fs.writeFileSync(path.join(dlDir, 'del-abcd1234.mp4.json'), '{}');
  const res = await req('DELETE', '/api/youtube/downloads/del-abcd1234.mp4');
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(path.join(dlDir, 'del-abcd1234.mp4')));
  assert.equal((await req('DELETE', '/api/youtube/downloads/del-abcd1234.mp4')).status, 404);
});
