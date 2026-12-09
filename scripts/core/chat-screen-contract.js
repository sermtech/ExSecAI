/**
 * chat-screen-contract.js -- the contract for a PROACTIVE screen turn in chat.
 *
 * Every other screen path in this app answers a question. This one does not:
 * the screen changed, and the agent is asked whether that is worth interrupting
 * for. Almost always it is not, so the overwhelmingly common outcome is a turn
 * that must leave NO trace -- no bubble, no history entry, nothing broadcast.
 *
 * THE TOKEN IS A NEW ONE, and that is the single most important thing in this
 * file. `lib/channel-router.js` matches `text.startsWith('LIVE_ASSIST_NOOP')`
 * and responds by calling `resetSession()` and broadcasting
 * `session_contaminated` -- it reads a Live Assist NOOP arriving on the chat
 * lane as proof the two sessions have been cross-wired, which is a real bug
 * worth shouting about. Reusing that token here would destroy the user's chat
 * session every time the agent correctly stayed quiet, which on a quiet screen
 * is every turn.
 *
 * Pure: no I/O, no SDK. It is a token, a matcher and a prompt.
 */

/**
 * The sentinel a proactive turn returns when it has nothing worth saying.
 *
 * Deliberately unrelated to `LIVE_ASSIST_NOOP` as a STRING, not merely as a
 * value -- neither may be a prefix of the other, which is pinned by a test.
 */
export const CHAT_SCREEN_NOOP = 'NOTHING_WORTH_SAYING';

/**
 * How often a proactive turn may fire, in milliseconds.
 *
 * MINUTES, not the 20 seconds Live Assist uses. A NOOP is not free: it costs a
 * FULL model turn on the SHARED chat session, and this machine measured 43-58s
 * for one screen turn on the configured local model (`Ornith-...-vision`, a
 * 1080 Ti under load). At a 20s floor the model would be permanently busy
 * answering questions nobody asked, and the turns the person actually typed
 * would queue behind them.
 */
export const CHAT_PROACTIVE_MIN_MS = 120000;      // 2 minutes
export const CHAT_PROACTIVE_DEFAULT_MS = 300000;  // 5 minutes

/** Markdown decoration a model wraps a bare marker in, e.g. `**TOKEN**`. */
const DECORATION = /^[\s>*_#`]+|[\s*_`]+$/g;

/** Strip a leading reasoning block. Reasoning models are the norm now. */
function stripThink(text) {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
}

/**
 * Is this response the agent declining to interrupt?
 *
 * Tolerant in the ways models were OBSERVED to fail on this box (2026-08-04:
 * the local model wrapped its markers in `**...**` and an anchored match missed
 * them), but it must BEGIN with the token: a real answer that merely mentions
 * it stays an answer. Of the two errors, losing a genuine interjection is the
 * worse one, because the person never learns it existed.
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isChatScreenNoop(text) {
  if (typeof text !== 'string' || text === '') return false;
  return stripThink(text).trim().replace(DECORATION, '').startsWith(CHAT_SCREEN_NOOP);
}

/**
 * The prompt for a proactive turn.
 *
 * NO SYNTHETIC USER MESSAGE. Nobody asked anything, and inventing a question
 * would put words in the person's mouth in their own transcript -- as well as
 * making the model answer that question instead of judging whether to speak at
 * all, which is the only thing being asked of it here.
 *
 * @param {object} p
 * @param {string|null} [p.onScreen] prose from a vision stage, when one ran
 * @param {boolean} [p.hasFrames] true when the pixels reach the model itself
 * @returns {string}
 */
export function buildProactivePrompt({ onScreen = null, hasFrames = false } = {}) {
  // The same two headings the question path uses, and for the same reason: one
  // says someone described the screen to you, the other says you are looking at
  // it, and the model's answer depends on which is true.
  const screen = onScreen
    ? `## On screen\n\nSomeone reading this person's screen right now reports:\n\n${onScreen}\n\n`
    : hasFrames
      ? '## Their screen\n\nA screenshot of this person\'s screen is attached.\n\n'
      : '';

  return `${screen}## Should you say anything?

This person's screen changed. NOBODY HAS ASKED YOU ANYTHING -- you are looking on your own initiative, and you are deciding whether to interrupt someone who is working.

Answer with exactly \`${CHAT_SCREEN_NOOP}\` and nothing else UNLESS you have spotted something specific and genuinely useful that they have probably not seen: an error message, a failing test, a typo in something being published, a real mistake.

Staying silent is the NORMAL outcome and is not a failure. Most of the time a screen changes because someone is reading, typing, scrolling or switching windows, and none of that needs commentary. Do not describe the screen back to someone who is looking at it, do not summarise what they are doing, and do not offer help in general terms.

If you do speak, lead with the specific thing you noticed, in one or two sentences.`;
}
