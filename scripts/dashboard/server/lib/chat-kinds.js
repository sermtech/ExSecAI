/**
 * chat-kinds.js -- one adapter per CHAT KIND, the seam anything that works ACROSS
 * chats talks to (chat_control's runners, the chat panel's project list, and the
 * General Manager next; plan docs/plans/2026-10-21-general-manager.md, step B2).
 *
 * RULE: organise by chat KIND, never by harness. Kinds today: `general` (the main
 * chat's CHAT-SESSIONS, lib/main-chat-pool.js), `workspace` (a workspace's agent
 * chats, lib/workspace-agent-manager.js) and `agent` (one agent's chats, stored in its
 * pack and run by the same pool as General's). Each adapter hides its kind's lanes and
 * harnesses behind the existing backend layer; a harness name appears here only as
 * a row label (`backend`) or a parameter passed straight through.
 *
 * Every adapter has the same shape. A chat is named by a ref `{ projectId, chatId }`
 * (projectId: GENERAL_PROJECT_ID, the workspace id, or the agent's pack slug):
 *
 *   kind                                    'general' | 'workspace' | 'agent'
 *   list({ costTotals })                    -> [{ id, name, directory, kind, color, chats, error? }]
 *   info(ref)                               -> { chatId, title, harness, model, archived, projectName }
 *   tail(ref, { last?, maxChars?, keepEnd? }) -> { chatId, harness, model, omitted, messages }
 *   deliver(ref, { text, tag })             -> { messageId }   (tag line, then the text)
 *   note(ref, { text, tag })                -> { messageId }   (general only: saved to the chat and shown, NO turn starts)
 *   newChat(ref, { harness?, model?, carrySummary? }) -> { chatId, harness, model }
 *   setModel(ref, spec)
 *
 * A ref naming no chat, a workspace that does not exist, or a General ref whose
 * projectId is not GENERAL_PROJECT_ID throws ChatNotFoundError (a ServiceError, 404).
 *
 * `newChat`'s defaults are the SOURCE chat's: omit `harness` to stay on its harness;
 * omit `model` to keep its model when the harness is the same, or the target
 * harness's own default (null) when it is not -- a model name belongs to one
 * harness. A ref with NO chatId (the General Manager starting a worker in a
 * project) has no source: `harness` is then required and `model` defaults to the
 * harness's own default (null). Validation of a requested harness/model against the
 * legal list and the model catalog is the caller's (lib/chat-control.js#planChatControl,
 * routes/workspace/fleet.js).
 */
import fs from 'fs';
import path from 'path';
import { ServiceError } from '../../../core/service-error.js';
import * as chatStore from './chat-store.js';
import { listPacks, checkPack, packDir, agentFile } from '../../../core/agent-pack.js';
import { parseAgentFile } from '../../../core/agent-file.js';
import { CHIEF_AGENT } from '../../../core/memory-scope.js';
import { activeGeneralManagerOf, isGeneralManagerChat } from './general-manager.js';
import { readAdvancedSettingsAsync } from '../../../core/file-ops.js';
import {
  listAgentChatsAsync, agentChatSummaryAsync, agentChatTitle, readAgentChat,
  buildAgentTranscript, appendAgentEvent, isValidAgentChatId,
} from './agent-store.js';

/** Project id of the data-root project. Same id the chat-activity topic uses. */
export const GENERAL_PROJECT_ID = 'general';
const GENERAL_PROJECT_NAME = 'General';

/** A tail's default and maximum length (messages), and default and maximum characters per message. */
export const TAIL_DEFAULT_LAST = 6;
export const TAIL_MAX_LAST = 20;
export const TAIL_DEFAULT_CHARS = 400;
export const TAIL_MAX_CHARS = 2000;

const toIso = (t) => new Date(t).toISOString();

/** A message id in the client's shape (`msg-<ms>-<rand>`). */
const newMessageId = () => 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);

/** A ref that names no chat (or no workspace). Routes answer it 404. */
export class ChatNotFoundError extends ServiceError {
  /** @param {string} message */
  constructor(message) { super(message, 404); }
}

