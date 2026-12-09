/**
 * The main chat's runtimes: ONE ChatSessionManager + ChannelRouter per chat.
 *
 * Until 2026-10-01 the main chat had one live session per backend for the whole
 * server, so New chat, opening a chat or deleting one tore it down and ABORTED any
 * turn in flight (measured: `Command aborted`, answer never saved). Here each chat
 * owns its session; a lifecycle op on one chat never touches another.
 * Spec: docs/plans/2026-10-01-main-chat-parallel-and-delete.md.
 *
 * - A runtime is built on first use (`runtime(chatId)`) and is PINNED to that chat
 *   (ChatSessionManager#pinChat): it never re-points, so a late event can only land
 *   in its own chat, and a write to a deleted chat is dropped (chat-store refuses it).
 * - Channels (web, Telegram, WhatsApp) register ONCE here; every chat's router
 *   broadcasts into the same map, with `chatId` on every event.
 * - Telegram / WhatsApp / webhooks each drive their OWN chat (`channelChatId`);
 *   their `/new` rebinds only that channel (`resetChannelChat`).
 * - Idle runtimes are released after `idleMs`; a running or viewed one never is.
 *   Release runs the chat reflection (self-evolution) that New chat used to run.
 * - Lane activity rows (running / unread / error) are held HERE, so they survive a
 *   runtime's release.
 * - THE CHAT'S PROMPT QUEUE lives HERE (chat UX plan L, 2026-10-29): a prompt for a
 *   busy chat is HELD in its FIFO, unpersisted, and started as its own turn when the
 *   chat goes idle (`submit`). One queue, ours, on both harnesses.
 */
import { ChatSessionManager, MAIN_CHAT_MANAGER_OPTIONS } from './agent-chat.js';
import { ChannelRouter } from './channel-router.js';
import * as chatStore from './chat-store.js';
import { idleRow, reduceActivity } from './chat-activity.js';
import { GENERAL_PROJECT_ID } from './chat-kinds.js';
import { generalChatsOf } from './general-manager.js';
import { removePiMcpConfig } from './backends/pi-mcp-config.js';
import { readAdvancedSettings, readJsonFile, atomicWrite } from '../../../core/file-ops.js';
import { AGENT_HARNESSES, legalHarnessesText } from '../../../core/agent-harness.js';
import { harnessModelError } from '../../../core/model-catalog.js';
import { join } from 'path';
import { generateChatReflectionPrompt, runReflection } from '../../../supervisor/self-evolution.js';

export const MAIN_CHAT_IDLE_MS = 30 * 60 * 1000;
const SWEEP_MS = 5 * 60 * 1000;

/** Throw unless `name` is a known harness (core/agent-harness.js): chat-store would coerce it to pi. */
function requireBackend(name) {
  if (!AGENT_HARNESSES.includes(name)) {
    throw new Error(`Invalid backend: ${name} (expected ${legalHarnessesText()})`);
  }
}

/**
 * The reflection New chat used to run on the session it discarded, now run when an
 * idle chat's session is released. Gated by the same settings, in the background.
 */
function defaultReflect(projectRoot, session, history, durationSec) {
  const se = readAdvancedSettings(projectRoot).self_evolution || {};
  if (!session || history.length === 0 || !se.enabled || !se.reflect_contexts?.chat) return null;
  const prompt = generateChatReflectionPrompt(history.length, durationSec, {
    includeUserLearning: se.user_learning_enabled !== false,
  });
  return runReflection(session, prompt, se.reflection_timeout_ms || 180000)
    .then((result) => console.log(`[MainChats] reflection done (self-score: ${result?.selfScore ?? 'none'})`))
    .catch((err) => console.warn('[MainChats] reflection failed:', err.message));
}

