/**
 * fleet-view.js -- every chat across every project, one row each, for the General
 * Manager (plan docs/plans/2026-10-21-general-manager.md, step A2).
 *
 * Built ONLY from the chat-kind adapters (lib/chat-kinds.js): `list` for the rows,
 * `tail` for the last few things said. Nothing here reads a store or names a
 * harness, so a new kind or harness needs no edit here.
 *
 * A row:
 *   { key, kind, projectId, projectName, chatId, title, backend, model, state,
 *     startedAt, lastAction, errorText, updatedAt, messageCount, costUsd, active,
 *     needsYou, tail }
 *
 *  - `key` is `<projectId>/<chatId>`, the chat-activity key (chat-activity.js#chatKey).
 *  - `title` is the chat's title, else its first user message (how the navigator
 *    names an untitled chat), cut to TITLE_MAX.
 *  - `state` is the live chat-activity state (running | queued | error | unread),
 *    else `idle` -- or `unknown` while the server is under RESTART_UNKNOWN_MS old,
 *    because activity is held in memory and a restart forgets it.
 *  - `active` = running, or `updatedAt` within core RECENT_ACTIVE_WINDOW_MS (the
 *    navigator's Active group rule).
 *  - `needsYou` is a HEURISTIC ("probably waiting on you"): the last thing said is
 *    the assistant's, it ends with a question mark, nothing is running or queued,
 *    and the chat has been quiet for over NEEDS_YOU_IDLE_MS. It is judged for
 *    ACTIVE chats only, so the tail reads stay bounded by the active set rather
 *    than by every chat ever made.
 *  - `tail`: the last `tail` messages (adapter tail, end-kept, TAIL_CHARS each).
 *
 * Archived chats are never rows. Order: needsYou, error, running, queued, then the
 * rest newest first; at most FLEET_ROW_CAP rows, the remainder counted in `omitted`.
 */
import { RECENT_ACTIVE_WINDOW_MS } from '../../../core/chat-activity-window.js';
import { ServiceError } from '../../../core/service-error.js';
import { chatKey } from './chat-activity.js';
import { TAIL_MAX_LAST } from './chat-kinds.js';

export const FLEET_ROW_CAP = 40;
export const RESTART_UNKNOWN_MS = 5 * 60 * 1000;
export const NEEDS_YOU_IDLE_MS = 10 * 60 * 1000;
export const OVERVIEW_TAIL_DEFAULT = 2;
export const TAIL_CHARS = 300;
export const FLEET_SCOPES = Object.freeze(['active', 'all']);
const TITLE_MAX = 80;

/** A fleet query the caller got wrong (unknown project, bad bound). Routes answer its status. */
export class FleetQueryError extends ServiceError {}

/**
 * The needs-you sign on a chat's last message: the assistant's, ending with a
 * question mark. Shared with lib/fleet-updates.js.
 * @param {{ role: string, content: string }|undefined} last
 */
export const asksOwner = (last) => !!last && last.role === 'assistant' && last.content.trimEnd().endsWith('?');

/** Sort rank: lower first. needsYou outranks the live state. */
const rank = (row) => {
  if (row.needsYou) return 0;
  if (row.state === 'error') return 1;
  if (row.state === 'running') return 2;
  if (row.state === 'queued') return 3;
  return 4;
};

/**
 * @param {object} p
 * @param {Record<string, {list: Function, tail: Function}>} p.kinds the chat-kind adapters, by kind
 * @param {{chats: Record<string, object>}} p.activity a chat-activity snapshot (computeChatActivity)
 * @param {Map<string, number>} p.costTotals the ledger projection's chatCostTotals()
 * @param {number} p.now epoch ms
 * @param {number} p.bootedAt epoch ms the server started (activity is in memory since then)
 * @param {'active'|'all'} [p.scope]
 * @param {string|null} [p.project] a project id, or its name (case-insensitive)
 * @param {number|null} [p.since] epoch ms: only chats with updatedAt >= since
 * @param {string|null} [p.exclude] a row key to leave out (the caller's own chat)
 * @param {number} [p.tail] messages per row, 0..TAIL_MAX_LAST
 */
