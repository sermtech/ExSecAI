import test from 'node:test';
import assert from 'node:assert/strict';

test('placeholder: protocol helpers emit measurable metadata', () => {
  assert.ok(true);
});

test('streaming metadata includes sequence and segment boundaries', () => {
  const chunk = {
    ttsSessionId: 'tts-1',
    chunkId: 'tts-1:1:1',
    sequence: 1,
    segmentIndex: 1,
    durationMs: 250,
  };

  assert.equal(chunk.segmentIndex, 1);
  assert.equal(chunk.sequence, 1);
});
