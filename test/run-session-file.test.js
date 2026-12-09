/**
 * core/jsonl.js#findRunSessionFile -- which Pi session file belongs to a task's
 * LATEST run.
 *
 * A task output dir holds more than one `.jsonl`: the run's Pi session file
 * (`<ISO>_<uuid>.jsonl`), `trace.jsonl`, `runs.jsonl`, and whatever data files
 * the agent itself wrote (`tasks_2001Z.jsonl`). A name sort picks the wrong one
 * (every one of those sorts after a timestamp), and Pi writes NOTHING to its
 * session file until the first assistant reply -- so early in a run the only
 * session files on disk belong to EARLIER runs. The run therefore declares its
 * file in the trace's `session_start` (`sessionFile`), and the finder reads it.
 * Runs traced before that field existed are matched by time instead: the
 * session file is named within seconds of `session_start` (measured on the live
 * root, 703 pairs: median 1.6s, p99 56s).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';
import express from 'express';
import { findRunSessionFile, finishedRunStart } from '../scripts/core/jsonl.js';
import logsRouter from '../scripts/dashboard/server/routes/content/logs.js';

const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function tmp() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'run-session-'));
  roots.push(r);
  return r;
}

const OLD = '2026-09-16T09-00-02-962Z_e9816b13-f273-40e3-8e2c-35885a8b8cd6.jsonl';
const CUR = '2026-09-16T14-00-03-799Z_61c70dcb-af55-40d6-b6d7-2759e1739bf1.jsonl';
const piLine = (type) => `${JSON.stringify({ type, id: 'x' })}\n`;

/** One trace line per run, the way execution-trace.js writes them. */
function writeTrace(dir, starts) {
  fs.writeFileSync(path.join(dir, 'trace.jsonl'), starts
    .map(([ts, sessionFile]) => JSON.stringify({ seq: 0, type: 'session_start', ts, ...(sessionFile ? { sessionFile } : {}) }))
    .join('\n') + '\n');
}

test('the latest run DECLARES its file: that one wins over an agent-written jsonl and an older session', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  fs.writeFileSync(path.join(dir, CUR), piLine('session'));
  fs.writeFileSync(path.join(dir, 'tasks_2001Z.jsonl'), '{"status":"success"}\n');
  fs.writeFileSync(path.join(dir, 'runs.jsonl'), '{"at":"x"}\n');
  writeTrace(dir, [['2026-09-16T09:00:04.000Z', OLD], ['2026-09-16T14:00:05.000Z', CUR]]);
  assert.equal(findRunSessionFile(dir), path.join(dir, CUR));
});

test('a declared file Pi has not written yet is null -- never the previous run', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  writeTrace(dir, [['2026-09-16T09:00:04.000Z', OLD], ['2026-09-16T14:00:05.000Z', CUR]]);
  assert.equal(findRunSessionFile(dir), null);
});

test('a legacy run (no sessionFile) matches the Pi file named just before its session_start', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  fs.writeFileSync(path.join(dir, CUR), piLine('session'));
  fs.writeFileSync(path.join(dir, 'tasks_2001Z.jsonl'), '{"status":"success"}\n');
  writeTrace(dir, [['2026-09-16T09:00:04.000Z'], ['2026-09-16T14:00:05.000Z']]);
  assert.equal(findRunSessionFile(dir), path.join(dir, CUR));
});

test('a legacy run with no Pi file of its own (a claude-code run) is null, not an older session', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  writeTrace(dir, [['2026-09-16T09:00:04.000Z'], ['2026-09-16T14:00:05.000Z']]);
  assert.equal(findRunSessionFile(dir), null);
});

