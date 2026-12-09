/**
 * supervisor/report-run.js -- every finished background run is reported to the
 * dashboard (POST /api/fleet/task-finished), which batches it into the General
 * Manager's chat (lib/fleet-updates.js). 2026-10-25.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runRecord, readFreshResult, reportRun } from '../scripts/supervisor/report-run.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'report-run-'));
/** Every result.json carries `completedAt` (readFreshResult reads it). */
const AT = '2025-11-18T10:00:00.000Z';
const AT_MS = Date.parse(AT);
const outboxFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

test('runRecord: the prose, automation and crash result shapes all become one record', () => {
  const dir = 'E:/d/x_output';
  assert.deepEqual(
    runRecord({ name: 'PROMPTS/p.md' }, { status: 'Completed', summary: ['ok'], cost: { usd: 0.5 }, completedAt: AT }, dir),
    { id: `${AT_MS}-PROMPTS_p.md`, name: 'PROMPTS/p.md', status: 'Completed', summary: ['ok'], failureReason: null, costUsd: 0.5, outputDir: dir });
  assert.deepEqual(
    runRecord({ name: 'a.md' }, { status: 'Failed', summary: [], failureReason: 'graph died', cost: { usd: 0 }, completedAt: AT }, dir),
    { id: `${AT_MS}-a.md`, name: 'a.md', status: 'Failed', summary: [], failureReason: 'graph died', costUsd: 0, outputDir: dir });
  // the catch-all crash path writes `error.message` and no summary or cost
  assert.deepEqual(
    runRecord({ name: 'c.md' }, { status: 'Failed', error: { message: 'boom' }, completedAt: AT }, dir),
    { id: `${AT_MS}-c.md`, name: 'c.md', status: 'Failed', summary: [], failureReason: 'boom', costUsd: 0, outputDir: dir });
});

test('runRecord: the id names ONE run -- the task and when it finished -- and is a plain file name', () => {
  const at = (completedAt) => runRecord({ name: 'AGENTS/agent x & y.md' }, { status: 'Completed', completedAt }, 'E:/d').id;
  assert.equal(at(AT), `${AT_MS}-AGENTS_agent_x_y.md`);
  assert.match(at(AT), /^[A-Za-z0-9._-]+$/);
  assert.notEqual(at(AT), at('2025-11-18T10:00:00.001Z'), 'two runs of one task differ');
  assert.throws(() => at(undefined), /completedAt/);
  assert.throws(() => at('soon'), /completedAt/);
});

test('readFreshResult: only a result.json written by THIS run counts', () => {
  const dir = tmp();
  const startedAt = Date.now();
  assert.equal(readFreshResult(dir, startedAt), null, 'no result.json');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ status: 'Completed', completedAt: new Date(startedAt - 60000).toISOString() }));
  assert.equal(readFreshResult(dir, startedAt), null, 'a previous run\'s result is not re-reported');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ status: 'Completed', completedAt: new Date(startedAt + 5).toISOString() }));
  assert.equal(readFreshResult(dir, startedAt).status, 'Completed');
});

const REC = { id: '1-p.md', name: 'p.md', status: 'Completed', summary: ['ASK: q?'], failureReason: null, costUsd: 0, outputDir: 'E:/d', agentName: 'N', agentAsk: { slug: 'x', question: 'q?' } };
const okBell = async () => ({ ok: true, status: 202, json: async () => ({ accepted: true }) });

test('reportRun: the record is WRITTEN to the outbox first, then the dashboard bell is rung with no body', async () => {
  const outboxDir = path.join(tmp(), 'outbox');
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init, onDisk: outboxFiles(outboxDir) }); return okBell(); };
  await reportRun(REC, { fetchImpl, baseUrl: 'http://127.0.0.1:9', log: (m) => logs.push(m), outboxDir });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:9/api/fleet/task-finished');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined, 'the record travels by file only: one path, nothing to deliver twice');
  assert.deepEqual(calls[0].onDisk, ['1-p.md.json'], 'on disk before the bell');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outboxDir, '1-p.md.json'), 'utf8')), REC);
  assert.deepEqual(logs, []);
});

