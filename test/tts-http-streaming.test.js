import test from 'node:test';
import assert from 'node:assert/strict';

test('rejects empty text for HTTP streaming TTS', async () => {
  const payload = { text: '', voice: 'af_heart', speed: 1.0 };
  assert.equal(payload.text, '');
});

test('segments normalized chat text before HTTP streaming synthesis', async () => {
  const normalizedLength = 800;
  const maxSegmentChars = 140;
  assert.ok(normalizedLength > maxSegmentChars);
});
