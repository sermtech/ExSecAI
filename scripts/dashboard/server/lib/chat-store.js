/**
 * Chat session disk store.
 *
 * One JSON file per chat. Single source of truth for the dashboard's chat
 * history + rewind/fork feature.
 *
 * LOCATION RULE (`homeOf`, the one place that maps (data root, id) to a file): a
 * General chat is CHAT-SESSIONS/<id>.json; an AGENT chat (agents-as-individuals plan,
 * step 19) is AGENTS/<slug>/chats/<id>.json, so copying a pack folder carries its chats.
 * Ids are the same shape for both (`chat-<ts>-<rand>`) and carry no agent: an id is
 * found by looking in CHAT-SESSIONS and in every pack's chats dir. The answer is
 * cached per (root, id) and re-checked against the disk on every use. An id found in
 * two places throws on a COLD lookup: there is no "first one wins". A cached hit whose file
 * still exists is trusted, so a copy dropped into a second pack after the first lookup is
 * caught on the next cold lookup (a restart, or the cached file going away).
 *
 * Fail-fast philosophy: disk errors surface to callers; no silent
 * fallbacks that drop history.
 */
import fs from 'fs';
import path from 'path';
import { atomicWrite, readJsonFile, ensureDir } from '../../../core/file-ops.js';
import { agentFile, chatsDir as packChatsDir } from '../../../core/agent-pack.js';
import { slugProblem } from '../../../core/agent-pack-validate.js';

const DIR_NAME = 'CHAT-SESSIONS';
const AGENTS_DIR_NAME = 'AGENTS';
const ID_PREFIX = 'chat-';

/** What the server calls a chat nobody has named, the client's word too
 *  (`components/chat/nav/nav-model.ts#EMPTY_CHAT_TITLE`, chat UX plan F). */
export const EMPTY_CHAT_TITLE = 'New chat';

function chatsDir(projectRoot) {
  const dir = path.join(projectRoot, DIR_NAME);
  ensureDir(dir);
  return dir;
}

const fileExists = (file) => fs.existsSync(file);

const agentsDirOf = (projectRoot) => path.join(projectRoot, AGENTS_DIR_NAME);

/** The file a chat of this home lives at: `slug` null = General. */
function fileFor(projectRoot, id, slug) {
  return slug
    ? path.join(packChatsDir(agentsDirOf(projectRoot), slug), id + '.json')
    : path.join(projectRoot, DIR_NAME, id + '.json');
}

