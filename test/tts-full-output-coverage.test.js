/**
 * Full-output TTS coverage (voice reliability: "TTS doesn't read ALL of the
 * produced output").
 *
 * Invariant locked here: for a tts_speak request, EVERY character of the
 * normalized text must reach synthesis -- the concatenation of all texts
 * passed to ttsService.synthesizeStream() must equal the full normalized
 * input (whitespace-insensitive). No silent truncation anywhere between the
 * websocket handler and the worker. If the one genuine hard cap
 * (MAX_TTS_INPUT_CHARS, an event-loop protection) does drop input, that drop
 * must be SURFACED to the client on the tts_started message, never silent.
 *
 * These tests exercise the REAL shared handler (handleTtsMessage, used by
 * both the chat surface and the workspace dock) with a fake ttsService that
 * records exactly what would be synthesized, plus the real segmentation
 * library directly for its hard-slice path.
 *
 * Honest limitation: the fake ttsService never runs real kokoro/ONNX, so the
 * ~510-token model limit is asserted structurally (every segment <= 200
 * chars) rather than against the real tokenizer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTtsState,
  handleTtsMessage,
} from '../scripts/dashboard/server/routes/realtime/chat-tts-handlers.js';
import {
  normalizeTextForTts,
  MAX_TTS_INPUT_CHARS,
} from '../scripts/dashboard/server/lib/tts-text-normalizer.js';
import { segmentTextForTts } from '../scripts/dashboard/server/lib/tts-segmentation.js';

/** Strip all whitespace so coverage comparison is layout-insensitive. */
const squash = (s) => s.replace(/\s+/g, '');

/** Fake ws matching the 'ws' library surface safeSend/sendChunkToClient use. */
function makeFakeWs() {
  const sent = [];
  return {
    readyState: 1,
    OPEN: 1,
    bufferedAmount: 0,
    sent,
    send(payload, opts) {
      if (opts && opts.binary) {
        sent.push({ __binary: true, byteLength: payload.length });
      } else {
        sent.push(JSON.parse(payload));
      }
    },
  };
}

/** Fake ttsService recording every text handed to synthesizeStream. */
function makeFakeTtsService(synthesizedTexts) {
  return {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async *synthesizeStream(text) {
      synthesizedTexts.push(text);
      yield {
        audio: Buffer.alloc(4),
        sampleRate: 24000,
        sentenceIndex: 1,
        text,
        isFinal: false,
      };
    },
  };
}

/**
 * Drive a tts_speak through the real handler and wait for the fire-and-forget
 * synthesis loop to finish (tts_done or tts_error observed on the socket).
 */
async function speakAndDrain(text, { ttsSessionId }) {
  const ws = makeFakeWs();
  const synthesizedTexts = [];
  const ttsState = createTtsState();
  await handleTtsMessage(
    { type: 'tts_speak', text, messageId: 'm-cov', ttsSessionId },
    ws,
    ttsState,
    {
      ttsService: makeFakeTtsService(synthesizedTexts),
      sttConnectionId: 'conn-cov',
      profile: { event() {} },
    },
  );
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (ws.sent.some((m) => m && (m.type === 'tts_done' || m.type === 'tts_error'))) break;
    await new Promise((r) => setImmediate(r));
  }
  return { ws, synthesizedTexts };
}

