/**
 * `notify` -- one keyed push to the owner, at most once per key.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS CAPABILITY EXISTS AT ALL
 * ---------------------------------------------------------------------------
 *
 * Almost every automation decomposed from the owner's real tasks ends in a
 * Telegram push: the daily briefing's step 7, ambient-watch's step 4,
 * watch-awaited-reply's step 3, failure-triage's step 4. With `{google, sink,
 * account}` alone they gather and then go quiet, which is the least useful half
 * of each of them.
 *
 * This is deliberately the FIRST capability that acts outside the app. The
 * standing read-only scope covered Google; this extends it to Telegram sends and
 * to nothing else.
 *
 * ---------------------------------------------------------------------------
 * THE KEY IS THE POINT
 * ---------------------------------------------------------------------------
 *
 * `prompt-daily-briefing.md` says "Call `notify` AT MOST ONCE per run". That is a
 * request written in English to a model, and a request is kept or it is not.
 * `Ctx.key(stepId)` carries the TRIGGER's identity, so keying the send on it makes
 * "at most once" a property of the machine: a re-fire of the same occurrence, the
 * same email message id, or the same webhook body finds the key taken.
 *
 * ---------------------------------------------------------------------------
 * ONLY A SEND SPENDS THE KEY
 * ---------------------------------------------------------------------------
 *
 * `sendTelegramMessage` returns `{sent:false, reason:'telegram-disabled'|'blocked'
 * |'no-chat-id'}` WITHOUT throwing -- a fresh data root with no
 * `channels-config.json` hits that on every call. Recording the key there would
 * mean one run with the channel switched off permanently suppresses the real
 * notification: silent, and indistinguishable from having notified.
 *
 * So the key is CLAIMED first (exclusively, which is what wins a race between two
 * runs) and RELEASED when nothing was sent. The remaining window is a crash
 * between the claim and the send, which loses one notification -- the accepted
 * failure of at-most-once, and the same window `createSink` already has.
 *
 * The sender is reused, not rewritten: `notification-service.js#sendTelegramMessage`
 * already gates on the channel config and the `system_notification` action tier,
 * already never throws, and already takes an `opts.sendImpl` test seam. A second
 * sender here would be a second copy of those two gates.
 */

import { sendTelegramMessage } from '../dashboard/server/lib/notification-service.js';
import { assertKey, claimKey, releaseKey } from './automation-capabilities.js';

/**
 * @param {object} args
 * @param {string} args.configDir - the DATA root's CONFIG/, where the channel lives
 * @param {string} args.notifiesDir - where spent keys are recorded
 * @param {Function} [args.sendImpl] - test seam, forwarded to sendTelegramMessage
 * @param {() => string} [args.now]
 * @returns {(key: string, text: string) => Promise<{sent: boolean, reason?: string}>}
 */
export function createNotify({ configDir, notifiesDir, sendImpl, now = () => new Date().toISOString() }) {
  return async (key, text) => {
    assertKey(key, 'a notify');
    if (typeof text !== 'string' || text.length === 0) {
      throw new Error('a notify needs a non-empty message');
    }

    // CLAIM FIRST, exclusively. Checking then sending would let two concurrent
    // runs both pass the check and both message the owner.
    if (!claimKey({ dir: notifiesDir, key, record: { kind: 'notify', text }, now })) {
      return { sent: false, reason: 'already-notified' };
    }

    const result = await sendTelegramMessage(configDir, text, sendImpl ? { sendImpl } : {});
    if (!result.sent) {
      releaseKey(notifiesDir, key);
      return { sent: false, reason: result.reason };
    }
    return { sent: true };
  };
}