test('reportRun: a dashboard that is down, hangs or answers an error -> the record still waits in the outbox, and one line says so', async () => {
  const cases = [
    ['down', async () => { throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:9') }); }, /fetch failed.*ECONNREFUSED 127\.0\.0\.1:9/],
    ['hangs', async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }, /timeout/],
    ['5xx', async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }), /500 boom/],
    ['4xx', async () => ({ ok: false, status: 404, json: async () => ({}) }), /404 unknown error/],
  ];
  for (const [what, fetchImpl, why] of cases) {
    const logs = [];
    const outboxDir = path.join(tmp(), 'outbox');
    await reportRun(REC, { fetchImpl, baseUrl: 'http://127.0.0.1:9', log: (m) => logs.push(m), outboxDir });
    assert.deepEqual(outboxFiles(outboxDir), ['1-p.md.json'], what);
    assert.equal(logs.length, 1, what);
    assert.match(logs[0], /dashboard not reached \(http:\/\/127\.0\.0\.1:9\/api\/fleet\/task-finished\)/, what);
    assert.match(logs[0], why, what);
    assert.match(logs[0], /waits in .*1-p\.md\.json/, what);
  }
});

test('reportRun: the bell carries a timeout signal so a dashboard that never answers cannot hang the supervisor', async () => {
  let signal;
  await reportRun(REC, { fetchImpl: async (_u, init) => { signal = init.signal; return okBell(); }, baseUrl: 'http://127.0.0.1:9', log: () => {}, outboxDir: path.join(tmp(), 'outbox') });
  assert.ok(signal instanceof AbortSignal);
});

test('reportRun: an outbox that cannot be written is one loud line, the bell is not rung, and nothing is thrown', async () => {
  const logs = [];
  const blocker = path.join(tmp(), 'a-file');
  fs.writeFileSync(blocker, 'x');
  let rung = 0;
  await reportRun(REC, { fetchImpl: async () => { rung++; return okBell(); }, baseUrl: 'http://127.0.0.1:9', log: (m) => logs.push(m), outboxDir: path.join(blocker, 'outbox') });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Run NOT reported to chat.*could not be written/);
  assert.equal(rung, 0);
});

test('reportRun: the outbox folder is required (a caller bug, not a run problem)', async () => {
  await assert.rejects(reportRun(REC, { fetchImpl: okBell }), /outboxDir/);
});

test('runRecord: an agent wake-up run carries the agent name from its result metadata', () => {
  const dir = 'E:/d/x_output';
  assert.deepEqual(
    runRecord({ name: 'AGENTS/agent-x-email.md' }, { status: 'Completed', summary: ['Essay due Friday.'], cost: { usd: 0.1 }, completedAt: AT, metadata: { agentWake: { slug: 'x', name: 'Studies & Career' } } }, dir),
    { id: `${AT_MS}-AGENTS_agent-x-email.md`, name: 'AGENTS/agent-x-email.md', status: 'Completed', summary: ['Essay due Friday.'], failureReason: null, costUsd: 0.1, outputDir: dir, agentName: 'Studies & Career' });
});

test('runRecord: an agent wake-up that asked the owner carries agentAsk { slug, question }; one that did not has none', () => {
  const dir = 'E:/d/x_output';
  const result = (agentWake) => ({ status: 'Completed', summary: ['ASK: Book the room?'], cost: { usd: 0.1 }, completedAt: AT, metadata: { agentWake } });
  assert.deepEqual(
    runRecord({ name: 'AGENTS/agent-x-email.md' }, result({ slug: 'x', name: 'Studies & Career', ask: 'Book the room?' }), dir),
    { id: `${AT_MS}-AGENTS_agent-x-email.md`, name: 'AGENTS/agent-x-email.md', status: 'Completed', summary: ['ASK: Book the room?'], failureReason: null, costUsd: 0.1, outputDir: dir, agentName: 'Studies & Career', agentAsk: { slug: 'x', question: 'Book the room?' } });
  assert.equal('agentAsk' in runRecord({ name: 'a.md' }, result({ slug: 'x', name: 'N', ask: null }), dir), false);
});
