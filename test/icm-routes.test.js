/**
 * /api/icm -- the dashboard's read-only window onto ICM flows and runs.
 *
 * The server never parses an ICM file (VISION D2): it spawns the skill's
 * `icm.py` and pipes its JSON. So the trust rules under test are the spawn
 * (an argv LIST, so a path with spaces stays one argument; stderr surfaces as
 * the error; a timeout is passed) and the bound (every path must sit inside
 * the skill repo or the data root).
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import icmRouter from '../scripts/dashboard/server/routes/orchestration/icm.js';
import { createIcmCli } from '../scripts/dashboard/server/lib/icm-cli.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icm routes '));
const skillDir = path.join(tmp, 'skill repo');
const dataRoot = path.join(tmp, 'data root');
const outside = path.join(tmp, 'outside');
fs.mkdirSync(path.join(skillDir, 'kits', 'lecture'), { recursive: true });
fs.writeFileSync(path.join(skillDir, 'kits', 'lecture', 'FLOW.md'), '---\nid: flow/lecture\n---\n');
fs.mkdirSync(path.join(skillDir, 'kits', 'no-flow'), { recursive: true });
fs.mkdirSync(path.join(skillDir, 'library', 'stories'), { recursive: true });
fs.writeFileSync(path.join(skillDir, 'library', 'stories', 'a.md'), '# Piece A\n');
const runDir = path.join(dataRoot, 'RALPH', 'series', 'session 10', 'runs', '2026-10-30-lecture');
fs.mkdirSync(runDir, { recursive: true });
fs.writeFileSync(path.join(runDir, 'run.json'), '{}');
// A runs/ folder without run.json is not a run.
fs.mkdirSync(path.join(dataRoot, 'RALPH', 'series', 'runs', 'half-made'), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(outside, 'x.md'), 'secret');

/** A fake `spawn` that records each call and answers with the next scripted reply. */
function fakeSpawn(replies) {
  const calls = [];
  const impl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const reply = replies.shift() ?? { code: 0, stdout: '{}' };
    const child = new EventEmitter();
    // Off Windows a timeout signals this pid for real: use one above the kernel's pid range.
    child.pid = process.platform === 'win32' ? 4242 : 2 ** 22 + 1;
    child.stdin = Object.assign(new EventEmitter(), {
      written: '',
      write(t) {
        this.written += t;
        // icm.py exited before reading its input: the pipe write fails asynchronously.
        if (reply.stdinError) setImmediate(() => this.emit('error', reply.stdinError));
      },
      end() {},
    });
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(async () => {
      if (reply.hang) return;
      if (reply.hold) await reply.hold;
      if (reply.error) return child.emit('error', reply.error);
      if (reply.stdout) child.stdout.emit('data', Buffer.from(reply.stdout));
      if (reply.stderr) child.stderr.emit('data', Buffer.from(reply.stderr));
      child.emit('close', reply.code);
    });
    return child;
  };
  return { impl, calls };
}

