/**
 * Client mirror of the proactive-interval floor.
 *
 * Hand-mirrored from `scripts/core/chat-screen-contract.js`, which the browser
 * cannot import. `chatProactiveDefaults.drift.test.ts` reads that file and
 * fails if the two ever disagree -- the same guard `voiceDefaults.drift.test.ts`
 * puts on the voice constants, after a hand-mirrored default drifted once and
 * left one side silently running a different number.
 */
export const CHAT_PROACTIVE_DEFAULT_MS = 300000;  // 5 minutes
export const CHAT_PROACTIVE_MIN_MS = 120000;      // 2 minutes
