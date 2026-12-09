/**
 * Event-trigger parsing + dedup -- the pure core of the trigger engine.
 *
 * Mirrors the style of core/task-eligibility.js: pure functions, no global
 * state, fail-fast on bad config. The daemon (dashboard/server/lib/
 * trigger-daemon.js) wires these to real I/O (polling, spawning).
 *
 * Frontmatter is flat single-line `Key: Value`, consistent with the rest of
 * the codebase (Schedule:, Max Subagents:, ...). No YAML-block parser.
 *
 *   Trigger: email
 *   Trigger Account: owner@example.com
 *   Trigger Match: from:(a@x.com OR b@y.com) is:unread   (raw Gmail query)
 *   Trigger Poll: 2m
 *
 *   Trigger: webhook
 *   Trigger Token: <secret>            (URL = POST /api/triggers/hook/<token>)
 */

import fs from 'fs';
import path from 'path';
import { parseTaskField } from './parse-task.js';

const DEFAULT_POLL_MS = 5 * 60 * 1000;
const MIN_POLL_MS = 30 * 1000;
const DEFAULT_SEEN_CAP = 200;

/**
 * Parse a poll interval string into milliseconds.
 * Accepts "30s", "2m", "45min", "1h", or a bare integer (minutes).
 * Returns DEFAULT_POLL_MS when unset; floors at MIN_POLL_MS. Throws on garbage.
 */
export function parsePollMs(value) {
  if (value == null || String(value).trim() === '') return DEFAULT_POLL_MS;
  const m = String(value).trim().match(/^(\d+)\s*(s|sec|secs?|seconds?|m|min|mins?|minutes?|h|hr|hrs?|hours?)?$/i);
  if (!m) {
    throw new Error(`Unrecognized Trigger Poll "${value}". Use "30s", "2m", "1h", or a bare integer (minutes).`);
  }
  const n = parseInt(m[1], 10);
  const unit = (m[2] || 'm').toLowerCase();
  if (unit.startsWith('s')) return Math.max(n * 1000, MIN_POLL_MS);
  if (unit.startsWith('h')) return Math.max(n * 60 * 60 * 1000, MIN_POLL_MS);
  return Math.max(n * 60 * 1000, MIN_POLL_MS);
}

/**
 * Parse a timeout duration into milliseconds. Accepts "30m", "2h", "2d".
 * Unlike parsePollMs there is no default and no floor: the field is optional
 * at a higher level, so a present-but-garbage value must throw (fail-fast).
 */
export function parseDurationMs(value) {
  if (value == null || String(value).trim() === '') {
    throw new Error('parseDurationMs requires a value like "30m", "2h", or "2d".');
  }
  const m = String(value).trim().match(/^(\d+)\s*(m|min|mins?|minutes?|h|hr|hrs?|hours?|d|day|days?)$/i);
  if (!m) throw new Error(`Unrecognized duration "${value}". Use "30m", "2h", or "2d" (minimum unit is minutes).`);
  const n = parseInt(m[1], 10);
  const unit = m[2].toLowerCase();
  if (unit.startsWith('h')) return n * 60 * 60 * 1000;
  if (unit.startsWith('d')) return n * 24 * 60 * 60 * 1000;
  return n * 60 * 1000;
}

