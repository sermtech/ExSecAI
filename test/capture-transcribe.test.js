/**
 * RED phase for Captures -- window planning and overlap dedup.
 * Covers AC8 from docs/plans/2026-07-30-captures-acceptance.md.
 *
 * These are PURE functions on purpose. The dedup rule is the one piece of this
 * feature that silently corrupts output when wrong -- a duplicated clause reads
 * like a transcription artifact rather than a bug -- so it must be testable
 * without a model, a GPU or a file.
 *
 * We dedupe by TIME, not by text. transcribe_cpp returns Segment.t0_ms/t1_ms
 * (verified 2026-07-30), which is why we can avoid screenpipe's
 * longest_common_word_substring approach and its rewriting of already-committed
 * rows.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  planWindows, acceptSegments, WINDOW_SEC, OVERLAP_SEC,
} from '../scripts/dashboard/server/lib/capture-transcribe.js';

/** A transcribe_cpp-shaped segment, times relative to the window start. */
function seg(text, t0_ms, t1_ms) {
  return { text, t0_ms, t1_ms };
}

// --- window planning -------------------------------------------------------

test('planWindows steps by window minus overlap and covers the whole segment', () => {
  const w = planWindows(180_000, { windowSec: 60, overlapSec: 5 });
  assert.deepEqual(w.map(x => x.startMs), [0, 55_000, 110_000, 165_000]);
  assert.equal(w[0].endMs, 60_000);
  // Assert the tail DIRECTLY. The original wrote `endMs >= 180_000 || isTail`,
  // and the first disjunct is always true here, so an implementation that never
  // set isTail at all still passed -- the feature was untested.
  const last = w[w.length - 1];
  assert.equal(last.endMs, 180_000, 'the last window is clipped to the audio');
  assert.equal(last.isTail, true, 'and is marked as clipped');
  assert.equal(w[0].isTail, false);
});

test('planWindows marks the first window, which keeps its whole output', () => {
  const w = planWindows(120_000, { windowSec: 60, overlapSec: 5 });
  assert.equal(w[0].isFirst, true);
  assert.equal(w[1].isFirst, false);
});

test('planWindows ignores a sub-second tail rather than decoding silence', () => {
  const w = planWindows(55_400, { windowSec: 60, overlapSec: 5 });
  assert.equal(w.length, 1, 'the 400 ms beyond the first window is not its own window');
});

test('planWindows exposes the shipped defaults', () => {
  assert.equal(WINDOW_SEC, 60);
  assert.equal(OVERLAP_SEC, 5);
});

// --- AC8: the dedup rule ---------------------------------------------------

test('AC8 the first window keeps everything, including its opening segment', () => {
  const out = acceptSegments(
    [seg('hello there', 0, 2000), seg('and then', 2000, 5000)],
    { windowStartMs: 0, overlapSec: 5, isFirst: true },
  );
  assert.equal(out.length, 2);
  assert.equal(out[0].text, 'hello there');
});

test('AC8 a later window drops segments whose midpoint falls in the overlap', () => {
  // Window 2 starts at 55 s; its first 5 s repeat what window 1 already committed.
  const out = acceptSegments(
    [
      seg('repeated from before', 0, 3000),   // midpoint 1.5 s -- inside the overlap
      seg('straddling', 2000, 5000),          // midpoint 3.5 s -- still inside
      seg('genuinely new', 6000, 9000),       // midpoint 7.5 s -- past it
    ],
    { windowStartMs: 55_000, overlapSec: 5, isFirst: false },
  );
  assert.deepEqual(out.map(s => s.text), ['genuinely new']);
});

test('AC8 the boundary is the END of the overlap, and it is inclusive', () => {
  // CORRECTED. This originally asserted the boundary was the overlap MIDPOINT,
  // which is wrong and would have duplicated text in every window: the PREVIOUS
  // window keeps everything up to its own end, so a later window claiming from
  // the midpoint means both emit whatever sits in the second half of the
  // overlap. The claims must meet at the overlap's end.
  assert.equal(
    acceptSegments([seg('just inside the overlap', 4000, 5800)],  // midpoint 4.9 s
      { windowStartMs: 55_000, overlapSec: 5, isFirst: false }).length,
    0, 'the previous window already committed this');

  assert.equal(
    acceptSegments([seg('exactly at the line', 4000, 6000)],      // midpoint 5.0 s
      { windowStartMs: 55_000, overlapSec: 5, isFirst: false }).length,
    1, 'at-or-after the overlap end is ours');
});

test('AC8 accepted segments carry ABSOLUTE times', () => {
  const out = acceptSegments(
    [seg('new words', 6000, 9000)],
    { windowStartMs: 55_000, overlapSec: 5, isFirst: false },
  );
  assert.equal(out[0].t0, 61_000);
  assert.equal(out[0].t1, 64_000);
});

test('AC8 a window that overlaps its predecessor produces each word exactly once', () => {
  // The real scenario: the same sentence transcribed by both windows.
  const w1 = acceptSegments(
    [seg('the quick brown fox', 54_000, 57_000)],
    { windowStartMs: 0, overlapSec: 5, isFirst: true },
  );
  const w2 = acceptSegments(
    [seg('the quick brown fox', 0, 2000), seg('jumps over', 5500, 8000)],
    { windowStartMs: 55_000, overlapSec: 5, isFirst: false },
  );
  const all = [...w1, ...w2].map(s => s.text);
  assert.equal(all.filter(t => t === 'the quick brown fox').length, 1);
  assert.deepEqual(all, ['the quick brown fox', 'jumps over']);
});

test('AC8 acceptSegments is pure -- it never mutates its input', () => {
  // The fixture MUST contain a segment that gets DROPPED. With only accepted
  // segments this assertion is vacuous: an implementation that splices rejected
  // entries out of the caller's array while filtering would pass it untouched,
  // which is precisely the mutation worth catching.
  const input = [
    seg('dropped, inside the overlap', 0, 3000),
    seg('kept', 6000, 9000),
    seg('   ', 9000, 9500),
  ];
  const snapshot = JSON.stringify(input);
  const out = acceptSegments(input, { windowStartMs: 55_000, overlapSec: 5, isFirst: false });

  assert.deepEqual(out.map(s => s.text), ['kept'], 'the fixture really does drop two');
  assert.equal(input.length, 3, 'nothing was spliced out of the caller array');
  assert.equal(JSON.stringify(input), snapshot,
    'a committed row must never be rewritten -- not even in memory');
});

test('AC8 an empty or whitespace-only segment is dropped', () => {
  const out = acceptSegments(
    [seg('   ', 6000, 9000), seg('', 9000, 10_000), seg('real', 10_000, 12_000)],
    { windowStartMs: 55_000, overlapSec: 5, isFirst: false },
  );
  assert.deepEqual(out.map(s => s.text), ['real']);
});

test('AC8 a window with no segments is not an error', () => {
  assert.deepEqual(
    acceptSegments([], { windowStartMs: 55_000, overlapSec: 5, isFirst: false }), []);
  assert.deepEqual(
    acceptSegments(null, { windowStartMs: 0, overlapSec: 5, isFirst: true }), []);
});
