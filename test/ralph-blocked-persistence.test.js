/**
 * BLOCKED story counters must survive a restart (2026-08-06).
 *
 * `startLoop` wiped ralph-state.json whenever ANY story was blocked, resetting
 * every per-story failure count to zero. Ralph blocks a story after 3 failures
 * and declares STUCK when every incomplete story is blocked -- so that safety net
 * could never survive a restart. Restarts are routine: a workflow gate retry
 * restarts the branch, and so does resuming a halted workflow.
 *
 * Observed cost: a branch produced ZERO artifacts across 6 consecutive runs
 * (413s/314s/278s among them, all exit 0) while never reaching STUCK, because
 * each restart erased the evidence that it had already failed.
 *
 * The wipe existed for a real reason -- a story blocked in a previous run would
 * otherwise stay blocked forever with no way to retry it -- so the fix is not to
 * delete it but to make it deliberate: an explicit reset clears the counters,
 * an ordinary restart does not.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { RalphLoopService } from '../scripts/dashboard/server/lib/ralph-loop-service.js';

const REPO = path.resolve(import.meta.dirname, '..');

let tmp;
let svc;
let loopDir;

const PRD = [
  '# PRD: T',
  '',
  '### US-001: First [Priority: 1]',
  '- [ ] do a thing',
  '',
  '### US-002: Second [Priority: 2]',
  '- [ ] do another thing',
  '',
].join('\n');

/** The shape ralph-state.json has after a story has failed N times. */
function writeState(state) {
  fs.writeFileSync(path.join(loopDir, 'ralph-state.json'), JSON.stringify(state, null, 2), 'utf8');
}
function readState() {
  return JSON.parse(fs.readFileSync(path.join(loopDir, 'ralph-state.json'), 'utf8'));
}

describe('blocked-story counters across a restart', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-blocked-'));
    svc = new RalphLoopService(path.join(tmp, '_config'), REPO);
    loopDir = path.join(tmp, 'loop');
    svc.createLoop({ name: 'probe', directory: loopDir, agent: 'pi', maxIterations: 5, prdContent: PRD });
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('preserves a blocked story and its failure count when the loop is restarted', () => {
    writeState({
      'US-001': { failures: 3, failedIterations: [1, 2, 3], blocked: true },
      'US-002': { failures: 1, failedIterations: [4], blocked: false },
    });

    // buildStartArgs is the pure part of startLoop -- everything it does to
    // ralph-state.json before spawning.
    svc.prepareStateForStart(loopDir, { reset: false });

    const after = readState();
    assert.equal(after['US-001']?.blocked, true,
      'a blocked story was un-blocked by an ordinary restart -- the STUCK net can never fire');
    assert.equal(after['US-001']?.failures, 3, 'failure count was reset');
    assert.equal(after['US-002']?.failures, 1, 'an unrelated story lost its count too');
  });

  it('clears the counters when the caller explicitly asks for a reset', () => {
    // The wipe existed for a reason: without a way to clear, a story blocked in
    // a previous run stays blocked forever. Keep that -- make it deliberate.
    writeState({ 'US-001': { failures: 3, failedIterations: [1, 2, 3], blocked: true } });

    svc.prepareStateForStart(loopDir, { reset: true });

    assert.deepEqual(readState(), {}, 'an explicit reset must clear the counters');
  });

  it('leaves a state file with no blocked stories untouched', () => {
    const state = { 'US-001': { failures: 2, failedIterations: [1, 2], blocked: false } };
    writeState(state);

    svc.prepareStateForStart(loopDir, { reset: false });

    assert.deepEqual(readState(), state);
  });

  it('tolerates a missing state file', () => {
    const p = path.join(loopDir, 'ralph-state.json');
    if (fs.existsSync(p)) fs.unlinkSync(p);

    assert.doesNotThrow(() => svc.prepareStateForStart(loopDir, { reset: false }));
  });

  it('tolerates a corrupt state file without throwing', () => {
    fs.writeFileSync(path.join(loopDir, 'ralph-state.json'), '{ not json', 'utf8');

    assert.doesNotThrow(() => svc.prepareStateForStart(loopDir, { reset: false }));
  });

  it('resetLoop still clears the counters, since that IS an explicit reset', () => {
    writeState({ 'US-001': { failures: 3, failedIterations: [1, 2, 3], blocked: true } });
    const id = svc.listLoops()[0].id;

    svc.resetLoop(id);

    assert.deepEqual(readState(), {});
  });
});
