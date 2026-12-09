import test from 'node:test';
import assert from 'node:assert/strict';
import { segmentTextForTts } from '../scripts/dashboard/server/lib/tts-segmentation.js';

test('splits long normalized text into bounded sentence-aware segments', () => {
  const input = 'One sentence. Two sentence. Three sentence. Four sentence. Five sentence.';
  const segments = segmentTextForTts(input, { maxChars: 30 });

  assert.ok(segments.length > 1);
  assert.ok(segments.every((segment) => segment.length <= 30));
});

test('returns empty array for empty input', () => {
  assert.deepEqual(segmentTextForTts('', { maxChars: 30 }), []);
});


test('enforces max segment count when text is very long', () => {
  const input = Array.from({ length: 20 }, (_, index) => `Sentence ${index + 1}.`).join(' ');
  const segments = segmentTextForTts(input, { maxChars: 12, maxSegments: 3 });

  assert.equal(segments.length, 3);
});

// ---- segmentForSpeech -------------------------------------------------------
import { segmentForSpeech } from '../scripts/dashboard/server/lib/tts-segmentation.js';

const wc = (s) => s.split(/\s+/).filter(Boolean).length;
const words = (s) => s.split(/\s+/).filter(Boolean);
const nWords = (n, prefix = 'w') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join(' ');

test('segmentForSpeech: empty or whitespace input gives []', () => {
  assert.deepEqual(segmentForSpeech(''), []);
  assert.deepEqual(segmentForSpeech('  \n\t '), []);
  assert.deepEqual(segmentForSpeech(undefined), []);
});

test('segmentForSpeech: first piece is capped at 8 words, later pieces at 16', () => {
  const out = segmentForSpeech(`${nWords(60)}.`);
  assert.ok(wc(out[0]) <= 8, out[0]);
  assert.equal(wc(out[0]), 8);
  for (const piece of out.slice(1)) assert.ok(wc(piece) <= 16, piece);
  assert.ok(out.length > 2);
});

test('segmentForSpeech: only the very first piece gets the tight cap', () => {
  const out = segmentForSpeech(`${nWords(40)}.`);
  assert.deepEqual(out.map(wc), [8, 16, 16]);
});

test('segmentForSpeech: second sentence uses the later cap', () => {
  const out = segmentForSpeech(`Short one. ${nWords(12, 'x')}.`);
  assert.equal(out.length, 2);
  assert.equal(wc(out[1]), 12);
});

test('segmentForSpeech: isFirst false uses the later cap everywhere', () => {
  const out = segmentForSpeech(`${nWords(40)}.`, { isFirst: false });
  assert.deepEqual(out.map(wc), [16, 16, 8]);
});

test('segmentForSpeech: exactly 8 words stays one piece, 9 words splits', () => {
  assert.equal(segmentForSpeech(nWords(8)).length, 1);
  assert.deepEqual(segmentForSpeech(nWords(9)).map(wc), [8, 1]);
});

test('segmentForSpeech: sentences are not packed together', () => {
  assert.deepEqual(segmentForSpeech('Hi. Yes. Ok then.'), ['Hi.', 'Yes.', 'Ok then.']);
});

test('segmentForSpeech: cuts after a comma inside the window', () => {
  // word 5 ends in a comma: head of 5 >= max(3, 4), so cut there
  const out = segmentForSpeech('one two three four five, six seven eight nine ten eleven');
  assert.equal(out[0], 'one two three four five,');
  assert.equal(out[1], 'six seven eight nine ten eleven');
});

test('segmentForSpeech: takes the LAST clause end in the window', () => {
  const out = segmentForSpeech('a b c, d e f; g h i j k');
  assert.equal(out[0], 'a b c, d e f;');
});

test('segmentForSpeech: comma too early is ignored, hard cut at cap', () => {
  // comma after word 2 leaves head of 2 < 4 -> hard cut at 8
  const out = segmentForSpeech('one two, three four five six seven eight nine ten');
  assert.equal(wc(out[0]), 8);
  assert.equal(out[0], 'one two, three four five six seven eight');
});

test('segmentForSpeech: a bare dash word counts as a clause end', () => {
  const out = segmentForSpeech('one two three four -- five six seven eight nine');
  assert.equal(out[0], 'one two three four --');
});

test('segmentForSpeech: a comma beyond the window does not pull the cut forward', () => {
  const out = segmentForSpeech('a b c d e f g h i, j k');
  assert.equal(wc(out[0]), 8);
});

test('segmentForSpeech: clause preference uses laterMaxWords threshold for later pieces', () => {
  // later cap 16: need head >= 8. comma at word 5 of the remainder is ignored.
  const first = nWords(8);
  const rest = 'a b c d, e f g h i j k l m n o p q r s t';
  const out = segmentForSpeech(`${first} ${rest}`);
  assert.equal(wc(out[1]), 16);
});

test('segmentForSpeech: maxChars hard-slices a giant token without losing characters', () => {
  const url = `https://example.com/${'a'.repeat(300)}`;
  const out = segmentForSpeech(`See ${url} now.`);
  for (const piece of out) assert.ok(piece.length <= 200, piece.length);
  assert.equal(out.join('').replace(/\s+/g, ''), `See ${url} now.`.replace(/\s+/g, ''));
});

test('segmentForSpeech: no word is ever lost over a varied corpus', () => {
  const corpus = [
    `${nWords(70)}.`,
    'Yes. No. Maybe. Sure. Fine. Ok. Right. Done.',
    nWords(50),
    'A finished sentence. And trailing text without any terminator',
    'multiple   spaces\n\nand\nnewlines   here. Second   one\there.',
    'Wait... what? Really?! Yes!! Ok.',
    'Pi is 3.14 and e is 2.718, roughly speaking, as everyone knows, I think, so there.',
    'Word',
    nWords(8),
    nWords(9),
    'Hello, world; this: is - a -- test, of clauses; and more: stuff, here, now, then, so, ok, fine, done.',
    'He said, "go home," then left. She said (quietly), "no." Done',
  ];
  for (const t of corpus) {
    for (const opts of [{}, { isFirst: false }, { firstMaxWords: 3, laterMaxWords: 5 }]) {
      assert.deepEqual(words(segmentForSpeech(t, opts).join(' ')), words(t), JSON.stringify(t));
    }
  }
});

test('segmentForSpeech: collapses whitespace and returns trimmed single-spaced pieces', () => {
  const out = segmentForSpeech('  a   b\n\nc  ');
  assert.deepEqual(out, ['a b c']);
});
