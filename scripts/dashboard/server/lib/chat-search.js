/**
 * chat-search.js -- full-text search over every chat's messages (plan
 * 2026-10-29-chat-ux-improvements.md, item K). Read-only; backs GET /api/chat-search.
 *
 * Scans General chats (`CHAT-SESSIONS/<id>.json`, `messages[]` with string `content`)
 * and every workspace's agent chats (`<dir>/.exsecai/agent/<chatId>/chat.json` +
 * `events.jsonl`, `user_message` / `assistant_message` events with `text`) with
 * `fs/promises`. The live corpus is a few MB, so each query is a direct scan -- no index.
 *
 * Matching: the query is lowercased and split on whitespace; a message (or a title)
 * is a hit when it contains EVERY word, case-insensitively. Words co-occur in one
 * message; they are not spread across a chat. Tool, status and error events are not
 * searched. A chat's row carries its NEWEST matching message (snippet ~140 chars
 * around the earliest query word in it, matchedAt = that message's time); a chat
 * whose only hit is its title gets the title as the snippet and its updatedAt.
 *
 * FAIL LOUDLY: a chat file that cannot be read or parsed throws (naming the file) and
 * the route answers 500 -- an unreadable store is never an empty result. Only
 * ENOENT is tolerated (a chat deleted between the directory read and the file read,
 * a workspace with no agent folder or whose directory is gone).
 */
import fs from 'fs';
import path from 'path';
import { ServiceError } from '../../../core/service-error.js';
import { parseJsonl } from '../../../core/jsonl.js';
import { isValidId } from './chat-store.js';
import { isValidAgentChatId, agentChatTitle } from './agent-store.js';
import { GENERAL_PROJECT_ID } from './chat-kinds.js';

export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEFAULT_LIMIT = 30;
export const SEARCH_MAX_LIMIT = 100;
const SNIPPET_CHARS = 140;
const SNIPPET_LEAD = 40;

// chat-kinds.js keeps General's display name private; the projects route reports the same word.
const GENERAL_PROJECT_NAME = 'General';

/** A query that cannot be searched (400). */
export class ChatSearchQueryError extends ServiceError {
  /** @param {string} message */
  constructor(message) { super(message, 400); }
}

/**
 * The query's words: lowercased, split on whitespace.
 * @param {unknown} q
 * @returns {string[]}
 */
export function parseQuery(q) {
  const text = typeof q === 'string' ? q.trim().toLowerCase() : '';
  if (text.length < SEARCH_MIN_CHARS) {
    throw new ChatSearchQueryError(`q must be at least ${SEARCH_MIN_CHARS} characters`);
  }
  return text.split(/\s+/);
}

/** Does `lowered` contain every word? */
const hasAll = (lowered, words) => words.every((w) => lowered.includes(w));

/** ~140 characters of `text` around the earliest query word in it, whitespace collapsed. */
function snippetOf(text, words) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lowered = flat.toLowerCase();
  const at = Math.min(...words.map((w) => lowered.indexOf(w)).filter((i) => i >= 0));
  const start = Math.max(0, Math.min(at - SNIPPET_LEAD, flat.length - SNIPPET_CHARS));
  const end = Math.min(flat.length, start + SNIPPET_CHARS);
  return (start > 0 ? '...' : '') + flat.slice(start, end) + (end < flat.length ? '...' : '');
}

/** An epoch-ms number or an ISO string as epoch ms; null when neither. */
function toMs(t) {
  if (typeof t === 'number' && Number.isFinite(t)) return t;
  if (typeof t === 'string') { const ms = Date.parse(t); return Number.isNaN(ms) ? null : ms; }
  return null;
}

/**
 * One chat's hit, or null.
 * @param {string[]} words
 * @param {{ title: string|null, updatedAtMs: number, messages: Array<{ text: string, atMs: number|null }> }} chat
 *   messages in conversation order
 * @returns {{ snippet: string, matchedAtMs: number }|null}
 */
function matchChat(words, { title, updatedAtMs, messages }) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (hasAll(m.text.toLowerCase(), words)) {
      return { snippet: snippetOf(m.text, words), matchedAtMs: m.atMs ?? updatedAtMs };
    }
  }
  if (title && hasAll(title.toLowerCase(), words)) return { snippet: title, matchedAtMs: updatedAtMs };
  return null;
}