/**
 * One chat as the project list carries it.
 * @param {object} c the source chat record (chat-store summary or agent-store shape)
 * @param {object} extra
 * @param {string} extra.projectId workspace id, or GENERAL_PROJECT_ID -- the
 *   ledger key's first segment (`bankChatTurnCost`'s `workspaceId`).
 * @param {Map<string, number>} extra.costTotals the ledger projection's `chatCostTotals()`.
 * @param {number|null} [extra.messageCount] override for a store (agent-store)
 *   whose summary carries no count of its own -- the caller has already built
 *   the transcript for `preview` and passes its length here rather than a
 *   second read.
 */
/** The chat's banked spend over its current project and every project in `movedFrom`; null when none has a row. */
function chatCostOf(c, projectId, costTotals) {
  const keys = [...new Set([projectId, ...(Array.isArray(c.movedFrom) ? c.movedFrom : [])])].map((p) => `chat:${p}/${c.id}`);
  const banked = keys.filter((k) => costTotals.has(k));
  return banked.length ? banked.reduce((sum, k) => sum + costTotals.get(k), 0) : null;
}

export const chatRow = (c, { projectId, costTotals, messageCount = null }) => ({
  id: c.id,
  title: c.title,
  backend: c.backend,
  updatedAt: toIso(c.updatedAt),
  pinned: !!c.pinned,
  archived: !!c.archived,
  preview: c.preview || null,
  parentChatId: c.parentChatId || null,
  // The chat's OWN model. A General chat with none follows its lane's global
  // default (chat_model_override / chat_claude_model), so null is exact, not "unknown".
  model: c.model ?? null,
  // The chat's agent role (`set_agent`; General chats only), e.g. the General Manager's.
  agent: c.agent ?? null,
  messageCount: messageCount ?? (typeof c.messageCount === 'number' ? c.messageCount : null),
  // Unknown (never banked) is null, not 0 -- a known zero cost is a real
  // banked row.
  // A chat moved between workspaces (agent-store#moveAgentChat) keeps the rows banked under each
  // workspace it lived in: the record's `movedFrom` names them, and each key is counted once.
  costUsd: chatCostOf(c, projectId, costTotals),
});

/** fs.existsSync's meaning, without blocking. */
/**
 * A workspace's saved colour as the list carries it: `#rrggbb` (the form
 * CreateWorkspaceDialog writes), else null. The client tints the project header
 * with it inside a CSS value, so anything else is dropped here, at the boundary.
 */
function projectColor(color) {
  return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color : null;
}

