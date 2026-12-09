import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKFLOW_TRANSITIONS,
  BRANCH_TRANSITIONS,
  transition,
} from '../scripts/supervisor/workflow-fsm.js';

describe('workflow-fsm', () => {
  describe('WORKFLOW_TRANSITIONS', () => {
    it('idle -> running is valid', () => {
      assert.equal(transition(WORKFLOW_TRANSITIONS, 'idle', 'running', 'workflow'), 'running');
    });

    it('running -> halted is valid', () => {
      assert.equal(transition(WORKFLOW_TRANSITIONS, 'running', 'halted', 'workflow'), 'halted');
    });

    it('running -> complete is valid', () => {
      assert.equal(transition(WORKFLOW_TRANSITIONS, 'running', 'complete', 'workflow'), 'complete');
    });

    it('running -> failed is valid', () => {
      assert.equal(transition(WORKFLOW_TRANSITIONS, 'running', 'failed', 'workflow'), 'failed');
    });

    it('halted -> idle is valid', () => {
      assert.equal(transition(WORKFLOW_TRANSITIONS, 'halted', 'idle', 'workflow'), 'idle');
    });

    it('failed -> idle is valid', () => {
      assert.equal(transition(WORKFLOW_TRANSITIONS, 'failed', 'idle', 'workflow'), 'idle');
    });

    it('complete -> running throws', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'complete', 'running', 'workflow'),
        { message: /Invalid workflow transition: complete -> running/ }
      );
    });

    it('complete -> idle throws', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'complete', 'idle', 'workflow'),
        { message: /Invalid workflow transition: complete -> idle/ }
      );
    });

    it('idle -> halted throws', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'idle', 'halted', 'workflow'),
        { message: /Invalid workflow transition: idle -> halted/ }
      );
    });

    it('idle -> complete throws', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'idle', 'complete', 'workflow'),
        { message: /Invalid workflow transition: idle -> complete/ }
      );
    });

    it('running -> idle throws', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'running', 'idle', 'workflow'),
        { message: /Invalid workflow transition: running -> idle/ }
      );
    });

    it('halted -> running throws (must go through idle)', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'halted', 'running', 'workflow'),
        { message: /Invalid workflow transition: halted -> running/ }
      );
    });

    it('unknown state throws', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'bogus', 'running', 'workflow'),
        { message: /Invalid workflow transition: bogus -> running/ }
      );
    });
  });

  describe('BRANCH_TRANSITIONS', () => {
    it('pending -> running is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'pending', 'running', 'branch'), 'running');
    });

    it('pending -> skipped is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'pending', 'skipped', 'branch'), 'skipped');
    });

    it('pending -> paused is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'pending', 'paused', 'branch'), 'paused');
    });

    it('running -> complete is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'running', 'complete', 'branch'), 'complete');
    });

    it('running -> failed is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'running', 'failed', 'branch'), 'failed');
    });

    it('running -> paused is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'running', 'paused', 'branch'), 'paused');
    });

    it('running -> skipped is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'running', 'skipped', 'branch'), 'skipped');
    });

    it('running -> pending is valid (auto-restart)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'running', 'pending', 'branch'), 'pending');
    });

    it('paused -> running is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'paused', 'running', 'branch'), 'running');
    });

    it('paused -> skipped is valid', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'paused', 'skipped', 'branch'), 'skipped');
    });

    it('paused -> failed is valid (stop paused branch)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'paused', 'failed', 'branch'), 'failed');
    });

    it('failed -> running is valid (play)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'failed', 'running', 'branch'), 'running');
    });

    it('failed -> pending is valid (gate retry)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'failed', 'pending', 'branch'), 'pending');
    });

    it('complete -> pending is valid (gate retry)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'complete', 'pending', 'branch'), 'pending');
    });

    it('complete -> running is valid (branch replay)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'complete', 'running', 'branch'), 'running');
    });

    it('complete -> anything else throws', () => {
      for (const next of ['failed', 'paused', 'skipped']) {
        assert.throws(
          () => transition(BRANCH_TRANSITIONS, 'complete', next, 'branch'),
          { message: /Invalid branch transition: complete ->/ }
        );
      }
    });

    it('skipped -> anything throws', () => {
      for (const next of ['running', 'failed', 'paused', 'complete', 'pending']) {
        assert.throws(
          () => transition(BRANCH_TRANSITIONS, 'skipped', next, 'branch'),
          { message: /Invalid branch transition: skipped ->/ }
        );
      }
    });

    it('pending -> failed is valid (start failure)', () => {
      assert.equal(transition(BRANCH_TRANSITIONS, 'pending', 'failed', 'branch'), 'failed');
    });
  });

  describe('transition()', () => {
    it('returns the next state on valid transition', () => {
      const result = transition(WORKFLOW_TRANSITIONS, 'idle', 'running', 'workflow');
      assert.equal(result, 'running');
    });

    it('throws with descriptive message including label', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'idle', 'complete', 'my-label'),
        { message: /Invalid my-label transition: idle -> complete/ }
      );
    });

    it('throws for null current state', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, null, 'running', 'workflow'),
        { message: /Invalid workflow transition: null -> running/ }
      );
    });

    it('throws for undefined current state', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, undefined, 'running', 'workflow'),
        { message: /Invalid workflow transition: undefined -> running/ }
      );
    });

    it('throws for null next state', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'idle', null, 'workflow'),
        { message: /Invalid workflow transition: idle -> null/ }
      );
    });

    it('throws for undefined next state', () => {
      assert.throws(
        () => transition(WORKFLOW_TRANSITIONS, 'idle', undefined, 'workflow'),
        { message: /Invalid workflow transition: idle -> undefined/ }
      );
    });
  });
});