/** Text of `file`, or null when it is gone (ENOENT). Any other failure throws. */
async function readTextOrNull(file) {
  try {
    return await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Names in `dir`, or [] when it does not exist. Any other failure throws. */
async function readdirOrEmpty(dir) {
  try {
    return await fs.promises.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** JSON.parse that names the file it failed on. */
function parseJsonFile(text, file) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`chat search: cannot parse ${file}: ${err.message}`);
  }
}

/** General chats of the data root. */
async function searchGeneral(dataRoot, words) {
  const dir = path.join(dataRoot, 'CHAT-SESSIONS');
  const names = (await readdirOrEmpty(dir)).filter((f) => f.endsWith('.json') && isValidId(f.slice(0, -5)));
  const hits = await Promise.all(names.map(async (name) => {
    const file = path.join(dir, name);
    const text = await readTextOrNull(file);
    if (text === null) return null;
    const raw = parseJsonFile(text, file);
    const updatedAtMs = toMs(raw.updatedAt) ?? toMs(raw.createdAt) ?? 0;
    const messages = (Array.isArray(raw.messages) ? raw.messages : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .map((m) => ({ text: m.content, atMs: toMs(m.timestamp) }));
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title : null;
    const hit = matchChat(words, { title, updatedAtMs, messages });
    if (!hit) return null;
    const id = name.slice(0, -5);
    return {
      projectId: GENERAL_PROJECT_ID, projectName: GENERAL_PROJECT_NAME, chatId: id, title,
      harness: raw.backend === 'claude-code' ? 'claude-code' : 'pi', archived: !!raw.archived, ...hit,
    };
  }));
  return hits.filter(Boolean);
}

/** One workspace's agent chats. A workspace with no agent folder contributes nothing. */
async function searchWorkspace(ws, words) {
  if (!ws?.directory) return [];
  const root = path.join(ws.directory, '.exsecai', 'agent');
  const names = (await readdirOrEmpty(root)).filter(isValidAgentChatId);
  const hits = await Promise.all(names.map(async (chatId) => {
    const recordFile = path.join(root, chatId, 'chat.json');
    const recordText = await readTextOrNull(recordFile);
    if (recordText === null) return null;
    const record = parseJsonFile(recordText, recordFile);
    const eventsText = await readTextOrNull(path.join(root, chatId, 'events.jsonl'));
    const messages = parseJsonl(eventsText ?? '')
      .filter((e) => (e.type === 'user_message' || e.type === 'assistant_message') && typeof e.text === 'string')
      .map((e) => ({ text: e.text, atMs: toMs(e.ts) }));
    const title = agentChatTitle(typeof record.title === 'string' ? record.title : null);
    const hit = matchChat(words, { title, updatedAtMs: toMs(record.updatedAt) ?? toMs(record.createdAt) ?? 0, messages });
    if (!hit) return null;
    return {
      projectId: ws.id, projectName: ws.name, chatId, title,
      harness: record.backend, archived: !!record.archived, ...hit,
    };
  }));
  return hits.filter(Boolean);
}

/**
 * @param {object} p
 * @param {string} p.dataRoot the data root (General's CHAT-SESSIONS live under it)
 * @param {Array<{ id: string, name: string, directory: string }>} p.workspaces the workspace registry's list
 * @param {unknown} p.q the raw query (ChatSearchQueryError when under 2 characters)
 * @param {number} [p.limit] 1..100, default 30 (RangeError otherwise)
 * @returns {Promise<Array<{ chatKey: string, projectId: string, projectName: string, chatId: string,
 *   title: string|null, harness: string, snippet: string, matchedAt: string, archived: boolean }>>}
 *   newest match first
 */
export async function searchChats({ dataRoot, workspaces, q, limit = SEARCH_DEFAULT_LIMIT } = {}) {
  if (!dataRoot) throw new Error('searchChats requires { dataRoot }');
  if (!Array.isArray(workspaces)) throw new Error('searchChats requires { workspaces } (the workspace list)');
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT) {
    throw new RangeError(`limit must be a whole number from 1 to ${SEARCH_MAX_LIMIT}, got ${JSON.stringify(limit)}`);
  }
  const words = parseQuery(q);
  const groups = await Promise.all([
    searchGeneral(dataRoot, words),
    ...workspaces.map((ws) => searchWorkspace(ws, words)),
  ]);
  return groups.flat()
    .sort((a, b) => b.matchedAtMs - a.matchedAtMs)
    .slice(0, limit)
    .map(({ matchedAtMs, ...row }) => ({
      chatKey: `${row.projectId}/${row.chatId}`,
      ...row,
      matchedAt: new Date(matchedAtMs).toISOString(),
    }));
}