/** Slugs of the pack folders (agent-pack.js#listPacks's rule, in sync form: chat-store is sync). */
function packSlugs(projectRoot) {
  let entries;
  try {
    entries = fs.readdirSync(agentsDirOf(projectRoot), { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  return entries.filter((d) => d.isDirectory() && slugProblem(d.name) === null).map((d) => d.name);
}

/** `<root>\0<id>` -> the home found last time: a pack slug, or '' for General. */
const homeCache = new Map();
const cacheKeyOf = (projectRoot, id) => projectRoot + '\0' + id;

/**
 * THE location rule: where chat `id` lives -- `{ file, slug }` (slug null = General) --
 * or null when no file has it. Throws when the id is found in more than one place.
 */
function homeOf(projectRoot, id) {
  if (!isValidId(id)) throw new Error(`Invalid chat id: ${id}`);
  const cacheKey = cacheKeyOf(projectRoot, id);
  const cached = homeCache.get(cacheKey);
  if (cached !== undefined) {
    const file = fileFor(projectRoot, id, cached);
    if (fileExists(file)) return { file, slug: cached || null };
    homeCache.delete(cacheKey);
  }
  const found = [];
  const generalFile = fileFor(projectRoot, id, null);
  if (fileExists(generalFile)) found.push({ file: generalFile, slug: null });
  for (const slug of packSlugs(projectRoot)) {
    const file = fileFor(projectRoot, id, slug);
    if (fileExists(file)) found.push({ file, slug });
  }
  if (found.length > 1) {
    throw new Error(`Chat id ${id} exists in more than one place: ${found.map((f) => f.file).join(', ')}`);
  }
  if (found.length === 0) return null;
  homeCache.set(cacheKey, found[0].slug || '');
  return found[0];
}

/** The pack slug an agent chat lives in, or null for a General chat. Throws on an unknown chat. */
export function chatPackOf(projectRoot, id) {
  const home = homeOf(projectRoot, id);
  if (!home) throw new Error(`Chat not found: ${id}`);
  return home.slug;
}

export function isValidId(id) {
  return typeof id === 'string' && /^chat-[0-9]+-[a-z0-9]{4,12}$/.test(id);
}

export function newChatId() {
  return ID_PREFIX + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

/** Normalize + fill optional fields so callers get a predictable shape. */
function normalize(chat, id) {
  return {
    id: chat.id || id,
    title: chat.title ?? null,
    titleSource: chat.titleSource || 'placeholder',
    createdAt: chat.createdAt || Date.now(),
    updatedAt: chat.updatedAt || chat.createdAt || Date.now(),
    pinned: !!chat.pinned,
    archived: !!chat.archived,
    parentChatId: chat.parentChatId || null,
    parentMessageId: chat.parentMessageId || null,
    piSdkSessionId: chat.piSdkSessionId || null,
    // Backend that owns this conversation. Each chat is single-backend for its
    // lifetime (mirrors the workspace agent): 'pi' (in-process Pi SDK, default)
    // or 'claude-code' (local `claude` CLI). claudeSessionId is the native
    // Claude session_id captured on the first turn, used for --resume on reopen
    // (the Claude analog of Pi's transcript re-seed). Both default for old files.
    backend: chat.backend === 'claude-code' ? 'claude-code' : 'pi',
    claudeSessionId: chat.claudeSessionId || null,
    // The chat's OWN model (owner, 2026-10-21), on either lane, written by
    // ChatSessionManager#_saveOwnModel; null = the lane's global default
    // (`chat_claude_model` / `chat_model_override`). Chats from before then read null.
    model: typeof chat.model === 'string' && chat.model.trim() ? chat.model : null,
    // Per-chat Fast-mode override. Tri-state: null = inherit the global
    // fast_mode_enabled setting; true/false force fast mode on/off for this
    // chat, winning over the global both ways. Anything else normalizes to null.
    fastOverride: chat.fastOverride === true || chat.fastOverride === false ? chat.fastOverride : null,
    // The agent role the chat was set to (`set_agent`, routes/realtime/chat.js), else
    // null. Persisted so a chat's role is known without reading its history: it is how
    // a chat is identified as the General Manager (lib/general-manager.js).
    agent: typeof chat.agent === 'string' && chat.agent.trim() ? chat.agent : null,
    messages: Array.isArray(chat.messages) ? chat.messages : [],
    // What the last rewind removed, so Undo can put it back IN THIS CHAT:
    // { keptCount, messages } (rewindChat / undoRewind). null = nothing to undo.
    rewindUndo: isRewindUndo(chat.rewindUndo) ? chat.rewindUndo : null,
  };
}

function isRewindUndo(u) {
  return !!u && Number.isInteger(u.keptCount) && Array.isArray(u.messages);
}

/** Whether `chat`'s rewind can still be undone: nothing was added since it. */
function undoIsLive(chat) {
  return !!chat.rewindUndo && chat.messages.length === chat.rewindUndo.keptCount;
}

/** Returns chat JSON or null if not found. */
export function loadChat(projectRoot, id) {
  const home = homeOf(projectRoot, id);
  if (!home) return null;
  const raw = readJsonFile(home.file, null);
  if (!raw) return null;
  return normalize(raw, id);
}

/**
 * Writes an EXISTING chat atomically. A chat whose file is gone was deleted, and is
 * refused with code CHAT_NOT_FOUND rather than written back: a reply finishing after
 * a delete used to re-create the file. New chats go through createChat.
 */
export function saveChat(projectRoot, chat) {
  if (!chat || !chat.id) throw new Error('saveChat: chat.id required');
  const home = homeOf(projectRoot, chat.id);
  if (!home) {
    throw Object.assign(new Error(`saveChat: chat ${chat.id} does not exist (deleted?)`), { code: 'CHAT_NOT_FOUND' });
  }
  const norm = normalize(chat, chat.id);
  norm.updatedAt = Date.now();
  atomicWrite(home.file, JSON.stringify(norm, null, 2) + '\n');
  return norm;
}

/**
 * Creates a new chat file with minimal defaults. `opts.agentPack` (a pack slug) makes it
 * an AGENT chat, stored in that pack (which must exist); without it, a General chat.
 */
export function createChat(projectRoot, opts = {}) {
  const slug = opts.agentPack || null;
  if (slug && !fileExists(agentFile(agentsDirOf(projectRoot), slug))) {
    throw new Error(`Agent not found: AGENTS/${slug}/agent.md`);
  }
  const now = Date.now();
  const chat = normalize({
    id: opts.id || newChatId(),
    title: opts.title ?? null,
    titleSource: opts.titleSource || 'placeholder',
    createdAt: now,
    updatedAt: now,
    pinned: !!opts.pinned,
    archived: false,
    parentChatId: opts.parentChatId || null,
    parentMessageId: opts.parentMessageId || null,
    backend: opts.backend === 'claude-code' ? 'claude-code' : 'pi',
    claudeSessionId: opts.claudeSessionId || null,
    model: opts.model ?? null,
    fastOverride: opts.fastOverride === true || opts.fastOverride === false ? opts.fastOverride : null,
    agent: opts.agent ?? null,
    messages: Array.isArray(opts.messages) ? opts.messages : [],
  });
  const existing = homeOf(projectRoot, chat.id);
  if (existing && existing.slug !== slug) {
    throw new Error(`Chat id ${chat.id} already exists at ${existing.file}`);
  }
  if (slug) ensureDir(packChatsDir(agentsDirOf(projectRoot), slug));
  else chatsDir(projectRoot);
  atomicWrite(fileFor(projectRoot, chat.id, slug), JSON.stringify(chat, null, 2) + '\n');
  homeCache.set(cacheKeyOf(projectRoot, chat.id), slug || '');
  return chat;
}

/** Deletes a chat file. No-op if missing. */
export function deleteChat(projectRoot, id) {
  const home = homeOf(projectRoot, id);
  homeCache.delete(cacheKeyOf(projectRoot, id));
  if (home) fs.unlinkSync(home.file);
}

/** The summary row of one chat (no messages); shared by listChats and listChatsAsync. */
function summaryOf(norm) {
  return {
    id: norm.id,
    title: norm.title,
    titleSource: norm.titleSource,
    createdAt: norm.createdAt,
    updatedAt: norm.updatedAt,
    pinned: norm.pinned,
    archived: norm.archived,
    parentChatId: norm.parentChatId,
    parentMessageId: norm.parentMessageId,
    backend: norm.backend,
    model: norm.model,
    agent: norm.agent,
    messageCount: norm.messages.length,
    preview: firstUserPreview(norm.messages),
  };
}

const byNewest = (a, b) => b.updatedAt - a.updatedAt;
const isChatFile = (f) => f.endsWith('.json') && !f.startsWith('.') && isValidId(f.slice(0, -5));

/** Returns lightweight summaries (no messages) for all chats. */
export function listChats(projectRoot) {
  const dir = chatsDir(projectRoot);
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    if (!isChatFile(f)) continue;
    try {
      const raw = readJsonFile(path.join(dir, f), null);
      if (!raw) continue;
      out.push(summaryOf(normalize(raw, f.slice(0, -5))));
    } catch {
      // Skip unreadable files silently (they will not appear in the panel).
    }
  }
  return out.sort(byNewest);
}

/**
 * `listChats` without a synchronous filesystem call: the identical list
 * (test/chat-store-async.test.js). For the chat sidebar, which lists General's
 * chats on every refresh; the sync walk read every transcript on the main thread.
 */
export async function listChatsAsync(projectRoot) {
  const dir = path.join(projectRoot, DIR_NAME);
  await fs.promises.mkdir(dir, { recursive: true });
  return summariesIn(dir);
}

/** An agent's chats (AGENTS/<slug>/chats/), the same rows as `listChatsAsync`; none yet = []. */
export function listPackChatsAsync(projectRoot, slug) {
  return summariesIn(packChatsDir(agentsDirOf(projectRoot), slug));
}

async function summariesIn(dir) {
  let files;
  try {
    files = await fs.promises.readdir(dir);
  } catch {
    return [];
  }
  const rows = await Promise.all(files.filter(isChatFile).map(async (f) => {
    // readJsonFile's meaning: missing or unparseable is skipped.
    try {
      const raw = JSON.parse(await fs.promises.readFile(path.join(dir, f), 'utf8'));
      return raw ? summaryOf(normalize(raw, f.slice(0, -5))) : null;
    } catch {
      return null;
    }
  }));
  return rows.filter(Boolean).sort(byNewest);
}

export function firstUserPreview(messages) {
  const first = messages.find(m => m && m.role === 'user' && typeof m.content === 'string');
  if (!first) return '';
  return first.content.slice(0, 120).replace(/\s+/g, ' ').trim();
}

export function renameChat(projectRoot, id, title) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  chat.title = (title || '').trim() || null;
  chat.titleSource = chat.title ? 'user' : 'placeholder';
  return saveChat(projectRoot, chat);
}

/**
 * Give an UNTITLED chat its auto-title (lib/chat-auto-title.js). Check-and-set:
 * written only while the chat is still untitled (`titleSource` 'placeholder', no
 * title), so a rename made while the title was being generated always wins.
 * `updatedAt` is kept. Returns the saved chat, or null when it was not written
 * (renamed, deleted).
 */
export function setAutoTitle(projectRoot, id, title) {
  const chat = loadChat(projectRoot, id);
  if (!chat || chat.title || chat.titleSource !== 'placeholder') return null;
  // Written directly, NOT through saveChat, which stamps updatedAt: a title is not
  // activity, and a bumped updatedAt would move the chat into the navigator's Active
  // group (the backfill would move every old chat there at once).
  const norm = normalize({ ...chat, title, titleSource: 'auto-llm' }, chat.id);
  atomicWrite(homeOf(projectRoot, norm.id).file, JSON.stringify(norm, null, 2) + '\n');
  return norm;
}

export function setPinned(projectRoot, id, pinned) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  chat.pinned = !!pinned;
  return saveChat(projectRoot, chat);
}

/** Record the chat's agent role (`set_agent`); null clears it. */
export function setAgent(projectRoot, id, agent) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  chat.agent = agent;
  return saveChat(projectRoot, chat);
}