export class MainChatPool {
  /**
   * @param {string} projectRoot
   * @param {{ managerOptions?: object, idleMs?: number, now?: () => number,
   *           reflect?: Function|null, deleteChatFile?: (root: string, id: string) => void,
   *           createRouter?: (rt: {chatId: string, manager: ChatSessionManager, channels: Map<string, Function>}) => any }} [opts]
   *   managerOptions: extra ChatSessionManager options (tests inject a fake bootstrap).
   *   createRouter: tests record prompts with a fake router; default the real ChannelRouter.
   *   reflect: null disables the release-time reflection (tests).
   */
  constructor(projectRoot, opts = {}) {
    this.projectRoot = projectRoot;
    this._managerOptions = { ...MAIN_CHAT_MANAGER_OPTIONS, ...(opts.managerOptions || {}) };
    this._idleMs = opts.idleMs ?? MAIN_CHAT_IDLE_MS;
    this._now = opts.now || Date.now;
    this._reflect = opts.reflect === null ? null : (opts.reflect || defaultReflect);
    this._deleteChatFile = opts.deleteChatFile || chatStore.deleteChat;
    this._createRouter = opts.createRouter
      || (({ chatId, manager, channels }) => new ChannelRouter(this.projectRoot, { manager, chatId, channels }));
    /** @type {Map<string, {chatId: string, manager: ChatSessionManager, router: ChannelRouter, lastUsed: number, startedAt: number, unsubs: Function[]}>} */
    this._runtimes = new Map();
    /** channelId -> handler, shared by every chat's router. */
    this.channels = new Map();
    /** channelId -> the chat that channel drives (Telegram, WhatsApp, webhooks). */
    this._channelChats = new Map();
    /** Tail of the serialized `newChatAsync` calls. */
    this._newChatTail = Promise.resolve();
    /** chatId -> connected main-chat sockets a person is WATCHING it on (unread, idle release). */
    this._viewers = new Map();
    /**
     * chatId -> connected main-chat sockets SHOWING it, watched or not. Every one
     * of them is sent the reply (shownChatIds: a new chat avoids these).
     */
    this._showing = new Map();
    /**
     * chatId -> the showing sockets whose client says it READS the reply aloud
     * (`tts_auto.speaks`, routes/realtime/chat.js). Desk chat asks this so it
     * never talks over a tab, and never stays quiet for a tab that is not
     * speaking either (an agent on screen, 2026-10-25).
     */
    this._speakers = new Map();
    /** chatId -> non-idle lane activity row. */
    this._rows = new Map();
    this._laneSubs = new Set();
    /**
     * chatId -> items HELD for that chat, oldest first (`submit`). Not persisted: a
     * held prompt enters the transcript only when its turn starts. Each entry is
     * {messageId, text, owner, run, resolve, reject}.
     */
    this._held = new Map();
    /** chatId -> turn dispatches in flight (`track`): the prompt call has not returned yet. */
    this._dispatching = new Map();
    this._queueSubs = new Set();
    this._claudeSubs = new Set();
    this._subagentSubs = new Set();
    this._sweepTimer = null;
  }

  // ---------------------------------------------------------------- channels

  registerChannel(channelId, handler) {
    this.channels.set(channelId, handler);
    console.log(`[MainChats] Registered channel: ${channelId} (${this.channels.size} total)`);
  }

  unregisterChannel(channelId) {
    this.channels.delete(channelId);
  }

  get channelCount() { return this.channels.size; }

  // ---------------------------------------------------------------- runtimes

  /** The chat's runtime, built on first use. Throws if the chat does not exist. */
  runtime(chatId) {
    const existing = this._runtimes.get(chatId);
    if (existing) {
      existing.lastUsed = this._now();
      return existing;
    }
    const manager = new ChatSessionManager(this.projectRoot, this._managerOptions);
    manager.pinChat(chatId);
    // A row the pool holds for this chat (a mark restored at boot, or one left by a
    // runtime released while idle) goes into the new manager, so a viewer arriving
    // reads it there and the idle row reaches the pool through onLaneActivity.
    const held = this._rows.get(chatId);
    if (held) manager.seedLaneActivity(held);
    const router = this._createRouter({ chatId, manager, channels: this.channels });
    manager.setPiActivitySource(() => router.getActivitySnapshot());
    manager.setMainChatViewers(this._viewers.get(chatId) || 0);
    const unsubs = [
      manager.onLaneActivity((row) => this._onRow(row)),
      manager.onClaudeEvent((event) => this._fan(this._claudeSubs, chatId, event)),
      manager.onSubagentEvent((event) => this._fan(this._subagentSubs, chatId, event)),
    ];
    const rt = { chatId, manager, router, lastUsed: this._now(), startedAt: this._now(), unsubs };
    this._runtimes.set(chatId, rt);
    return rt;
  }

  /** The chat's runtime if one is live, else null (never builds). */
  peek(chatId) {
    return this._runtimes.get(chatId) || null;
  }

