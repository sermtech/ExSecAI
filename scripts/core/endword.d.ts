/**
 * Types for `endword.js`, hand-written so the client can import the ONE matcher
 * without widening `allowJs` across the whole client tsconfig (which would pull
 * every core module into the client's type graph).
 */
export declare function heardEndPhrase(text: string, phrases: readonly string[]): boolean;
export declare function stripEndPhrase(text: string, phrases: readonly string[]): string;

/**
 * The shared phrase-matching primitives. They are exported so the HEAD matcher
 * in `voice-routing.js` builds its patterns from the same escaping, ordering
 * and unicode word class rather than a second copy -- two matchers that can
 * disagree about one sentence is a worse failure than two constants that can
 * disagree about a number.
 */
export declare const WORD: string;
export declare function normalizePhrases(phrases: readonly (string | undefined)[]): string[];
export declare function phraseBody(phrase: string): string;

/**
 * The drifted-final reconcile (2026-08-27 case B): strip the end phrase off a
 * FINAL belonging to a turn the reducer ALREADY closed on a phrase heard in a
 * partial, truncating at the last occurrence only within the tail bound. The
 * matcher itself stays end-anchored; this reconciles two transcripts.
 */
export declare const DRIFT_TAIL_BOUND_CHARS: number;

/**
 * The CLOSE-side bounded matcher: is a phrase at the tail, or within
 * `boundChars` AFTER it? The reducer reads live partials, which parakeet keeps
 * extending past the phrase, and an endword turn that misses its close runs to
 * the ceiling and is discarded. Measured after the phrase and much tighter than
 * the reconcile's bound -- see the source for both reasons.
 */
export declare const CLOSE_DRIFT_BOUND_CHARS: number;
export declare function endPhraseWithinBound(
  text: string,
  phrases: readonly string[],
  boundChars?: number,
): boolean;

export declare function stripEndPhraseFromClosedTurn(
  text: string,
  phrases: readonly string[],
  opts?: { tailBoundChars?: number },
): {
  text: string;
  outcome: 'tail' | 'reconciled' | 'refused_outside_bound' | 'refused_no_occurrence';
};