async function directoryExists(dir) {
  try {
    await fs.promises.stat(dir);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * The last `last` things said (user and assistant messages only), each cut to
 * `maxChars` -- a BOUNDED read, never a transcript replay. Out-of-range bounds throw.
 * `keepEnd` keeps a long message's LAST `maxChars` instead of its first: the end is
 * where an agent asks its question (the fleet view's needs-you check reads it).
 * @param {Array<{id?: string, role?: string, content?: any}>} messages
 * @param {{ last?: number, maxChars?: number, keepEnd?: boolean }} [opts]
 */
function tailOf(messages, { last = TAIL_DEFAULT_LAST, maxChars = TAIL_DEFAULT_CHARS, keepEnd = false } = {}) {
  if (!Number.isInteger(last) || last < 1 || last > TAIL_MAX_LAST) {
    throw new RangeError(`last must be a whole number from 1 to ${TAIL_MAX_LAST}, got ${JSON.stringify(last)}`);
  }
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > TAIL_MAX_CHARS) {
    throw new RangeError(`maxChars must be a whole number from 1 to ${TAIL_MAX_CHARS}, got ${JSON.stringify(maxChars)}`);
  }
  const said = messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
  const kept = said.slice(-last);
  return {
    omitted: said.length - kept.length,
    messages: kept.map((m) => {
      const text = typeof m.content === 'string' ? m.content : '';
      return text.length > maxChars
        ? { id: m.id ?? null, role: m.role, content: keepEnd ? text.slice(-maxChars) : text.slice(0, maxChars), truncated: true }
        : { id: m.id ?? null, role: m.role, content: text };
    }),
  };
}

/**
 * What `newChat` may be asked for; every field optional (see the module comment for the defaults).
 * @typedef {{ harness?: string, model?: string|null, carrySummary?: string }} NewChatOptions
 */

/** What a delivered message reads as: the tag on its own line, then the text. */
function tagged(text, tag) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('deliver needs non-empty text');
  if (typeof tag !== 'string' || !tag.trim()) throw new Error('deliver needs a tag (who is speaking, e.g. "[From Chief]")');
  return `${tag.trim()}\n${text}`;
}

/**
 * The first message of a new chat that carries a summary of the one it came from.
 * An untitled source reads "New chat", the one empty-chat name (chat UX plan F); a
 * workspace chat's stored default title ("Agent chat") is not a title.
 */
const carryText = (title, summary) => `Carried over from "${agentChatTitle(title) || chatStore.EMPTY_CHAT_TITLE}":\n\n${summary}`;

/**
 * The `carrySummary` a person's harness switch gives the chat that continues a used
 * one (chat UX plan E, 2026-10-29) -- the ONE excerpt for both kinds (General:
 * routes/realtime/chat.js; workspace: WorkspaceAgentManager#switchBackend). No model
 * call: the last TAIL_DEFAULT_LAST things said, each cut to TAIL_DEFAULT_CHARS (a cut
 * one ends " ..."), as "User: ..." / "Assistant: ..." paragraphs -- at most about
 * 2.5k characters by construction, under chat-control's MAX_CARRY_SUMMARY. '' when
 * nothing was said (newChat then carries nothing).
 * @param {Array<{role?: string, content?: any}>} messages the source chat's transcript
 */
export function carryExcerpt(messages) {
  return tailOf(messages).messages
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}${m.truncated ? ' ...' : ''}`)
    .join('\n\n');
}

/**
 * Harness and model of a new chat made from `from` (see the module comment).
 * @param {{ backend: string, model?: string|null }} from
 * @param {NewChatOptions} asked
 */
function newChatRuntime(from, { harness, model, carrySummary }) {
  if (!from) {
    if (!harness) throw new Error('a new chat with no source chat needs a harness');
    if (carrySummary) throw new Error('carrySummary needs a source chat to summarise');
    return { harness, model: model ?? null };
  }
  const target = harness ?? from.backend;
  const targetModel = model !== undefined ? model : (target === from.backend ? (from.model ?? null) : null);
  return { harness: target, model: targetModel };
}

/**
 * General: the main chat's CHAT-SESSIONS, each run by its own runtime in the pool.
 * @param {{ dataRoot?: string, mainChats?: import('./main-chat-pool.js').MainChatPool }} deps both required
 */
export function createGeneralChatKind({ dataRoot, mainChats } = {}) {
  if (!dataRoot) throw new Error('createGeneralChatKind requires { dataRoot }');
  if (!mainChats) throw new Error('createGeneralChatKind requires { mainChats } (the MainChatPool)');

  /** @param {string} projectId */
  const requireProject = (projectId) => {
    if (projectId !== GENERAL_PROJECT_ID) throw new ChatNotFoundError(`General chats live in project "${GENERAL_PROJECT_ID}", not ${JSON.stringify(projectId)}`);
  };

  /** @param {{ projectId: string, chatId: string }} ref */
  const load = ({ projectId, chatId }) => {
    requireProject(projectId);
    const chat = chatStore.isValidId(chatId) ? chatStore.loadChat(dataRoot, chatId) : null;
    if (!chat) throw new ChatNotFoundError(`General chat not found: ${chatId}`);
    return chat;
  };

  return {
    kind: 'general',

    /** @param {{ costTotals: Map<string, number> }} p */
    async list({ costTotals }) {
      return [{
        id: GENERAL_PROJECT_ID,
        name: GENERAL_PROJECT_NAME,
        directory: dataRoot,
        kind: 'general',
        color: null,
        chats: (await chatStore.listChatsAsync(dataRoot)).map((c) => chatRow(c, { projectId: GENERAL_PROJECT_ID, costTotals })),
      }];
    },

    info(ref) {
      const chat = load(ref);
      return {
        chatId: chat.id, title: chat.title ?? null, harness: chat.backend, model: chat.model ?? null,
        archived: !!chat.archived, projectName: GENERAL_PROJECT_NAME, agent: chat.agent ?? null,
      };
    },

    tail(ref, opts) {
      const chat = load(ref);
      return { chatId: chat.id, harness: chat.backend, model: chat.model, ...tailOf(chat.messages, opts) };
    },

    /**
     * Waits for the chat's running turn to end (MainChatPool#deliver).
     * @param {{ chatId: string }} ref @param {{ text?: string, tag?: string }} [msg]
     */
    async deliver(ref, { text, tag } = {}) {
      load(ref);
      return mainChats.deliver(ref.chatId, tagged(text, tag));
    },

    /**
     * Add a message to the chat's transcript WITHOUT prompting it (MainChatPool#note).
     * Resolves once it has landed (after any running turn), so a failure reaches the caller.
     * @param {{ chatId: string }} ref @param {{ text?: string, tag?: string }} [msg]
     */
    async note(ref, { text, tag } = {}) {
      load(ref);
      const { messageId, settled } = mainChats.note(ref.chatId, tagged(text, tag));
      await settled;
      return { messageId };
    },

    /** @param {{ chatId: string }} ref @param {NewChatOptions} [opts] */
    async newChat(ref, { harness, model, carrySummary } = {}) {
      requireProject(ref.projectId);
      const from = ref.chatId === undefined ? null : load(ref);
      const target = newChatRuntime(from, { harness, model, carrySummary });
      // An empty, untitled chat on that harness is reused (MainChatPool#newChat),
      // except one a tab is showing.
      const fresh = mainChats.newChat(target.harness, { avoid: mainChats.shownChatIds() });
      if ((chatStore.loadChat(dataRoot, fresh).model ?? null) !== target.model) {
        await mainChats.setModel(fresh, target.model);
      }
      if (from && carrySummary) {
        mainChats.runtime(fresh).manager.appendToHistory({
          id: newMessageId(),
          role: 'assistant',
          content: carryText(from.title, carrySummary),
          timestamp: Date.now(),
        });
      }
      return { chatId: fresh, ...target };
    },

    /** This chat only, on either lane; null = follow the lane's global default (MainChatPool#setModel). */
    async setModel(ref, spec) {
      load(ref);
      await mainChats.setModel(ref.chatId, spec);
    },
  };
}

/**
 * Workspace: each workspace's agent chats (agent-store), run by the WorkspaceAgentManager.
 * @param {{ wsManager?: { get: (id: string) => any, list?: () => any[] },
 *   agents?: import('./workspace-agent-manager.js').WorkspaceAgentManager }} deps both required
 */
export function createWorkspaceChatKind({ wsManager, agents } = {}) {
  if (!wsManager) throw new Error('createWorkspaceChatKind requires { wsManager }');
  if (!agents) throw new Error('createWorkspaceChatKind requires { agents } (the WorkspaceAgentManager)');

  /** @param {string} projectId @returns {string} the workspace's directory */
  const workspaceDir = (projectId) => {
    const ws = wsManager.get(projectId);
    if (!ws?.directory) throw new ChatNotFoundError(`Unknown workspace: ${projectId}`);
    return ws.directory;
  };

  /** @param {{ projectId: string, chatId: string }} ref */
  const load = ({ projectId, chatId }) => {
    const dir = workspaceDir(projectId);
    const chat = isValidAgentChatId(chatId) ? readAgentChat(dir, chatId) : null;
    if (!chat) throw new ChatNotFoundError(`Agent chat not found: ${chatId}`);
    return { dir, chat };
  };

  return {
    kind: 'workspace',

    /**
     * One project per workspace. ONE BAD WORKSPACE DOES NOT BLANK THE LIST: one whose
     * directory is missing or whose chats cannot be read is listed with `chats: []`
     * and an `error` saying why.
     * @param {{ costTotals: Map<string, number> }} p
     */
    async list({ costTotals }) {
      const projects = [];
      for (const ws of wsManager.list()) {
        const project = { id: ws.id, name: ws.name, directory: ws.directory, kind: 'workspace', color: projectColor(ws.color), chats: [] };
        if (!ws.directory || !(await directoryExists(ws.directory))) {
          project.error = `workspace directory not found: ${ws.directory}`;
        } else {
          try {
            // Async and cached per chat: rebuilding every transcript synchronously
            // on each refresh stalled up to 15 s live. `preview` and `messageCount`
            // come from agentChatSummaryAsync, which re-reads a chat's log only
            // when it changed.
            const chats = await listAgentChatsAsync(ws.directory);
            project.chats = await Promise.all(chats.map(async (c) => {
              const { preview, messageCount } = await agentChatSummaryAsync(ws.directory, c.id);
              return chatRow({ ...c, title: agentChatTitle(c.title), preview }, { projectId: ws.id, costTotals, messageCount });
            }));
          } catch (err) {
            project.error = `could not read this workspace's chats: ${err.message}`;
          }
        }
        projects.push(project);
      }
      return projects;
    },

    info(ref) {
      const { chat } = load(ref);
      return {
        chatId: chat.id,
        title: agentChatTitle(chat.title),
        harness: chat.backend,
        model: chat.model ?? null,
        archived: !!chat.archived,
        projectName: wsManager.get(ref.projectId).name,
      };
    },

    tail(ref, opts) {
      const { dir, chat } = load(ref);
      return { chatId: chat.id, harness: chat.backend, model: chat.model ?? null, ...tailOf(buildAgentTranscript(dir, chat.id), opts) };
    },

    /**
     * A chat mid-turn HOLDS the prompt until the turn ends (WorkspaceAgentManager#prompt).
     * @param {{ projectId: string, chatId: string }} ref @param {{ text?: string, tag?: string }} [msg]
     */
    async deliver(ref, { text, tag } = {}) {
      load(ref);
      const messageId = newMessageId();
      await agents.prompt(ref.projectId, ref.chatId, { text: tagged(text, tag), messageId });
      return { messageId };
    },

    /** @param {{ projectId: string, chatId: string }} ref @param {NewChatOptions} [opts] */
    async newChat(ref, { harness, model, carrySummary } = {}) {
      const { dir, chat: from } = ref.chatId === undefined
        ? { dir: workspaceDir(ref.projectId), chat: null }
        : load(ref);
      const target = newChatRuntime(from, { harness, model, carrySummary });
      const fresh = await agents.createChat(ref.projectId, { backend: target.harness, model: target.model });
      if (from && carrySummary) {
        appendAgentEvent(dir, fresh.id, { type: 'assistant_message', text: carryText(from.title, carrySummary) });
      }
      return { chatId: fresh.id, ...target };
    },

    async setModel(ref, spec) {
      load(ref);
      await agents.setModel(ref.projectId, ref.chatId, spec);
    },
  };
}

