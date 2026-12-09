/**
 * The end-phrase test behind `endpoint: 'endword'` -- pure, no React, no state.
 *
 * In that mode a pause NEVER ends a turn: nothing is sent until the user says a
 * phrase like "over to you" and then stops. That makes composing a long
 * instruction possible -- stop, think, resume -- which no silence timer can do.
 * Ported from butler's `daemon/endpointing.py` (EndWordEnd).
 *
 * Three things make it work, and all three live in the one regex below:
 *
 *  - it is END-ANCHORED, not a substring search. "send it back to the previous
 *    version" must keep listening, and it does because the phrase has scrolled
 *    off the tail by the time the sentence is finished. A substring match here
 *    is what makes a naive keyword trigger unusable.
 *  - the phrases are sorted LONGEST FIRST, so "over to you" wins over "over" and
 *    stripping leaves no dangling "to you".
 *  - it tolerates trailing punctuation, because the transcriber adds it.
 *
 * The pause that must follow the match is NOT here: it is the reducer's
 * SPEECH_END, which is the only thing that knows about silence.
 *
 * Lives in core because BOTH sides need it: the client reducer decides the turn
 * is over, and the SERVER strips the phrase for Live Assist, whose transcripts
 * never pass through the client hook at all. One definition, not a mirror -- a
 * second copy of a matcher is worse than a second copy of a constant, because
 * the two can disagree about a sentence rather than about a number.
 */

/** Escape a user-supplied phrase so it is matched literally. */
function escape(phrase) {
  return phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One word character class for every phrase matcher in this project.
 *
 * It is a UNICODE class, not `\w` or `\b`, because both of those are ASCII-only
 * in JavaScript -- see tailPattern below for the accented-phrase bug that
 * proves it. Exported so the HEAD matcher in voice-routing.js guards its
 * boundaries with the same class rather than a second copy.
 */
export const WORD = '[\\p{L}\\p{N}_]';

/**
 * The shared clean + order step: trim, lowercase, drop empties, LONGEST FIRST.
 *
 * Longest-first is what makes "over to you" win over "over" and "agent work"
 * win over "agent", so stripping leaves no dangling fragment. Every matcher
 * built on these phrases must order them the same way, which is why this lives
 * here rather than in each caller.
 */
export function normalizePhrases(phrases) {
  return (phrases || [])
    .map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : ''))
    .filter((p) => p.length > 0)
    .sort((a, b) => b.length - a.length);
}

/**
 * Build the body of one phrase, tolerant of what a transcriber does BETWEEN its
 * words.
 *
 * "okay, send it." and "okay send it" are the same utterance, and which one you
 * get depends on the STT's punctuation mood rather than on anything the speaker
 * did. Matching the literal spacing means a configured phrase works or fails at
 * random, and the failure mode is the bad one: the turn simply never ends.
 * Words are joined by "any run of spaces and separator punctuation".
 */
export function phraseBody(phrase) {
  return phrase.split(/\s+/).map(escape).join('[\\s,;:.!?-]*');
}

/**
 * The tail matcher for a phrase set, or null when there is nothing to match.
 *
 * A word boundary in front is what keeps "the overture" from ending a turn on
 * "over". It is only applied when the phrase STARTS with a word character, so a
 * phrase made of punctuation still matches (a boundary before "." asserts the
 * opposite of what a reader would expect and would silently never fire).
 *
 * It is a UNICODE lookbehind, not `\b`, and the test is `\p{L}` not `\w`, because
 * both of those are ASCII-only in JavaScript: a phrase beginning with an accented
 * letter lost the guard entirely and matched mid-word, so the phrase "a toi"
 * (accented) fired on "voila toi" (accented). This app supports multilingual STT,
 * so a non-English end phrase is a real configuration, not a hypothetical.
 */
function tailPattern(phrases) {
  const cleaned = normalizePhrases(phrases);
  if (cleaned.length === 0) return null;
  const alternatives = cleaned
    .map((p) => (new RegExp(`^${WORD}`, 'u').test(p) ? `(?<!${WORD})${phraseBody(p)}` : phraseBody(p)))
    .join('|');
  return new RegExp(`(?:${alternatives})\\s*[.!?,;:]*\\s*$`, 'iu');
}

/**
 * Has the user just said one of the end phrases?
 *
 * @param text - the transcript so far (a live partial is fine, and is what the
 *   reducer actually holds)
 * @param phrases - the configured phrases; an empty list matches NOTHING, which
 *   is the safe direction -- the alternative is a pattern that fires on anything
 */
