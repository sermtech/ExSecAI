/**
 * The wake-word head catalog and what a configured `wake.words` map means.
 *
 * RE-EXPORT ONLY, for the same reason `voiceRouting.ts` is one: the rules live
 * in `scripts/core/voice-wake-set.js` because the server (PUT validation, the
 * self-wake refusal, the cue lint) and the client (detector heads, the bind
 * delivery, the Settings roles) must never disagree about what a role means or
 * which phrases would wake the app. Spec:
 * docs/plans/2026-10-25-rebindable-wake-words.md.
 */
export {
  WAKE_HEAD_ID_RE,
  BUILTIN_WAKE_HEADS,
  DEFAULT_WAKE_WORDS,
  WAKE_GREETINGS,
  phraseOfHeadId,
  mergeWakeWords,
  distinctiveTokens,
  wakeRole,
  loadedWakeHeads,
  wakePhrasesOf,
  leadInWordsOf,
} from '../../../../core/voice-wake-set.js';

export type {
  WakeRole,
  WakeWords,
  WakeHead,
  WakeVocabularyConfig,
} from '../../../../core/voice-wake-set.js';
