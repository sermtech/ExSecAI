/**
 * Sentence-aware segmentation for TTS synthesis.
 *
 * Packs sentences into segments of at most `maxChars` (each segment stays a
 * short kokoro generate() call, far under the model's ~510-token limit and
 * the pool's 30s watchdog). Oversized unpunctuated runs are hard-sliced at
 * `maxChars`.
 *
 * `maxSegments` is a hard output bound. When it drops content it does so
 * LOUDLY (console.warn) -- production callers that must speak the entire
 * input pass `maxSegments: Infinity` and bound total work upstream instead
 * (see MAX_TTS_INPUT_CHARS in tts-text-normalizer.js).
 */
export function segmentTextForTts(text, { maxChars = 350, maxSegments = 24 } = {}) {
  if (!text || !text.trim()) return [];

  const normalized = text.trim().replace(/\s+/g, ' ');
  const sentenceParts = normalized
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (sentenceParts.length === 0) return [];

  const segments = [];
  let current = '';
  let droppedContent = false;

  const pushSegment = (value) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (segments.length < maxSegments) {
      segments.push(trimmed);
    } else {
      droppedContent = true;
    }
  };

  outer:
  for (const part of sentenceParts) {
    if (segments.length >= maxSegments) {
      droppedContent = true;
      break;
    }

    const candidate = current ? `${current} ${part}` : part;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }

    if (current) {
      pushSegment(current);
      current = '';
      if (segments.length >= maxSegments) {
        droppedContent = true;
        break;
      }
    }

    if (part.length <= maxChars) {
      current = part;
      continue;
    }

    // Hard-slice an oversized unpunctuated run. Every mid slice is pushed as
    // its own segment (never parked in `current`, where the next slice would
    // silently overwrite it); only the FINAL slice becomes `current` so that
    // following sentences can pack with it.
    for (let start = 0; start < part.length; start += maxChars) {
      if (segments.length >= maxSegments) {
        droppedContent = true;
        break outer;
      }
      const slice = part.slice(start, start + maxChars).trim();
      if (!slice) continue;
      if (start + maxChars >= part.length) {
        current = slice;
      } else {
        pushSegment(slice);
      }
    }
  }

  // pushSegment already enforces the cap and marks droppedContent when full.
  if (current) pushSegment(current);

  if (droppedContent) {
    // Surfaced, never silent: a caller with a finite maxSegments just lost
    // speakable text past the cap.
    console.warn(
      `[TTS] segmentTextForTts hit maxSegments=${maxSegments}; remaining text was dropped. ` +
      'Pass maxSegments: Infinity and bound input length upstream to speak the entire text.',
    );
  }

  return segments;
}

const CLAUSE_TAIL = /[,;:]["')\]]*$/;
const CLAUSE_DASHES = ['--', '-'];

/** Index of the LAST clause-ending word in `words`, or -1. */
function clauseEnd(words) {
  for (let i = words.length - 1; i >= 0; i--) {
    if (CLAUSE_TAIL.test(words[i]) || CLAUSE_DASHES.includes(words[i])) return i;
  }
  return -1;
}

/**
 * Cut `words` to a head of at most `cap` words. Prefers the last clause end in
 * the cap window when the head keeps at least max(3, floor(cap / 2)) words;
 * otherwise hard-cuts at `cap`. Returns [headWords, restWords].
 */
function cutAtCap(words, cap) {
  if (words.length <= cap) return [words, []];
  const at = clauseEnd(words.slice(0, cap));
  const cut = at >= 0 && at + 1 >= Math.max(3, Math.floor(cap / 2)) ? at + 1 : cap;
  return [words.slice(0, cut), words.slice(cut)];
}

/**
 * Split a reply into kokoro synthesis pieces, short first and bounded after.
 *
 * Kokoro on this CPU is roughly realtime-factor 4, so time to first audio is
 * set by the length of the first piece: measured ~450ms for 8 words, 1784ms
 * for 19 and 3710ms for 38. Exactly ONE piece (the first of the output, only
 * when `isFirst`) is capped at `firstMaxWords`; every other piece, including
 * the remainder of a long opening sentence, is capped at `laterMaxWords` so a
 * barge-in strands at most one bounded piece. Later pieces synthesize while
 * the first one plays, so they cost nothing on the clock.
 *
 * Sentences are never packed together: a short sentence stays short, which is
 * the point. A cut prefers a clause end (word ending , ; : or a bare dash) in
 * the cap window, because a cut at a comma sounds deliberate. NOTHING IS EVER
 * DELETED: punctuation stays on its word, so joining the pieces with spaces
 * gives back the same words. `maxChars` is a safety net for one giant token
 * (a long URL): a longer piece is hard-sliced, losing no characters.
 *
 * Reference behaviour: Butler's daemon/speech.py (`segments`, `_cut_at_cap`,
 * `_clause_end`; FIRST_SEGMENT_MAX_WORDS=8, LATER_SEGMENT_MAX_WORDS=16). This
 * port takes already-normalized plain text, so it has no newline handling.
 */
export function segmentForSpeech(
  text,
  { firstMaxWords = 8, laterMaxWords = 16, maxChars = 200, isFirst = true } = {},
) {
  if (!text || !text.trim()) return [];

  const sentences = text.trim().replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter(Boolean);
  const pieces = [];
  let cap = isFirst ? firstMaxWords : laterMaxWords;

  for (const sentence of sentences) {
    let rest = sentence.split(' ');
    while (rest.length > 0) {
      let head;
      [head, rest] = cutAtCap(rest, cap);
      pieces.push(head.join(' '));
      cap = laterMaxWords;
    }
  }

  const out = [];
  for (const piece of pieces) {
    if (piece.length <= maxChars) {
      out.push(piece);
      continue;
    }
    for (let start = 0; start < piece.length; start += maxChars) {
      out.push(piece.slice(start, start + maxChars));
    }
  }
  return out;
}