export function heardEndPhrase(text, phrases) {
  const pattern = tailPattern(phrases);
  if (!pattern) return false;
  return pattern.test(text.trim());
}

/**
 * Take the end phrase off the text before it reaches the model.
 *
 * It was addressed to the app, not part of the instruction. Leaving it in means
 * the agent reads "...and run the tests over", which degrades the answer in the
 * way that reads as a wrong answer rather than as an error -- the worst kind of
 * failure to diagnose.
 *
 * A bare end phrase strips to '' -- an empty instruction, which the caller is
 * expected to decline to send rather than a case to crash on.
 */
export function stripEndPhrase(text, phrases) {
  const pattern = tailPattern(phrases);
  if (!pattern) return text;
  return text.trim().replace(pattern, '').trim().replace(/[,;:]+$/, '').trim();
}

/**
 * How far from the FINAL's end a drifted end phrase may still be reconciled.
 *
 * Chosen from the measured shape of a drift, not taste. The reducer closes a
 * turn on a PARTIAL whose tail matched; the server's FINAL is a different
 * decode that keeps filling until the close reaches it. The healthy close
 * latency is the ASR partial lag (~1.1 s budgeted, up to ~4.6 s measured) plus
 * the close round trip, so the audio decoded PAST the phrase is a couple of
 * seconds: the phrase itself (up to ~12 chars) plus ~2.5 s of continued speech
 * at a fast ~14 chars/s is ~45 chars. The real incident (2026-08-27 case B,
 * the 112-char final) had its phrase begin 23 chars from the end -- well
 * inside. A final where 48+ chars follow the phrase means the room kept
 * talking for 4+ seconds, and at that distance truncating at a phrase is more
 * likely to delete real content than to remove drift, so the reconcile REFUSES
 * and the text goes through unchanged.
 */
export const DRIFT_TAIL_BOUND_CHARS = 48;

/**
 * How many characters may FOLLOW an end phrase in a live partial and still let
 * it CLOSE the turn -- and it is deliberately much tighter than the bound above,
 * and measured differently.
 *
 * MEASURED FROM THE END OF THE PHRASE, not from its start, which is the one
 * place this differs mechanically from `DRIFT_TAIL_BOUND_CHARS`. The quantity
 * that matters here is how much the decoder APPENDED, and a bound from the start
 * would make "over" (4 chars) and "over to you" (11) tolerate different amounts
 * of the same drift for no reason anyone could state.
 *
 * The two bounds answer different questions and so cannot share a number. The
 * 48-char one runs AFTER the reducer has already decided the turn is over and
 * only has to choose where to cut; being generous there costs at worst a few
 * words of a transcript that was being sent either way. THIS one DECIDES the
 * close, so everything it accepts is a turn the user may not have finished. A
 * control that exists and is wrong reads as safety, so the number is chosen
 * against the measured strings rather than by symmetry with its neighbour:
 *
 *   ACCEPT  "okay send it| up just in shop"        -- 16 chars of decoder tail
 *           (the real 2026-08-27 case B, the whole reason the reconcile exists)
 *   REFUSE  "send it| back to the old version"      -- 24 chars, still speaking
 *   REFUSE  "send it| back to the previous version" -- 29 chars, still speaking
 *
 * 20 sits between them with four characters of margin each way, which is the
 * honest width of this gap: text alone cannot tell decoder drift from a speaker
 * who carried on, and the trailing distance is the only signal that separates
 * the two cases anyone has actually observed. Widen it and "send it back to ..."
 * starts sending half an instruction; narrow it and case B goes back to running
 * turns into the ceiling. If a third real string turns up, put it here and move
 * the number to fit all three -- do not guess.
 */
export const CLOSE_DRIFT_BOUND_CHARS = 20;

/**
 * Mid-text occurrence matcher for the phrase set: the same escaping, ordering
 * and unicode boundaries as the tail matcher, WITHOUT the end anchor -- plus a
 * TRAILING boundary the tail matcher gets from its anchor for free, so "send
 * it" cannot hit inside "send items".
 */
function occurrencePattern(phrases) {
  const cleaned = normalizePhrases(phrases);
  if (cleaned.length === 0) return null;
  const alternatives = cleaned
    .map((p) => {
      const lead = new RegExp(`^${WORD}`, 'u').test(p) ? `(?<!${WORD})` : '';
      const trail = new RegExp(`${WORD}$`, 'u').test(p) ? `(?!${WORD})` : '';
      return `${lead}${phraseBody(p)}${trail}`;
    })
    .join('|');
  return new RegExp(`(?:${alternatives})`, 'giu');
}