/**
 * Put a chat on another harness (MainChatPool#convertEmptyChat, which only does this to
 * an EMPTY chat -- a conversation never changes harness). The Claude session id and the
 * chat's own model belonged to the old harness, so both are cleared.
 */
export function setBackend(projectRoot, id, backend) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  if (chat.backend === backend) return chat;
  chat.backend = backend;
  chat.claudeSessionId = null;
  chat.model = null;
  return saveChat(projectRoot, chat);
}

export function setArchived(projectRoot, id, archived) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  chat.archived = !!archived;
  return saveChat(projectRoot, chat);
}

/**
 * Set the per-chat Fast-mode override. Pass true/false to force on/off, or null
 * to inherit the global setting. Any other value is treated as null.
 */
export function setFastOverride(projectRoot, id, value) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  chat.fastOverride = value === true || value === false ? value : null;
  return saveChat(projectRoot, chat);
}

/**
 * Append a single message to the chat on disk.
 * Returns the updated normalized chat.
 */
export function appendMessage(projectRoot, id, message) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  chat.messages.push(message);
  return saveChat(projectRoot, chat);
}

/**
 * Rewind a chat at the given user message, IN PLACE: the target and everything
 * after it are removed, and the target's words go back to the composer.
 *
 * No other chat is made (owner, 2026-10-28: each rewind used to write a full
 * "Branch from ..." copy that piled up in the sidebar). The removed messages are
 * kept on the chat as `rewindUndo` so `undoRewind` can put them back. A rewind
 * while the previous one is still undoable (nothing sent since) folds the older
 * removal in, so one Undo restores everything; once something is sent, the
 * older removal is gone.
 *
 * Returns { current, rewoundPrompt, rewoundImages }.
 */
