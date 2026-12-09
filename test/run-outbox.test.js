/**
 * core/run-outbox.js -- every finished-run report goes through one folder: the supervisor
 * writes the file, the dashboard claims it, delivers it and deletes it. A report is
 * delivered once, or it is left as `.claimed` and named in the log; never retried.
 * Temp dirs only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runOutboxDir, saveRunReport, createRunInbox } from '../scripts/core/run-outbox.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'run-outbox-'));
const rec = (id, extra = {}) => ({ id, name: `${id}.md`, status: 'Completed', summary: [], failureReason: null, costUsd: 0, outputDir: 'E:/d', ...extra });
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
/** An inbox whose deliveries and log lines the test reads. */
function inbox(dir, deliver) {
  const got = [];
  const logs = [];
  const box = createRunInbox({ dir, deliver: deliver ?? (async (r) => { got.push(r.id); }), log: (m) => logs.push(m) });
  return { box, got, logs };
}

test('runOutboxDir is a dot folder of TASKS (the task scanner skips dot folders)', () => {
  assert.equal(runOutboxDir(path.join('E:', 'd', 'TASKS')), path.join('E:', 'd', 'TASKS', '.run-outbox'));
});

test('saveRunReport writes <id>.json atomically and creates the folder', async () => {
  const dir = path.join(tmp(), 'TASKS', '.run-outbox');
  const file = await saveRunReport(dir, rec('100-a.md'));
  assert.equal(file, path.join(dir, '100-a.md.json'));
  assert.deepEqual(files(dir), ['100-a.md.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), rec('100-a.md'));
});

test('drain: every report is delivered once, oldest first, and its file removed; a second drain delivers nothing', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('200-b.md'));
  await saveRunReport(dir, rec('100-a.md'));
  const { box, got, logs } = inbox(dir);
  assert.deepEqual(await box.drain(), { delivered: 2, stranded: [] });
  assert.deepEqual(got, ['100-a.md', '200-b.md']);
  assert.deepEqual(files(dir), []);
  assert.deepEqual(await box.drain(), { delivered: 0, stranded: [] });
  assert.deepEqual(got, ['100-a.md', '200-b.md']);
  assert.deepEqual(logs, []);
});

test('drain: a folder that does not exist is an empty outbox', async () => {
  const { box, got } = inbox(path.join(tmp(), 'nope'));
  assert.deepEqual(await box.drain(), { delivered: 0, stranded: [] });
  assert.deepEqual(got, []);
});

test('the file is claimed BEFORE delivery starts, so no other drain or process can pick it up', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('100-a.md'));
  let seen;
  const { box } = inbox(dir, async () => { seen = files(dir); });
  await box.drain();
  assert.deepEqual(seen, ['100-a.md.claimed']);
});

test('a second dashboard process (a restart) never re-delivers what the first one delivered', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('100-a.md'));
  const first = inbox(dir);
  await first.box.drain();
  const second = inbox(dir);
  assert.deepEqual(await second.box.drain(), { delivered: 0, stranded: [] });
  assert.deepEqual([first.got, second.got], [['100-a.md'], []]);
});

test('a drain asked for while one runs does not start a second one, and still picks up a file that arrived meanwhile', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('100-a.md'));
  let release;
  const got = [];
  const box = createRunInbox({
    dir,
    log: () => {},
    deliver: (r) => { got.push(r.id); return r.id === '100-a.md' ? new Promise((ok) => { release = ok; }) : undefined; },
  });
  const a = box.drain();
  await new Promise((r) => setTimeout(r, 20));
  await saveRunReport(dir, rec('200-b.md'));
  const b = box.drain();
  assert.equal(a, b);
  release();
  assert.deepEqual(await a, { delivered: 2, stranded: [] });
  assert.deepEqual(got, ['100-a.md', '200-b.md']);
  assert.deepEqual(files(dir), []);
});