/**
 * Agent: each agent's chats (agents-as-individuals plan, step 19), stored in the agent's
 * pack (`chat-store.js` location rule) and run by the SAME main chat pool as General's
 * -- so a chat's activity, unread mark and cost are banked under the General project id
 * (`activityProjectId`), not the slug. A project is one pack (id = the slug), but not
 * Chief's: Chief is the front door and its chats stay in General.
 * @param {{ dataRoot?: string, mainChats?: import('./main-chat-pool.js').MainChatPool }} deps both required
 */
export function createAgentChatKind({ dataRoot, mainChats } = {}) {
  if (!dataRoot) throw new Error('createAgentChatKind requires { dataRoot }');
  if (!mainChats) throw new Error('createAgentChatKind requires { mainChats } (the MainChatPool)');
  const packsDir = path.join(dataRoot, 'AGENTS');
  /** slug -> the display name last listed; `info` is synchronous and reads no file. */
  const names = new Map();

  /** The slugs of the agents with chats of their own: every pack but Chief's. */
  const agentSlugs = async () => (await listPacks(packsDir)).filter((slug) => slug !== CHIEF_AGENT);

  /** @param {{ projectId: string, chatId: string }} ref */
  const load = ({ projectId, chatId }) => {
    const chat = chatStore.isValidId(chatId) ? chatStore.loadChat(dataRoot, chatId) : null;
    if (!chat || chatStore.chatPackOf(dataRoot, chatId) !== projectId) {
      throw new ChatNotFoundError(`Agent chat not found: ${projectId}/${chatId}`);
    }
    return chat;
  };

  /** One pack as a project: its name, colour and chats; load errors ride `agentError`. */
  const listOne = async (slug, costTotals, maxBodyChars) => {
    const project = { id: slug, name: slug, directory: packDir(packsDir, slug), kind: 'agent', color: null, chats: [] };
    const findings = await checkPack(packsDir, slug, { availableSkills: null, maxBodyChars });
    const errors = findings.filter((f) => f.level === 'error');
    if (errors.length) project.agentError = errors.map((f) => `${f.file} ${f.where}: ${f.message}`).join('; ');
    let text = null;
    try {
      text = await fs.promises.readFile(agentFile(packsDir, slug), 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (text !== null) {
      const { frontmatter, body } = parseAgentFile(text);
      project.color = projectColor(frontmatter.color);
      const heading = /^# Agent:[ \t]*(\S.*)$/m.exec(body.split('\n')[0] ?? '');
      if (heading) project.name = heading[1].trim();
    }
    names.set(slug, project.name);
    try {
      const rows = await chatStore.listPackChatsAsync(dataRoot, slug);
      project.chats = rows.map((c) => chatRow(c, { projectId: GENERAL_PROJECT_ID, costTotals }));
    } catch (err) {
      project.error = `could not read this agent's chats: ${err.message}`;
    }
    return project;
  };

  return {
    kind: 'agent',
    /** The project id this kind's chats are banked and shown live under (chat-activity, cost ledger). */
    activityProjectId: GENERAL_PROJECT_ID,

    /** Is `slug` an agent that has chats of its own (a pack, not Chief)? @param {string} slug */
    async has(slug) {
      return (await agentSlugs()).includes(slug);
    },

    /** One project per non-Chief pack, a pack that fails to load included (`agentError`). @param {{ costTotals: Map<string, number> }} p */
    async list({ costTotals }) {
      const { agent_role_max_chars: maxBodyChars } = await readAdvancedSettingsAsync(dataRoot);
      return Promise.all((await agentSlugs()).map((slug) => listOne(slug, costTotals, maxBodyChars)));
    },

    info(ref) {
      const chat = load(ref);
      return {
        chatId: chat.id, title: chat.title ?? null, harness: chat.backend, model: chat.model ?? null,
        archived: !!chat.archived, projectName: names.get(ref.projectId) ?? ref.projectId, agent: chat.agent ?? null,
      };
    },

    tail(ref, opts) {
      const chat = load(ref);
      return { chatId: chat.id, harness: chat.backend, model: chat.model, ...tailOf(chat.messages, opts) };
    },

    /** Waits for the chat's running turn to end (MainChatPool#deliver). @param {{ projectId: string, chatId: string }} ref @param {{ text?: string, tag?: string }} [msg] */
    async deliver(ref, { text, tag } = {}) {
      load(ref);
      return mainChats.deliver(ref.chatId, tagged(text, tag));
    },

    /** Saved to the chat and shown, NO turn starts (MainChatPool#note). @param {{ projectId: string, chatId: string }} ref @param {{ text?: string, tag?: string }} [msg] */
    async note(ref, { text, tag } = {}) {
      load(ref);
      const { messageId, settled } = mainChats.note(ref.chatId, tagged(text, tag));
      await settled;
      return { messageId };
    },

    /**
     * An agent's question for the owner (a wake-up run's `ASK:` line, supervisor/report-run.js): saved
     * as an assistant message in the agent's most recent chat -- a new chat titled "Asks from <name>"
     * when it has none -- and the chat marked unread, which the AGENTS group shows as its attention mark.
     * No turn starts; the owner answers in that chat. Waits behind a running turn (MainChatPool#note).
     * @param {string} slug @param {{ name: string, question: string }} ask
     * @returns {Promise<{ chatId: string, messageId: string, created: boolean }>}
     */
    async ask(slug, { name, question }) {
      if (typeof question !== 'string' || !question.trim()) throw new Error('ask: question must be a non-empty string');
      // Chief's chats stay in General: its question goes to the ACTIVE Chief chat
      // (lib/general-manager.js), or to a new General chat carrying the Chief role.
      const chief = slug === CHIEF_AGENT;
      if (!chief && !(await this.has(slug))) throw new ChatNotFoundError(`Unknown agent: ${slug}`);
      const latest = chief
        ? activeGeneralManagerOf(await chatStore.listChatsAsync(dataRoot))
        : (await chatStore.listPackChatsAsync(dataRoot, slug))[0];
      let chatId = latest?.id;
      const created = !chatId;
      if (created) {
        chatId = chief ? chatStore.createChat(dataRoot, { backend: 'pi', agent: CHIEF_AGENT }).id : mainChats.newPackChat(slug, 'pi');
        chatStore.renameChat(dataRoot, chatId, `Asks from ${name}`);
      }
      // The agent's own words: no tag line (`note` would add one), saved as it is.
      const { messageId, settled } = mainChats.note(chatId, question.trim());
      await settled;
      mainChats.markUnread(chatId);
      return { chatId, messageId, created };
    },

    /**
     * "Mark all read": clear the unread or error mark of every chat of agent `slug`, by the `read`
     * transition opening a chat causes (MainChatPool#markRead). No chat is opened, no runtime built.
     * @param {string} slug @returns {Promise<{ cleared: number }>}
     */
    async markAllRead(slug) {
      // Chief's chats are General's chats with the Chief role.
      if (slug !== CHIEF_AGENT && !(await this.has(slug))) throw new ChatNotFoundError(`Unknown agent: ${slug}`);
      const chats = slug === CHIEF_AGENT
        ? (await chatStore.listChatsAsync(dataRoot)).filter(isGeneralManagerChat)
        : await chatStore.listPackChatsAsync(dataRoot, slug);
      return { cleared: chats.filter((c) => mainChats.markRead(c.id)).length };
    },

    /**
     * A new chat in agent `ref.projectId`'s pack. Never reuses an empty General chat: the
     * chat is made in the pack, with the agent as its role (the role block and MEMORY.md
     * reach it at session start, agent-chat.js#_agentRoleBlock).
     * @param {{ projectId: string, chatId?: string }} ref @param {NewChatOptions} [opts]
     */
    async newChat(ref, { harness, model, carrySummary } = {}) {
      if (!(await this.has(ref.projectId))) throw new ChatNotFoundError(`Unknown agent: ${ref.projectId}`);
      const from = ref.chatId === undefined ? null : load(/** @type {{ projectId: string, chatId: string }} */ (ref));
      const target = newChatRuntime(from, { harness, model, carrySummary });
      const fresh = mainChats.newPackChat(ref.projectId, target.harness);
      if ((chatStore.loadChat(dataRoot, fresh).model ?? null) !== target.model) {
        await mainChats.setModel(fresh, target.model);
      }
      if (from && carrySummary) {
        mainChats.runtime(fresh).manager.appendToHistory({
          id: newMessageId(),
          role: 'assistant',
          content: carryText(from.title, carrySummary),
          timestamp: Date.now(),
        });
      }
      return { chatId: fresh, ...target };
    },

    async setModel(ref, spec) {
      load(ref);
      await mainChats.setModel(ref.chatId, spec);
    },
  };
}
