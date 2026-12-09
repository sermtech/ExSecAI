/**
 * Why a spoken cue line is refused.
 *
 * RE-EXPORT ONLY, for the same reason `endword.ts` is one: the rule lives in
 * `scripts/core/voice-cue-lint.js` because both sides need it and they must
 * never disagree about a line. The server throws on PUT
 * (`voice-config.js#validateRoutingSection` calls this exact function), and the
 * cue editor refuses the same line before the PUT is ever made -- a UI that
 * accepts a line the server will reject lies about what was saved.
 *
 * See that file for why the refusal is the full wake PHRASE
 * (punctuation-tolerant) and the name alone, never the bare word "hey". The
 * phrases are the CONFIGURED ones -- callers pass `wakePhrasesOf(config)`
 * from lib/voiceWakeSet.ts.
 */
export {
  cueLineError, CUE_PLACEHOLDERS,
  // The bare matcher, re-exported since 2026-08-26 because a spoken CALL phrase
  // needs the same refusal a cue line does -- see lib/voiceRoster.ts.
  wakePhraseIn,
} from '../../../../core/voice-cue-lint.js';