function serve(replies, { timeoutMs = 1234 } = {}) {
  const spawn = fakeSpawn(replies);
  const cli = createIcmCli({ skillDir, dataRoot, spawnImpl: spawn.impl, timeoutMs });
  const app = express();
  app.use(express.json());
  app.use('/api/icm', icmRouter(cli));
  const server = app.listen(0);
  after(() => server.close());
  const get = (p) => fetch(`http://127.0.0.1:${server.address().port}/api/icm${p}`);
  const post = (p, body) => fetch(`http://127.0.0.1:${server.address().port}/api/icm${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { get, post, calls: spawn.calls };
}

test('inspect spawns icm.py through uv with an argv list, and pipes its JSON', async () => {
  const { get, calls } = serve([{ code: 0, stdout: '{"ok": true, "steps": []}' }]);
  const res = await get(`/inspect?path=${encodeURIComponent(runDir)}`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { ok: true, steps: [] });
  const [{ cmd, args, opts }] = calls;
  assert.strictEqual(cmd, 'uv');
  assert.deepStrictEqual(args.slice(0, 3), ['run', '--project', skillDir]);
  assert.deepStrictEqual(args.slice(-4), ['inspect', '--json', '--', runDir], 'the spaced path is ONE argument, after --');
  assert.ok(args.includes(path.join(skillDir, 'icm.py')));
  assert.strictEqual(opts.shell, undefined, 'no shell: the argv is never re-split');
});

test('a timeout kills the whole process tree and says a write may have landed', async () => {
  const { post, calls } = serve([{ hang: true }, { code: 0 }], { timeoutMs: 20 });
  const res = await post('/section', { path: flowMd, target: 'US-1', text: 'x', expectSha: 'a', shared: true });
  assert.strictEqual(res.status, 502);
  assert.match((await res.json()).error, /timed out.*may have landed/s);
  // Windows kills the tree with a second spawn (taskkill /T). Off Windows the tree is signalled
  // directly (core/kill-tree.js), with no second spawn: the next test checks nothing is left.
  if (process.platform === 'win32') {
    const killer = calls[1];
    assert.ok(killer, 'a second spawn kills the tree');
    assert.strictEqual(killer.cmd, 'taskkill');
    assert.deepStrictEqual(killer.args, ['/T', '/F', '/PID', '4242']);
  }
});

test('a timed-out icm call leaves no process behind, including the one uv started', { skip: process.platform === 'win32' && 'taskkill /T covers Windows' }, async () => {
  let grandchild;
  // Stands in for `uv run ... python`: a parent that started a long-running child and prints its pid.
  const spawnImpl = () => {
    const child = spawn('sh', ['-c', 'sleep 300 & echo $!; wait'], { stdio: ['pipe', 'pipe', 'pipe'] });
    grandchild = new Promise((resolve) => child.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
    return child;
  };
  const alive = (pid) => {
    try { process.kill(pid, 0); } catch { return false; }
    try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (err) { return err.code !== 'ENOENT'; }
  };
  const cli = createIcmCli({ skillDir, dataRoot, spawnImpl, timeoutMs: 300 });
  const p = cli.library();
  const rejected = assert.rejects(p, /timed out/);
  const pid = await grandchild;
  try {
    await rejected;
    const deadline = Date.now() + 4000;
    while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(alive(pid), false, 'the child of the timed-out process is still running');
  } finally {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
});

test('a stdin pipe error (icm.py exited before reading) is a 502, not a crash', async () => {
  const { post } = serve([{ hang: true, stdinError: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }) }]);
  const res = await post('/section', { path: flowMd, target: 'US-1', text: 'x', expectSha: 'a', shared: true });
  assert.strictEqual(res.status, 502);
  assert.match((await res.json()).error, /EPIPE/);
});

test('library pipes `icm.py library --json`', async () => {
  const { get, calls } = serve([{ code: 0, stdout: '[{"id": "story/a"}]' }]);
  const res = await get('/library');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [{ id: 'story/a' }]);
  assert.deepStrictEqual(calls[0].args.slice(-2), ['library', '--json']);
});

test('a non-zero exit is an error carrying stderr', async () => {
  const { get } = serve([{ code: 2, stderr: 'FLOW.md: step "x" has no use' }]);
  const res = await get(`/inspect?path=${encodeURIComponent(path.join(skillDir, 'kits', 'lecture', 'FLOW.md'))}`);
  assert.strictEqual(res.status, 502);
  assert.match((await res.json()).error, /step "x" has no use/);
});

test('inspect of an INVALID flow (exit 1, ok:false JSON) answers 200 with its errors, so the page can draw it', async () => {
  const body = { ok: false, errors: ["step de-slop: piece 'story/x' not in library"], flow: null, steps: [] };
  const { get } = serve([{ code: 1, stdout: JSON.stringify(body), stderr: 'ERROR: ...' }]);
  const res = await get(`/inspect?path=${encodeURIComponent(path.join(skillDir, 'kits', 'lecture', 'FLOW.md'))}`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), body);
});

test('inspect exit 1 WITHOUT ok:false JSON stays a 502', async () => {
  const { get } = serve([{ code: 1, stdout: '{"ok": true}', stderr: 'boom' }]);
  const res = await get(`/inspect?path=${encodeURIComponent(path.join(skillDir, 'kits', 'lecture', 'FLOW.md'))}`);
  assert.strictEqual(res.status, 502);
});

test('output that is not JSON is an error, not a 200', async () => {
  const { get } = serve([{ code: 0, stdout: 'Traceback (most recent call last)' }]);
  const res = await get('/library');
  assert.strictEqual(res.status, 502);
  assert.match((await res.json()).error, /not JSON/);
});

test('a path outside the skill repo and the data root is refused before any spawn', async () => {
  const { get, calls } = serve([]);
  for (const p of [path.join(outside, 'x.md'), path.join(dataRoot, '..', 'outside', 'x.md'), 'relative/FLOW.md']) {
    const res = await get(`/inspect?path=${encodeURIComponent(p)}`);
    assert.strictEqual(res.status, 400, p);
  }
  const missing = await get('/inspect');
  assert.strictEqual(missing.status, 400);
  assert.strictEqual(calls.length, 0);
});

test('flows lists every kit with a FLOW.md and every run folder under RALPH/', async () => {
  const { get, calls } = serve([]);
  const res = await get('/flows');
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.deepStrictEqual(body.flows, [{ name: 'lecture', path: path.join(skillDir, 'kits', 'lecture', 'FLOW.md') }]);
  assert.deepStrictEqual(body.runs, [{ name: '2026-10-30-lecture', project: 'series/session 10', path: runDir }]);
  assert.strictEqual(calls.length, 0, 'listing reads directory names, it spawns nothing');
});

test('file returns a markdown file inside the bounds as text, and refuses others', async () => {
  const { get } = serve([]);
  const ok = await get(`/file?path=${encodeURIComponent(path.join(skillDir, 'library', 'stories', 'a.md'))}`);
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((await ok.json()).text, '# Piece A\n');
  const out = await get(`/file?path=${encodeURIComponent(path.join(outside, 'x.md'))}`);
  assert.strictEqual(out.status, 400);
  const notMd = await get(`/file?path=${encodeURIComponent(path.join(runDir, 'run.json'))}`);
  assert.strictEqual(notMd.status, 400);
});

test('file reads only kits/ and library/: the rest of the data root and the skill are refused', async () => {
  fs.mkdirSync(path.join(dataRoot, 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'MEMORY', 'SOUL.md'), 'private');
  fs.writeFileSync(path.join(skillDir, 'README.md'), 'readme');
  const { get } = serve([]);
  for (const p of [path.join(dataRoot, 'MEMORY', 'SOUL.md'), path.join(skillDir, 'README.md')]) {
    assert.strictEqual((await get(`/file?path=${encodeURIComponent(p)}`)).status, 400, p);
  }
  assert.strictEqual((await get(`/file?path=${encodeURIComponent(path.join(skillDir, 'kits', 'lecture', 'FLOW.md'))}`)).status, 200);
});

test('inspect takes only a kits/<kit>/FLOW.md or a RALPH/**/runs/<run> folder', async () => {
  const { get, calls } = serve([]);
  for (const p of [
    path.join(dataRoot, 'MEMORY', 'SOUL.md'),
    path.join(skillDir, 'kits', 'lecture', 'notes.md'),
    path.join(skillDir, 'library', 'stories', 'a.md'),
    path.join(dataRoot, 'RALPH', 'series', 'session 10', 'PROJECT.md'),
    path.join(dataRoot, 'CHAT-SESSIONS', 'runs', 'x'),
  ]) {
    assert.strictEqual((await get(`/inspect?path=${encodeURIComponent(p)}`)).status, 400, p);
  }
  assert.strictEqual(calls.length, 0);
});

// ---- phase 4: the two write commands. The server only spawns them.

const flowMd = path.join(skillDir, 'kits', 'lecture', 'FLOW.md');
const pieceMd = path.join(skillDir, 'library', 'stories', 'a.md');
const projectMd = path.join(dataRoot, 'RALPH', 'series', 'session 10', 'PROJECT.md');
fs.writeFileSync(projectMd, '# Project\n');

test('edit spawns `icm.py edit` with every value as --name=value and the file after --', async () => {
  const { post, calls } = serve([{ code: 0, stdout: '{"ok": true, "sha256": "new"}' }]);
  const res = await post('/edit', { path: flowMd, op: 'move', step: 'US-1', to: 2, expectSha: 'abc' });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { ok: true, sha256: 'new' });
  const idx = calls[0].args.indexOf('edit');
  assert.deepStrictEqual(calls[0].args.slice(idx), ['edit', '--op=move', '--step=US-1', '--to=2', '--expect-sha=abc', '--json', '--', flowMd]);
});

test('edit passes --value and --use only when given; a value starting with - stays a value', async () => {
  const { post, calls } = serve([{ code: 0, stdout: '{}' }, { code: 0, stdout: '{}' }]);
  await post('/edit', { path: flowMd, op: 'gate', step: '-h', value: 'none', expectSha: 'a' });
  await post('/edit', { path: flowMd, op: 'add', step: 'US-9', use: '--expect-sha', expectSha: 'a' });
  const tail = (c) => c.args.slice(c.args.indexOf('edit'));
  assert.deepStrictEqual(tail(calls[0]), ['edit', '--op=gate', '--step=-h', '--value=none', '--expect-sha=a', '--json', '--', flowMd]);
  assert.deepStrictEqual(tail(calls[1]), ['edit', '--op=add', '--step=US-9', '--use=--expect-sha', '--expect-sha=a', '--json', '--', flowMd]);
});

test('section sends the new text on stdin, never as an argument, and its positionals after --', async () => {
  const { post, calls } = serve([{ code: 0, stdout: '{"ok": true}' }]);
  const res = await post('/section', { path: projectMd, target: '-h', text: 'line one\n"quoted" $x', expectSha: 'h' });
  assert.strictEqual(res.status, 200);
  const c = calls[0];
  assert.deepStrictEqual(c.args.slice(c.args.indexOf('write-section')), ['write-section', '--expect-sha=h', '--json', '--', projectMd, '-h']);
  assert.ok(!c.args.some((a) => a.includes('line one')));
});

test('a piece body is written with target "body" only when the request says shared: true', async () => {
  const { post, calls } = serve([{ code: 0, stdout: '{"ok": true}' }]);
  const locked = await post('/section', { path: pieceMd, target: 'body', text: 'x', expectSha: 'h' });
  assert.strictEqual(locked.status, 400);
  assert.match((await locked.json()).error, /shared/);
  assert.strictEqual(calls.length, 0);
  const res = await post('/section', { path: pieceMd, target: 'body', text: 'x', expectSha: 'h', shared: true });
  assert.strictEqual(res.status, 200);
  assert.ok(calls[0].args.includes('body'));
});

test('a FLOW.md section (the kit template) is written only with shared: true; PROJECT.md never needs it', async () => {
  const { post, calls } = serve([{ code: 0, stdout: '{"ok": true}' }, { code: 0, stdout: '{"ok": true}' }]);
  const locked = await post('/section', { path: flowMd, target: 'US-1', text: 'x', expectSha: 'h' });
  assert.strictEqual(locked.status, 400);
  assert.match((await locked.json()).error, /shared/);
  assert.strictEqual(calls.length, 0, 'refused before any spawn');
  const res = await post('/section', { path: flowMd, target: 'US-1', text: 'x', expectSha: 'h', shared: true });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await post('/section', { path: projectMd, target: 'US-1', text: 'x', expectSha: 'h' })).status, 200);
  assert.strictEqual(calls.length, 2);
});

test('writes to the SAME file run one after another; a failed one does not block the next', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const { post, calls } = serve([{ hold, code: 3, stdout: '{"sha256": "x"}' }, { code: 0, stdout: '{"ok": true}' }]);
  const first = post('/section', { path: flowMd, target: 'US-1', text: 'a', expectSha: 's', shared: true });
  const second = post('/edit', { path: flowMd, op: 'gate', step: 'US-1', value: 'none', expectSha: 's' });
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(calls.length, 1, 'the second write to FLOW.md waits for the first');
  release();
  assert.strictEqual((await first).status, 409);
  assert.strictEqual((await second).status, 200);
  assert.strictEqual(calls.length, 2);
});

test('writes to DIFFERENT files run side by side', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const { post, calls } = serve([{ hold, code: 0, stdout: '{}' }, { hold, code: 0, stdout: '{}' }]);
  const a = post('/section', { path: flowMd, target: 'US-1', text: 'a', expectSha: 's', shared: true });
  const b = post('/section', { path: projectMd, target: 'US-1', text: 'b', expectSha: 's' });
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(calls.length, 2);
  release();
  await Promise.all([a, b]);
});

test("exit 3 is a 409 carrying the file's current sha", async () => {
  const { post } = serve([{ code: 3, stdout: '{"conflict": true, "sha256": "theirs"}' }]);
  const res = await post('/section', { path: flowMd, target: 'US-1', text: 'x', expectSha: 'old', shared: true });
  assert.strictEqual(res.status, 409);
  assert.deepStrictEqual((await res.json()).current, { sha256: 'theirs' });
});

test('exit 1 is a 422 carrying the validation errors', async () => {
  const { post } = serve([{ code: 1, stdout: '{"ok": false, "errors": ["step US-1 still has a section"]}' }]);
  const res = await post('/edit', { path: flowMd, op: 'remove', step: 'US-1', expectSha: 'a' });
  assert.strictEqual(res.status, 422);
  assert.deepStrictEqual((await res.json()).current, { errors: ['step US-1 still has a section'] });
});

test('exit 2 is a 500 carrying stderr', async () => {
  const { post } = serve([{ code: 2, stderr: 'no such step target' }]);
  const res = await post('/section', { path: flowMd, target: 'US-1', text: 'x', expectSha: 'a', shared: true });
  assert.strictEqual(res.status, 500);
  assert.match((await res.json()).error, /no such step target/);
});

test('writes are bounded to kits/, library/ and PROJECT.md under the data root, before any spawn', async () => {
  const { post, calls } = serve([]);
  const refused = [
    path.join(outside, 'x.md'),
    path.join(skillDir, 'icm.py'),
    path.join(skillDir, 'README.md'),
    path.join(runDir, 'run.json'),
    path.join(dataRoot, 'MEMORY', 'core.md'),
    'relative/FLOW.md',
  ];
  for (const p of refused) {
    const res = await post('/section', { path: p, target: 'body', text: 'x', expectSha: 'a' });
    assert.strictEqual(res.status, 400, p);
  }
  assert.strictEqual((await post('/edit', { path: pieceMd, op: 'gate', step: 'US-1', value: 'none', expectSha: 'a' })).status, 400,
    'edit takes a FLOW.md only');
  assert.strictEqual((await post('/edit', { path: flowMd, op: 'explode', step: 'US-1', expectSha: 'a' })).status, 400);
  assert.strictEqual((await post('/section', { path: flowMd, target: 'US-1', text: 'x' })).status, 400, 'expectSha is required');
  assert.strictEqual(calls.length, 0);
});

// ---- refresh: rebuild a run's checklists after PROJECT.md changed (owner only, `icm.py refresh`).

test('refresh spawns `icm.py refresh --json -- <run>` and pipes its JSON', async () => {
  const out = { ok: true, changed: true, files: ['PROJECT.md'], stories: ['US-2'] };
  const { post, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }]);
  const res = await post('/refresh', { path: runDir });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  const c = calls[0];
  assert.deepStrictEqual(c.args.slice(c.args.indexOf('refresh')), ['refresh', '--json', '--', runDir]);
});

test('refresh exit 1 (refused: another file drifted) is a 422 carrying its errors', async () => {
  const { post } = serve([{ code: 1, stdout: '{"ok": false, "errors": ["refresh refused: FLOW.md changed"], "files": ["FLOW.md"]}' }]);
  const res = await post('/refresh', { path: runDir });
  assert.strictEqual(res.status, 422);
  assert.deepStrictEqual((await res.json()).current, { errors: ['refresh refused: FLOW.md changed'] });
});

test('refresh exit 2 is a 500', async () => {
  const { post } = serve([{ code: 2, stderr: 'EXSECAI_DATA_DIR unset' }]);
  assert.strictEqual((await post('/refresh', { path: runDir })).status, 500);
});

test('refresh takes a run folder only, before any spawn', async () => {
  const { post, calls } = serve([]);
  for (const p of [flowMd, projectMd, path.join(outside, 'x.md'), 'relative/run']) {
    assert.strictEqual((await post('/refresh', { path: p })).status, 400, p);
  }
  assert.strictEqual((await post('/refresh', {})).status, 400);
  assert.strictEqual(calls.length, 0);
});

// ---- US-9/US-10: new-flow, copy-step, promote-section. The server only spawns them; all three write the skill repo.

test('flows (POST) spawns `icm.py new-flow` with the slug after --, and needs shared: true', async () => {
  const out = { ok: true, path: path.join(skillDir, 'kits', 'talks', 'FLOW.md'), sha256: 's', files: ['FLOW.md'] };
  const { post, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }, { code: 0, stdout: '{}' }]);
  const locked = await post('/flows', { slug: 'talks' });
  assert.strictEqual(locked.status, 400);
  assert.match((await locked.json()).error, /shared/);
  assert.strictEqual(calls.length, 0);
  const res = await post('/flows', { slug: 'talks', shared: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  const tail = (c) => c.args.slice(c.args.indexOf('new-flow'));
  assert.deepStrictEqual(tail(calls[0]), ['new-flow', '--json', '--', 'talks']);
  await post('/flows', { slug: 'lecture-short', from: 'lecture', shared: true });
  assert.deepStrictEqual(tail(calls[1]), ['new-flow', '--from=lecture', '--json', '--', 'lecture-short']);
});

test('flows (POST) refuses a slug or source that is not a lowercase slug, before any spawn', async () => {
  const { post, calls } = serve([]);
  for (const body of [{ slug: '../x' }, { slug: 'Bad Name' }, { slug: '' }, { slug: '-h' }, { slug: 'ok', from: '../lecture' }, { slug: 7 }]) {
    assert.strictEqual((await post('/flows', { ...body, shared: true })).status, 400, JSON.stringify(body));
  }
  assert.strictEqual(calls.length, 0);
});

test('flows (POST) exit 3 (the kit exists) is a 409 saying so', async () => {
  const { post } = serve([{ code: 3, stdout: '{"conflict": true, "exists": true, "sha256": "x"}' }]);
  const res = await post('/flows', { slug: 'lecture', shared: true });
  assert.strictEqual(res.status, 409);
  assert.deepStrictEqual((await res.json()).current, { sha256: 'x', exists: true });
});

test('copy-step spawns `icm.py copy-step` with every value as --name=value and the FLOW.md after --', async () => {
  const out = { ok: true, sha256: 'n', step: 'protestant', warnings: [] };
  const { post, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }, { code: 0, stdout: '{}' }]);
  const res = await post('/copy-step', {
    path: flowMd, from: 'research/lane-a', as: 'lane-c', to: 3, section: true,
    params: { congregation: 'none', wc: '2000' }, expectSha: 'h', shared: true,
  });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  const tail = (c) => c.args.slice(c.args.indexOf('copy-step'));
  assert.deepStrictEqual(tail(calls[0]), ['copy-step', '--from=research/lane-a', '--as=lane-c', '--to=3', '--section',
    '--param=congregation=none', '--param=wc=2000', '--expect-sha=h', '--json', '--', flowMd]);
  await post('/copy-step', { path: flowMd, from: 'lecture/protestant', expectSha: 'h', shared: true });
  assert.deepStrictEqual(tail(calls[1]), ['copy-step', '--from=lecture/protestant', '--expect-sha=h', '--json', '--', flowMd]);
});

test('copy-step exit 1 is a 422 carrying the missing values and the suggestion', async () => {
  const body = { ok: false, errors: ['needs congregation'], missing_params: ['congregation'], source_defaults: { congregation: 'ask' }, suggest: 'x-2' };
  const { post } = serve([{ code: 1, stdout: JSON.stringify(body) }]);
  const res = await post('/copy-step', { path: flowMd, from: 'lecture/research-review', section: true, expectSha: 'h', shared: true });
  assert.strictEqual(res.status, 422);
  assert.deepStrictEqual((await res.json()).current,
    { errors: ['needs congregation'], missing_params: ['congregation'], source_defaults: { congregation: 'ask' }, suggest: 'x-2' });
});

test('copy-step is refused before any spawn without shared, off a kit FLOW.md, or with a bad source or value', async () => {
  const { post, calls } = serve([]);
  const ok = { path: flowMd, from: 'lecture/protestant', expectSha: 'h', shared: true };
  const bad = [
    { ...ok, shared: undefined },
    { ...ok, path: projectMd },
    { ...ok, path: pieceMd },
    { ...ok, from: 'lecture' },
    { ...ok, from: '../x/y' },
    { ...ok, as: 'Bad Id' },
    { ...ok, to: -1 },
    { ...ok, to: 'x' },
    { ...ok, params: { 'Bad Name': 'x' } },
    { ...ok, params: { wc: 5 } },
    { ...ok, expectSha: undefined },
  ];
  for (const body of bad) assert.strictEqual((await post('/copy-step', body)).status, 400, JSON.stringify(body));
  assert.strictEqual(calls.length, 0);
});

test('promote spawns `icm.py promote-section` with the FLOW.md and step after --, and needs shared: true', async () => {
  const out = { ok: true, sha256: 'n', piece: { id: 'story/p', path: 'x', sha256: 'y' } };
  const { post, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }]);
  const body = { path: flowMd, step: 'protestant', as: 'story/protestant-research', why: 'reused by "two" flows', expectSha: 'h' };
  assert.strictEqual((await post('/promote', body)).status, 400);
  assert.strictEqual(calls.length, 0);
  const res = await post('/promote', { ...body, shared: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  const c = calls[0];
  assert.deepStrictEqual(c.args.slice(c.args.indexOf('promote-section')), ['promote-section', '--as=story/protestant-research',
    '--why=reused by "two" flows', '--expect-sha=h', '--json', '--', flowMd, 'protestant']);
});

test('promote refuses a bad piece name, step or empty why, before any spawn', async () => {
  const { post, calls } = serve([]);
  const ok = { path: flowMd, step: 'protestant', as: 'story/p', why: 'w', expectSha: 'h', shared: true };
  for (const body of [{ ...ok, as: 'p' }, { ...ok, as: 'rule/p' }, { ...ok, as: 'story/../p' }, { ...ok, step: 'Bad' }, { ...ok, why: '' }, { ...ok, path: projectMd }]) {
    assert.strictEqual((await post('/promote', body)).status, 400, JSON.stringify(body));
  }
  assert.strictEqual(calls.length, 0);
});

// ---- US-12: refs, delete-flow, rename-flow. The server only spawns them; the --root is the server's own data root.

const ralphRoot = path.join(dataRoot, 'RALPH');
const tailFrom = (c, name) => c.args.slice(c.args.indexOf(name));

test('refs spawns `icm.py refs` read-only with the server own RALPH root, and needs no shared', async () => {
  const out = { ok: true, projects: [projectMd], runs: [runDir] };
  const { get, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }]);
  const res = await get('/refs?slug=talks');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  assert.deepStrictEqual(tailFrom(calls[0], 'refs'), ['refs', `--root=${ralphRoot}`, '--json', '--', 'talks']);
});

test('refs refuses a bad or missing slug before any spawn', async () => {
  const { get, calls } = serve([]);
  for (const q of ['', '?slug=', '?slug=../x', '?slug=Bad', '?slug=-h']) {
    assert.strictEqual((await get(`/refs${q}`)).status, 400, q);
  }
  assert.strictEqual(calls.length, 0);
});

test('delete-flow spawns `icm.py delete-flow` with the slug after --, and needs shared: true', async () => {
  const out = { ok: true, trashed: '.trash/talks-1' };
  const { post, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }, { code: 0, stdout: JSON.stringify(out) }]);
  const locked = await post('/delete-flow', { slug: 'talks', expectSha: 'h' });
  assert.strictEqual(locked.status, 400);
  assert.match((await locked.json()).error, /shared/);
  assert.strictEqual(calls.length, 0);
  const res = await post('/delete-flow', { slug: 'talks', expectSha: 'h', shared: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  const root = `--root=${path.join(dataRoot, 'RALPH')}`;
  assert.deepStrictEqual(tailFrom(calls[0], 'delete-flow'), ['delete-flow', root, '--expect-sha=h', '--json', '--', 'talks']);
  await post('/delete-flow', { slug: 'talks', expectSha: 'h', force: true, shared: true });
  assert.deepStrictEqual(tailFrom(calls[1], 'delete-flow'), ['delete-flow', root, '--force', '--expect-sha=h', '--json', '--', 'talks']);
});

test('delete-flow refuses a bad slug or a missing sha before any spawn; exit 3 is a 409, exit 1 a 422', async () => {
  const { post, calls } = serve([{ code: 3, stdout: '{"conflict": true, "sha256": "theirs"}' }, { code: 1, stdout: '{"ok": false, "errors": ["unknown flow"]}' }]);
  for (const body of [{ slug: '../x' }, { slug: 'Bad' }, { slug: 7 }, { slug: 'talks', expectSha: undefined }]) {
    assert.strictEqual((await post('/delete-flow', { expectSha: 'h', shared: true, ...body })).status, 400, JSON.stringify(body));
  }
  assert.strictEqual(calls.length, 0);
  const stale = await post('/delete-flow', { slug: 'talks', expectSha: 'old', shared: true });
  assert.strictEqual(stale.status, 409);
  assert.deepStrictEqual((await stale.json()).current, { sha256: 'theirs' });
  assert.strictEqual((await post('/delete-flow', { slug: 'gone', expectSha: 'h', shared: true })).status, 422);
});

test('rename-flow spawns `icm.py rename-flow` with --root, --force only when asked, both slugs after --', async () => {
  const out = { ok: true, path: path.join(skillDir, 'kits', 'briefs', 'FLOW.md'), sha256: 'n' };
  const { post, calls } = serve([{ code: 0, stdout: JSON.stringify(out) }, { code: 0, stdout: JSON.stringify(out) }]);
  const locked = await post('/rename-flow', { from: 'talks', to: 'briefs', expectSha: 'h' });
  assert.strictEqual(locked.status, 400);
  assert.strictEqual(calls.length, 0);
  const res = await post('/rename-flow', { from: 'talks', to: 'briefs', expectSha: 'h', shared: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), out);
  assert.deepStrictEqual(tailFrom(calls[0], 'rename-flow'), ['rename-flow', `--root=${ralphRoot}`, '--expect-sha=h', '--json', '--', 'talks', 'briefs']);
  await post('/rename-flow', { from: 'talks', to: 'briefs', expectSha: 'h', force: true, shared: true });
  assert.deepStrictEqual(tailFrom(calls[1], 'rename-flow'), ['rename-flow', `--root=${ralphRoot}`, '--force', '--expect-sha=h', '--json', '--', 'talks', 'briefs']);
});

test('rename-flow refuses bad slugs or a missing sha before any spawn', async () => {
  const { post, calls } = serve([]);
  const ok = { from: 'talks', to: 'briefs', expectSha: 'h', shared: true };
  for (const body of [{ from: '../x' }, { to: 'Bad Name' }, { to: '' }, { from: '-h' }, { expectSha: undefined }, { force: 'yes' }]) {
    assert.strictEqual((await post('/rename-flow', { ...ok, ...body })).status, 400, JSON.stringify(body));
  }
  assert.strictEqual(calls.length, 0);
});

test('rename-flow exit 1 (projects use the flow) is a 422 carrying the projects and runs; exit 3 exists is a 409', async () => {
  const refused = { ok: false, errors: ['1 project uses talks'], projects: [projectMd], runs: [runDir] };
  const { post } = serve([{ code: 1, stdout: JSON.stringify(refused) }, { code: 3, stdout: '{"conflict": true, "exists": true}' }]);
  const res = await post('/rename-flow', { from: 'talks', to: 'briefs', expectSha: 'h', shared: true });
  assert.strictEqual(res.status, 422);
  assert.deepStrictEqual((await res.json()).current, { errors: ['1 project uses talks'], projects: [projectMd], runs: [runDir] });
  const taken = await post('/rename-flow', { from: 'talks', to: 'lecture', expectSha: 'h', shared: true });
  assert.strictEqual(taken.status, 409);
  assert.strictEqual((await taken.json()).current.exists, true);
});

test('delete-flow and rename-flow on the same kit run one after another', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const { post, calls } = serve([{ hold, code: 0, stdout: '{"ok": true}' }, { code: 0, stdout: '{"ok": true}' }]);
  const a = post('/rename-flow', { from: 'talks', to: 'briefs', expectSha: 'h', shared: true });
  const b = post('/delete-flow', { slug: 'talks', expectSha: 'h', shared: true });
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(calls.length, 1, 'the second write on kits/talks waits');
  release();
  await Promise.all([a, b]);
  assert.strictEqual(calls.length, 2);
});
