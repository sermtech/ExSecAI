/**
 * Types for `voice-wake-set.js`, hand-written for the same reason
 * `voice-routing.d.ts` is: the client imports the ONE catalog and role rules
 * (through lib/voiceWakeSet.ts) without widening `allowJs` across the client.
 */

/** A wake word's role: general, bound to one roster target, or null (off). */
export type WakeRole = 'general' | { workspaceId: string } | null;

/** voice.json `wake.words`: head id -> stored role (an absent id is off). */
export type WakeWords = Readonly<Record<string, 'general' | { workspaceId: string }>>;

/** One installed head: built-in (public/models) or trained (CONFIG/wake-heads). */
export interface WakeHead {
  id: string;
  phrase: string;
  /** Bare words that also count as saying it (jarvis). Empty for trained heads. */
  names: readonly string[];
  url: string;
  builtIn?: boolean;
  sha256?: string;
  bytes?: number;
}

/** The subset of the EFFECTIVE voice config the vocabulary helpers read. */
export interface WakeVocabularyConfig {
  wake: { engine: string; phrases: readonly string[]; words: WakeWords };
}

export declare const WAKE_HEAD_ID_RE: RegExp;
export declare const BUILTIN_WAKE_HEADS: readonly WakeHead[];
export declare const DEFAULT_WAKE_WORDS: WakeWords;
export declare const WAKE_GREETINGS: readonly string[];

export declare function phraseOfHeadId(id: string): string;
export declare function distinctiveTokens(phrase: string): string[];
export declare function wakeRole(words: WakeWords, id: string): WakeRole;
export declare function loadedWakeHeads<H extends { id: string }>(words: WakeWords, catalog: readonly H[]): H[];
/** What the self-wake check and the cue lint refuse: the armed engine's phrases plus names. */
export declare function wakePhrasesOf(effective: WakeVocabularyConfig, catalog?: readonly WakeHead[]): string[];
/** The loaded words' distinctive tokens, for the head-phrase lead-in (`leadInWords`). */
export declare function leadInWordsOf(effective: WakeVocabularyConfig, catalog?: readonly WakeHead[]): string[];

/** Apply a wake.words patch (per key; null deletes) to stored words (absent = defaults). */
export declare function mergeWakeWords(stored: WakeWords | undefined, patch: Readonly<Record<string, WakeRole>>): WakeWords;
