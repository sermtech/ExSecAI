/**
 * `ask` -- message the owner on Telegram with buttons and WAIT for his tap
 * (plan docs/plans/2026-10-02-telegram-approval-buttons.md).
 *
 * An HTTP client of the dashboard's `/api/channels/telegram/asks`, because an
 * automation runs in the supervisor, which holds no bot, and only the dashboard
 * can receive a tap (Telegram allows one poller per bot).
 *
 * - THE KEY IS SENT AS `<automationId>:<key>`, and the server never sends a second
 *   message for a key it has seen: a re-fire of the same trigger gets the stored
 *   ask back (and its answer, if any). That is also why `ask` is repeat-safe for
 *   `automation-retry.js`.
 * - NEVER THROWS FOR A CHANNEL CONDITION, matching `notify`: Telegram disabled,
 *   notifications blocked, rate limits, an unreachable dashboard, expiry -- each is
 *   `{answered:false, choice:null, reason}` and the graph branches on it. It DOES
 *   throw on bad arguments (empty key or question, choices the server refuses).
 * - "No answer" (`reason:'expired'`) means NOT approved.
 * - The run blocks while waiting, at most the ask's own lifetime.
 */

import { assertKey } from './automation-capabilities.js';

const POLL_CHUNK_SECONDS = 55; // the route's cap per long poll

/**
 * @param {object} args
 * @param {string} args.dashboardBaseUrl
 * @param {typeof fetch} [args.fetchImpl]
 * @param {string} args.automationId
 * @returns {(key: string, question: string, opts?: {choices?: {label: string, value: string}[], timeoutMinutes?: number}) => Promise<object>}
 */
export function createAsk({ dashboardBaseUrl, fetchImpl = globalThis.fetch, automationId }) {
  const url = `${dashboardBaseUrl}/api/channels/telegram/asks`;

  const result = (ask) => (ask.status === 'answered'
    ? { answered: true, choice: ask.answer.value, askId: ask.id }
    : { answered: false, choice: null, askId: ask.id, reason: ask.status });

  return async (key, question, opts = {}) => {
    assertKey(key, 'an ask');
    if (typeof question !== 'string' || question.trim().length === 0) {
      throw new Error('an ask needs a non-empty question');
    }

    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          choices: opts.choices,
          timeoutMinutes: opts.timeoutMinutes,
          key: `${automationId}:${key}`,
          source: { kind: 'automation', label: automationId },
        }),
      });
    } catch {
      return { answered: false, choice: null, reason: 'dashboard-unreachable' };
    }
    const body = await res.json().catch(() => ({}));
    if (res.status === 400) throw new Error(`ask refused its arguments: ${body.error || 'invalid'}`);
    if (!res.ok) return { answered: false, choice: null, reason: body.reason || `http-${res.status}` };

    let ask = body.ask;
    while (ask.status === 'pending') {
      let poll;
      try {
        poll = await fetchImpl(`${url}/${encodeURIComponent(ask.id)}?waitSeconds=${POLL_CHUNK_SECONDS}`);
      } catch {
        return { answered: false, choice: null, askId: ask.id, reason: 'dashboard-connection-lost' };
      }
      const pollBody = await poll.json().catch(() => ({}));
      if (!poll.ok) return { answered: false, choice: null, askId: ask.id, reason: pollBody.reason || `http-${poll.status}` };
      ask = pollBody.ask;
    }
    return result(ask);
  };
}
