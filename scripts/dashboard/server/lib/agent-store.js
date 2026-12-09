/**
 * agent-store -- on-disk store for the workspace agent chats.
 *
 * Each workspace can hold several "agent chats", and several may be live at
 * once (workspace-agent-manager.js keeps one runtime per chat; the rest are
 * resumable from here). A chat is a directory under `<workspaceDir>/.exsecai/agent/<chatId>/`
 * holding `chat.json` (the record) + `events.jsonl` (the append-only turn log).
 *
 * This module is PURE and RESTART-SAFE: every function reads/writes disk only and
 * holds no live process state. It mirrors thread-store.js (atomic json writes,
 * events.jsonl append, tmp-dir-friendly) so the two stores feel identical.
 */
import fs from 'fs';
import path from 'path';
import { ensureDir, atomicWrite, atomicWriteAsync, readJsonFile } from '../../../core/file-ops.js';
import { readJsonl, appendJsonl, parseJsonl } from '../../../core/jsonl.js';
import { firstUserPreview, EMPTY_CHAT_TITLE } from './chat-store.js';

const CHAT_ID_RE = /^ac-[a-z0-9-]{4,64}$/;

function agentRootOf(workspaceDir) {
  return path.join(workspaceDir, '.exsecai', 'agent');
}
/** Is `chatId` shaped like an agent chat id? (A caller can then answer "not found" rather than throw.) */
export const isValidAgentChatId = (chatId) => typeof chatId === 'string' && CHAT_ID_RE.test(chatId);
function chatDirOf(workspaceDir, chatId) {
  if (!CHAT_ID_RE.test(chatId)) throw new Error(`Invalid agent chat id: ${chatId}`);
  return path.join(agentRootOf(workspaceDir), chatId);
}
function chatJsonPath(workspaceDir, chatId) {
  return path.join(chatDirOf(workspaceDir, chatId), 'chat.json');
}
function generateId() {
  return `ac-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
/** Stable id for a message event (user/assistant) so the client + rewind can target it. */
function generateEventId() {
  return `am-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function writeChat(workspaceDir, chat) {
  ensureDir(chatDirOf(workspaceDir, chat.id));
  atomicWrite(chatJsonPath(workspaceDir, chat.id), JSON.stringify(chat, null, 2) + '\n');
}

/**
 * Create a new agent chat and write its chat.json.
 * @param {string} workspaceDir
 * @param {Object} fields
 * @param {string} [fields.title]
 * @param {string} fields.backend       backend name (e.g. 'pi' | 'claude-code')
 * @param {string|null} [fields.model]
 * @param {string|null} [fields.contextLevel]
 * @returns {Object} the chat record
 */
/**
 * The title every new chat gets until someone renames it. Exported so a reader
 * that must tell "never titled" from "titled" (the chat panel's projects route)
 * asks this module instead of keeping a copy of the string.
 */
export const DEFAULT_AGENT_CHAT_TITLE = 'Agent chat';

/**
 * A chat's title as every list reports it: the default title is UNTITLED (null,
 * as General's are), so the row is named by its first user message instead --
 * otherwise every row reads the same forever. The one copy, shared by the chat
 * panel's projects route (chat-kinds.js) and the workspace-agent socket's list
 * (workspace-agent-manager.js#listChats).
 * @param {string} title
 * @returns {string|null}
 */
export const agentChatTitle = (title) => (title === DEFAULT_AGENT_CHAT_TITLE ? null : title);

export function createAgentChat(workspaceDir, { title, backend, model = null, contextLevel = null } = {}) {
  if (!backend || typeof backend !== 'string') throw new Error('backend is required');
  const now = new Date().toISOString();
  const chat = {
    id: generateId(),
    title: (title && title.trim()) || DEFAULT_AGENT_CHAT_TITLE,
    backend,
    model,
    contextLevel,
    // Claude backend: the native session id captured on the first turn (used for
    // --resume). Null for Pi (which resumes via transcript). Persisted so a chat
    // survives a server restart.
    claudeSessionId: null,
    // Surfaced in the history panel and settable over the wire (see
    // updateAgentChat's allow-list). Default false so every new chat lands in
    // the ordinary list rather than pinned or hidden.
    pinned: false,
    archived: false,
    // null = follow the app-wide fast_mode_enabled; true/false force it for
    // THIS chat. Same tri-state the main chat stores (see core/fast-mode.js).
    fastOverride: null,
    createdAt: now,
    updatedAt: now,
  };
  writeChat(workspaceDir, chat);
  return chat;
}

export function readAgentChat(workspaceDir, chatId) {
  const p = chatJsonPath(workspaceDir, chatId);
  if (!fs.existsSync(p)) return null;
  return readJsonFile(p, null);
}

// Records written before pinned/archived existed have neither key. Defaulted
// on READ rather than migrated, so an old workspace needs no rewrite and a
// consumer never has to test for undefined.
const withRecordDefaults = (c) => ({ pinned: false, archived: false, fastOverride: null, ...c });

// Pinned first, then newest. Same ordering the main chat's history uses.
function byPinnedThenNewest(a, b) {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  return (b.createdAt || '').localeCompare(a.createdAt || '');
}

export function listAgentChats(workspaceDir) {
  const dir = agentRootOf(workspaceDir);
  if (!fs.existsSync(dir)) return [];
  const chats = [];
  for (const name of fs.readdirSync(dir)) {
    if (!CHAT_ID_RE.test(name)) continue;
    const c = readJsonFile(path.join(dir, name, 'chat.json'), null);
    if (c) chats.push(withRecordDefaults(c));
  }
  chats.sort(byPinnedThenNewest);
  return chats;
}

/**
 * `listAgentChats` without a synchronous filesystem call: the identical list
 * (test/agent-store-async.test.js). For the chat sidebar, which lists every
 * workspace's chats on each refresh (2026-10-07).
 * @param {string} workspaceDir
 */
export async function listAgentChatsAsync(workspaceDir) {
  const dir = agentRootOf(workspaceDir);
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const records = await Promise.all(names.filter((name) => CHAT_ID_RE.test(name)).map(async (name) => {
    // readJsonFile's meaning: missing or unparseable is null.
    try {
      return JSON.parse(await fs.promises.readFile(path.join(dir, name, 'chat.json'), 'utf8'));
    } catch {
      return null;
    }
  }));
  return records.filter(Boolean).map(withRecordDefaults).sort(byPinnedThenNewest);
}

/**
 * Delete a chat and everything under it (chat.json + events.jsonl).
 *
 * Returns false for an id that is not there -- a delete of something already
 * gone is the state the caller wanted, not an error. An id that is not a chat
 * id THROWS, because it is about to become a path segment.
 */
export function deleteAgentChat(workspaceDir, chatId) {
  if (!CHAT_ID_RE.test(String(chatId || ''))) {
    throw new Error(`invalid chat id: ${chatId}`);
  }
  const dir = chatDirOf(workspaceDir, chatId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/** `readAgentChat` without a synchronous filesystem call (request paths). Missing = null; unparseable throws. */
export async function readAgentChatAsync(workspaceDir, chatId) {
  let text;
  try {
    text = await fs.promises.readFile(chatJsonPath(workspaceDir, chatId), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(text);
}

/**
 * A cross-drive move that copied the chat but could not remove the original: the chat now exists
 * in BOTH workspaces. `chat` is the record in the target; the message names both folders.
 */
export class HalfDoneMoveError extends Error {
  constructor(message, chat) {
    super(message);
    this.name = 'HalfDoneMoveError';
    this.chat = chat;
  }
}

/**
 * Move a chat's folder (chat.json + events.jsonl) to another workspace, id unchanged.
 * Fails fast and overwrites nothing: an id that is not a chat id, a chat that is not in
 * `fromDir`, or a folder of that id already in `toDir` throws.
 *
 * ORDER, so that no failure leaves a chat that can go wrong later:
 *  1. The record is rewritten IN PLACE first: `claudeSessionId` cleared (Claude Code files a
 *     session under the folder it ran in, so the id cannot resume from another one; the next turn
 *     re-seeds from the transcript, workspace-agent-manager.js#_buildEntry) and `fromWorkspaceId`
 *     added to `movedFrom` (the workspaces whose ledger rows are this chat's,
 *     chat-kinds.js#chatRow). Both are harmless if the move then fails.
 *  2. The folder is renamed. Workspaces may sit on different drives (EXDEV): then it is copied
 *     and the original removed. A copy that fails removes the partial copy and rethrows -- the
 *     chat is still whole in the source. A removal that fails throws HalfDoneMoveError.
 * Async (a request path). `ops` is the test seam for the second drive.
 * @param {string} fromDir @param {string} toDir @param {string} chatId
 * @param {{ fromWorkspaceId?: string | null, ops?: Pick<typeof fs.promises, 'rename' | 'cp' | 'rm'> }} [opts]
 * @returns {Promise<object>} the moved chat record
 */
export async function moveAgentChat(fromDir, toDir, chatId, { fromWorkspaceId = null, ops = fs.promises } = {}) {
  const src = chatDirOf(fromDir, chatId);
  const dest = chatDirOf(toDir, chatId);
  const exists = (p) => fs.promises.access(p).then(() => true, () => false);
  const chat = await readAgentChatAsync(fromDir, chatId);
  if (!chat) throw new Error(`Agent chat not found: ${chatId}`);
  if (await exists(dest)) throw new Error(`The target workspace already has a chat ${chatId}; nothing was moved`);

  const movedFrom = fromWorkspaceId ? [...new Set([...(Array.isArray(chat.movedFrom) ? chat.movedFrom : []), fromWorkspaceId])] : chat.movedFrom;
  const next = { ...chat, claudeSessionId: null, ...(movedFrom ? { movedFrom } : {}) };
  await atomicWriteAsync(chatJsonPath(fromDir, chatId), JSON.stringify(next, null, 2) + '\n');

  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  try {
    await ops.rename(src, dest);
    return next;
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
  }
  try {
    await ops.cp(src, dest, { recursive: true, errorOnExist: true, force: false });
  } catch (e) {
    await fs.promises.rm(dest, { recursive: true, force: true });
    throw e;
  }
  try {
    await ops.rm(src, { recursive: true, force: true });
  } catch (e) {
    throw new HalfDoneMoveError(
      `The chat was copied to ${dest} but the original at ${src} could not be removed (${e.message}). `
      + 'It now exists in both workspaces: delete the original folder by hand.', next);
  }
  return next;
}

export function updateAgentChat(workspaceDir, chatId, patch) {
  const existing = readAgentChat(workspaceDir, chatId);
  if (!existing) throw new Error(`Agent chat not found: ${chatId}`);
  const allowedKeys = ['title', 'backend', 'model', 'contextLevel', 'claudeSessionId', 'pinned', 'archived', 'fastOverride'];
  const next = { ...existing };
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
  }
  // A title only ever arrives here as the owner's rename (the chat panel and the
  // workspace socket), so it is the owner's -- even one equal to the default title,
  // which lib/chat-auto-title.js must then never replace.
  if (Object.prototype.hasOwnProperty.call(patch, 'title')) next.titleSource = 'user';
  next.updatedAt = new Date().toISOString();
  writeChat(workspaceDir, next);
  return next;
}

/**
 * Give an UNTITLED agent chat its auto-title (lib/chat-auto-title.js), with
 * `titleSource: 'auto-llm'`. Check-and-set: written only while the chat still
 * carries DEFAULT_AGENT_CHAT_TITLE, so a rename made meanwhile always wins.
 * Returns the written record, or null when it was not written (renamed, deleted).
 * `updatedAt` is left alone: a title is not activity, and moving it would
 * reorder the navigator and the Active group.
 */
export function setAgentAutoTitle(workspaceDir, chatId, title) {
  const existing = readAgentChat(workspaceDir, chatId);
  if (!existing || agentChatTitle(existing.title) !== null || existing.titleSource === 'user') return null;
  const next = { ...existing, title, titleSource: 'auto-llm' };
  writeChat(workspaceDir, next);
  return next;
}

export function appendAgentEvent(workspaceDir, chatId, event) {
  const dir = chatDirOf(workspaceDir, chatId);
  if (!fs.existsSync(dir)) throw new Error(`Agent chat not found: ${chatId}`);
  const stamped = { ...event, ts: new Date().toISOString() };
  // user/assistant messages carry a stable id so the client can target them (and
  // rewind can locate the exact prompt). Honor a caller-provided id; else mint one.
  const isMessage = event.type === 'user_message' || event.type === 'assistant_message';
  if (isMessage) {
    stamped.id = event.id || generateEventId();
  }
  appendJsonl(path.join(dir, 'events.jsonl'), stamped);
  // updatedAt = LAST ACTIVITY: a message moves it, so ages, the navigator's Active
  // group and Ctrl+K recency track the conversation. Tool events do not -- they
  // would rewrite chat.json on every streaming step.
  if (isMessage) {
    const chat = readAgentChat(workspaceDir, chatId);
    if (!chat) throw new Error(`Agent chat not found: ${chatId}`);
    writeChat(workspaceDir, { ...chat, updatedAt: stamped.ts });
  }
  return stamped;
}

export function readAgentEvents(workspaceDir, chatId) {
  return readJsonl(path.join(chatDirOf(workspaceDir, chatId), 'events.jsonl'));
}

/**
 * Rebuild a {role,content}[] conversation transcript from events.jsonl.
 * Maps user_message -> {role:'user'} and assistant_message -> {role:'assistant'};
 * an `activity` line attaches its record to the message its `forId` names; tool/
 * status (or any other) lines are ignored. Restart-safe (reads disk only).
 * Returns [] when the chat is missing.
 *
 * `includeErrors` adds each persisted `error` line as a {role:'system'} row. It
 * is for the DISPLAYED history only: the same transcript seeds the next model
 * session, and a failed turn's error is not something the model said.
 */
export function buildAgentTranscript(workspaceDir, chatId, { includeErrors = false } = {}) {
  if (!readAgentChat(workspaceDir, chatId)) return [];
  return transcriptFromEvents(readAgentEvents(workspaceDir, chatId), { includeErrors });
}

/** The transcript rule, over already-read events (see buildAgentTranscript). */
function transcriptFromEvents(events, { includeErrors = false } = {}) {
  const out = [];
  for (const e of events) {
    if (includeErrors && e.type === 'error') {
      out.push({ role: 'system', content: e.text || '' });
    } else if (e.type === 'user_message') {
      out.push({ id: e.id, role: 'user', content: e.text || '' });
    } else if (e.type === 'assistant_message') {
      out.push({ id: e.id, role: 'assistant', content: e.text || '' });
    } else if (e.type === 'activity' && e.record) {
      // A run's saved activity names the assistant message it belongs to
      // (workspace-agent-manager.js#_saveRunActivity); it is never a message itself.
      const target = out.findLast((m) => m.id === e.forId);
      if (target) target.activity = e.record;
    }
  }
  return out;
}

/** events.jsonl path -> { stamp: "mtimeMs:size", summary } (see agentChatSummaryAsync). */
const summaryCache = new Map();

/**
 * The two facts the chat sidebar shows per workspace chat -- `preview` (the
 * first user message, by chat-store's rule) and `messageCount` (user +
 * assistant) -- from the chat's event log, without a synchronous read and
 * WITHOUT RE-READING an unchanged log: cached by the log's (mtimeMs, size), so
 * any append is a miss. Live: 10.5 MB across 119 chats was re-read on every
 * sidebar refresh (2026-10-07). For a chat that exists (the caller listed it);
 * a chat with no log yet has an empty transcript.
 * @returns {Promise<{ preview: string|null, messageCount: number }>}
 */
export async function agentChatSummaryAsync(workspaceDir, chatId) {
  const eventsPath = path.join(chatDirOf(workspaceDir, chatId), 'events.jsonl');
  let stat = null;
  try {
    stat = await fs.promises.stat(eventsPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : 'none';
  const cached = summaryCache.get(eventsPath);
  if (cached && cached.stamp === stamp) return cached.summary;
  const transcript = transcriptFromEvents(stat ? parseJsonl(await fs.promises.readFile(eventsPath, 'utf8')) : []);
  const summary = { preview: firstUserPreview(transcript), messageCount: transcript.length };
  summaryCache.set(eventsPath, { stamp, summary });
  return summary;
}

/** Load a chat + its events and locate a message by id (shared by rewind/fork). */
function locateAgentMessage(workspaceDir, chatId, messageId) {
  const chat = readAgentChat(workspaceDir, chatId);
  if (!chat) throw new Error(`Agent chat not found: ${chatId}`);
  const events = readAgentEvents(workspaceDir, chatId);
  const idx = events.findIndex(e => e.id === messageId);
  if (idx < 0) throw new Error(`Message not found in agent chat ${chatId}: ${messageId}`);
  return { chat, events, idx };
}

/** Create a new chat inheriting `source`'s metadata and copy `events` into its log. */
function branchAgentChat(workspaceDir, source, title, events) {
  const branch = createAgentChat(workspaceDir, {
    title: title.slice(0, 80),
    backend: source.backend,
    model: source.model || null,
    contextLevel: source.contextLevel || null,
  });
  const eventsPath = path.join(chatDirOf(workspaceDir, branch.id), 'events.jsonl');
  for (const e of events) appendJsonl(eventsPath, e);
  return branch;
}

/** Where a chat keeps what its last rewind removed: { keptCount, events }. */
function rewindUndoPath(workspaceDir, chatId) {
  return path.join(chatDirOf(workspaceDir, chatId), 'rewind-undo.json');
}

/**
 * The chat's rewind undo record { keptCount, events }, or null when it has none
 * (never rewound, or already undone -- undo writes null rather than deleting).
 */
function readRewindUndo(workspaceDir, chatId) {
  const undo = readJsonFile(rewindUndoPath(workspaceDir, chatId), null);
  return undo && Array.isArray(undo.events) ? undo : null;
}

/** Atomically rewrite a chat's events.jsonl (tmp-then-rename: a crash never leaves a partial log). */
function writeAgentEvents(workspaceDir, chatId, events) {
  const p = path.join(chatDirOf(workspaceDir, chatId), 'events.jsonl');
  atomicWrite(p, events.map(e => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''));
}

/**
 * Rewind an agent chat at a user message, IN PLACE: drop that prompt and
 * everything after it (interleaved tool lines included). No other chat is made
 * (owner, 2026-10-28: each rewind used to write a "Branch from ..." copy). The
 * removed events go to `rewind-undo.json` so `undoAgentRewind` can put them back;
 * a rewind while the previous one is still undoable folds the older removal in.
 * Restart-safe / pure (disk only).
 *
 * @returns {{ current: Object, rewoundPrompt: string }}
 */
export function rewindAgentChat(workspaceDir, chatId, messageId) {
  const { chat, events, idx } = locateAgentMessage(workspaceDir, chatId, messageId);
  const target = events[idx];
  if (target.type !== 'user_message') {
    throw new Error(`Rewind target must be a user message, got type=${target.type}`);
  }
  // The previous rewind's removal is folded in only while it is still undoable.
  const prev = readRewindUndo(workspaceDir, chatId);
  const earlier = prev && prev.keptCount === events.length ? prev.events : [];
  atomicWrite(rewindUndoPath(workspaceDir, chatId),
    JSON.stringify({ keptCount: idx, events: [...events.slice(idx), ...earlier] }) + '\n');
  writeAgentEvents(workspaceDir, chatId, events.slice(0, idx));
  return { current: chat, rewoundPrompt: target.text || '' };
}

/**
 * Undo the chat's last rewind: append the removed events back. Refused when
 * there is none, or when events were added since (the tail would no longer
 * follow on from what was kept).
 */
export function undoAgentRewind(workspaceDir, chatId) {
  const events = readAgentEvents(workspaceDir, chatId);
  const undo = readRewindUndo(workspaceDir, chatId);
  if (!undo) throw new Error('Nothing to undo: this chat has no rewind to undo');
  if (undo.keptCount !== events.length) throw new Error('Cannot undo the rewind: messages were added to the chat since');
  writeAgentEvents(workspaceDir, chatId, [...events, ...undo.events]);
  atomicWrite(rewindUndoPath(workspaceDir, chatId), 'null\n');
}

/**
 * Fork an agent chat from a message: a new chat holding the events up to the
 * target AND the reply to it -- everything before the next user message (parity
 * with the main chat's fork). The original is untouched. Returns the new chat record.
 */
export function forkAgentChat(workspaceDir, chatId, messageId) {
  const { chat, events, idx } = locateAgentMessage(workspaceDir, chatId, messageId);
  const next = events.findIndex((e, i) => i > idx && e.type === 'user_message');
  return branchAgentChat(workspaceDir, chat, `Fork of ${agentChatTitle(chat.title) || EMPTY_CHAT_TITLE}`, events.slice(0, next < 0 ? events.length : next));
}
