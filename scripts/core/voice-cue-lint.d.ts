/**
 * Types for `voice-cue-lint.js`, hand-written for the same reason
 * `endword.d.ts` is: the client imports the ONE rule without widening
 * `allowJs` across the whole client tsconfig.
 */

export declare const CUE_PLACEHOLDERS: readonly string[];

/**
 * Which of `wakePhrases` (voice-wake-set.js#wakePhrasesOf) this text says, or
 * null. Shared by the two refusals that need it -- a spoken cue line and a
 * spoken call phrase -- so neither can drift.
 */
export declare function wakePhraseIn(text: string, wakePhrases: readonly string[]): string | null;

/** Why this cue line cannot be saved, or null when it can. `wakePhrases` is
 *  `wakePhrasesOf(effective config)` from voice-wake-set.js. */
export declare function cueLineError(line: string, wakePhrases: readonly string[]): string | null;
