/**
 * The guards on outbound WhatsApp messages.
 *
 * WHY THESE EXIST. Reading WhatsApp through an unofficial client is passive and
 * looks like any linked device. SENDING is the part that carries real risk, in
 * two directions at once: unsolicited outbound is the pattern Meta's detection
 * keys on (and a ban on a primary number is unappealable), and an agent that
 * picks the wrong recipient reaches a real person from the owner's own number.
 *
 * The owner runs this on their primary number and allows sending to anyone in
 * their address book -- the widest option. These are the compensating controls,
 * and they live HERE, beside the socket, not in the agent tool: the tool is one
 * caller, and a guard that lives in a caller is a guard the next caller lacks.
 *
 * The four controls, each pinned by `test/whatsapp-send-guard.test.js`:
 *   1. A kill switch (`whatsapp_tools.send_enabled`), re-read on every call so
 *      switching it off works without a restart.
 *   2. The recipient must resolve to a known contact, unambiguously. ONE
 *      exception: a request carrying `allowUnknown` may reach a plain phone
 *      number with no contact row -- never a group, LID or broadcast JID. It
 *      is per request, skips nothing else (3, 4 and the audit still apply, so
 *      a stranger also needs `confirm` the first time), and the audit line
 *      says `allowUnknown: true`.
 *   3. A rolling per-minute rate limit, charged only to messages actually sent.
 *   4. Confirmation the first time a given recipient comes up in this process.
 *      The linked account's OWN chats (phone JID and LID) are pre-confirmed and
 *      are not strangers: messaging yourself reaches nobody else, so a confirm
 *      round-trip there protects no one. Self is still subject to 1 and 3.
 */
import fs from 'fs';
import path from 'path';
import { appendJsonl } from '../../../core/jsonl.js';

const DEFAULT_RATE_PER_MINUTE = 10;
/** The only shape `allowUnknown` may reach: a phone number. Groups (`@g.us`),
 *  LIDs, broadcasts and newsletters resolve as raw JIDs too, and today the
 *  contact-row rule is what keeps them out. */
const PHONE_JID = /^\d{6,}@s\.whatsapp\.net$/;

/**
 * @param {object} deps
 * @param {any} deps.store - an open WhatsApp store (for recipient resolution)
 * @param {string} deps.auditPath - JSONL file every decision is appended to
 * @param {() => object} deps.readSettings - returns the `whatsapp_tools` block,
 *   CALLED PER CHECK. Captured once, the kill switch would be a lie the moment
 *   someone reaches for it.
 * @param {() => number} [deps.now]
 * @param {() => string[]} [deps.getOwnJids] - the linked account's own bare
 *   JIDs, CALLED PER CHECK because the socket (and so its user) can be relinked
 *   while the guard lives. Empty means no self exemption.
 */
export function createSendGuard({ store, auditPath, readSettings, now = Date.now, getOwnJids = () => [] }) {
  /** Timestamps of messages actually SENT, for the rolling window. */
  const sent = [];
  /** JIDs confirmed at least once in this process. */
  const confirmed = new Set();
  /** Test seam for the "re-read on every call" contract. */
  let settingsOverride = null;

  const settings = () => settingsOverride || readSettings() || {};

  /**
   * Decide whether one message may be sent. Pure apart from reading settings
   * and the store: it records nothing, so a check that is never acted on
   * cannot consume quota.
   *
   * @param {{recipient: string, confirm?: boolean, allowUnknown?: boolean}} req
   * @returns {{ok: boolean, jid: string|null, name: string|null, reason: string|null, candidates: Array<object>, limit?: number, allowUnknown?: true}}
   */
  function check({ recipient, confirm = false, allowUnknown = false }) {
    const cfg = settings();
    const deny = (reason, extra = {}) => ({ ok: false, jid: null, name: null, reason, candidates: [], ...extra });

    if (cfg.send_enabled !== true) return deny('send_disabled');

    const resolved = store.resolveRecipient(recipient);
    if (!resolved.jid) {
      return resolved.candidates.length
        ? deny('ambiguous_recipient', { candidates: resolved.candidates })
        : deny('unknown_recipient');
    }
    const isSelf = getOwnJids().includes(resolved.jid);
    // "Any contact in the address book" means exactly that: a number that
    // resolves syntactically but has no contact row is a stranger, and cold
    // outbound to strangers is the shape that gets numbers banned. The caller
    // may opt one request past this for a plain phone number; every later
    // gate still applies, and the verdict carries the override to the audit.
    let stranger = false;
    if (!isSelf && !resolved.name && !store.listContacts({ query: resolved.jid, limit: 1 }).length) {
      if (allowUnknown !== true || !PHONE_JID.test(resolved.jid)) return deny('unknown_recipient');
      stranger = true;
    }
    const override = stranger ? { allowUnknown: true } : {};

    const limit = Number(cfg.send_rate_per_minute) > 0
      ? Number(cfg.send_rate_per_minute)
      : DEFAULT_RATE_PER_MINUTE;
    const cutoff = now() - 60_000;
    while (sent.length && sent[0] < cutoff) sent.shift();
    if (sent.length >= limit) {
      return { ...deny('rate_limited'), jid: resolved.jid, name: resolved.name, limit, ...override };
    }

    if (!confirm && !isSelf && !confirmed.has(resolved.jid)) {
      // The identity rides along with the refusal so the caller can show the
      // owner WHO it was about to message. A bare "confirm?" invites a reflexive
      // yes, which is the failure this control exists to prevent.
      return { ok: false, jid: resolved.jid, name: resolved.name, reason: 'confirmation_required', candidates: [], ...override };
    }

    return { ok: true, jid: resolved.jid, name: resolved.name, reason: null, candidates: [], ...override };
  }

  /**
   * Record the outcome of a checked message: charge the rate limit, remember
   * the confirmation, and audit. Called AFTER the send is attempted, so a
   * refusal is audited without consuming quota.
   *
   * @param {object} verdict - the return value of `check`
   * @param {{text?: string, error?: string, kind?: string, fileName?: string, bytes?: number, action?: string, messageId?: string}} [meta]
   *   For a file: its kind, name and size -- the bytes themselves are never
   *   passed here, for the same reason the text is not logged.
   */
  function record(verdict, meta = {}) {
    if (verdict.ok) {
      sent.push(now());
      if (verdict.jid) confirmed.add(verdict.jid);
    }
    fs.mkdirSync(path.dirname(auditPath), { recursive: true });
    appendJsonl(auditPath, {
      at: new Date(now()).toISOString(),
      ok: !!verdict.ok,
      jid: verdict.jid || null,
      name: verdict.name || null,
      reason: verdict.reason || null,
      // The message body is NOT logged. The archive already holds the
      // conversation; a second plaintext copy in a log nobody prunes is a
      // gratuitous place for it to leak from.
      textLength: typeof meta.text === 'string' ? meta.text.length : null,
      ...(verdict.allowUnknown ? { allowUnknown: true } : {}),
      ...(meta.kind ? { kind: meta.kind, fileName: meta.fileName || null, bytes: meta.bytes ?? null } : {}),
      // An action on an already-sent message (delete, edit, react, delete-for-me):
      // without this its line is indistinguishable from a text send.
      ...(meta.action ? { action: meta.action, messageId: meta.messageId ?? null } : {}),
      error: meta.error || null,
    });
  }

  return {
    check,
    record,
    /** @param {object|null} override */
    _setSettingsForTest(override) { settingsOverride = override; },
  };
}
