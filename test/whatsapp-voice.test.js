/**
 * A WhatsApp voice note becomes text through the SAME server STT the live voice
 * path uses. The note is decoded in fixed windows because one STT request is
 * bounded by REQUEST_TIMEOUT_MS -- a three-minute note sent as one request
 * would time out and the watchdog would kill the live worker with it.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import { transcribeVoiceNote } from '../scripts/dashboard/server/lib/whatsapp-voice.js';

function fakeStt(texts) {
  const calls = [];
  return {
    calls,
    transcribe: async (pcm, numSamples) => {
      calls.push({ bytes: pcm.length, numSamples });
      return { text: texts[calls.length - 1] ?? '', duration_ms: 1 };
    },
  };
}

test('a 70s note is decoded in 30s windows and the words are joined in order', async () => {
  const windows = [];
  let seenFile = null;
  const stt = fakeStt(['hello there', ' how are', 'you ']);
  const text = await transcribeVoiceNote(Buffer.from('ogg'), {
    sttService: stt,
    probe: async (file) => { seenFile = file; return 70_000; },
    decode: async (file, startMs, endMs) => { windows.push([startMs, endMs]); return Buffer.alloc(320); },
  });
  assert.deepEqual(windows, [[0, 30_000], [30_000, 60_000], [60_000, 70_000]]);
  assert.equal(stt.calls[0].numSamples, 160, 'PCM16 is two bytes per sample');
  assert.equal(text, 'hello there how are you');
  assert.equal(fs.existsSync(seenFile), false, 'the temp copy of the note must be removed');
});

test('silent windows contribute nothing, and an all-silent note is an empty string', async () => {
  const text = await transcribeVoiceNote(Buffer.from('ogg'), {
    sttService: fakeStt(['', '  ']),
    probe: async () => 45_000,
    decode: async () => Buffer.alloc(320),
  });
  assert.equal(text, '');
});

test('no STT service is a loud failure, not an empty transcript', async () => {
  await assert.rejects(
    transcribeVoiceNote(Buffer.from('ogg'), { sttService: null }),
    /speech-to-text is not available/,
  );
});

test('the temp copy is removed when decoding fails', async () => {
  let seenFile = null;
  await assert.rejects(transcribeVoiceNote(Buffer.from('ogg'), {
    sttService: fakeStt([]),
    probe: async (file) => { seenFile = file; return 10_000; },
    decode: async () => { throw new Error('ffmpeg exploded'); },
  }), /ffmpeg exploded/);
  assert.equal(fs.existsSync(seenFile), false);
});