  /**
   * Release a chat's runtime: abort any turn, drop its router subscription, dispose
   * its sessions. `reflect` runs the chat reflection on the Pi session first (idle
   * release only -- a deleted chat has nothing to learn from).
   */
  async release(chatId, { reflect = false } = {}) {
    const rt = this._runtimes.get(chatId);
    if (!rt) return;
    this._runtimes.delete(chatId);
    for (const unsub of rt.unsubs) unsub();
    rt.router.close();
    const session = rt.manager.getSession();
    const history = rt.manager.getMessageHistory().slice();
    const pending = reflect && this._reflect
      ? this._reflect(this.projectRoot, session, history, ((this._now() - rt.startedAt) / 1000).toFixed(1))
      : null;
    const dispose = async () => {
      await rt.manager.disposePiSession();
      await rt.manager._disposeClaude();
    };
    if (pending) pending.finally(() => dispose().catch(() => {}));
    else await dispose();
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * Non-archived GENERAL chats, most recent first, optionally of one backend. Chief (the
   * General Manager) shares this storage but is never a General chat to a picker: every
   * default, fallback, channel and empty-chat reuse below reads this list, so none of
   * them lands on Chief (docs/plans/2026-11-09-chief-general-routing.md).
   */
  _chats(backend) {
    return this._generalOf(chatStore.listChats(this.projectRoot), backend);
  }

  /** `_chats` over an already-read chat list (`newChatAsync` reads it async). */
  _generalOf(list, backend) {
    return generalChatsOf(list).filter((c) => !backend || (c.backend || 'pi') === backend);
  }

  /** The New-chat reuse rule, one definition for `newChat` and `newChatAsync`. */
  _reusableEmpty(chats, avoid) {
    return chats.find((c) => c.messageCount === 0 && !c.title
      && !avoid.has(c.id) && !this.peek(c.id)?.manager.isRunning());
  }

  /**
   * A chat for New chat on `backend`: an existing EMPTY, untitled chat of that
   * backend that is not running and not in `avoid` (chats other tabs are showing),
   * else a fresh one. Reuse is what stops repeated New / delete from piling up blanks.
   */
  newChat(backend = 'pi', { avoid = new Set() } = {}) {
    requireBackend(backend);
    const empty = this._reusableEmpty(this._chats(backend), avoid);
    return empty ? empty.id : chatStore.createChat(this.projectRoot, { backend }).id;
  }

  /**
   * `newChat` with the chat list read off the event loop (a slow disk froze the
   * dashboard for seconds). Calls run one at a time, so two quick New chats behave
   * exactly like two sequential ones: the second sees (and reuses) the first's blank.
   */
  newChatAsync(backend = 'pi', { avoid = new Set() } = {}) {
    requireBackend(backend);
    const run = async () => {
      const empty = this._reusableEmpty(this._generalOf(await chatStore.listChatsAsync(this.projectRoot), backend), avoid);
      return empty ? empty.id : chatStore.createChat(this.projectRoot, { backend }).id;
    };
    const result = this._newChatTail.then(run);
    this._newChatTail = result.catch(() => {});
    return result;
  }

  /**
   * A fresh chat in agent `slug`'s pack (step 19), on `backend`, with the agent as its role.
   * Never reuses an empty chat: an agent's chats are its own, not General's blanks.
   * Throws when the pack does not exist.
   */
  newPackChat(slug, backend = 'pi') {
    requireBackend(backend);
    return chatStore.createChat(this.projectRoot, { backend, agent: slug, agentPack: slug }).id;
  }

  /**
   * No messages and no running turn: the only kind of chat whose harness may change
   * (`convertEmptyChat`). A chat with a conversation is continued in a new chat instead
   * (routes/realtime/chat.js#moveToHarness) -- a Pi transcript and a Claude session id
   * cannot be reconciled. Throws if the chat does not exist.
   */
  isEmptyChat(chatId) {
    const chat = chatStore.loadChat(this.projectRoot, chatId);
    if (!chat) throw new Error(`Chat not found: ${chatId}`);
    return chat.messages.length === 0 && !this.peek(chatId)?.manager.isRunning();
  }

  /**
   * Put an EMPTY chat on `backend` IN PLACE (same id). The record is written FIRST and
   * the runtime released after, so a `runtime(chatId)` arriving meanwhile is built on
   * the new harness (ChatSessionManager#pinChat reads the record), never a second copy
   * of the old one -- the order WorkspaceAgentManager#switchBackend uses. Refuses an
   * unknown harness and a chat that is not empty. Never touches `chat_backend`.
   */
  async convertEmptyChat(chatId, backend) {
    requireBackend(backend);
    if (!this.isEmptyChat(chatId)) throw new Error(`Chat ${chatId} has a conversation; only an empty chat changes harness`);
    if (chatStore.loadChat(this.projectRoot, chatId).backend === backend) return;
    chatStore.setBackend(this.projectRoot, chatId, backend);
    await this.release(chatId);
  }

  /** The chat a tab lands on: the most recent non-archived chat of `backend` (any if omitted), created when none exists. */
  defaultChatId(backend) {
    const recent = this._chats(backend)[0];
    return recent ? recent.id : chatStore.createChat(this.projectRoot, { backend: backend || this.defaultBackend() }).id;
  }

  /** Where a tab goes when the chat it showed was deleted: most recent remaining, one created only if none remain. */
  fallbackChatId() {
    return this.defaultChatId();
  }

  /** The backend new chats start on ("Default for new chats", `chat_backend`). */
  defaultBackend() {
    return readAdvancedSettings(this.projectRoot).chat_backend === 'claude-code' ? 'claude-code' : 'pi';
  }

  /**
   * Persist the default backend (`chat_backend`). Live chats keep their own backend.
   * Only the HTTP / tool settings path calls this; a harness pick IN a chat never does
   * (chat UX plan E, 2026-10-29).
   */
  setDefaultBackend(name) {
    requireBackend(name);
    this._writeSetting('chat_backend', name);
  }

  /** Persist one key of the data root's CONFIG/advanced-settings.json. */
  _writeSetting(key, value) {
    const configPath = join(this.projectRoot, 'CONFIG', 'advanced-settings.json');
    const config = readJsonFile(configPath, {});
    config[key] = value;
    atomicWrite(configPath, JSON.stringify(config, null, 2) + '\n');
  }

  /** A chat's title / pin / archive / Fast changed on disk: re-read them into its live runtime. */
  refreshMeta(chatId) {
    this.peek(chatId)?.manager.refreshPinnedMeta();
  }

  /**
   * Delete chats. Each: abort and release its runtime, delete its file. A failure is
   * REPORTED per id, never swallowed, and leaves that chat in place.
   * @returns {Promise<{deleted: string[], failed: {id: string, error: string}[]}>}
   */
  async deleteChats(ids) {
    const deleted = [];
    const failed = [];
    for (const raw of ids) {
      const id = String(raw || '');
      try {
        if (!chatStore.isValidId(id)) throw new Error(`invalid chat id: ${JSON.stringify(raw)}`);
        this._deleteChatFile(this.projectRoot, id);
        await this.release(id);
        await removePiMcpConfig({ projectRoot: this.projectRoot, chatId: id });
        this._rows.delete(id);
        this._dropHeld(id);
        this._viewers.delete(id);
        this._showing.delete(id);
        this._speakers.delete(id);
        deleted.push(id);
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }
    for (const [channelId, chatId] of this._channelChats) {
      if (deleted.includes(chatId)) this._channelChats.delete(channelId);
    }
    return { deleted, failed };
  }

  // ---------------------------------------------------------------- channels' chats

  /** The chat a non-web channel drives: kept while it exists, else the most recent Pi chat. */
  channelChatId(channelId) {
    const bound = this._channelChats.get(channelId);
    if (bound && chatStore.loadChat(this.projectRoot, bound)) return bound;
    const id = this.defaultChatId('pi');
    this._channelChats.set(channelId, id);
    return id;
  }

  /** A channel's `/new`: bind it to a fresh (or reused empty) Pi chat. The old chat is untouched. */
  async resetChannelChat(channelId) {
    const id = this.newChat('pi', { avoid: new Set(this._channelChats.values()) });
    this._channelChats.set(channelId, id);
    return id;
  }

  /** Every channel driving `fromId` now drives `toId` (a chat_control new chat / fork). */
  rebindChannels(fromId, toId) {
    for (const [channelId, chatId] of this._channelChats) {
      if (chatId === fromId) this._channelChats.set(channelId, toId);
    }
  }

  /**
   * The model a channel's chat runs on: that chat's own model, else its lane's default
   * (ChatSessionManager#getActiveModelOverride). Null = the lane has no default set.
   */
  channelModel(channelId) {
    return this.runtime(this.channelChatId(channelId)).manager.getActiveModelOverride();
  }

  /**
   * Prompt a channel's chat (Telegram, WhatsApp, webhooks). The web prompts its own
   * chat's router. Tracked, so a web prompt held meanwhile starts when it returns;
   * NOT queued -- a channel's prompt into a running turn is still pi's follow-up.
   */
  prompt(channelId, text, options, meta) {
    const chatId = this.channelChatId(channelId);
    return this.track(chatId, () => this.runtime(chatId).router.prompt(channelId, text, options, meta));
  }

  /** A channel's incoming user message, shown live in tabs on that chat. */
  broadcastUserMessage(message) {
    this.runtime(this.channelChatId(message.channelId)).router.broadcastUserMessage(message);
  }

  /** Persist a channel's user message into the chat that channel drives. */
  appendChannelHistory(channelId, msg) {
    this.runtime(this.channelChatId(channelId)).manager.appendHistoryForBackend('pi', msg);
  }

  // ---------------------------------------------------------------- viewers + activity

  /** How many main-chat sockets show `chatId` (unread vs idle, and idle release). */
  setViewers(chatId, count) {
    if (count > 0) this._viewers.set(chatId, count);
    else this._viewers.delete(chatId);
    this.peek(chatId)?.manager.setMainChatViewers(count);
  }

  viewers(chatId) { return this._viewers.get(chatId) || 0; }

  /** How many main-chat sockets show `chatId`, watched or not. */
  setShowing(chatId, count) {
    if (count > 0) this._showing.set(chatId, count);
    else this._showing.delete(chatId);
  }

  showing(chatId) { return this._showing.get(chatId) || 0; }

  /** How many main-chat sockets show `chatId` AND read it aloud (desk chat's one-speaker rule). */
  setSpeakers(chatId, count) {
    if (count > 0) this._speakers.set(chatId, count);
    else this._speakers.delete(chatId);
  }

  speakers(chatId) { return this._speakers.get(chatId) || 0; }

  /**
   * Mark chat `chatId` read WITHOUT opening it ("Mark all read"): its unread or error mark clears
   * by the same `read` transition a viewer causes (lib/chat-activity.js), and is announced like any
   * other row change. Never builds a runtime: a mark the pool alone holds (restored at boot, or left
   * by a released runtime) is cleared here. Returns whether a mark was cleared.
   */
  markRead(chatId) {
    const row = this._rows.get(chatId);
    if (!row || (row.state !== 'unread' && row.state !== 'error')) return false;
    const rt = this.peek(chatId);
    if (rt) rt.manager.markRead();
    // No runtime, or one that does not hold this row: the pool's own row moves.
    if (this._rows.get(chatId) === row) this._onRow(reduceActivity(row, { type: 'read' }));
    return true;
  }

  _onRow(row) {
    if (row.state === 'idle') this._rows.delete(row.chatId);
    else this._rows.set(row.chatId, row);
    for (const h of this._laneSubs) {
      try { h(row); } catch (err) { console.warn('[MainChats] lane activity handler error:', err.message); }
    }
    // A turn that ended by EVENT -- a Claude turn, whose prompt call returned at the
    // hand-off -- frees the chat here. A microtask, so the event's other listeners (the
    // chat socket's Claude bridge persists the reply on turn_end) run first.
    if (row.state !== 'running' && this._held.has(row.chatId)) queueMicrotask(() => this._drain(row.chatId));
  }

  onLaneActivity(handler) { this._laneSubs.add(handler); return () => this._laneSubs.delete(handler); }

  getLaneActivityRows() { return this._rows.values(); }

  /**
   * Put back the General project's unread and error marks saved by the last run
   * (lib/chat-activity-store.js; plan 2026-11-06-chat-nav-findability.md AC14).
   * Called once at boot; workspace rows are WorkspaceAgentManager's, and a mark
   * whose chat was deleted is dropped. A runtime built later is seeded with the
   * chat's row (see runtime()), so opening the chat clears it the ordinary way.
   * @param {Array<{workspaceId:string, chatId:string, state:string, errorText:string|null, harness:string|null}>} marks
   * @returns {number} how many were restored
   */
  restoreActivityMarks(marks) {
    let restored = 0;
    for (const m of marks) {
      if (m.workspaceId !== GENERAL_PROJECT_ID || !chatStore.isValidId(m.chatId)) continue;
      const chat = chatStore.loadChat(this.projectRoot, m.chatId);
      if (!chat) continue;
      const base = idleRow({ workspaceId: GENERAL_PROJECT_ID, chatId: chat.id, harness: chat.backend, title: chat.title });
      this._rows.set(chat.id, { ...base, state: m.state, errorText: m.state === 'error' ? m.errorText : null });
      restored++;
    }
    return restored;
  }

  /** Ids of the chats some main-chat socket shows (watched or not). */
  shownChatIds() { return new Set(this._showing.keys()); }

  /** handler(chatId, event) for every chat's normalized Claude events. */
  onClaudeEvent(handler) { this._claudeSubs.add(handler); return () => this._claudeSubs.delete(handler); }

  /** handler(chatId, event) for every chat's subagent trace events. */
  onSubagentEvent(handler) { this._subagentSubs.add(handler); return () => this._subagentSubs.delete(handler); }

  _fan(subs, chatId, event) {
    for (const h of subs) {
      try { h(chatId, event); } catch (err) { console.warn('[MainChats] event handler error:', err.message); }
    }
  }

  // ---------------------------------------------------------------- models

  /**
   * ONE chat's Claude model (per chat since 2026-10-21, owner): stored as `model` on
   * the chat record; no other chat changes. Throws for a chat that is not on Claude.
   */
  async setClaudeModel(chatId, spec) {
    return this.runtime(chatId).manager.setClaudeModel(spec);
  }

  /**
   * `chat_claude_model` is now the DEFAULT for Claude chats with no model of their
   * own: persist it, then retune every live Claude runtime that follows it.
   */
  async setDefaultClaudeModel(spec) {
    const model = spec || null;
    this._writeSetting('chat_claude_model', model);
    for (const rt of this._runtimes.values()) {
      if (rt.manager.getActiveBackendName() !== 'claude-code' || rt.manager.ownModel()) continue;
      await rt.manager.applyClaudeModel();
    }
    return { changed: true, model };
  }

  /**
   * `chat_model_override` is the DEFAULT for Pi chats with no model of their own
   * (per chat since 2026-10-21, owner -- the Pi mirror of setDefaultClaudeModel).
   * A model the pi catalog lacks is refused before anything is written; then every
   * live Pi runtime that follows the default is retuned (a refusal there throws).
   */
  async setDefaultPiModel(spec) {
    const model = spec || null;
    const unknown = model ? harnessModelError('pi', model) : null;
    if (unknown) throw new Error(unknown);
    this._writeSetting('chat_model_override', model);
    for (const rt of this._runtimes.values()) {
      if (rt.manager.getActiveBackendName() !== 'pi' || rt.manager.ownModel()) continue;
      const result = await rt.manager.reloadModel(null);
      if (result.error) throw new Error(`chat ${rt.chatId}: ${result.error}`);
    }
    return { changed: true, model };
  }

  /**
   * Set `chatId`'s OWN model on whichever lane the chat is -- that chat only, on
   * both lanes (owner, 2026-10-21); null hands it back to the lane's global default.
   * Builds no session: a chat whose stored model left the registry stays repairable
   * from the picker. A refusal (`{error}`, e.g. a Pi model the registry lacks) throws.
   */
  async setModel(chatId, spec) {
    const rt = this.runtime(chatId);
    if (rt.manager.getActiveBackendName() === 'claude-code') return this.setClaudeModel(chatId, spec);
    const result = await rt.manager.reloadModel(spec || null);
    if (result.error) throw new Error(result.error);
    return result;
  }

  // ---------------------------------------------------------------- the prompt queue

  /**
   * Run `item.run` as chat `chatId`'s next turn: AT ONCE when the chat is idle and
   * nothing is held for it, else HELD at the back of its FIFO and started when every
   * turn before it has ended (`_drain`). A chat is busy while a turn runs
   * (AgentChat#isRunning, which a Claude turn holds through the hand-off until its
   * terminal event) or a dispatch is in flight (`track`: a pi turn's prompt call
   * returns only after the SDK has cleared `isStreaming`). `run` must make the chat
   * read busy before it first yields: the chat socket's turn and `_runNote` call
   * beginTurn, and `track` counts the dispatch from its first line.
   *
   * `owner: true` is a prompt the person typed: announced as `prompt_queued` (with its
   * 1-based position among the chat's held owner prompts) and `prompt_dequeued` when it
   * starts, cancellable (`cancelHeld`) and handed back by Stop (`takeHeld`). `owner:
   * false` is a delivered note: held in the same FIFO so it can never jump ahead of
   * the owner's held prompts, but announced to no one and never handed back.
   * @param {string} chatId
   * @param {{ messageId: string, text: string, owner: boolean, run: () => any }} item
   * @returns {{ position: number, settled: Promise<any> }} position 0 = started now;
   *   `settled` follows `run` (null when an owner prompt was taken back unrun)
   */
  submit(chatId, item) {
    const entry = { ...item, resolve: null, reject: null };
    const settled = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
    if (!this._held.has(chatId) && this._idle(chatId)) {
      this._start(chatId, entry);
      return { position: 0, settled };
    }
    const held = this._held.get(chatId) || [];
    // An OWNER prompt goes ahead of every held NOTE (a fleet update, a [From General
    // Manager] message): the person is waiting on it, a note is not. Owners keep their
    // own order, and so do notes. A note already RUNNING still finishes first.
    const firstNote = entry.owner ? held.findIndex((h) => !h.owner) : -1;
    if (firstNote >= 0) held.splice(firstNote, 0, entry);
    else held.push(entry);
    this._held.set(chatId, held);
    const position = held.filter((h) => h.owner).length;
    if (entry.owner) {
      this._fanQueue({ type: 'prompt_queued', chatId, messageId: entry.messageId, text: entry.text, position });
    }
    return { position, settled };
  }

  /**
   * Run `fn` (a turn's dispatch) counted as in flight on `chatId`, and drain the chat's
   * queue once it settles. Returns `fn`'s promise. The proactive turn and the channels
   * use this directly; every `submit`ted item starts through it.
   */
  track(chatId, fn) {
    this._dispatching.set(chatId, (this._dispatching.get(chatId) || 0) + 1);
    let p;
    try { p = Promise.resolve(fn()); } catch (err) { p = Promise.reject(err); }
    const done = () => {
      const left = this._dispatching.get(chatId) - 1;
      if (left > 0) this._dispatching.set(chatId, left);
      else this._dispatching.delete(chatId);
      this._drain(chatId);
    };
    p.then(done, done);
    return p;
  }

  /** No turn running and no dispatch in flight (held items are not counted here). */
  _idle(chatId) {
    return !this._dispatching.has(chatId) && !this.peek(chatId)?.manager.isRunning();
  }

  /** Running, dispatching or holding: anything that must not cut in (a proactive turn) waits. */
  isBusy(chatId) {
    return this._held.has(chatId) || !this._idle(chatId);
  }

  _start(chatId, entry) {
    this.track(chatId, entry.run).then(entry.resolve, entry.reject);
  }

  /** Start the oldest held item if the chat is idle. Run on every dispatch settle and turn end. */
  _drain(chatId) {
    const held = this._held.get(chatId);
    if (!held || !this._idle(chatId)) return;
    const next = held.shift();
    if (held.length === 0) this._held.delete(chatId);
    if (next.owner) this._fanQueue({ type: 'prompt_dequeued', chatId, messageId: next.messageId });
    this._start(chatId, next);
  }

  /** The owner prompts held for `chatId`, oldest first: [{messageId, text, position}]. */
  heldPrompts(chatId) {
    return (this._held.get(chatId) || []).filter((h) => h.owner)
      .map((h, i) => ({ messageId: h.messageId, text: h.text, position: i + 1 }));
  }

  /**
   * Take ONE held owner prompt back (`cancel_queued`). Returns {messageId, text}, or
   * null when it is not held (already started, already taken back, or never held).
   */
  cancelHeld(chatId, messageId) {
    const held = this._held.get(chatId);
    const i = held ? held.findIndex((h) => h.owner && h.messageId === messageId) : -1;
    if (i < 0) return null;
    const [entry] = held.splice(i, 1);
    if (held.length === 0) this._held.delete(chatId);
    entry.resolve(null);
    return { messageId: entry.messageId, text: entry.text };
  }

  /**
   * Stop: take EVERY held owner prompt back, oldest first, as `turn_stopped.restored`
   * entries [{messageId, text}]. Held notes stay, and run once the chat is idle.
   */
  takeHeld(chatId) {
    const held = this._held.get(chatId) || [];
    const taken = held.filter((h) => h.owner);
    const kept = held.filter((h) => !h.owner);
    if (kept.length > 0) this._held.set(chatId, kept);
    else this._held.delete(chatId);
    for (const entry of taken) entry.resolve(null);
    return taken.map((h) => ({ messageId: h.messageId, text: h.text }));
  }

  /** A deleted chat: its held items never run, and a waiting `deliver` rejects. */
  _dropHeld(chatId) {
    const held = this._held.get(chatId) || [];
    this._held.delete(chatId);
    for (const entry of held) {
      if (entry.owner) entry.resolve(null);
      else entry.reject(new Error(`chat ${chatId} was deleted before the note was delivered`));
    }
  }

  /** handler(event) for every chat's `prompt_queued` / `prompt_dequeued` (each carries `chatId`). */
  onQueueEvent(handler) { this._queueSubs.add(handler); return () => this._queueSubs.delete(handler); }

  _fanQueue(event) {
    for (const h of this._queueSubs) {
      try { h(event); } catch (err) { console.warn('[MainChats] queue event handler error:', err.message); }
    }
  }

  // ---------------------------------------------------------------- delivery

  /**
   * Put `text` into chat `chatId` as a user message and run it, on whichever lane
   * the chat is (its record's backend) -- the ONE lane-agnostic way something other
   * than the person at the composer speaks into a General chat (lib/chat-kinds.js
   * `deliver`). It goes through the chat's prompt queue (`submit`, owner: false), so
   * it never interrupts a turn and never jumps ahead of a prompt the owner has
   * waiting; when its turn comes it persists the message, shows it in every tab on
   * the chat, and prompts the lane. Settles when the lane's prompt call does (pi: the
   * end of the turn; claude: the hand-off, the reply arriving on the chat socket's
   * Claude bridge). Rejects on failure, and when the chat is deleted first.
   * @returns {Promise<{messageId: string}>}
   */
  async deliver(chatId, text) {
    this.runtime(chatId); // throws now for a chat that does not exist
    const id = 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const { settled } = this.submit(chatId, { messageId: id, text, owner: false, run: () => this._runNote(chatId, id, text) });
    await settled;
    return { messageId: id };
  }

  /**
   * Put `text` into chat `chatId` as an assistant message WITHOUT prompting anyone: it is
   * saved to the transcript and shown in every tab on the chat, and no turn starts, so
   * nothing is ever spoken for it (lib/owner-outbox.js `info`). It waits in the chat's
   * FIFO like a delivered note (`submit`, owner: false), so it never lands inside a
   * streaming reply, whose client state a mid-turn broadcast would reset.
   * @returns {{messageId: string, settled: Promise<void>}}
   */
  note(chatId, text) {
    this.runtime(chatId); // throws now for a chat that does not exist
    const id = 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const run = () => {
      const rt = this.runtime(chatId);
      const message = { id, role: 'assistant', content: text, timestamp: Date.now() };
      rt.manager.appendToHistory(message);
      rt.router.broadcastUserMessage(message);
    };
    const { settled } = this.submit(chatId, { messageId: id, text, owner: false, run });
    return { messageId: id, settled };
  }

  /** Mark chat `chatId` unread (unless viewed), after a note landed in it: ChatSessionManager#markUnread. */
  markUnread(chatId) {
    this.runtime(chatId).manager.markUnread();
  }

  async _runNote(chatId, id, text) {
    const rt = this.runtime(chatId);
    const message = { id, role: 'user', content: text, timestamp: Date.now() };
    rt.manager.appendToHistory(message);
    // Busy from here, the Claude hand-off included, until the turn ends (AgentChat#beginTurn).
    rt.manager.beginTurn(message.id);
    rt.router.broadcastUserMessage(message);
    try {
      if (rt.manager.getActiveBackendName() === 'claude-code') await rt.manager.promptClaude(text);
      else await rt.router.prompt('websocket', text);
    } catch (err) {
      rt.manager.endTurn(message.id, { type: 'error', error: err.message });
      throw err;
    }
  }

  // ---------------------------------------------------------------- idle release

  /** Release every runtime idle for `idleMs` that is neither running nor viewed. */
  async sweepIdle() {
    const cutoff = this._now() - this._idleMs;
    for (const rt of [...this._runtimes.values()]) {
      if (rt.lastUsed > cutoff || this.viewers(rt.chatId) > 0 || this.isBusy(rt.chatId)) continue;
      await this.release(rt.chatId, { reflect: true });
    }
  }

  startIdleSweep() {
    if (this._sweepTimer) return;
    this._sweepTimer = setInterval(() => {
      this.sweepIdle().catch((err) => console.warn('[MainChats] idle sweep failed:', err.message));
    }, SWEEP_MS);
    this._sweepTimer.unref?.();
  }
}
