import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeRealExecutor } from '../scripts/dashboard/server/lib/youtube-executor.js';

// The download branch is the only part of the executor that is pure enough to
// unit test: with runCmd injected it never spawns yti, so these assertions are
// about the ARGV we hand the CLI and the link we hand the client.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-exec-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const YTI = path.join(tmp, 'yti.cmd');
const OUTPUT_DIR = path.join(tmp, 'yt-output');
const DOWNLOADS_DIR = path.join(tmp, 'DOWNLOADS');

function dlStdout(name) {
  return [
    '--- download link (muxed mp4, resumable self-hosted) ---',
    `link:    http://100.64.0.1:3001/dl/${name}`,
    `delete:  http://100.64.0.1:3001/dl/${name}/del`,
    'size:    42.0 MB',
  ].join('\n');
}

// Records every runCmd invocation and replays a canned result.
function fakeRun(result) {
  const calls = [];
  const runCmd = async (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd });
    return typeof result === 'function' ? result(cmd, args) : result;
  };
  return { calls, runCmd };
}

function makeExec(runCmd, opts = {}) {
  return makeRealExecutor({
    ytiPath: YTI,
    outputDir: OUTPUT_DIR,
    knowledgeDir: path.join(tmp, 'knowledge'),
    projectRoot: tmp,
    downloadsDir: DOWNLOADS_DIR,
    runCmd,
    ...opts,
  });
}

test('makeRealExecutor throws at construction when downloadsDir is missing (fail fast)', () => {
  assert.throws(
    () => makeRealExecutor({ ytiPath: YTI, outputDir: OUTPUT_DIR, knowledgeDir: tmp, projectRoot: tmp }),
    /downloadsDir/i,
  );
});

test('a video download passes --output-dir <downloadsDir> to yti', async () => {
  const { calls, runCmd } = fakeRun({ code: 0, stdout: dlStdout('clip-abcd1234.mp4'), stderr: '' });
  const exec = makeExec(runCmd);
  await exec({ action: 'download', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', format: 'video', resolution: '480' });

  assert.equal(calls.length, 1);
  const args = calls[0].args;
  const i = args.indexOf('--output-dir');
  assert.ok(i >= 0, `expected --output-dir in argv, got ${JSON.stringify(args)}`);
  assert.equal(args[i + 1], DOWNLOADS_DIR);
  assert.deepEqual(args.slice(0, 4), ['download', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', '--resolution', '480']);
});

test('an mp3 download passes --audio AND --output-dir <downloadsDir>', async () => {
  const { calls, runCmd } = fakeRun({ code: 0, stdout: dlStdout('song-abcd1234.mp3'), stderr: '' });
  const exec = makeExec(runCmd);
  const r = await exec({ action: 'download', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', format: 'mp3' });

  const args = calls[0].args;
  assert.ok(args.includes('--audio'), `expected --audio in argv, got ${JSON.stringify(args)}`);
  const i = args.indexOf('--output-dir');
  assert.ok(i >= 0, `expected --output-dir in argv, got ${JSON.stringify(args)}`);
  assert.equal(args[i + 1], DOWNLOADS_DIR);
  assert.equal(r.format, 'mp3');
  assert.equal(r.downloadUrl, '/dl/song-abcd1234.mp3');
});

test('the returned downloadUrl is a RELATIVE /dl link, not the CLI base URL', async () => {
  const { runCmd } = fakeRun({ code: 0, stdout: dlStdout('clip-abcd1234.mp4'), stderr: '' });
  const exec = makeExec(runCmd);
  const r = await exec({ action: 'download', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', resolution: '720' });

  assert.equal(r.downloadUrl, '/dl/clip-abcd1234.mp4');
  assert.equal(r.servedName, 'clip-abcd1234.mp4');
  assert.equal(r.resolution, '720');
  assert.ok(!('ephemeral' in r), 'ephemeral must be gone from the result');
});

test('a link we do not host throws with the raw link in the message', async () => {
  const cdn = 'link:    https://rr3---sn-xyz.googlevideo.com/videoplayback?foo=bar';
  const { runCmd } = fakeRun({ code: 0, stdout: cdn, stderr: '' });
  const exec = makeExec(runCmd);
  await assert.rejects(
    () => exec({ action: 'download', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', resolution: '480' }),
    /no servable file link:.*googlevideo/,
  );
});

test('a non-zero yti exit code throws', async () => {
  const { runCmd } = fakeRun({ code: 1, stdout: '', stderr: 'yt-dlp exploded' });
  const exec = makeExec(runCmd);
  await assert.rejects(
    () => exec({ action: 'download', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', resolution: '480' }),
    /exited 1.*exploded/s,
  );
});
