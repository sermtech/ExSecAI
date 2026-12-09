/**
 * The end-phrase test behind `endpoint: 'endword'`.
 *
 * RE-EXPORT ONLY. The matcher itself lives in `scripts/core/endword.js` because
 * both sides need it and they must never disagree about a sentence: the client
 * reducer decides a turn is over, and the SERVER strips the phrase for Live
 * Assist, whose transcripts are delivered server-side and never pass through
 * this hook at all. Mirroring a regex the way `voiceDefaults.ts` mirrors a
 * constant would be a worse trade -- a drift test can compare two numbers, but
 * two matchers can differ on one utterance and agree on every case anyone
 * thought to write down.
 *
 * See that file for why the pattern is end-anchored, longest-first, and
 * unicode-boundary-guarded -- and why `endPhraseWithinBound`, the reducer's
 * close test, is allowed a bounded amount of decoder drift after the phrase
 * while everything else here stays strictly anchored.
 */
export {
  heardEndPhrase, stripEndPhrase, endPhraseWithinBound, CLOSE_DRIFT_BOUND_CHARS,
} from '../../../../core/endword.js';
