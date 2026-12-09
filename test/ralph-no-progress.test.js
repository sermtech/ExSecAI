/**
 * PRD mode must notice an iteration that produced NOTHING (2026-08-06).
 *
 * The hole, exactly as it stood:
 *
 *   if (storyProgressed)            recordSuccess(...)
 *   else if (result.exitCode !== 0) recordFailure(...)
 *
 * A story that did not finish AND exited 0 recorded NEITHER. So an agent that
 * read files, reasoned, wrote nothing and exited cleanly was invisible: no
 * counter moved, the story never reached 3 failures, BLOCKED never fired and
 * STUCK never fired. Observed: 6 consecutive iterations, ~36 tool calls each all
 * read/bash, zero writes, every one exit 0.
 *
 * The fix counts rather than narrates. An iteration is PRODUCTIVE if it ticked at
 * least one more checkbox on its story, or changed at least one file that is not
 * a runner artifact. Nothing is said to the model about it -- a blocker note in
 * progress.md was already ignored six times, so more prose is not the answer.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRunnerArtifact, wasProductive } from '../scripts/ralph/ralph.ts';

describe('isRunnerArtifact', () => {
  it('ignores the files the RUNNER writes every iteration', () => {
    // If these counted, the check would be permanently green: the checkpoint,
    // the progress log and the trace are written on every single pass.
    for (const f of [
      'trace.jsonl', 'progress.md', 'ralph-state.json', 'ralph-loop.log',
      'ralph-loop.json', 'evolution/insights.md', '.ralph-prompt-3.tmp',
    ]) {
      assert.equal(isRunnerArtifact(f), true, `${f} should not count as work`);
    }
  });

  it('counts real deliverables', () => {
    for (const f of ['prd.md', 'src/index.ts', 'game-architecture-spec.md', 'docs/notes.md']) {
      assert.equal(isRunnerArtifact(f), false, `${f} should count as work`);
    }
  });

  it('matches artifacts in a subdirectory too', () => {
    assert.equal(isRunnerArtifact('branches/b1/trace.jsonl'), true);
    assert.equal(isRunnerArtifact('evolution/anything.md'), true);
  });
});

describe('wasProductive', () => {
  it('is productive when a checkbox was ticked', () => {
    assert.equal(wasProductive({ changedFiles: [], ticksBefore: 1, ticksAfter: 2 }), true);
  });

  it('is productive when a real file changed even with no new tick', () => {
    // Writing the spec but forgetting to tick is sloppy, not idle. The unticked
    // box is already handled by the story-completion path.
    assert.equal(wasProductive({ changedFiles: ['spec.md'], ticksBefore: 0, ticksAfter: 0 }), true);
  });

  it('is NOT productive when only runner artifacts changed', () => {
    assert.equal(wasProductive({
      changedFiles: ['trace.jsonl', 'progress.md', 'ralph-state.json'],
      ticksBefore: 0, ticksAfter: 0,
    }), false);
  });

  it('is NOT productive when nothing changed at all', () => {
    assert.equal(wasProductive({ changedFiles: [], ticksBefore: 0, ticksAfter: 0 }), false);
  });

  it('treats a REMOVED tick as unproductive rather than as progress', () => {
    // An agent that unticks a box has gone backwards; do not reward it.
    assert.equal(wasProductive({ changedFiles: [], ticksBefore: 2, ticksAfter: 1 }), false);
  });

  it('falls back to ticks alone when the diff could not be read', () => {
    // noGit mode, or git missing: changedFiles null means "unknown", and an
    // unknown diff must not be read as "nothing happened" -- that would fail a
    // productive iteration. Fail SAFE toward the agent here, because the
    // story-completion path still catches genuine non-completion.
    assert.equal(wasProductive({ changedFiles: null, ticksBefore: 0, ticksAfter: 0 }), true);
    assert.equal(wasProductive({ changedFiles: null, ticksBefore: 0, ticksAfter: 1 }), true);
  });
});
