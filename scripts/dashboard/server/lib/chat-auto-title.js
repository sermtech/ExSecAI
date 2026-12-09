/**
 * chat-auto-title.js -- name an untitled chat in 2-4 words once it has a reply.
 *
 * Plan docs/plans/2026-11-06-chat-nav-findability.md (AC15). On 2026-11-06, 96 of
 * 109 live chats had no title, so the navigator named them by their first message
 * and many read alike ("Please read my memories and ..."). This asks ONE model
 * turn for a short name, for both chat kinds:
 *  - General (chat-store): untitled = no title and `titleSource` 'placeholder';
 *  - workspace (agent-store): untitled = still DEFAULT_AGENT_CHAT_TITLE.
 *
 * Rules:
 *  - `ask` is supervisor/automation-llm.js#createLlmRunner's `ask` in production,
 *    so the model comes from resolveDefaultModel and the cost is banked; tests pass
 *    a fake. No session, no tools.
 *  - ONE attempt per chat per process. A chat with no reply yet is not spent (its
 *    turn end asks again). A failure is one log line and the chat stays untitled.
 *  - THE OWNER'S NAME ALWAYS WINS: the write is check-and-set in the store
 *    (chat-store#setAutoTitle, agent-store#setAgentAutoTitle), so a rename that
 *    lands while the model is answering is never overwritten.
 *  - A title is not activity: the stores keep `updatedAt`.
 *  - A chat still RUNNING or QUEUED (`isBusy`) is skipped without spending its
 *    attempt: a long tool call sends no activity change, so the debounce alone
 *    could fire mid-turn and name the chat after its preamble. Its turn end
 *    triggers it again.
 *  - `settled(ref)` is the trigger, debounced per chat: the holders call it on
 *    every activity change, so a running turn keeps postponing it and the call is
 *    made once the chat has been quiet for `delayMs` (its reply is on disk by then).
 */
import * as chatStore from './chat-store.js';
import { readAgentChat, buildAgentTranscript, agentChatTitle, setAgentAutoTitle, listAgentChats } from './agent-store.js';
import { GENERAL_PROJECT_ID } from './chat-kinds.js';

/** Longest auto-title kept; cut back to a word boundary. */
export const MAX_AUTO_TITLE_CHARS = 40;
/** Characters of each side of the first exchange the prompt carries. */
const EXCERPT_CHARS = 800;
/** Quiet time after the last activity change before a chat is considered. */
export const DEFAULT_TITLE_DELAY_MS = 2000;

/** A message's text: a string, or the text parts of a content array. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join(' ');
  return '';
}

/** The prompt for one chat's first exchange. */
export function titlePrompt({ user, assistant }) {
  const clip = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, EXCERPT_CHARS);
  return [
    'Name this conversation in 2 to 4 words, the way a person would label it in a list.',
    'Reply with the name only: no quotes, no trailing punctuation, no explanation.',
    '',
    `First message: ${clip(user)}`,
    '',
    `First reply: ${clip(assistant)}`,
  ].join('\n');
}

/**
 * The model's answer as a title, or null when nothing usable is left: the first
 * non-empty line, without a "Title:" lead, quotes, markdown emphasis or trailing
 * punctuation, at most MAX_AUTO_TITLE_CHARS (cut at a word).
 * @param {string} text
 * @returns {string|null}
 */
