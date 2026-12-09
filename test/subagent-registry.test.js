import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { SubagentRegistry } from '../scripts/supervisor/subagent.js';

/**
 * The subagent registry is written by TWO processes -- the dashboard (chat
 * subagents) and the supervisor (task subagents) -- against the SAME
 * MEMORY/subagent-registry.json. Both behaviours pinned here exist because of
 * that, and neither is cosmetic:
 *
 *  - SAVE MERGES. The old save() serialised only its own Map, so whichever
 *    process saved last erased every entry the other had written since its
 *    load. Wiring chat into the same file without this would have deleted the
 *    supervisor's records rather than added to it.
 *  - LOAD RECONCILES. The old load() restored a `running` entry verbatim, so a
 *    process that died mid-subagent left a row that reads "running" forever on
 *    the Memory page. The liveness test is the recorded pid, NOT "we just
 *    booted, so nothing can be running" -- the other process may well be live.
 *
 * The merge is read-modify-write and therefore NOT atomic across processes: two
 * saves in the same instant can still lose one. That is acceptable for an audit
 * ledger and would not be for a transaction log; do not reuse this shape for one.
 */

let tmpDir;

function freshStore() {
  return path.join(tmpDir, `registry-${Math.random().toString(36).slice(2, 8)}.json`);
}

/** A pid that has certainly exited: spawn a process, wait for it, take its pid. */
function deadPid() {
  const result = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' });
  assert.ok(result.pid, 'spawnSync must report a pid');
  return result.pid;
}

function readEntries(storePath) {
  const data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  return new Map(data.entries.map((e) => [e.runId, e]));
}

describe('SubagentRegistry', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-registry-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('records the writing process pid so liveness can be checked later', async () => {
    const storePath = freshStore();
    const reg = new SubagentRegistry(storePath);
    reg.register('run-1', { childSessionKey: 'run-1', parentTaskName: 'chat', goal: 'g' });
    await reg.save();

    assert.equal(readEntries(storePath).get('run-1').pid, process.pid);
  });

  it('save() keeps entries another process wrote after this instance loaded', async () => {
    const storePath = freshStore();

    // Process A loads an empty store and registers its own run.
    const a = new SubagentRegistry(storePath);
    await a.load();
    a.register('run-a', { childSessionKey: 'run-a', parentTaskName: 'task', goal: 'from A' });

    // Process B registers and saves while A is still working.
    const b = new SubagentRegistry(storePath);
    await b.load();
    b.register('run-b', { childSessionKey: 'run-b', parentTaskName: 'chat', goal: 'from B' });
    await b.save();

    // A now saves. B's entry must survive.
    a.complete('run-a', 'completed');
    await a.save();

    const entries = readEntries(storePath);
    assert.deepEqual([...entries.keys()].sort(), ['run-a', 'run-b']);
    assert.equal(entries.get('run-a').status, 'completed');
    assert.equal(entries.get('run-b').goal, 'from B');
  });

  it('save() does not resurrect a stale copy of an entry another process owns', async () => {
    const storePath = freshStore();

    const owner = new SubagentRegistry(storePath);
    owner.register('run-x', { childSessionKey: 'run-x', parentTaskName: 'task', goal: 'g' });
    await owner.save();

    // An observer loads the running entry, then the owner finishes it.
    const observer = new SubagentRegistry(storePath);
    await observer.load();
    owner.complete('run-x', 'completed');
    await owner.save();

    // The observer saving its own (unrelated) work must not push 'running' back.
    observer.register('run-y', { childSessionKey: 'run-y', parentTaskName: 'chat', goal: 'g2' });
    await observer.save();

    assert.equal(readEntries(storePath).get('run-x').status, 'completed');
  });

  it('load() marks a running entry as interrupted when its process is gone', async () => {
    const storePath = freshStore();
    fs.writeFileSync(storePath, JSON.stringify({
      version: 1,
      entries: [{
        runId: 'orphan', childSessionKey: 'orphan', parentTaskName: 'chat',
        goal: 'g', status: 'running', pid: deadPid(), createdAt: Date.now(),
        startedAt: Date.now(), endedAt: null,
      }],
    }));

    const reg = new SubagentRegistry(storePath);
    await reg.load();

    const entry = reg.get('orphan');
    assert.equal(entry.status, 'interrupted');
    assert.ok(entry.endedAt, 'an interrupted entry must be closed out, not left open');
  });

  it('load() leaves a running entry alone while its process is still alive', async () => {
    const storePath = freshStore();
    fs.writeFileSync(storePath, JSON.stringify({
      version: 1,
      entries: [{
        runId: 'live', childSessionKey: 'live', parentTaskName: 'task',
        goal: 'g', status: 'running', pid: process.pid, createdAt: Date.now(),
        startedAt: Date.now(), endedAt: null,
      }],
    }));

    const reg = new SubagentRegistry(storePath);
    await reg.load();

    assert.equal(reg.get('live').status, 'running');
  });

  it('load() persists its reconciliation, so the stored ledger stops claiming "running"', async () => {
    const storePath = freshStore();
    fs.writeFileSync(storePath, JSON.stringify({
      version: 1,
      entries: [{
        runId: 'orphan', childSessionKey: 'orphan', parentTaskName: 'chat',
        goal: 'g', status: 'running', pid: deadPid(), createdAt: Date.now(),
        startedAt: Date.now(), endedAt: null,
      }],
    }));

    const reg = new SubagentRegistry(storePath);
    await reg.load();
    await reg.save();

    assert.equal(readEntries(storePath).get('orphan').status, 'interrupted');
  });

  it('load() leaves a completed entry untouched', async () => {
    const storePath = freshStore();
    fs.writeFileSync(storePath, JSON.stringify({
      version: 1,
      entries: [{
        runId: 'done', childSessionKey: 'done', parentTaskName: 'task',
        goal: 'g', status: 'completed', pid: deadPid(), outcome: 'completed',
        createdAt: Date.now(), startedAt: Date.now(), endedAt: Date.now(),
      }],
    }));

    const reg = new SubagentRegistry(storePath);
    await reg.load();

    assert.equal(reg.get('done').status, 'completed');
  });
});