test('ENTIRE long multi-paragraph answer reaches synthesis -- no silent tail drop past a segment cap', async () => {
  // ~15k RAW chars: needs well over 64 segments (sentences pack to ~170-190
  // chars per 200-char segment) while staying under MAX_TTS_INPUT_CHARS, so
  // the normalizer's sanctioned hard cap is NOT in play and any missing tail
  // can only come from a silent segment-count drop.
  const sentences = Array.from(
    { length: 250 },
    (_, i) => `This is spoken sentence number ${i} of the long agent answer.`,
  );
  // Multi-paragraph shape: blank-line paragraph breaks every 5 sentences.
  const paragraphs = [];
  for (let i = 0; i < sentences.length; i += 5) {
    paragraphs.push(sentences.slice(i, i + 5).join(' '));
  }
  const longText = paragraphs.join('\n\n');
  assert.ok(
    longText.length < MAX_TTS_INPUT_CHARS,
    `test setup: RAW input must stay under the normalizer cap (got ${longText.length})`,
  );
  const normalized = normalizeTextForTts(longText);
  const probeSegments = segmentTextForTts(normalized, { maxChars: 200, maxSegments: Infinity });
  assert.ok(
    probeSegments.length > 64,
    `test setup: input must need more than 64 segments to prove the cap is gone (got ${probeSegments.length})`,
  );

  const { ws, synthesizedTexts } = await speakAndDrain(longText, { ttsSessionId: 'cov-long' });

  assert.ok(
    ws.sent.some((m) => m && m.type === 'tts_done'),
    'synthesis loop must complete with tts_done',
  );
  // Kokoro-limit structure: every synthesized segment stays under the
  // handler's 200-char per-call budget (far below the ~510-token model cap).
  assert.ok(
    synthesizedTexts.every((t) => t.length <= 200),
    'every segment must stay within the per-call char budget',
  );
  // THE invariant: full coverage, char for char (whitespace-insensitive).
  const lastSentence = 'This is spoken sentence number 249 of the long agent answer.';
  assert.ok(
    synthesizedTexts.some((t) => t.includes('sentence number 249')),
    `the LAST sentence of the answer must be synthesized -- got ${synthesizedTexts.length} segments, ` +
    `tail was: "...${(synthesizedTexts[synthesizedTexts.length - 1] || '').slice(-80)}" ` +
    `(expected to include: "${lastSentence}")`,
  );
  assert.equal(
    squash(synthesizedTexts.join(' ')),
    squash(normalized),
    'concatenated synthesized text must equal the ENTIRE normalized input -- nothing silently dropped',
  );
});

test('input past MAX_TTS_INPUT_CHARS is truncated LOUDLY: tts_started carries an explicit inputTruncated signal', async () => {
  const over = Math.ceil((MAX_TTS_INPUT_CHARS + 5000) / 50);
  const hugeText = Array.from(
    { length: over },
    (_, i) => `Overflow cap sentence number ${i} keeps on going.`,
  ).join(' ');
  assert.ok(hugeText.length > MAX_TTS_INPUT_CHARS, 'test setup: input must exceed the cap');

  const { ws } = await speakAndDrain(hugeText, { ttsSessionId: 'cov-cap' });

  const started = ws.sent.find((m) => m && m.type === 'tts_started');
  assert.ok(started, 'tts_started must be sent');
  assert.equal(
    started.inputTruncated,
    true,
    'the hard input cap dropped content -- that MUST be surfaced on tts_started, not silent',
  );
  assert.equal(started.inputChars, hugeText.length);
  assert.equal(started.spokenChars, MAX_TTS_INPUT_CHARS);
});

test('under-cap input carries inputTruncated: false on tts_started', async () => {
  const { ws } = await speakAndDrain('A short answer. Nothing dropped here.', { ttsSessionId: 'cov-short' });
  const started = ws.sent.find((m) => m && m.type === 'tts_started');
  assert.ok(started, 'tts_started must be sent');
  assert.equal(started.inputTruncated, false);
});

test('segmentation hard-slice path never drops mid slices (unpunctuated run with space-aligned slice boundaries)', () => {
  // 45 ten-char words ("aaaaaaaaa ") = 450 chars with a space at every index
  // ending in 9 -- so slice boundaries at 200 and 400 land right after a
  // space and each mid slice TRIMS to 199 chars (< maxChars). The buggy
  // slice loop routed such mid slices into `current`, where the next slice
  // overwrote (silently dropped) them.
  const input = Array.from({ length: 45 }, () => 'aaaaaaaaa').join(' ') + ' ';
  const segments = segmentTextForTts(input, { maxChars: 200 });

  assert.ok(segments.length >= 2, `a 450-char run must produce multiple segments, got ${segments.length}`);
  assert.equal(
    squash(segments.join(' ')),
    squash(input),
    'joined segments must cover the entire input -- hard-slice loop must not drop mid slices',
  );
});
