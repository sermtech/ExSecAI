/**
 * telegram-ask-service.js -- ask the owner on Telegram with inline buttons and get
 * the tap back (plan docs/plans/2026-10-02-telegram-approval-buttons.md).
 *
 * The dashboard is the ONE receiver of button taps, because Telegram lets one
 * consumer poll a bot. Every caller -- the `telegram_ask` agent tools, the
 * automation `ask` capability, the `/telegram` skill -- is an HTTP client of
 * `/api/channels/telegram/asks`, which calls into this service.
 *
 * Rules, each pinned by `test/telegram-ask-service.test.js`:
 * - SEND THROUGH NotificationService, so the `system_notification` tier gate and
 *   the per-minute rate limit are the existing ones, not a copy.
 * - A record is created only AFTER the send succeeds: a failed send leaves no
 *   pending ask that nobody can answer.
 * - CLAIM FIRST: `handleCallback` reaches `store.claimAnswer` (synchronous, persists
 *   before returning) with no `await` before it, so two taps in flight record one
 *   answer.
 * - Only a tap by the owner counts: `callback_query.from.id` must equal the ask's
 *   chat id, which is always the configured `default_chat_id` (a private chat).
 * - There is NO other way to answer. No HTTP route answers an ask.
 * - "No answer" is a first-class result: `status: 'expired'`, `answer: null`.
 *   Every caller's docs say it means NOT approved.
 */
import crypto from 'crypto';
import { EventEmitter } from 'events';

export const LIMITS = Object.freeze({
  questionMax: 3500, // Telegram's 4096 minus room for the outcome line
  choicesMax: 8,
  labelMax: 40,
  timeoutMinDefault: 60,
  timeoutMinMax: 1440,
  pendingMax: 20,
  keyMax: 200,
});
const VALUE_RE = /^[a-z0-9_-]{1,32}$/;
const SOURCE_KINDS = new Set(['agent', 'automation', 'skill', 'http']);
const DEFAULT_CHOICES = Object.freeze([
  Object.freeze({ label: 'Approve', value: 'approve' }),
  Object.freeze({ label: 'Deny', value: 'deny' }),
]);
const CALLBACK_RE = /^ask:(ask-[0-9a-f-]+):(\d+)$/;

