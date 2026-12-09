/**
 * Capture transcription: window planning and overlap dedup.
 *
 * A capture's audio is decoded in overlapping windows so a word spoken across a
 * boundary is not lost. The overlap is then removed by TIME, not by text:
 * transcribe_cpp returns `Segment.t0_ms` / `t1_ms` (verified 2026-07-30), so a
 * segment can simply be assigned to the window that holds its midpoint.
 *
 * This is deliberately not screenpipe's approach. Without timestamps it matches
 * `longest_common_word_substring` between consecutive transcripts and REWRITES
 * the previously stored row to trim the overlap. That is fuzzy (a repeated
 * phrase in genuine speech looks exactly like an overlap) and it mutates history.
 * Here, a committed row is never revisited.
 *
 * Everything in this file is pure. The dedup rule is the one piece of the
 * pipeline whose failure is SILENT -- a duplicated clause reads as a
 * transcription artifact rather than a bug -- so it must be testable without a
 * model, a GPU or a file.
 */

/** Window length in seconds. Matches capture.windowSec's default. */
export const WINDOW_SEC = 60;

/**
 * Overlap in seconds carried between consecutive windows. Screenpipe uses 2 s;
 * 5 s is more generous because our windows are 60 s rather than 30 s, so the
 * relative cost is the same while a slow speaker's clause is more likely to be
 * wholly inside one window or the other.
 */
export const OVERLAP_SEC = 5;

/**
 * A window shorter than this at the end of a segment is not decoded at all.
 * Sub-second audio yields nothing but costs a full model invocation.
 */
const MIN_TAIL_MS = 1000;

/**
 * Plan the decode windows over one recorded segment.
 *
 * `fromMs` RESUMES the grid rather than restarting it, and it exists because a
 * segment's duration is not fixed. An open segment is re-measured on every tick
 * while it grows (capture-transcriber.js#measureSegments), so the same segment
 * is planned repeatedly at increasing lengths. Planned from zero each time, its
 * final window grows with it -- 110-120 s becomes 110-170 s -- and re-claims the
 * span the shorter version already committed, emitting those phrases twice. The
 * caller therefore passes the point its watermark has reached, less one overlap.
 *
 * A window planned from a non-zero `fromMs` is never `isFirst`: the audio
 * immediately before it has already been transcribed and committed, so its first
 * `overlapSec` belongs to that earlier window under exactly the rule
 * acceptSegments applies everywhere else.
 *
 * @param {number} durationMs - decoded duration of the segment
 * @param {{windowSec?: number, overlapSec?: number, fromMs?: number}} [opts]
 * @returns {Array<{index: number, startMs: number, endMs: number, isFirst: boolean, isTail: boolean}>}
 */
export function planWindows(durationMs, opts = {}) {
  const windowMs = (opts.windowSec ?? WINDOW_SEC) * 1000;
  const overlapMs = (opts.overlapSec ?? OVERLAP_SEC) * 1000;
  const fromMs = Math.max(0, opts.fromMs ?? 0);
  const stepMs = windowMs - overlapMs;
  if (stepMs <= 0) throw new Error('overlapSec must be smaller than windowSec');

  const windows = [];
  let start = fromMs;
  let index = 0;
  while (start < durationMs) {
    const remaining = durationMs - start;
    // A sliver left over by the step is not worth a model invocation, and
    // decoding it would emit a near-duplicate of the previous window's tail.
    if (remaining < MIN_TAIL_MS) break;
    const end = Math.min(start + windowMs, durationMs);
    windows.push({
      index,
      startMs: start,
      endMs: end,
      isFirst: fromMs === 0 && index === 0,
      isTail: end < start + windowMs,
    });
    index += 1;
    start += stepMs;
  }
  return windows;
}

/**
 * Decide which of a window's raw segments to keep, and put them on the
 * capture's absolute timeline.
 *
 * Every window but the first repeats `overlapSec` of audio that the previous
 * window already committed IN FULL. A segment belongs to the window holding its
 * midpoint, and the earlier window's claim runs all the way to its own end -- so
 * this window's claim begins where the overlap ENDS.
 *
 * The cutoff is the whole overlap, not half of it. Half was the original design
 * and it is wrong: with windows at 0-60 s and 55-115 s, a half-overlap cutoff
 * lets window 2 claim from 57.5 s while window 1 still keeps everything to 60 s,
 * so every segment with a midpoint in 57.5-60 s is emitted TWICE -- precisely the
 * duplication the overlap dedup exists to prevent. At the full overlap the two
 * claims meet exactly at 60 s: total coverage, no gap, no duplicate.
 *
 * Returns NEW objects. The input is never mutated: a committed row must not be
 * rewritten, not even in memory.
 *
 * SEGMENT TIMES ARE NOT BOUNDED BY THE WINDOW. Verified against the real model
 * on 2026-07-30: a 60000 ms window produced a final segment ending at 60040 ms.
 * Whisper rounds to its own frame grid and can overrun the audio it was given.
 * Nothing here should assert `t1_ms <= windowMs` -- the midpoint rule is what
 * assigns ownership, and a segment that spills past the end is still claimed by
 * exactly one window because the next one begins 55 s later.
 *
 * @param {Array<{text: string, t0_ms: number, t1_ms: number}>|null} segments - as returned by transcribe_cpp
 * @param {{windowStartMs: number, overlapSec?: number, isFirst?: boolean}} opts
 * @returns {Array<{text: string, t0: number, t1: number}>} absolute-timed, accepted segments
 */
export function acceptSegments(segments, opts) {
  if (!segments || !segments.length) return [];
  const { windowStartMs, isFirst = false } = opts;
  const overlapMs = (opts.overlapSec ?? OVERLAP_SEC) * 1000;
  const cutoffMs = isFirst ? -Infinity : overlapMs;

  const out = [];
  for (const seg of segments) {
    const text = (seg.text || '').trim();
    if (!text) continue;                       // silence, or a model artifact
    const midpoint = (seg.t0_ms + seg.t1_ms) / 2;
    if (midpoint < cutoffMs) continue;         // the previous window owns it
    out.push({
      text,
      t0: windowStartMs + seg.t0_ms,
      t1: windowStartMs + seg.t1_ms,
    });
  }
  return out;
}
