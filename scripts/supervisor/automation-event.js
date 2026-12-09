/**
 * `_input/event.json` -> the `TriggerEvent` an automation graph runs on.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS FILE EXISTS AT ALL
 * ---------------------------------------------------------------------------
 *
 * Triggers and schedules could already fire a `Type: automation` task -- neither
 * `scheduler.js#registerTask` nor `trigger-daemon.js` inspects `Type`, and every
 * fire path lands on `supervisor.js --task=`. But the automation branch takes an
 * early return BEFORE `loadTriggerPayload` (`supervisor.js:985`), so the payload
 * the daemon wrote was never read on that path. An automation fired by a real
 * email would have keyed `Ctx.key` on a synthesised id and silently defeated its
 * own at-most-once guarantee -- the exact mistake `Automation1/` made by deriving
 * its idempotency key from the run.
 *
 * `loadTriggerPayload` is deliberately NOT reused: it returns a Markdown block
 * for a prompt. A graph needs the identity, not the prose.
 *
 * ---------------------------------------------------------------------------
 * THE ID IS THE EVENT'S OWN IDENTITY -- NEVER A CLOCK, NEVER A RANDOM
 * ---------------------------------------------------------------------------
 *
 *   email     the message ids, which is the identity `seenIds` already dedups on
 *             (`trigger-daemon.js#pollEmailTask`, `trigger-parser.js#selectNewEvents`).
 *             Hashed rather than joined: a 25-message fire would otherwise make a
 *             ~450-character key, and a sink that turns a key into a filename hits
 *             the Windows 260-character path limit.
 *   webhook    a content hash of the posted body. Two identical posts ARE one
 *             event by this rule; that is the deduplication the caller asked for
 *             by sending the same bytes twice.
 *   error /    the payload hash, which includes `firedAt`. Those payloads carry no
 *   timeout    natural key, and each fire genuinely IS a new event -- a timeout at
 *             09:00 and one at 10:00 are two events, not one retried.
 *   schedule   no event file: the task name plus its `Last Run` stamp, which is
 *             written by the fire path BEFORE the supervisor is spawned
 *             (`core/task-fire.js:36`, `scheduler.js`). Re-running the same
 *             occurrence after a crash reads the same stamp and so the same key.
 *   manual     no event file and no `Last Run`: a run started by hand, which has
 *             no durable identity to dedupe against. It keys on the runId, so its
 *             at-most-once writes hold WITHIN the run and not across runs. Named
 *             as its own case rather than defaulted into the schedule one,
 *             because pretending it has an occurrence would make two hand-started
 *             runs silently refuse each other's writes.
 */

import crypto from 'crypto';
import fs from 'fs';

import { parseTaskField } from '../core/parse-task.js';
import { triggerInputPath } from '../core/trigger-parser.js';

/** Short enough for a filename, wide enough that a collision is not a concern here. */
const ID_HASH_CHARS = 16;

/**
 * Read the fired event payload, or null when the task was not fired by one.
 *
 * A present-but-unreadable file THROWS. `loadTriggerPayload` returns '' there
 * because a prompt can survive a missing paragraph; a graph cannot survive an
 * unknown identity, and running it with a made-up one would break at-most-once.
 *
 * @param {string} eventDir - the task's stable flat output dir
 */
export function readTriggerPayload(eventDir) {
  const file = triggerInputPath(eventDir);
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${file} is not readable JSON, so this event has no identity: ${err.message}`);
  }
}

/**
 * The `TriggerEvent` for one automation run.
 *
 * @param {object} args
 * @param {string} args.eventDir - the task's stable flat output dir
 * @param {string} args.taskName
 * @param {string} args.taskContent - raw task .md, read for `Last Run`
 * @param {string} args.runId
 * @param {string} [args.now] - ISO instant, used only when the payload has no `firedAt`
 * @returns {{ id: string, at: string, payload: unknown }}
 */
export function buildTriggerEvent({ eventDir, taskName, taskContent, runId, now = new Date().toISOString() }) {
  const payload = readTriggerPayload(eventDir);
  if (payload === null) {
    const lastRun = parseTaskField(taskContent, 'Last Run');
    const id = lastRun
      ? `schedule:${taskName}@${lastRun}`
      : `manual:${taskName}@${runId}`;
    return { id, at: now, payload: null };
  }

  const at = typeof payload.firedAt === 'string' ? payload.firedAt : now;
  return { id: eventId(payload, taskName), at, payload };
}

/**
 * The identity of a fired payload.
 *
 * @param {{ type?: string, messages?: Array<{ id?: string }> }} payload
 * @param {string} taskName - named in the refusal, so a bad payload says whose
 */
export function eventId(payload, taskName) {
  const type = typeof payload.type === 'string' ? payload.type : 'event';

  if (type === 'email') {
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const ids = messages.map((m) => m && m.id).filter((id) => typeof id === 'string' && id.length > 0);
    if (ids.length !== messages.length || ids.length === 0) {
      throw new Error(
        `the email event fired for "${taskName}" carries ${messages.length} message(s) but ` +
        `${ids.length} id(s). The message id IS the identity this automation deduplicates on, ` +
        'so there is nothing to key an at-most-once write against.',
      );
    }
    // Sorted: the same set of messages is the same event whatever order the poll
    // returned them in.
    return `email:${hash([...ids].sort().join('\u0000'))}`;
  }

  return `${type}:${hash(canonical(payload.messages ?? payload))}`;
}

function hash(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, ID_HASH_CHARS);
}

/**
 * JSON with object keys sorted, so a body that differs only in key order is the
 * same event. `JSON.stringify` preserves insertion order, which would otherwise
 * make identity depend on how the sender serialised it.
 */
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