test('dated subdirs: the newest one holding a trace is the latest run', () => {
  const dir = tmp();
  const older = path.join(dir, '2026-09-15');
  const newer = path.join(dir, '2026-09-16');
  fs.mkdirSync(older); fs.mkdirSync(newer);
  fs.writeFileSync(path.join(older, OLD), piLine('session'));
  writeTrace(older, [['2026-09-15T09:00:04.000Z', OLD]]);
  fs.writeFileSync(path.join(newer, CUR), piLine('session'));
  fs.writeFileSync(path.join(newer, 'tasks_2001Z.jsonl'), '{"status":"success"}\n');
  writeTrace(newer, [['2026-09-16T14:00:05.000Z', CUR]]);
  assert.equal(findRunSessionFile(dir), path.join(newer, CUR));
});

test('no trace at all: the newest Pi-named file, never an agent-written or runs jsonl', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  fs.writeFileSync(path.join(dir, CUR), piLine('session'));
  fs.writeFileSync(path.join(dir, 'tasks_2001Z.jsonl'), '{"status":"success"}\n');
  fs.writeFileSync(path.join(dir, 'runs.jsonl'), '{"at":"x"}\n');
  assert.equal(findRunSessionFile(dir), path.join(dir, CUR));
});

test('a missing output dir is null', () => {
  assert.equal(findRunSessionFile(path.join(tmp(), 'nope_output')), null);
});