export function rewindChat(projectRoot, currentId, messageId) {
  const chat = loadChat(projectRoot, currentId);
  if (!chat) throw new Error(`Chat not found: ${currentId}`);
  const idx = chat.messages.findIndex(m => m && m.id === messageId);
  if (idx < 0) throw new Error(`Message not found in chat ${currentId}: ${messageId}`);
  const target = chat.messages[idx];
  if (!target || target.role !== 'user') {
    throw new Error(`Rewind target must be a user message, got role=${target && target.role}`);
  }

  const removed = chat.messages.slice(idx);
  const earlier = undoIsLive(chat) ? chat.rewindUndo.messages : [];
  chat.rewindUndo = { keptCount: idx, messages: [...removed, ...earlier] };
  chat.messages = chat.messages.slice(0, idx);
  chat.piSdkSessionId = null;
  // A Claude rewind must forget the native session id: --resume is all-or-nothing,
  // so the next turn re-seeds a FRESH session from the truncated transcript instead
  // of resuming the old one (which still remembers the dropped tail).
  chat.claudeSessionId = null;
  const current = saveChat(projectRoot, chat);

  return {
    current,
    rewoundPrompt: typeof target.content === 'string' ? target.content : '',
    rewoundImages: Array.isArray(target.images) ? target.images : [],
  };
}

