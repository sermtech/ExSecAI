/**
 * Why a spoken cue line is refused -- pure, no node deps, so the CLIENT can
 * import it too (`client/src/lib/voiceCueLint.ts` is a re-export, the same
 * pattern as endword.ts). One definition site: the server throws on PUT through
 * `voice-config.js`, and the cue editor refuses the same line before the PUT is
 * ever made. A UI that accepts a line the server will reject lies about what
 * was saved; a second copy of the rule is how the two start disagreeing.
 *
 * The wake refusal exists because a pre-rendered cue is the app making speech
 * near an armed wake detector: a cue that says the wake phrase wakes the app,
 * which plays a cue, which wakes the app. A hard refusal at save time, not a
 * warning.
 */

import { WORD, phraseBody } from './endword.js';

/*
 * WHICH phrases a spoken line may not contain is NOT defined here: it is the
 * configured wake vocabulary, `voice-wake-set.js#wakePhrasesOf(effective)` --
 * each loaded word's full phrase (punctuation-tolerant: "Hey, Jarvis!" is the
 * same utterance) plus the bare names measured to fire it ("jarvis"). NOT the
 * bare word "hey": that is ordinary English and a natural opener for a spoken
 * line ("Hey, it is on its way."). Every caller passes the list, because a
 * hard-coded one kept refusing a word the owner turned off and accepted a word
 * the owner turned on.
 */

/** The list every caller passes, checked once: a missing list is a caller bug. */
function requirePhrases(wakePhrases) {
  if (!Array.isArray(wakePhrases)) {
    throw new TypeError('wakePhrases must be the configured wake phrases (voice-wake-set.js#wakePhrasesOf)');
  }
  return wakePhrases;
}

/** The only placeholder a cue line may use, expanded per roster entry. */
export const CUE_PLACEHOLDERS = Object.freeze(['agent']);

/**
 * Which wake phrase this text says, or null.
 *
 * Shared by the two refusals that need it and defined ONCE: a spoken cue line
 * may not say it (the app would wake itself), and neither may a spoken CALL
 * phrase in the routing table -- saying "jarvis notes" to the armed detector
 * fires the wake word inside the turn it is meant to address. Two copies of a
 * matcher can agree on every case anyone thought to write down and differ on
 * the one utterance that matters, which is why this is a function and not a
 * pattern repeated at both sites.
 *
 * @param {string} text
 * @param {readonly string[]} wakePhrases - wakePhrasesOf(effective config)
 * @returns {string|null} the offending phrase, in its configured spelling
 */
export function wakePhraseIn(text, wakePhrases) {
  const phrases = requirePhrases(wakePhrases);
  if (typeof text !== 'string') return null;
  for (const phrase of phrases) {
    // phraseBody tolerates the punctuation a writer puts between the words,
    // and the boundary guards are the same unicode class every phrase matcher
    // in this project uses -- imported, not copied.
    const pattern = new RegExp(`(?<!${WORD})(?:${phraseBody(phrase)})(?!${WORD})`, 'iu');
    if (pattern.test(text)) return phrase;
  }
  return null;
}

/**
 * Why this cue line cannot be saved, or null when it can.
 *
 * Every refusal here is one `voice-config.js` also makes on PUT -- it calls
 * this exact function, so the two cannot drift.
 *
 * @param {string} line
 * @param {readonly string[]} wakePhrases - wakePhrasesOf(effective config)
 * @returns {string|null}
 */
export function cueLineError(line, wakePhrases) {
  requirePhrases(wakePhrases);
  if (typeof line !== 'string' || !line.trim()) {
    return 'a cue line must be a non-empty string';
  }
  for (const token of line.match(/\{([^}]*)\}/g) || []) {
    const name = token.slice(1, -1);
    if (!CUE_PLACEHOLDERS.includes(name)) {
      return `unknown placeholder "${token}"; only {agent} is recognized`;
    }
  }
  const wake = wakePhraseIn(line, wakePhrases);
  if (wake) {
    return `a cue may not say the wake phrase "${wake}" -- it would wake the app`;
  }
  return null;
}