// Gmail operators whose match can change AFTER a message arrives. The trigger
// daemon only looks at Gmail when the google-all store has stored something new
// (docs/plans/2026-10-26-email-trigger-local-store.md); an old message that
// starts matching later (label added, starred, archived, aged) stores nothing
// new, so the trigger would never look. Refused rather than silently missed.
const NOT_WATCHABLE_OPERATOR = /(?:^|[\s(-])(label:|in:|is:(?:starred|important|read|snoozed|muted)\b|has:(?:userlabels|nouserlabels)\b|older_than:)/i;

/** Throws when a Trigger Match uses an operator the store change detector cannot watch. */
export function assertArrivalTimeQuery(query) {
  const m = String(query).match(NOT_WATCHABLE_OPERATOR);
  if (m) {
    throw new Error(
      `Trigger Match "${query}" uses "${m[1]}", which an email trigger cannot watch: it can start `
      + 'matching an OLD message, and triggers only look at Gmail when new mail arrives. '
      + 'Match on arrival-time facts instead (from:, to:, subject:, newer_than:, is:unread, has:attachment).',
    );
  }
}

/**
 * Parse the Trigger frontmatter into a config object, or null if no trigger.
 * Throws (fail-fast) when required fields for the declared type are missing.
 *
 * An optional waitpoint timeout (Trigger Timeout + On Timeout) can be attached
 * to either trigger type: if no event fires within the window, the named On
 * Timeout task is fired ("the email never arrived" branch).
 *
 * @param {string} content - raw task .md content
 * @returns {null | {type:'email', account, query, pollMs, timeoutMs?, onTimeout?} | {type:'webhook', token, timeoutMs?, onTimeout?}}
 */
export function parseTriggerConfig(content) {
  const rawType = parseTaskField(content, 'Trigger');
  if (!rawType) return null;
  const type = rawType.toLowerCase();

  let config;
  if (type === 'email') {
    const account = parseTaskField(content, 'Trigger Account');
    const query = parseTaskField(content, 'Trigger Match');
    if (!account) throw new Error('Trigger: email requires a "Trigger Account" field.');
    if (!query) throw new Error('Trigger: email requires a "Trigger Match" field (a Gmail query).');
    assertArrivalTimeQuery(query);
    const pollMs = parsePollMs(parseTaskField(content, 'Trigger Poll'));
    config = { type: 'email', account, query, pollMs };
  } else if (type === 'webhook') {
    const token = parseTaskField(content, 'Trigger Token');
    if (!token) throw new Error('Trigger: webhook requires a "Trigger Token" field.');
    config = { type: 'webhook', token };
  } else {
    throw new Error(`Unknown Trigger type "${rawType}". Supported: email, webhook.`);
  }

  const rawTimeout = parseTaskField(content, 'Trigger Timeout');
  if (rawTimeout) {
    const onTimeout = parseTaskField(content, 'On Timeout');
    if (!onTimeout) throw new Error('Trigger Timeout requires an "On Timeout" field (task to fire).');
    config.timeoutMs = parseDurationMs(rawTimeout);
    config.onTimeout = onTimeout;
  }
  return config;
}

/**
 * Dedup incoming events against a seen-id set. Messages without an id are
 * skipped (cannot be deduped). Returns the fresh (unseen) messages and the
 * next seen-id set, capped to the most recent `cap` ids.
 *
 * @param {Array<{id?:string}>} messages
 * @param {string[]} seenIds
 * @param {number} [cap=200]
 * @returns {{ fresh: Array, nextSeen: string[] }}
 */
export function selectNewEvents(messages, seenIds, cap = DEFAULT_SEEN_CAP) {
  const seen = new Set(seenIds);
  const fresh = [];
  for (const msg of messages || []) {
    if (!msg || !msg.id) continue;
    if (seen.has(msg.id)) continue;
    fresh.push(msg);
    seen.add(msg.id);
  }
  const nextSeen = [...seenIds, ...fresh.map(m => m.id)].slice(-cap);
  return { fresh, nextSeen };
}

/**
 * Path where the daemon writes (and the supervisor reads) a fired event's
 * payload. Trigger tasks have no Schedule, so their output dir is the stable
 * `TASKS/<base>_output` (not date-stamped).
 */
export function triggerInputPath(outputDir) {
  return path.join(outputDir, '_input', 'event.json');
}

/**
 * Read a fired trigger event and format it for injection into the agent's
 * prompt (mirrors task-chain.js loadDependencyOutput). Returns '' when absent.
 */
export function loadTriggerPayload(outputDir) {
  const evPath = triggerInputPath(outputDir);
  if (!fs.existsSync(evPath)) return '';
  let raw;
  try {
    raw = fs.readFileSync(evPath, 'utf8');
  } catch {
    return '';
  }
  let pretty = raw;
  try {
    pretty = JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    // not JSON -- inject raw text
  }
  return `\n\n## Trigger Event\nThis task fired because of the event below (also saved at _input/event.json):\n\`\`\`json\n${pretty}\n\`\`\`\n\n`;
}

/**
 * THE path of a trigger task's daemon state (seen mail ids, lastPoll, lastSeq, armedAt, lastFired):
 * `<memoryDir>/triggers/<task name, made file-safe>.state.json`. The trigger daemon reads and
 * writes it; the agent wake sync deletes it with the email wake task it belongs to.
 * @param {string} memoryDir @param {string} taskName e.g. "AGENTS/agent-x-email.md"
 */
export function triggerStatePath(memoryDir, taskName) {
  const safe = taskName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  return path.join(memoryDir, 'triggers', `${safe}.state.json`);
}