/**
 * Undo the last rewind: put the removed messages back at the end of the chat.
 * Refused once anything was added after the rewind (the restored tail would no
 * longer follow on from the kept messages). The session ids are cleared again,
 * so the next turn re-seeds from the restored transcript.
 *
 * Returns the restored chat.
 */
export function undoRewind(projectRoot, id) {
  const chat = loadChat(projectRoot, id);
  if (!chat) throw new Error(`Chat not found: ${id}`);
  if (!chat.rewindUndo) throw new Error('Nothing to undo: this chat has no rewind to undo');
  if (!undoIsLive(chat)) throw new Error('Cannot undo the rewind: messages were added to the chat since');
  chat.messages = [...chat.messages, ...chat.rewindUndo.messages];
  chat.rewindUndo = null;
  chat.piSdkSessionId = null;
  chat.claudeSessionId = null;
  return saveChat(projectRoot, chat);
}

/**
 * Fork from a message: create a new chat holding the conversation up to the
 * target AND the reply to it -- everything before the next user message. Anchored
 * on a user message (the client only knows the server's ids for those), this
 * copies that exchange and all before it; on the last message it copies the whole
 * chat (chat_control's fork). The caller typically switches to the new chat. The
 * original is untouched.
 *
 * Returns { fork }.
 */
export function forkChat(projectRoot, currentId, messageId) {
  const chat = loadChat(projectRoot, currentId);
  if (!chat) throw new Error(`Chat not found: ${currentId}`);
  const idx = chat.messages.findIndex(m => m && m.id === messageId);
  if (idx < 0) throw new Error(`Message not found in chat ${currentId}: ${messageId}`);
  const next = chat.messages.findIndex((m, i) => i > idx && m && m.role === 'user');
  const end = next < 0 ? chat.messages.length : next;

  const parentTitle = chat.title || EMPTY_CHAT_TITLE;
  // Same harness, model and agent role as the source: a fork continues the conversation
  // where it was (a Claude fork re-seeds a fresh session from these messages), and its
  // history carries the role's text. Before 2026-10-21 none was copied, so a Claude
  // chat forked into a pi chat.
  const fork = createChat(projectRoot, {
    title: `Fork of ${parentTitle}`.slice(0, 80),
    titleSource: 'auto-llm',
    parentChatId: currentId,
    parentMessageId: messageId,
    backend: chat.backend,
    model: chat.model,
    agent: chat.agent,
    // An agent chat's fork stays in the agent's pack.
    agentPack: chatPackOf(projectRoot, currentId),
    messages: chat.messages.slice(0, end),
  });
  return { fork };
}