// Measured in the end-to-end run (2026-09-28): the client opens the live stream as
// soon as the task reads In Progress, which is BEFORE the new run logs its
// session_start (bootstrap takes seconds). At that moment the latest run in the
// trace is the FINISHED previous one, and the stream locked onto its file.
test('live: a latest run that already ended is not the running one -- null', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  fs.writeFileSync(path.join(dir, 'trace.jsonl'), [
    { seq: 0, type: 'session_start', ts: '2026-09-16T09:00:04.000Z', sessionFile: OLD },
    { seq: 1, type: 'session_end', ts: '2026-09-16T09:00:09.000Z' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.equal(finishedRunStart(dir), '2026-09-16T09:00:04.000Z');
  assert.equal(findRunSessionFile(dir, { startedAfter: finishedRunStart(dir) }), null);
  assert.equal(findRunSessionFile(dir), path.join(dir, OLD), 'the completed view still shows it');
});

test('live: a run that started and has not ended is the running one', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, OLD), piLine('session'));
  fs.writeFileSync(path.join(dir, CUR), piLine('session'));
  fs.writeFileSync(path.join(dir, 'trace.jsonl'), [
    { seq: 0, type: 'session_start', ts: '2026-09-16T09:00:04.000Z', sessionFile: OLD },
    { seq: 1, type: 'session_end', ts: '2026-09-16T09:00:09.000Z' },
    { seq: 0, type: 'session_start', ts: '2026-09-16T14:00:05.000Z', sessionFile: CUR },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.equal(finishedRunStart(dir), null);
  assert.equal(findRunSessionFile(dir, { startedAfter: finishedRunStart(dir) }), path.join(dir, CUR));
});

test('the task event stream does not lock onto the finished run before the new one logs its start', async () => {
  const root = tmp();
  const tasksDir = path.join(root, 'TASKS');
  const outputDir = path.join(tasksDir, 'GENERAL', 'demo_output');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, 'GENERAL', 'demo.md'), 'Status: In Progress\n');
  fs.writeFileSync(path.join(outputDir, OLD), piLine('previous-run'));
  const trace = path.join(outputDir, 'trace.jsonl');
  fs.writeFileSync(trace, [
    { seq: 0, type: 'session_start', ts: '2026-09-16T09:00:04.000Z', sessionFile: OLD },
    { seq: 1, type: 'session_end', ts: '2026-09-16T09:00:09.000Z' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  const app = express();
  app.use('/api/logs', logsRouter(root, tasksDir));
  const server = app.listen(0);
  after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/logs/stream/task/by-name/GENERAL/demo.md/events`;

  const pending = readSse(url, 3000);
  setTimeout(() => fs.appendFileSync(trace, `${JSON.stringify({ seq: 0, type: 'session_start', ts: '2026-09-16T14:00:05.000Z', sessionFile: CUR })}\n`), 500);
  setTimeout(() => fs.writeFileSync(path.join(outputDir, CUR), piLine('current-run')), 1000);
  const types = (await pending).map((e) => e._type || e.type);
  assert.ok(!types.includes('previous-run'), `locked onto the finished run: ${types.join(',')}`);
  assert.ok(types.includes('current-run'), `never picked up the current run: ${types.join(',')}`);
});

// Measured end to end (2026-09-28): a one-reply task wrote its session file and
// logged session_end within the same second, so a poll that re-judged "ended"
// every tick never accepted the run it was opened for. What is stale is decided
// ONCE, when the stream opens.
test('the task event stream still shows a run that started and ended after it opened', async () => {
  const root = tmp();
  const tasksDir = path.join(root, 'TASKS');
  const outputDir = path.join(tasksDir, 'GENERAL', 'demo_output');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, 'GENERAL', 'demo.md'), 'Status: In Progress\n');
  fs.writeFileSync(path.join(outputDir, OLD), piLine('previous-run'));
  const trace = path.join(outputDir, 'trace.jsonl');
  fs.writeFileSync(trace, [
    { seq: 0, type: 'session_start', ts: '2026-09-16T09:00:04.000Z', sessionFile: OLD },
    { seq: 1, type: 'session_end', ts: '2026-09-16T09:00:09.000Z' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  const app = express();
  app.use('/api/logs', logsRouter(root, tasksDir));
  const server = app.listen(0);
  after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/logs/stream/task/by-name/GENERAL/demo.md/events`;

  const pending = readSse(url, 3000);
  setTimeout(() => {
    fs.appendFileSync(trace, `${JSON.stringify({ seq: 0, type: 'session_start', ts: '2026-09-16T14:00:05.000Z', sessionFile: CUR })}\n`);
    fs.writeFileSync(path.join(outputDir, CUR), piLine('current-run'));
    fs.appendFileSync(trace, `${JSON.stringify({ seq: 1, type: 'session_end', ts: '2026-09-16T14:00:06.000Z' })}\n`);
  }, 500);
  const types = (await pending).map((e) => e._type || e.type);
  assert.ok(!types.includes('previous-run'), `replayed the previous run: ${types.join(',')}`);
  assert.ok(types.includes('current-run'), `missed the run it was opened for: ${types.join(',')}`);
});

// --- the live task event stream uses the same rule --------------------------

function readSse(url, ms) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get(url, (res) => {
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          if (frame.startsWith('data: ')) events.push(JSON.parse(frame.slice(6)));
        }
      });
    });
    req.on('error', reject);
    setTimeout(() => { req.destroy(); resolve(events); }, ms);
  });
}

test('the task event stream never replays the previous run while the current one has written nothing', async () => {
  const root = tmp();
  const tasksDir = path.join(root, 'TASKS');
  const outputDir = path.join(tasksDir, 'GENERAL', 'demo_output');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, 'GENERAL', 'demo.md'), 'Status: In Progress\n');
  fs.writeFileSync(path.join(outputDir, OLD), piLine('previous-run'));
  writeTrace(outputDir, [['2026-09-16T09:00:04.000Z', OLD], ['2026-09-16T14:00:05.000Z', CUR]]);

  const app = express();
  app.use('/api/logs', logsRouter(root, tasksDir));
  const server = app.listen(0);
  after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/logs/stream/task/by-name/GENERAL/demo.md/events`;

  const pending = readSse(url, 2600);
  // Pi flushes the current run's file after its first reply.
  setTimeout(() => fs.writeFileSync(path.join(outputDir, CUR), piLine('current-run')), 600);
  const events = await pending;
  const types = events.map((e) => e._type || e.type);
  assert.ok(!types.includes('previous-run'), `replayed the previous run: ${types.join(',')}`);
  assert.ok(types.includes('current-run'), `never picked up the current run: ${types.join(',')}`);
});