export function sanitizeTitle(text) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  let t = line
    .replace(/^title\s*:\s*/i, '')
    .replace(/[*_`"\u201C\u201D\u2018\u2019]/g, '')
    .replace(/^'+|'+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?:;,\s]+$/, '');
  if (t.length > MAX_AUTO_TITLE_CHARS) {
    const cut = t.slice(0, MAX_AUTO_TITLE_CHARS + 1);
    const space = cut.lastIndexOf(' ');
    t = (space > 0 ? cut.slice(0, space) : t.slice(0, MAX_AUTO_TITLE_CHARS)).replace(/[.!?:;,\s]+$/, '');
  }
  return t ? t : null;
}

/**
 * A chat the titler would name: untitled, with a user message AND a reply.
 * Null for anything else (titled, no reply yet, gone, unknown workspace).
 * @returns {{user: string, reply: string, write: (title: string) => object|null}|null}
 */
export function readTitleCandidate({ dataRoot, wsManager }, { workspaceId, chatId }) {
  let untitled;
  let messages;
  let write;
  if (workspaceId === GENERAL_PROJECT_ID) {
    if (!chatStore.isValidId(chatId)) return null;
    const chat = chatStore.loadChat(dataRoot, chatId);
    if (!chat) return null;
    untitled = !chat.title && chat.titleSource === 'placeholder';
    messages = chat.messages;
    write = (title) => chatStore.setAutoTitle(dataRoot, chatId, title);
  } else {
    const dir = wsManager.get(workspaceId)?.directory;
    if (!dir) return null;
    const rec = readAgentChat(dir, chatId);
    if (!rec) return null;
    untitled = agentChatTitle(rec.title) === null && rec.titleSource !== 'user';
    if (untitled) messages = buildAgentTranscript(dir, chatId);
    write = (title) => setAgentAutoTitle(dir, chatId, title);
  }
  if (!untitled) return null;
  const user = messages.find((m) => m?.role === 'user' && textOf(m.content).trim());
  const reply = messages.find((m) => m?.role === 'assistant' && textOf(m.content).trim());
  if (!user || !reply) return null;
  return { user: textOf(user.content), reply: textOf(reply.content), write };
}

/**
 * The one-time backfill (AC16; scripts/backfill-chat-titles.js): every untitled
 * chat with a reply, General then each workspace, titled one at a time through the
 * same rules as the live trigger. `dryRun` lists the candidates and calls nothing.
 * @returns {Promise<{candidates: object[], titled: object[], failed: object[]}>}
 */
export async function backfillChatTitles({ dataRoot, wsManager, ask, dryRun = false, log = (m) => console.error(m) }) {
  const refs = chatStore.listChats(dataRoot).map((c) => ({ workspaceId: GENERAL_PROJECT_ID, chatId: c.id }));
  for (const ws of wsManager.list()) {
    if (!ws.directory) continue;
    for (const c of listAgentChats(ws.directory)) refs.push({ workspaceId: ws.id, chatId: c.id });
  }
  const candidates = [];
  for (const ref of refs) {
    const c = readTitleCandidate({ dataRoot, wsManager }, ref);
    if (c) candidates.push({ ...ref, firstMessage: c.user.replace(/\s+/g, ' ').slice(0, 80) });
  }
  const titled = [];
  const failed = [];
  if (dryRun) return { candidates, titled, failed };
  const titler = createChatAutoTitler({
    dataRoot, wsManager, ask, delayMs: 0,
    log: (m) => { log(m); },
    onTitled: (ref, title) => titled.push({ ...ref, title }),
  });
  for (const ref of candidates) {
    const outcome = await titler.consider(ref);
    if (outcome === 'failed') failed.push({ workspaceId: ref.workspaceId, chatId: ref.chatId });
  }
  return { candidates, titled, failed };
}

/**
 * @param {object} opts
 * @param {string} opts.dataRoot - General's chats live here (CHAT-SESSIONS)
 * @param {{get: (id: string) => {directory?: string}|null}} opts.wsManager
 * @param {(prompt: string) => Promise<string>} opts.ask - one model turn
 * @param {(ref: {workspaceId: string, chatId: string}, title: string) => void} [opts.onTitled]
 * @param {(message: string) => void} [opts.log]
 * @param {number} [opts.delayMs]
 */
export function createChatAutoTitler({
  dataRoot, wsManager, ask, onTitled = () => {}, log = (m) => console.warn(m), delayMs = DEFAULT_TITLE_DELAY_MS,
  isBusy = () => false,
}) {
  if (!dataRoot || !wsManager || typeof ask !== 'function') {
    throw new Error('createChatAutoTitler needs { dataRoot, wsManager, ask }');
  }
  const attempted = new Set();
  const timers = new Map();

  /**
   * Title the chat now if it is untitled and has a reply.
   * @returns {Promise<'titled'|'skipped'|'failed'>}
   */
  async function consider(ref) {
    const key = `${ref.workspaceId}/${ref.chatId}`;
    if (attempted.has(key)) return 'skipped';
    let c;
    try {
      c = readTitleCandidate({ dataRoot, wsManager }, ref);
    } catch (err) {
      log(`[AutoTitle] could not read ${key}: ${err.message}`);
      return 'skipped';
    }
    if (!c) return 'skipped';
    if (isBusy(ref)) return 'skipped';
    attempted.add(key);
    let title;
    try {
      title = sanitizeTitle(await ask(titlePrompt({ user: c.user, assistant: c.reply })));
      if (!title) throw new Error('the model answered with no usable name');
    } catch (err) {
      log(`[AutoTitle] ${key} left untitled: ${err.message}`);
      return 'failed';
    }
    const written = c.write(title);
    if (!written) return 'skipped';
    onTitled(ref, title);
    return 'titled';
  }

  return {
    consider,
    /** Activity changed for this chat: consider it once it has been quiet for delayMs. */
    settled(ref) {
      const key = `${ref.workspaceId}/${ref.chatId}`;
      if (attempted.has(key)) return;
      clearTimeout(timers.get(key));
      const timer = setTimeout(() => {
        timers.delete(key);
        consider(ref).catch((err) => log(`[AutoTitle] ${key}: ${err.message}`));
      }, delayMs);
      timer.unref?.();
      timers.set(key, timer);
    },
    stop() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