/** A refusal with an HTTP status and a stable machine-readable reason. */
export class AskError extends Error {
  constructor(statusCode, reason, message) {
    super(message || reason);
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

function newAskId(at) {
  return `ask-${at}-${crypto.randomBytes(4).toString('hex')}`;
}

function hhmm(at) {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Validate and normalise an ask request. Throws AskError(400) naming the limit. */
export function validateAskInput(input) {
  const bad = (msg) => new AskError(400, 'invalid', msg);
  if (!input || typeof input !== 'object') throw bad('body must be a JSON object');
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (question.length < 1 || question.length > LIMITS.questionMax) {
    throw bad(`question must be 1..${LIMITS.questionMax} characters`);
  }
  let choices = DEFAULT_CHOICES.map((c) => ({ ...c }));
  if (input.choices !== undefined && input.choices !== null) {
    if (!Array.isArray(input.choices) || input.choices.length < 1 || input.choices.length > LIMITS.choicesMax) {
      throw bad(`choices must be an array of 1..${LIMITS.choicesMax} items`);
    }
    const seen = new Set();
    choices = input.choices.map((c, i) => {
      const label = typeof c?.label === 'string' ? c.label.trim() : '';
      if (label.length < 1 || label.length > LIMITS.labelMax) throw bad(`choices[${i}].label must be 1..${LIMITS.labelMax} characters`);
      if (typeof c.value !== 'string' || !VALUE_RE.test(c.value)) throw bad(`choices[${i}].value must match ${VALUE_RE}`);
      if (seen.has(c.value)) throw bad(`choices[${i}].value "${c.value}" is not unique`);
      seen.add(c.value);
      return { label, value: c.value };
    });
  }
  let timeoutMinutes = LIMITS.timeoutMinDefault;
  if (input.timeoutMinutes !== undefined && input.timeoutMinutes !== null) {
    timeoutMinutes = input.timeoutMinutes;
    if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > LIMITS.timeoutMinMax) {
      throw bad(`timeoutMinutes must be an integer 1..${LIMITS.timeoutMinMax}`);
    }
  }
  let key = null;
  if (input.key !== undefined && input.key !== null) {
    if (typeof input.key !== 'string' || input.key.length < 1 || input.key.length > LIMITS.keyMax) {
      throw bad(`key must be a string of 1..${LIMITS.keyMax} characters`);
    }
    key = input.key;
  }
  let source = { kind: 'http', label: null };
  if (input.source !== undefined && input.source !== null) {
    const kind = input.source.kind;
    if (!SOURCE_KINDS.has(kind)) throw bad(`source.kind must be one of ${[...SOURCE_KINDS].join(', ')}`);
    const label = input.source.label == null ? null : String(input.source.label).slice(0, 200);
    source = { kind, label };
  }
  return { question, choices, timeoutMinutes, key, source };
}

/** Buttons: one row for up to 3 choices, otherwise one per row. */
export function buildKeyboard(askId, choices) {
  const buttons = choices.map((c, i) => ({ text: c.label, callback_data: `ask:${askId}:${i}` }));
  return { inline_keyboard: buttons.length <= 3 ? [buttons] : buttons.map((b) => [b]) };
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./telegram-ask-store.js').createAskStore>} deps.store
 * @param {import('./notification-service.js').NotificationService} deps.notificationService
 * @param {() => (object|null)} deps.getAdapter - the live TelegramAdapter, or null when no bot polls
 * @param {() => number} [deps.now]
 * @param {(fn: Function, ms: number) => any} [deps.setTimer]
 * @param {(handle: any) => void} [deps.clearTimer]
 * @param {(msg: string) => void} [deps.log]
 */
export function createTelegramAskService({
  store, notificationService, getAdapter,
  now = () => Date.now(),
  setTimer = (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
  clearTimer = (h) => clearTimeout(h),
  log = (msg) => console.log(msg),
}) {
  const events = new EventEmitter();
  events.setMaxListeners(0);
  /** @type {Map<string, any>} ask id -> expiry timer */
  const timers = new Map();
  /** @type {Map<string, Promise<object>>} key -> in-flight ask, so one key never sends twice */
  const inFlight = new Map();

  function settled(record) {
    const t = timers.get(record.id);
    if (t !== undefined) { clearTimer(t); timers.delete(record.id); }
    events.emit(record.id, record);
  }

  function outcomeLine(record) {
    if (record.status === 'answered') return `${record.answer.label} -- ${hhmm(record.answer.at)}`;
    if (record.status === 'expired') return 'Expired -- no answer';
    return 'Cancelled';
  }

  /** Edit the message to show the outcome and remove its buttons. Never undoes the outcome. */
  async function closeMessage(record) {
    const adapter = getAdapter();
    if (!adapter || record.messageClosed) return;
    try {
      await adapter.editMessage(record.chatId, record.messageId, `${record.question}\n\n${outcomeLine(record)}`, { removeKeyboard: true });
      store.update(record.id, { messageClosed: true }, now());
    } catch (err) {
      log(`[TelegramAsk] could not edit message for ${record.id}: ${err.message}`);
      store.update(record.id, { editError: err.message }, now());
    }
  }

  async function onExpiry(id) {
    timers.delete(id);
    store.setStatus(id, 'expired', now());
    const record = store.get(id, now());
    if (!record) return;
    events.emit(id, record);
    if (record.status === 'expired') await closeMessage(record);
  }

  function arm(record) {
    if (timers.has(record.id)) return;
    timers.set(record.id, setTimer(() => onExpiry(record.id), Math.max(0, record.expiresAt - now())));
  }

  async function toast(adapter, queryId, text) {
    try {
      await adapter.answerCallback(queryId, text);
    } catch (err) {
      log(`[TelegramAsk] answerCallback failed: ${err.message}`);
    }
  }

  async function sendNew(input) {
    const adapter = getAdapter();
    if (!adapter) throw new AskError(503, 'telegram-disabled', 'Telegram is not enabled on this dashboard, so nothing is polling for taps');
    const chatId = adapter.getDefaultChatId();
    if (!chatId) throw new AskError(503, 'no-chat-id', 'channels-config.json telegram.notifications.default_chat_id is not set');
    const at = now();
    if (store.listPending(at).length >= LIMITS.pendingMax) {
      throw new AskError(429, 'too-many-pending', `${LIMITS.pendingMax} asks are already pending`);
    }
    const id = newAskId(at);
    let sent;
    try {
      sent = await notificationService.send('telegram', chatId, {
        message: input.question,
        replyMarkup: buildKeyboard(id, input.choices),
      });
    } catch (err) {
      const status = err.statusCode;
      if (status === 403) throw new AskError(403, 'blocked', err.message);
      if (status === 429) throw new AskError(429, 'rate-limited', err.message);
      if (status === 503) throw new AskError(503, 'telegram-disabled', err.message);
      throw new AskError(502, 'send-failed', `Telegram send failed: ${err.message}`);
    }
    const record = store.create({
      id, key: input.key, source: input.source, chatId, messageId: sent.messageId,
      question: input.question, choices: input.choices,
      expiresAt: at + input.timeoutMinutes * 60_000,
    }, now());
    arm(record);
    return record;
  }

  return {
    /** True when a Telegram bot exists on this dashboard (so taps can arrive). */
    isPolling() {
      return getAdapter() !== null && getAdapter() !== undefined;
    },

    /**
     * Send an ask, or return the existing one for the same key (no second send).
     * @returns {Promise<{ created: boolean, ask: object }>}
     */
    async ask(rawInput) {
      const input = validateAskInput(rawInput);
      if (input.key) {
        const existing = store.findByKey(input.key, now());
        if (existing) return { created: false, ask: existing };
        const running = inFlight.get(input.key);
        if (running) return { created: false, ask: await running };
        const p = sendNew(input);
        inFlight.set(input.key, p);
        try {
          return { created: true, ask: await p };
        } finally {
          inFlight.delete(input.key);
        }
      }
      return { created: true, ask: await sendNew(input) };
    },

    /** @returns {object|null} */
    get(id) {
      return store.get(id, now());
    },

    /** Newest first; `status` filters. */
    list({ status } = {}) {
      const all = store.list(now());
      return status ? all.filter((a) => a.status === status) : all;
    },

    /**
     * Resolve with the record as soon as it leaves 'pending', or after `ms`.
     * @returns {Promise<object|null>} null for an unknown id
     */
    waitFor(id, ms, signal) {
      const record = store.get(id, now());
      if (!record || record.status !== 'pending' || ms <= 0) return Promise.resolve(record);
      return new Promise((resolve) => {
        let timer = null;
        const finish = () => {
          events.off(id, onSettle);
          if (timer !== null) clearTimer(timer);
          signal?.removeEventListener?.('abort', finish);
          resolve(store.get(id, now()));
        };
        const onSettle = () => finish();
        events.on(id, onSettle);
        timer = setTimer(finish, ms);
        signal?.addEventListener?.('abort', finish);
      });
    },

    /** Cancel a pending ask: status 'cancelled', message edited. 404 unknown, 409 not pending. */
    async cancel(id) {
      const result = store.setStatus(id, 'cancelled', now());
      if (!result.ok && result.reason === 'unknown') throw new AskError(404, 'unknown', `no ask ${id}`);
      if (!result.ok) {
        throw new AskError(409, 'not-pending', `ask ${id} is ${result.record.status}, not pending`);
      }
      settled(result.record);
      await closeMessage(result.record);
      return store.get(id, now());
    },

    /**
     * Handle a `callback_query`. Returns false when its data is not an ask (the
     * caller answers it), true when this service answered it.
     * NO AWAIT BEFORE THE CLAIM -- see the module comment.
     */
    async handleCallback(query) {
      const data = typeof query?.data === 'string' ? query.data : '';
      if (!data.startsWith('ask:')) return false;
      const adapter = getAdapter();
      const match = CALLBACK_RE.exec(data);
      const at = now();
      const record = match ? store.get(match[1], at) : null;
      if (!record) {
        await toast(adapter, query.id, 'This question is no longer waiting');
        return true;
      }
      if (Number(query.from?.id) !== Number(record.chatId)) {
        await toast(adapter, query.id, 'Only the owner can answer this');
        return true;
      }
      const claim = store.claimAnswer(record.id, Number(match[2]), Number(query.from.id), at);
      if (!claim.ok) {
        const why = {
          expired: 'This question has expired',
          answered: `Already answered: ${claim.record?.answer?.label}`,
          cancelled: 'This question was cancelled',
        }[claim.reason] || 'This question is no longer waiting';
        await toast(adapter, query.id, why);
        // Only an ask that expired LAZILY (tapped before its timer fired) still needs
        // closing here; an answer or a cancel is closed by the path that made it.
        if (claim.reason === 'expired' && !claim.record.messageClosed) {
          settled(claim.record);
          await closeMessage(claim.record);
        }
        return true;
      }
      settled(claim.record);
      await toast(adapter, query.id, `Recorded: ${claim.record.answer.label}`);
      await closeMessage(claim.record);
      return true;
    },

    /**
     * Restart survival: expire and edit every ask whose deadline passed while the
     * dashboard was down, re-arm the rest, and retry the edit of any finished ask
     * whose message was never closed. Taps made while down arrive through the
     * bot's normal polling (Telegram keeps unconfirmed updates up to 24 hours).
     */
    async boot() {
      for (const record of store.list(now())) {
        if (record.status === 'pending') arm(record);
        else if (!record.messageClosed && !record.editError) await closeMessage(record);
      }
    },

    stop() {
      for (const h of timers.values()) clearTimer(h);
      timers.clear();
    },
  };
}
