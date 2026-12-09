/**
 * supervisor.js#processTask is THE ONE EXIT: every run kind reports to the dashboard
 * (POST /api/fleet/task-finished), including the two early returns that skipped the
 * old inline post-task hook -- the empty-checklist heartbeat and a Type: automation
 * task. Real supervisor process, temp data root, a stub dashboard on port 0. No
 * model is called: both paths finish before any agent session. 2026-10-25.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const posts = [];
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    posts.push({ url: req.url, body }); // the bell: no body, the record is in the run outbox
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end('{"accepted":true}');
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
after(() => stub.close());

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-report-'));
  fs.mkdirSync(path.join(dir, 'TASKS', 'SELF'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'TASKS', 'WORK'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'TASKS', 'SELF', 'heartbeat.md'), 'Status: Pending\nAgent: SELF\nPriority: Low\n\n# Heartbeat\n');
  fs.writeFileSync(path.join(dir, 'HEARTBEAT.md'), '');
  fs.writeFileSync(path.join(dir, 'TASKS', 'WORK', 'auto-x.md'), 'Status: Pending\nType: automation\nAutomation: no-such-automation\n\n# x\n');
  return dir;
}

/** The run reports the supervisor wrote for the dashboard (core/run-outbox.js), oldest first. */
function reports(dataRoot) {
  const dir = path.join(dataRoot, 'TASKS', '.run-outbox');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().map((name) => ({ file: name, ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) }));
}

function supervise(dataRoot, task, port = stub.address().port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', 'scripts/supervisor.js', `--task=${task}`], {
      cwd: CODE_ROOT, windowsHide: true, stdio: 'pipe',
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port) },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

test('the empty-checklist heartbeat and a Type: automation task both report their run', { timeout: 240000 }, async () => {
  const dataRoot = root();
  for (const task of ['SELF/heartbeat.md', 'WORK/auto-x.md']) {
    const { code, out } = await supervise(dataRoot, task);
    assert.equal(code, 0, out);
  }
  assert.deepEqual(posts.map((p) => p.url), ['/api/fleet/task-finished', '/api/fleet/task-finished']);
  assert.deepEqual(posts.map((p) => p.body), ['', ''], 'the POST is only a bell');
  const [hb, auto] = reports(dataRoot).map(({ file, ...record }) => record);
  assert.match(hb.id, /^\d{13}-SELF_heartbeat\.md$/);
  assert.deepEqual({ ...hb, id: undefined, outputDir: undefined }, { id: undefined, name: 'SELF/heartbeat.md', status: 'Completed', summary: [], failureReason: null, costUsd: 0, outputDir: undefined });
  assert.equal(hb.outputDir, path.join(dataRoot, 'TASKS', 'SELF', 'heartbeat_output'));
  assert.equal(auto.name, 'WORK/auto-x.md');
  assert.equal(auto.status, 'Failed');
  assert.match(auto.failureReason, /no-such-automation/);
});

test('with the dashboard down, the report waits in TASKS/.run-outbox of ITS data root, whole, and the log says so', { timeout: 240000 }, async () => {
  const dataRoot = root();
  // a port nothing listens on: bind one, read it, close it
  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const { port } = closed.address();
  await new Promise((r) => closed.close(r));
  const before = posts.length;
  const { code, out } = await supervise(dataRoot, 'WORK/auto-x.md', port);
  assert.equal(code, 0, out);
  assert.equal(posts.length, before);
  const waiting = reports(dataRoot);
  assert.equal(waiting.length, 1, out);
  assert.match(waiting[0].file, /^\d{13}-WORK_auto-x\.md\.json$/);
  assert.equal(`${waiting[0].id}.json`, waiting[0].file);
  assert.deepEqual([waiting[0].name, waiting[0].status], ['WORK/auto-x.md', 'Failed']);
  assert.match(waiting[0].failureReason, /no-such-automation/);
  assert.match(out, /dashboard not reached.*the report waits in/);
});
