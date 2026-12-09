/**
 * Turns a stream of arbitrary-size text deltas into complete speakable pieces,
 * so speech can start before the reply is finished. Boundary rules only: word
 * caps (segmentForSpeech) and how code is spoken (normalizeTextForTts) are the
 * tts_stream handler's job.
 *
 * Ported verbatim from the client's lib/speechFeeder.ts (2026-10-08) when the
 * sentence cutting moved to the server (lib/reply-speaker.js); the rules and the
 * test cases (test/speech-feeder.test.js) are the client's, unchanged.
 *
 * Outside a fenced code block a piece ends at a sentence terminator (. ! ? runs,
 * optionally followed by closing quotes or brackets) ONLY once the following
 * whitespace has arrived, or at a newline. Inside a fence nothing is emitted;
 * the whole block, fence lines included, comes out as one piece when the
 * closing fence line completes (or at flush). Pieces are trimmed and never
 * empty. Pieces are cut only at whitespace, so no token is ever split or lost.
 */

/**
 * @typedef {object} SpeechFeeder
 * @property {(delta: string) => string[]} push - Append streamed text; returns
 *   pieces that just became complete (possibly []).
 * @property {() => string[]} flush - End of the turn: returns whatever is left
 *   as at most one piece (possibly []).
 * @property {() => void} reset - Drop everything buffered (used on stop / abort).
 */

const FENCE = '```';
// A sentence ends at the terminator run (plus closing quotes/brackets) when
// whitespace follows; the lookahead means the whitespace must have arrived.
const BOUNDARY = /[.!?]+["')\]]*(?=\s)|\n/;

/** @returns {SpeechFeeder} */
export function createSpeechFeeder() {
  let buffer = '';
  let atLineStart = true;
  let inFence = false;
  let fence = '';

  function emit(out, text) {
    const piece = text.trim();
    if (piece) out.push(piece);
  }

  function drain(out) {
    for (;;) {
      if (inFence) {
        const nl = buffer.indexOf('\n');
        if (nl < 0) return;
        const line = buffer.slice(0, nl + 1);
        buffer = buffer.slice(nl + 1);
        fence += line;
        if (line.trim().startsWith(FENCE)) {
          emit(out, fence);
          fence = '';
          inFence = false;
          atLineStart = true;
        }
        continue;
      }

      if (atLineStart) {
        const rest = buffer.replace(/^[ \t]+/, '');
        if (rest.length < FENCE.length && FENCE.startsWith(rest) && rest !== '') return;
        if (rest === '') return;
        if (rest.startsWith(FENCE)) {
          // The opening line is consumed whole, so the closing test never sees it.
          const nl = buffer.indexOf('\n');
          if (nl < 0) return;
          fence = buffer.slice(0, nl + 1);
          buffer = buffer.slice(nl + 1);
          inFence = true;
          continue;
        }
      }

      const m = BOUNDARY.exec(buffer);
      if (!m) return;
      if (m[0] === '\n') {
        emit(out, buffer.slice(0, m.index));
        buffer = buffer.slice(m.index + 1);
        atLineStart = true;
      } else {
        const end = m.index + m[0].length;
        emit(out, buffer.slice(0, end));
        buffer = buffer.slice(end);
        atLineStart = false;
      }
    }
  }

  function reset() {
    buffer = '';
    atLineStart = true;
    inFence = false;
    fence = '';
  }

  return {
    push(delta) {
      const out = [];
      buffer += delta;
      drain(out);
      return out;
    },
    flush() {
      const out = [];
      drain(out);
      emit(out, inFence ? fence + buffer : buffer);
      reset();
      return out;
    },
    reset,
  };
}
