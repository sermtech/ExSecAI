import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createFakeCapabilities, MODEL } from '../src/capabilities.ts';
import { chainThinker } from '../src/chain-thinker.ts';

const INPUT = 'Preach on Psalm 23 for a grieving congregation';

test('runs the five LLM steps in the order the n8n graph implies', async () => {
  const cap = createFakeCapabilities();
  await chainThinker(INPUT, cap);

  assert.deepEqual(
    cap.llmCalls.map((c) => c.stepId),
    ['improve-prompt', 'write-lecture', 'review-bulletpoints', 'summary-bulletpoints', 'life-applications'],
  );
  assert.ok(cap.llmCalls.every((c) => c.model === MODEL), 'all five nodes carry one model');
});

test('data flows the way the connections say, not the way the layout suggests', async () => {
  const cap = createFakeCapabilities();
  const r = await chainThinker(INPUT, cap);
  const prompt = (id: string) => cap.llmCalls.find((c) => c.stepId === id)!.prompt;

  // The trigger's chat input only reaches Improve Prompt.
  assert.ok(prompt('improve-prompt').includes(INPUT));

  // Review and SummaryBp are the two parallel branches off Write Lecture.
  assert.ok(prompt('review-bulletpoints').includes(r.lecture));
  assert.ok(prompt('summary-bulletpoints').includes(r.lecture));

  // Life Applications hangs off Review, NOT off Write Lecture. On the canvas it
  // sits below the lecture and reads as if it summarised it; it does not.
  assert.ok(prompt('life-applications').includes(r.review));
  assert.ok(!prompt('life-applications').includes(r.lecture));
});

test('Merge appends input 0 then input 1', async () => {
  const cap = createFakeCapabilities();
  const r = await chainThinker(INPUT, cap);

  // input 0: Write Lecture, Review.  input 1: SummaryBp, Life Applications.
  assert.deepEqual(r.merged, [r.lecture, r.review, r.summary, r.applications]);
});

test('the workflow saves nothing, because the Google Drive node is orphaned', async () => {
  const cap = createFakeCapabilities();
  await chainThinker(INPUT, cap);

  // Not a bug in this replication. The exported graph has no connection into
  // Google Drive and none out of Merge, so five model calls produce no artifact.
  assert.equal(cap.fileWrites.length, 0);
});

test('a captured write without a trigger-derived key is refused', async () => {
  const cap = createFakeCapabilities();
  await assert.rejects(
    () => cap.writeFile({ stepId: 'save', name: 'x.md', content: 'y', idempotencyKey: '' }),
    /no idempotency key/,
  );
});

test('replaying the same write twice produces one effect', async () => {
  const cap = createFakeCapabilities();
  const write = { stepId: 'save', name: 'x.md', content: 'y', idempotencyKey: 'wf:chain-thinker|evt:1|step:save' };
  await cap.writeFile(write);
  await cap.writeFile(write);
  assert.equal(cap.fileWrites.length, 1);
});