/**
 * The LAST end-phrase occurrence in `trimmed` as `{ start, end }`, or null.
 *
 * ONE scan, shared by the two bounded readers below -- the reconcile that cuts a
 * closed turn's text and the predicate that decides a close. They read different
 * edges of the same match (`start` to cut at, `end` to measure the drift from),
 * which is precisely why the scan itself must not be written twice: two copies
 * could pick DIFFERENT occurrences of the same phrase in the same sentence and
 * still both look correct.
 */
function lastOccurrence(trimmed, phrases) {
  const pattern = occurrencePattern(phrases);
  if (!pattern) return null;
  let last = null;
  for (const match of trimmed.matchAll(pattern)) last = match;
  if (!last) return null;
  return { start: last.index, end: last.index + last[0].length };
}

/**
 * Is an end phrase at the tail of `text`, or within `boundChars` AFTER it?
 *
 * The CLOSE-side companion to `stripEndPhraseFromClosedTurn`. The strict
 * end-anchored test is the right one for a transcript that has settled, but the
 * reducer reads a LIVE PARTIAL: parakeet keeps decoding after the speaker stops
 * and glues a few tokens onto the phrase, so the anchor misses and -- since
 * nothing else ends an endword turn -- the turn runs to its ceiling and is
 * DISCARDED, which is the failure the owner reports as "send it did not send".
 * This repo already knew that shape well enough to write a bounded reconcile for
 * it; the close simply never read it.
 *
 * A tail match still answers first and costs nothing, so the ordinary case is
 * byte-for-byte the strict matcher. See CLOSE_DRIFT_BOUND_CHARS for why the
 * bound is 20, why it is measured after the phrase, and why it is not 48.
 */
export function endPhraseWithinBound(text, phrases, boundChars = CLOSE_DRIFT_BOUND_CHARS) {
  if (heardEndPhrase(text, phrases)) return true;
  const trimmed = text.trim();
  const found = lastOccurrence(trimmed, phrases);
  if (!found) return false;
  return trimmed.length - found.end <= boundChars;
}

/**
 * Strip the end phrase off a FINAL transcript belonging to a turn the reducer
 * ALREADY CLOSED on an end phrase heard in a partial.
 *
 * THE MATCHER STAYS END-ANCHORED; this reconciles TWO TRANSCRIPTS, it does not
 * loosen the anchor. The partial that closed the turn and the final the server
 * delivers are different decodes, and the final keeps filling until the close
 * reaches the server -- so on a drifted turn the phrase is no longer at the
 * final's tail, `stripEndPhrase` correctly removes nothing, and the agent
 * receives the end phrase plus trailing garbage ("... Send it up just in
 * shop", 2026-08-27 case B). When the tail match misses, this truncates at the
 * LAST occurrence of any end phrase -- but ONLY when that occurrence begins
 * within `tailBoundChars` of the end, because an end phrase quoted early in
 * legitimate prose ("send it back to the previous version ...") must never
 * cost the words after it.
 *
 * Every outcome is NAMED so the caller can put it in the trace: a transcript
 * that went through unchanged must say why, or the next drifted delivery reads
 * as this fix not existing.
 *
 * @returns {{ text: string,
 *             outcome: 'tail'|'reconciled'|'refused_outside_bound'|'refused_no_occurrence' }}
 */
export function stripEndPhraseFromClosedTurn(
  text,
  phrases,
  { tailBoundChars = DRIFT_TAIL_BOUND_CHARS } = {},
) {
  if (heardEndPhrase(text, phrases)) {
    return { text: stripEndPhrase(text, phrases), outcome: 'tail' };
  }
  const trimmed = text.trim();
  const found = lastOccurrence(trimmed, phrases);
  if (!found) return { text: stripEndPhrase(text, phrases), outcome: 'refused_no_occurrence' };
  // Measured from where the phrase BEGINS, deliberately unlike the close-side
  // bound above: this one is choosing a cut point, and what it is bounding is
  // how much of the tail it is willing to delete.
  if (trimmed.length - found.start > tailBoundChars) {
    return { text: stripEndPhrase(text, phrases), outcome: 'refused_outside_bound' };
  }
  const cut = trimmed.slice(0, found.start).trim().replace(/[,;:]+$/, '').trim();
  return { text: cut, outcome: 'reconciled' };
}