export async function fleetRows({
  kinds, activity, costTotals, now, bootedAt,
  scope = 'active', project = null, since = null, exclude = null, tail = OVERVIEW_TAIL_DEFAULT,
}) {
  if (!kinds || Object.keys(kinds).length === 0) throw new Error('fleetRows requires { kinds } (lib/chat-kinds.js adapters)');
  if (!activity || typeof activity.chats !== 'object') throw new Error('fleetRows requires { activity } (a chat-activity snapshot)');
  if (!(costTotals instanceof Map)) throw new Error('fleetRows requires { costTotals } (a Map)');
  if (!Number.isFinite(now) || !Number.isFinite(bootedAt)) throw new Error('fleetRows requires numeric { now, bootedAt }');
  if (!FLEET_SCOPES.includes(scope)) throw new FleetQueryError(`scope must be one of ${FLEET_SCOPES.join(', ')}, got ${JSON.stringify(scope)}`, 400);
  if (!Number.isInteger(tail) || tail < 0 || tail > TAIL_MAX_LAST) {
    throw new FleetQueryError(`tail must be a whole number from 0 to ${TAIL_MAX_LAST}, got ${JSON.stringify(tail)}`, 400);
  }
  if (since !== null && !Number.isFinite(since)) throw new FleetQueryError(`since must be a time, got ${JSON.stringify(since)}`, 400);

  let projects = (await Promise.all(Object.values(kinds).map((k) => k.list({ costTotals })))).flat();
  if (project !== null) {
    const want = String(project).toLowerCase();
    const hit = projects.filter((p) => p.id === project || String(p.name).toLowerCase() === want);
    if (hit.length === 0) {
      throw new FleetQueryError(`unknown project ${JSON.stringify(project)} (known: ${projects.map((p) => p.name).join(', ')})`, 404);
    }
    projects = hit;
  }
  const stateUnknown = now - bootedAt < RESTART_UNKNOWN_MS;

  const candidates = [];
  for (const p of projects) {
    for (const c of p.chats) {
      if (c.archived) continue;
      // An agent's chats run on the main chat pool: their live state is General's (chat-kinds.js).
      const key = chatKey(kinds[p.kind]?.activityProjectId ?? p.id, c.id);
      if (key === exclude) continue;
      const updatedAt = Date.parse(c.updatedAt);
      if (since !== null && updatedAt < since) continue;
      const live = activity.chats[key];
      const state = live ? live.state : (stateUnknown ? 'unknown' : 'idle');
      const active = state === 'running' || now - updatedAt <= RECENT_ACTIVE_WINDOW_MS;
      if (scope === 'active' && !active) continue;
      const name = c.title || c.preview || null;
      candidates.push({
        key,
        kind: p.kind,
        projectId: p.id,
        projectName: p.name,
        chatId: c.id,
        title: name && name.length > TITLE_MAX ? `${name.slice(0, TITLE_MAX - 3)}...` : name,
        backend: c.backend,
        model: c.model ?? null,
        state,
        startedAt: live?.startedAt ?? null,
        lastAction: live?.lastAction ?? null,
        errorText: live?.errorText ?? null,
        updatedAt: c.updatedAt,
        messageCount: c.messageCount ?? null,
        costUsd: c.costUsd ?? null,
        active,
        needsYou: false,
      });
    }
  }

  const tails = new Map();
  const readTail = (row) => {
    if (!tails.has(row.key)) {
      const t = kinds[row.kind].tail({ projectId: row.projectId, chatId: row.chatId },
        { last: Math.max(tail, 1), maxChars: TAIL_CHARS, keepEnd: true });
      tails.set(row.key, t.messages);
    }
    return tails.get(row.key);
  };

  for (const row of candidates) {
    if (!row.active || row.state === 'running' || row.state === 'queued') continue;
    if (now - Date.parse(row.updatedAt) <= NEEDS_YOU_IDLE_MS) continue;
    row.needsYou = asksOwner(readTail(row).at(-1));
  }

  candidates.sort((a, b) => rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const rows = candidates.slice(0, FLEET_ROW_CAP).map((row) => ({ ...row, tail: tail > 0 ? readTail(row).slice(-tail) : [] }));

  return {
    asOf: now,
    bootedAt,
    stateUnknown,
    rows,
    omitted: candidates.length - rows.length,
    errors: projects.filter((p) => p.error).map((p) => ({ projectId: p.id, projectName: p.name, error: p.error })),
  };
}