test('crash between delivered and removed: a .claimed file left by a dead process is never delivered; every drain names it', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '100-a.md.claimed'), JSON.stringify(rec('100-a.md')));
  await saveRunReport(dir, rec('200-b.md'));
  const { box, got, logs } = inbox(dir);
  assert.deepEqual(await box.drain(), { delivered: 1, stranded: [path.join(dir, '100-a.md.claimed')] });
  assert.deepEqual(got, ['200-b.md']);
  assert.deepEqual(files(dir), ['100-a.md.claimed']);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /100-a\.md\.claimed/);
  assert.match(logs[0], /NOT retried/);
  await box.drain();
  assert.equal(logs.length, 2, 'one line per drain while it is stranded');
  assert.deepEqual(got, ['200-b.md']);
});

test('a delivery that fails after it started is never retried: the file stays .claimed, the reason is logged, the rest still go out', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('100-a.md'));
  await saveRunReport(dir, rec('200-b.md'));
  fs.writeFileSync(path.join(dir, '300-c.md.json'), '{ not json');
  const got = [];
  let calls = 0;
  const { box, logs } = inbox(dir, async (r) => { calls++; if (r.id === '100-a.md') throw new Error('markUnread failed after the note was saved'); got.push(r.id); });
  const res = await box.drain();
  assert.equal(res.delivered, 1);
  assert.deepEqual(got, ['200-b.md']);
  assert.deepEqual(files(dir), ['100-a.md.claimed', '300-c.md.claimed']);
  assert.match(logs.join('\n'), /100-a\.md\.claimed.*markUnread failed/);
  assert.match(logs.join('\n'), /300-c\.md\.claimed/);
  const again = await box.drain();
  assert.deepEqual(again, { delivered: 0, stranded: [path.join(dir, '100-a.md.claimed'), path.join(dir, '300-c.md.claimed')] });
  assert.equal(calls, 2, 'the failed record was not tried again');
});

test('a delivery may hand back { settled }: the file stays .claimed until that settles, and is not called stranded meanwhile', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('100-a.md'));
  let settle;
  const { box, logs } = inbox(dir, async () => ({ settled: new Promise((ok) => { settle = ok; }) }));
  assert.deepEqual(await box.drain(), { delivered: 1, stranded: [] });
  assert.deepEqual(files(dir), ['100-a.md.claimed'], 'still held: a restart now would leave it visible');
  assert.deepEqual(await box.drain(), { delivered: 0, stranded: [] });
  assert.deepEqual(logs, []);
  settle();
  await box.idle();
  assert.deepEqual(files(dir), []);
});

test('a { settled } that rejects leaves the file .claimed and says why', async () => {
  const dir = tmp();
  await saveRunReport(dir, rec('100-a.md'));
  const { box, logs } = inbox(dir, async () => ({ settled: Promise.reject(new Error('note lost')) }));
  await box.drain();
  await box.idle();
  assert.deepEqual(files(dir), ['100-a.md.claimed']);
  assert.match(logs.join('\n'), /100-a\.md\.claimed.*note lost/);
  assert.deepEqual((await box.drain()).stranded, [path.join(dir, '100-a.md.claimed')]);
});

test('a half-written file a dead supervisor left (*.tmp.<pid>, older than a minute) is named, not delivered', async () => {
  const dir = tmp();
  const old = path.join(dir, '100-a.md.json.tmp.4242');
  fs.writeFileSync(old, '{"id":');
  const past = new Date(Date.now() - 5 * 60 * 1000);
  fs.utimesSync(old, past, past);
  fs.writeFileSync(path.join(dir, '200-b.md.json.tmp.4243'), '{"id":'); // being written right now
  const { box, got, logs } = inbox(dir);
  assert.deepEqual(await box.drain(), { delivered: 0, stranded: [] });
  assert.deepEqual(got, []);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /100-a\.md\.json\.tmp\.4242/);
  assert.doesNotMatch(logs[0], /4243/);
});

test('createRunInbox requires its folder and its deliver function', () => {
  assert.throws(() => createRunInbox({ deliver: async () => {} }), /dir/);
  assert.throws(() => createRunInbox({ dir: tmp() }), /deliver/);
});
