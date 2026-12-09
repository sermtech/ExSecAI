/**
 * WorkspaceAgentManager -- holds ONE live agent runtime per CHAT.
 *
 * A workspace holds any number of agent chats, and several of them may run a
 * turn at the same time. Each chat streams turns, persists its transcript to the
 * agent-store (events.jsonl under .exsecai/agent/<chatId>/), and is resumed by
 * seeding a prior transcript when its entry is (re)built. Opening, creating or
 * deleting one chat never disposes another -- that is what used to kill a turn
 * still running in the chat the user had just switched away from.
 *
 * It runs on the AgentBackend contract (scripts/core/agent-backend.js) so it is
 * harness-agnostic: the default factory wires a Pi ChatSessionManager through
 * createPiBackend, but tests inject a factory returning makeFakeBackend().
 *
 * Every public method takes `chatId` explicitly; null/undefined means the
 * workspace's DEFAULT chat (see defaultChatId). Live state is held in
 * `this.live: Map<chatKey, entry>` with chatKey = `<workspaceId>/<chatId>`, where
 * entry is `{ backend, chatId, contextLevel, unsubscribe, ... }`. WS subscribers
 * live at the MANAGER level (`this.wsSubscribers: Map<workspaceId, Map<chatId|'*',
 * Set<handler>>>`) so they survive a rebuild of their chat's entry (rewind) -- a
 * per-entry Set would orphan the live WebSocket handler. All durable state lives
 * on disk via agent-store -- the manager is restart-safe in the sense that
 * getOrCreateAgent re-picks the default on-disk chat after a restart.
 */
import { EventEmitter } from 'events';
import path from 'path';
import { ChatSessionManager } from './agent-chat.js';
import { createPiBackend } from './backends/pi-backend.js';
import { createClaudeBackend } from './backends/claude-backend.js';
import {
  createAgentChat, listAgentChats, listAgentChatsAsync, agentChatSummaryAsync, agentChatTitle,
  appendAgentEvent, buildAgentTranscript, updateAgentChat, deleteAgentChat,
  readAgentChat, rewindAgentChat, undoAgentRewind, forkAgentChat, moveAgentChat, isValidAgentChatId,
  readAgentChatAsync, HalfDoneMoveError,
} from './agent-store.js';
import { ServiceError } from '../../../core/service-error.js';
import { writeAppendPromptFile, renderTranscriptForSeed } from './backends/claude-seed.js';
import { CONTEXT_LEVELS, buildAgentContextPrefix, workspaceMapFor } from './agent-context.js';
import { loadProjectMemoryBlock } from '../../../core/agent-memory.js';
import { getWorkspaceChanges } from './thread-diff-service.js';
import { STOP_GRACE_MS, stopConfirmed } from './stop-turn.js';
import { planAndReadScreen, buildOnScreenBlock } from './screen-attach.js';
import { resolveVisionConfig } from './vision-config.js';
import { createVisionReader } from './vision-reader.js';
import { readAdvancedSettings } from '../../../core/file-ops.js';
import { isMemoryUnavailable } from '../../../core/memory-index-proxy.js';
import { resolveFast, fastBlockOrEmpty } from '../../../core/fast-mode.js';
import { richUiBlockOrEmpty } from '../../../core/rich-ui.js';
import { phoenixBlockOrEmpty } from '../../../core/phoenix-contract.js';
import { resolveModelSpec } from '../../../core/model-catalog.js';
import { AGENT_HARNESSES, legalHarnessesText } from '../../../core/agent-harness.js';
import { DEFAULT_SETTINGS } from '../../../core/default-settings.js';
import { bankChatTurnCost } from '../../../core/cost-tracking.js';
import { idleRow, reduceActivity, chatKey } from './chat-activity.js';
import { planChatControl, createChatControlQueue, refuse } from './chat-control.js';
import { createWorkspaceChatKind, carryExcerpt } from './chat-kinds.js';
import {
  createActivityRecorder, isActivityEvent as isAgentActivityEvent, DEFAULT_SAVE_LEVEL, NO_ACTIVITY_REPORTED,
} from '../../../core/agent-activity.js';

/** Fallback context-injection level when a chat does not record one. */
const DEFAULT_CONTEXT_LEVEL = 'standard';

/** Activity events that never move an idle row (see chat-activity.js#reduceActivity). */
const IDLE_NOOP_EVENTS = new Set(['tool', 'end', 'stopped', 'read', 'unqueued']);

/**
 * The file-writing tools whose tool_start input names the file they write, by
 * harness tool name -> input key. Pi: `write`/`edit` ({path}); Claude Code:
 * `Write`/`Edit`/`MultiEdit` ({file_path}) and `NotebookEdit` ({notebook_path}).
 * A shell command can write files too and is NOT tracked -- the documents-kind
 * Changes panel says so in its own copy.
 */
const WRITE_TOOL_PATH_KEY = Object.freeze({
  write: 'path', edit: 'path',
  Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path',
});

/**
 * The path a write/edit tool_start names, workspace-relative with forward
 * slashes (absolute when it points outside the workspace), or null for any
 * other tool or an input without the path.
 */
export function touchedPathOf(wsDir, tool, input) {
  const key = WRITE_TOOL_PATH_KEY[tool];
  const raw = key && input && typeof input === 'object' ? input[key] : null;
  if (typeof raw !== 'string' || !raw) return null;
  const root = path.resolve(wsDir);
  const abs = path.resolve(root, raw);
  const inside = abs.startsWith(root + path.sep);
  return (inside ? path.relative(root, abs) : abs).replace(/\\/g, '/');
}

/**
 * Chat ids of every key in `keys` that belongs to `workspaceId`. Workspace and
 * chat ids never contain '/' (agent-store's CHAT_ID_RE; workspace ids are
 * generated), so the prefix `<workspaceId>/` selects exactly one workspace's chats.
 */
/** Does chat `a` beat `b` as a workspace's default: pinned, then later updatedAt. */
function outranksAsDefault(a, b) {
  if (!!a.pinned !== !!b.pinned) return !!a.pinned;
  return (a.updatedAt || '') > (b.updatedAt || '');
}

function chatIdsOf(keys, workspaceId) {
  const prefix = `${workspaceId}/`;
  const out = [];
  for (const k of keys) if (k.startsWith(prefix)) out.push(k.slice(prefix.length));
  return out;
}

/**
 * Default memorySearch: a thin wrapper over the shared memory index's
 * graphSearch, mapping entities + relationships to `{text}` rows. The index is
 * imported LAZILY so tests that inject a fake memorySearch never load the real
 * (LanceDB-backed) singleton.
 * @param {string} projectRoot
 * @returns {(query:string, opts?:{full?:boolean}) => Promise<Array<{text:string}>>}
 */
function makeDefaultMemorySearch(projectRoot) {
  return async (query, { full = false } = {}) => {
    const { getSharedMemoryIndex } = await import('./memory-index-singleton.js');
    const memIdx = getSharedMemoryIndex(projectRoot);
    const maxResults = full ? 12 : 6;
    const res = await memIdx.graphSearch(query, { mode: 'hybrid', maxResults, hops: 2 });
    const rows = [];
    for (const e of res.entities || []) {
      rows.push({ text: `${e.entity_name} (${e.entity_type})` });
    }
    for (const r of res.relationships || []) {
      rows.push({ text: `${r.source_entity} -[${r.keywords}]-> ${r.target_entity}` });
    }
    return rows;
  };
}

/**
 * Default backend factory: branches on `chat.backend`. Pi wraps a fresh
 * ChatSessionManager; 'claude-code' drives a local `claude -p` stream-json
 * session (subscription auth) resuming via the chat's persisted claudeSessionId.
 * Injectable so tests can supply makeFakeBackend().
 * @param {{id:string, directory:string}} workspace
 * @param {Object} chat
 * @param {{projectRoot?:string, mcpConfigPath?:string|null, appendSystemPromptFile?:string|null, onSessionId?:(sid:string)=>void, onSessionLost?:(deadSid:string)=>void}} [ctx]
 * @returns {import('../../../core/agent-backend.js').AgentBackend}
 */
export function defaultBackendFactory(workspace, chat, ctx = {}) {
  if (chat.backend === 'claude-code') {
    return createClaudeBackend({
      cwd: workspace.directory,
      projectRoot: ctx.projectRoot,
      model: chat.model || null,
      sessionId: chat.claudeSessionId || null,
      mcpConfigPath: ctx.mcpConfigPath || null,
      // Post-rewind/fork re-seed: a fresh Claude session (no session id) with a
      // truncated transcript is seeded via an append-file (native --resume is
      // all-or-nothing). Computed in _buildEntry and forwarded here.
      appendSystemPromptFile: ctx.appendSystemPromptFile || null,
      onSessionId: ctx.onSessionId,
      onSessionLost: ctx.onSessionLost,
    });
  }
  // A workspace chat is a CHAT surface: it gets the app-capability tools (lib/capabilities/).
  // It WORKS in the workspace folder but its shared tools (notify, memory, tasks) read
  // the DATA root -- built with the workspace as the only root, notify read
  // <workspace>/CONFIG and every Telegram send failed as telegram-disabled (2026-10-01).
  if (!ctx.projectRoot) throw new Error('defaultBackendFactory: the pi lane needs ctx.projectRoot (the data root)');
  // `modelSpec`: the chat record's own model, so a pick survives a restart; the
  // global chat_model_override is the main chat's and is never read here.
  // `toolChat`: the chat's own identity, so its chat_control tool acts on THIS chat.
  const chatManager = new ChatSessionManager(workspace.directory, {
    capabilityTools: true, dataRoot: ctx.projectRoot, modelSpec: chat.model || null,
    toolChat: { workspaceId: workspace.id, chatId: chat.id },
  });
  return createPiBackend({ chatManager });
}

/**
 * Default Pi-tools MCP-config builder: writes the `--mcp-config` JSON for ONE chat
 * (lazily imported so non-Claude flows never load the MCP SDK). Returns the config path.
 * @param {string} projectRoot
 * @param {{ workspaceId: string, chatId: string, projectDir?: string }} chat projectDir: the workspace folder (memory_write scope 'project')
 */
async function defaultMcpConfigBuilder(projectRoot, { workspaceId, chatId, projectDir }) {
  const { writePiMcpConfig } = await import('./backends/pi-mcp-config.js');
  // The CHAT variant: workspace chats get the app-capability tools on the Claude lane
  // too, and their own file so chat_control acts on THIS chat.
  return writePiMcpConfig({ projectRoot, capabilityTools: true, workspaceId, chatId, projectDir });
}

/**
 * What a raw backend event becomes on the workspace wire. Activity detail rides
 * the capped `activity` message instead, so the raw thinking_* / tool_update
 * events are not forwarded, and the legacy tool_start / tool_end keep their old
 * fields only -- never an uncapped input or output. Everything else as is.
 */
function legacyWireEvent(event) {
  switch (event.type) {
    case 'thinking_start': case 'thinking_delta': case 'thinking_end': case 'tool_update':
      return null;
    case 'tool_start':
      return { type: 'tool_start', stepId: event.stepId, tool: event.tool };
    case 'tool_end':
      return { type: 'tool_end', stepId: event.stepId, outcome: event.outcome };
    default:
      return event;
  }
}

/** Why a chat cannot move to another workspace (WorkspaceAgentManager#moveChat), with the route's status. */
export class ChatMoveError extends ServiceError {}

export class WorkspaceAgentManager {
  constructor({ wsManager, backendFactory, threadManager, projectRoot, memoryDir, memorySearch, computeChanges, mcpConfigBuilder, busyRegistry, hasDrawingSkill, resolveModel, readSettings, createVisionReader: visionReaderFactory, stopGraceMs } = {}) {
    if (!wsManager) throw new Error('WorkspaceAgentManager requires { wsManager }');
    if (!threadManager) throw new Error('WorkspaceAgentManager requires { threadManager }');
    // REQUIRED, never process.cwd(): the ledger, settings and memory index all
    // hang off it, and the server's cwd is CODE_ROOT (root AGENTS.md, "process.cwd()
    // IS NEVER THE DATA ROOT") -- a default would bank spend into the repo.
    if (!projectRoot) throw new Error('WorkspaceAgentManager requires { projectRoot } (the data root)');
    this.wsManager = wsManager;
    this.threadManager = threadManager;
    this.backendFactory = backendFactory || defaultBackendFactory;
    this.projectRoot = projectRoot;
    /** Where chat turn spend is banked (the shared ledger; thread-manager's rule). */
    this.memoryDir = memoryDir || path.join(this.projectRoot, 'MEMORY');
    /**
     * Optional shared WorkspaceBusyRegistry (M7 collision guard). While a spin-off
     * worktree is squash-merging into the workspace, prompts are QUEUED and fired
     * when the merge clears; a `workspace_busy` event surfaces the state to the UI.
     * The manager also marks turns active/idle so a merge can wait for the agent.
     */
    this.busyRegistry = busyRegistry || null;
    /**
     * Every held prompt, in ONE global FIFO: `{workspaceId, chatId, payload}`.
     * A prompt is held while its workspace is merging, while the
     * `max_parallel_chats` cap is full, or behind an earlier held prompt of the
     * same chat. One array (not one queue per chat) is what makes the drain
     * order "oldest held prompt anywhere" across workspaces.
     * @type {Array<{workspaceId:string, chatId:string, payload:object}>}
     */
    this._promptQueue = [];
    /**
     * chatKeys with a live turn in flight. Each one balances exactly one
     * begin/endTurn on the registry, which COUNTS per workspace -- so N chats
     * running in one workspace hold it busy until the last of them ends.
     * @type {Set<string>}
     */
    this._turnActive = new Set();
    /**
     * chatKeys of a chat being moved to another workspace (moveChat), old AND new key. `prompt`
     * and `getOrCreateAgent` refuse them, so nothing rebuilds a runtime from a folder that is leaving.
     * @type {Set<string>}
     */
    this._moving = new Set();
    /** The fs operations of a move (agent-store#moveAgentChat `ops`); a test stands in a second drive. */
    this._moveOps = undefined;
    /**
     * chatKey -> turn GENERATION, bumped when a turn takes the bit and when it
     * is aborted. A turn being prepared (getOrCreateAgent, the screen read, the
     * context prefix) re-checks it after every await and bails when it moved,
     * so Stop during preparation really stops the turn, and a stale prepared
     * turn can never end a NEWER turn of the same chat. @type {Map<string, number>}
     */
    this._turnGen = new Map();
    /**
     * Per-chat activity rows (lib/chat-activity.js), keyed by chatKey. Only
     * non-idle rows are kept; an absent key reads as idle. In memory: a restart
     * forgets unread/error marks. @type {Map<string, object>}
     */
    this._activity = new Map();
    /**
     * Emits 'change' ({workspaceId, chatId}) on every activity transition --
     * the `chat-activity` stream topic listens here. Same shape as
     * ThreadManager.events.
     */
    this.events = new EventEmitter();
    /** Last merging bit emitted per ws, so we only react to merge transitions. @type {Map<string, boolean>} */
    this._lastMerging = new Map();
    if (this.busyRegistry) {
      this._unsubBusy = this.busyRegistry.onChange((wsId, state) => this._onBusyChange(wsId, state));
    }
    /**
     * Injectable Changes-panel computer, `(workspace, { touched }) => Promise<diff>`.
     * Default is thread-diff-service#getWorkspaceChanges (kind-aware: a git
     * diff for 'code', the touched paths for 'documents'); tests inject a fake
     * so they stay hermetic and never shell out to git.
     */
    this.computeChanges = computeChanges || getWorkspaceChanges;
    /**
     * chatKey -> { again } for a Changes computation in flight. One per chat:
     * a request arriving while one runs sets `again` (the latest touched list
     * wins) and is served by ONE follow-up run, so responses ending in quick
     * succession never stack git processes. @type {Map<string, { again: string[]|null }>}
     */
    this._changesInFlight = new Map();
    /**
     * Injectable builder for the Pi-tools `--mcp-config` (Claude backend). Default
     * writes it via pi-mcp-config (lazily imported). Tests inject a fake so they
     * neither write the config nor load the MCP SDK.
     */
    this.mcpConfigBuilder = mcpConfigBuilder || defaultMcpConfigBuilder;
    /**
     * Injectable memory lookup used to build the context-injection prefix.
     * Default wraps the shared memory index (lazily imported). Tests inject a
     * fake so the real index is never loaded.
     */
    this.memorySearch = memorySearch || makeDefaultMemorySearch(this.projectRoot);
    /**
     * Seams for the vision guard (see `prompt`). Injectable because
     * `resolveModelSpec` reads a module-global registry that only exists once
     * `initModelCatalog` has run at server boot: a test without one would see
     * every image refused as "the model cannot see", which is safe but
     * indistinguishable from a genuinely blind model.
     */
    this.resolveModel = resolveModel || resolveModelSpec;
    this.readSettings = readSettings || readAdvancedSettings;
    this.stopGraceMs = stopGraceMs ?? STOP_GRACE_MS;
    this.createVisionReader = visionReaderFactory || createVisionReader;
    /**
     * When true, the per-turn context prefix carries a soft-default Excalidraw
     * drawings grounding note (see agent-context.buildDrawingGroundingNote).
     * INJECTED (default false) so unit tests stay independent of the machine's
     * installed skills; index.js wires the real findSkill('excalidraw-skill')
     * check. Skill-gated so the portable skill is unaffected elsewhere.
     */
    this.hasDrawingSkill = !!hasDrawingSkill;
    /**
     * chatKey -> cached promise for that chat's `--mcp-config` JSON, which bridges
     * Pi's custom tools into the Claude backend (built on the chat's first build).
     * See _ensurePiMcpConfig. @type {Map<string, Promise<string>>}
     */
    this._mcpConfigPromises = new Map();
    /**
     * chat_control for workspace chats (lib/chat-control.js, shared with the General
     * chat): one queued action per chat, run once that chat's turn has ended. See
     * requestControl.
     */
    this._controlQueue = createChatControlQueue({
      label: '[WorkspaceAgent]',
      isRunning: (key) => this._turnActive.has(key),
      run: (job) => this._runControl(job),
      onError: (job, err) => this._emitToSubscribers(job.workspaceId, job.chatId, {
        type: 'error', error: `Could not ${job.description}: ${err.message}`,
      }),
    });
    /** This kind's chat-kind adapter (lib/chat-kinds.js): chat_control's new-chat and model moves. */
    this._kind = createWorkspaceChatKind({ wsManager: this.wsManager, agents: this });
    /**
     * One live entry per CHAT, keyed by chatKey(workspaceId, chatId).
     * @type {Map<string, { backend, chatId, backendName, model, contextLevel, costTotal, unsubscribe }>}
     */
    this.live = new Map();
    /**
     * Manager-level WS subscribers: workspaceId -> (chatId | '*') -> handlers.
     * These belong to live WebSocket connections and survive a rebuild of their
     * chat's entry (rewind), so the backend event fan-out targets this map, not a
     * per-entry set. '*' receives every chat of the workspace.
     * @type {Map<string, Map<string, Set<Function>>>}
     */
    this.wsSubscribers = new Map();
    /**
     * How many sockets have a PERSON watching each chat (chatKey -> count), set
     * by the client's `watch` message: panel open, this chat on screen, page
     * visible. Separate from wsSubscribers on purpose -- a voice-roster socket
     * subscribes to a chat it is only carrying a reply for, and counting it made
     * every reply you walked away from end idle instead of unread (2026-10-20).
     * @type {Map<string, number>}
     */
    this._watchers = new Map();
    /** In-flight getOrCreateAgent promises by chatKey, so concurrent callers share one entry. */
    this._pending = new Map();
  }

  _resolveWorkspace(workspaceId) {
    const ws = this.wsManager.get(workspaceId);
    if (!ws || !ws.directory) throw new Error(`Unknown workspace: ${workspaceId}`);
    return ws;
  }

  /**
   * The workspace's DEFAULT chat: of the non-archived chats, a pinned one first,
   * then the most recently UPDATED (last message) -- the chat in use, not the
   * newest created (2026-10-29, chat UX finding V1: a harness switch, a Branch
   * or a stray "+" silently became the voice target). Ties keep listAgentChats
   * order; that order itself (the navigator's) is untouched. Created on the pi
   * backend if there is none. Synchronous on purpose -- the store is
   * synchronous, so two concurrent callers on an empty workspace cannot both
   * create one. The client mirror is nav-adapter.ts#defaultChatIdOf.
   * @returns {string}
   */
  defaultChatId(workspaceId) {
    const workspace = this._resolveWorkspace(workspaceId);
    const live = listAgentChats(workspace.directory).filter((c) => !c.archived);
    const chat = live.reduce((best, c) => (best && !outranksAsDefault(c, best) ? best : c), null)
      || createAgentChat(workspace.directory, { backend: 'pi' });
    return chat.id;
  }

  /** `chatId` as given, or the default chat's id when it is null/undefined. */
  _chatIdOrDefault(workspaceId, chatId) {
    return chatId ?? this.defaultChatId(workspaceId);
  }

  /**
   * Wire a backend for a given chat: subscribe (persist assistant/tool turns +
   * fan out to the MANAGER-level wsSubscribers for this chat) and start the
   * session. Returns the entry. Fanning out through `_emitToSubscribers`
   * (resolved per-event, not captured) keeps events flowing to live WS handlers
   * across a rebuild of this chat's entry.
   */
  async _buildEntry(workspaceId, workspace, chat, { seedTranscript } = {}) {
    const wsDir = workspace.directory;
    // Only Claude chats need the Pi-tools MCP bridge; building it for Pi would
    // needlessly write the config + load the MCP SDK.
    const mcpConfigPath = chat.backend === 'claude-code' ? await this._ensurePiMcpConfig(workspaceId, chat.id, wsDir) : null;
    // Claude re-seed rule: a fresh session (no native session id) with a non-empty
    // seed transcript (post-rewind/fork) is seeded via a one-shot append-file --
    // native --resume cannot partially rewind. A restored chat (has a session id)
    // resumes it and skips the seed; the claude-backend guard drops the file once
    // the fresh session captures its own id. Pi ignores this (re-seeds via seedTranscript).
    //
    // Computed whenever there is a transcript, INCLUDING when a session id is
    // stored. The backend guard drops the file while that id is live, so a
    // healthy resume keeps identical argv -- but if the CLI then refuses the id
    // (the conversation was deleted, or the workspace moved and orphaned it),
    // the backend clears the id and respawns, and the seed is the only thing
    // standing between the user and a chat that has forgotten everything.
    // Gating this on `!chat.claudeSessionId` is what made that recovery
    // unreachable for exactly the chats that needed it.
    const appendSystemPromptFile =
      (chat.backend === 'claude-code' && seedTranscript && seedTranscript.length)
        ? writeAppendPromptFile(renderTranscriptForSeed(seedTranscript))
        : null;
    const backend = this.backendFactory(workspace, chat, {
      projectRoot: this.projectRoot,
      mcpConfigPath,
      appendSystemPromptFile,
      // Claude captures its session id on the first turn; persist it so the chat
      // survives a restart and resumes via --resume.
      onSessionId: (sid) => this._persistSessionId(wsDir, chat.id, sid),
      // The CLI refused to resume the stored id, so the chat record is now
      // pointing at a conversation that does not exist. Clear it: leaving it
      // there is what turned "one failed turn" into a chat that answered
      // nothing for two weeks.
      onSessionLost: () => this._persistSessionId(wsDir, chat.id, null),
    });
    if (seedTranscript) backend.seedTranscript(seedTranscript);
    const entry = {
      backend,
      chatId: chat.id,
      backendName: chat.backend,
      model: chat.model || null,
      contextLevel: chat.contextLevel || DEFAULT_CONTEXT_LEVEL,
      /** Per-session accumulated USD cost (Claude turn_end.cost; Pi carries none). */
      costTotal: 0,
      /** Last prompt/open/view, for LRU eviction (_evictIdle). */
      lastUsed: Date.now(),
      /**
       * The CURRENT turn's streamed text, reset when the turn ends (turn_end,
       * a terminal error, or abort). Deltas are ephemeral on the wire, so a
       * socket that attaches mid-turn -- the chat panel mounts only the active
       * tab, so every switch back to a running chat is one -- would otherwise
       * render nothing until the next delta. agent_history carries it as
       * `streamText` (see getStreamText).
       */
      streamText: '',
      /**
       * Set by abort(), cleared when the next turn is handed to the backend.
       * While set, the stopped run's late events (pi delivers its agent_end
       * after the abort settles) are dropped: forwarded, a late agent_end
       * chimed "finished" for a run the user stopped, and ended whatever turn
       * was running by then.
       */
      stoppedRun: false,
      /**
       * The RUN's activity (thinking, tools) -- core/agent-activity.js. Created on
       * the run's first activity event, reset when a prompt STARTS a run (see
       * _startTurn), saved and dropped at agent_end / error. Its snapshot is the
       * reconnect seed (getActivitySnapshot). Plan: docs/plans/2026-09-28-agent-activity.md
       */
      activity: null,
      /** The id of the last assistant_message this run persisted -- what its activity attaches to. */
      runLastAssistantId: null,
      /**
       * Workspace-relative paths this RESPONSE's write/edit tools named
       * (touchedPathOf), in first-seen order. Handed to the Changes computation
       * at agent_end/error, then reset, so it is per response.
       */
      touched: new Set(),
      unsubscribe: null,
    };
    const reported = backend.capabilities?.activity ?? NO_ACTIVITY_REPORTED;
    entry.unsubscribe = backend.subscribe((event) => {
      if (entry.stoppedRun) return;
      try {
        if (event.type === 'turn_end') {
          entry.runLastAssistantId = appendAgentEvent(wsDir, chat.id, { type: 'assistant_message', text: event.text || '' }).id;
        } else if (event.type === 'error') {
          // Kept so a reload still shows WHY the turn failed (agent-store replays
          // it as a system row in the displayed history, never in the seed).
          appendAgentEvent(wsDir, chat.id, { type: 'error', text: String(event.error || 'Unknown error') });
        } else if (event.type === 'tool_start') {
          appendAgentEvent(wsDir, chat.id, { type: 'tool', phase: 'start', stepId: event.stepId, tool: event.tool });
        } else if (event.type === 'tool_end') {
          appendAgentEvent(wsDir, chat.id, { type: 'tool', phase: 'end', stepId: event.stepId, outcome: event.outcome });
        }
      } catch {
        // Persistence is best-effort; never break the live stream on a disk error.
      }
      if (isAgentActivityEvent(event)) {
        if (!entry.activity) entry.activity = createActivityRecorder({ harness: chat.backend, reported });
        const wire = entry.activity.apply(event);
        if (wire) this._emitToSubscribers(workspaceId, chat.id, { type: 'activity', harness: chat.backend, reported, event: wire });
      }
      if (event.type === 'agent_end' || event.type === 'error') this._saveRunActivity(wsDir, chat.id, entry);
      if (event.type === 'text_delta' && typeof event.delta === 'string') {
        entry.streamText += event.delta;
      } else if (event.type === 'turn_end' || event.type === 'error') {
        entry.streamText = '';
      }
      const forwarded = legacyWireEvent(event);
      if (forwarded) this._emitToSubscribers(workspaceId, chat.id, forwarded);
      if (event.type === 'tool_start') {
        const touched = touchedPathOf(wsDir, event.tool, event.input);
        if (touched) entry.touched.add(touched);
        this._setActivity(workspaceId, chat.id, { type: 'tool', tool: event.tool, input: event.input });
      } else if (event.type === 'error') {
        this._setActivity(workspaceId, chat.id, { type: 'error', error: event.error });
      } else if (event.type === 'agent_end') {
        this._setActivity(workspaceId, chat.id, { type: 'end' });
      }
      // The RESPONSE is over on agent_end or a terminal error -- NOT on
      // turn_end. Pi emits turn_end after EACH model call of a multi-step
      // answer and agent_end once at the end (pi-backend.js); ending on the
      // first turn_end dropped a still-working Pi agent out of the cap, showed
      // it unread while it worked, and let a merge squash a half-written tree.
      // Claude synthesizes agent_end right after its one turn_end, and emits
      // only `error` on failure. Persistence and cost stay on turn_end below:
      // they are per model call. The Changes panel is per RESPONSE: computing
      // it on every turn_end ran a full git diff per model call (measured
      // 2026-10-01: 39-45 s of blocked event loop each).
      if (event.type === 'agent_end' || event.type === 'error') {
        this._endTurn(workspaceId, chat.id);
        const touched = [...entry.touched];
        entry.touched = new Set();
        this._emitChanges(workspaceId, chat.id, touched);
      }
      if (event.type === 'turn_end') {
        if (typeof event.cost === 'number' && event.cost > 0) {
          // BANKED, not only summed: the daily budget gate reads the ledger, and
          // until 2026-09-27 this total went nowhere else.
          bankChatTurnCost({
            memoryDir: this.memoryDir, workspaceId, chatId: chat.id, harness: chat.backend, cost: event.cost,
          }).catch((err) => console.error(`[WorkspaceAgent] banking ${workspaceId}/${chat.id} turn cost failed:`, err.message));
          entry.costTotal += event.cost;
          this._emitToSubscribers(workspaceId, chat.id, { type: 'cost', total: entry.costTotal, lastTurn: event.cost });
        }
      }
    });
    await backend.getOrCreateSession();
    return entry;
  }

  /**
   * Fan one chat's event out to that chat's live WS subscribers and the
   * workspace's '*' subscribers (resolved per-call, not captured, so it survives
   * a rebuild of the chat's entry). The event is COPIED with `chatId` stamped on
   * it: the backend's own object is never mutated, and a '*' subscriber can
   * tell the chats apart.
   */
  _emitToSubscribers(workspaceId, chatId, event) {
    const byChat = this.wsSubscribers.get(workspaceId);
    if (!byChat) return;
    const stamped = { ...event, chatId };
    for (const key of [chatId, '*']) {
      const handlers = byChat.get(key);
      if (handlers) for (const handler of handlers) handler(stamped);
    }
  }

  /**
   * The turn's memory lookup. Memory is optional context, so when the index cannot
   * answer (timeout, host exit, proxy closed) the turn runs without it and the chat
   * says so. Any other error is a bug and still fails the turn.
   */
  _memorySearchForTurn(workspaceId, chatId) {
    return async (query, opts) => {
      try {
        return await this.memorySearch(query, opts);
      } catch (err) {
        if (!isMemoryUnavailable(err)) throw err;
        console.warn(`[WorkspaceAgent] memory skipped for ${workspaceId}/${chatId}: ${err.message}`);
        this._emitToSubscribers(workspaceId, chatId, {
          type: 'memory_skipped',
          message: 'Memory did not answer in time, so this turn is running without memory.',
        });
        return [];
      }
    };
  }

  /**
   * Fan a WORKSPACE-level event (one no single chat owns, e.g. workspace_busy)
   * out to every subscriber of the workspace, chat-scoped and '*' alike. It
   * carries no chatId because it is about all of them.
   */
  _emitToWorkspace(workspaceId, event) {
    const byChat = this.wsSubscribers.get(workspaceId);
    if (!byChat) return;
    for (const handlers of byChat.values()) for (const handler of handlers) handler(event);
  }

  /**
   * Persist the Claude session id captured on the first turn so the chat resumes
   * (via --resume) after a restart. Best-effort: a disk failure is logged, not
   * thrown, so it never breaks the live turn.
   */
  _persistSessionId(wsDir, chatId, sessionId) {
    try {
      updateAgentChat(wsDir, chatId, { claudeSessionId: sessionId });
    } catch (err) {
      console.error('[WorkspaceAgent] failed to persist claude session id:', err.message);
    }
  }

  /**
   * Resolve (build once per chat, then cache) the `--mcp-config` path that bridges
   * Pi's custom tools into this chat's Claude backend. Per chat because the config
   * names the chat: its chat_control tool acts on that chat and no other.
   */
  async _ensurePiMcpConfig(workspaceId, chatId, projectDir) {
    // Cache the PROMISE (not the resolved path) so concurrent opens of one chat
    // share one build; reset on failure so a later call retries.
    const key = chatKey(workspaceId, chatId);
    let p = this._mcpConfigPromises.get(key);
    if (!p) {
      p = Promise.resolve(this.mcpConfigBuilder(this.projectRoot, { workspaceId, chatId, projectDir }))
        .catch((err) => { this._mcpConfigPromises.delete(key); throw err; });
      this._mcpConfigPromises.set(key, p);
    }
    return p;
  }

  /**
   * How many handlers are subscribed to exactly this chat ('*' not counted):
   * the sockets showing it. Desk chat (lib/desk-chat.js) asks it to leave a
   * reply to a tab that is showing the chat, so it is never spoken twice.
   * @param {string} workspaceId
   * @param {string} chatId
   */
  subscriberCount(workspaceId, chatId) {
    return this.wsSubscribers.get(workspaceId)?.get(chatId)?.size ?? 0;
  }

  /** True when anyone (this chat's or the workspace's '*' subscribers) is listening. */
  _hasSubscribers(workspaceId, chatId) {
    const byChat = this.wsSubscribers.get(workspaceId);
    if (!byChat) return false;
    return [chatId, '*'].some((k) => (byChat.get(k)?.size ?? 0) > 0);
  }

  /**
   * Compute the Changes panel payload once for a finished response and emit it
   * as a `changes` event -- only while someone is subscribed (the REST
   * `GET /:id/changes` covers a panel that opens later). One computation per
   * chat in flight; requests arriving meanwhile coalesce into ONE follow-up run
   * with the latest touched list. A failure (e.g. a transient git index.lock)
   * must NOT break the chat stream: it is logged and an empty diff is emitted
   * so the panel clears rather than goes stale.
   * @param {string[]} touched - this response's write/edit paths (touchedPathOf)
   */
  _emitChanges(workspaceId, chatId, touched) {
    if (!this._hasSubscribers(workspaceId, chatId)) return;
    const key = chatKey(workspaceId, chatId);
    const running = this._changesInFlight.get(key);
    if (running) { running.again = touched; return; }
    const state = { again: null };
    this._changesInFlight.set(key, state);
    (async () => {
      let next = touched;
      while (next) {
        let diff;
        try {
          diff = await this.computeChanges(this._resolveWorkspace(workspaceId), { touched: next });
        } catch (err) {
          console.error('[WorkspaceAgent] live changes diff failed:', err.message);
          diff = { base: null, files: [] };
        }
        this._emitToSubscribers(workspaceId, chatId, { type: 'changes', diff });
        next = state.again;
        state.again = null;
      }
    })().finally(() => this._changesInFlight.delete(key));
  }

  /**
   * Resolve (or lazily build) the live entry for one chat; `chatId` null means
   * the workspace's default chat. After a restart this re-picks the default
   * on-disk chat, or creates one if none exist. An explicit id that is not a
   * chat of this workspace THROWS `Agent chat not found`.
   */
  async getOrCreateAgent(workspaceId, chatId = null) {
    const id = this._chatIdOrDefault(workspaceId, chatId);
    const key = chatKey(workspaceId, id);
    this._refuseWhileMoving(key);
    const existing = this.live.get(key);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing;
    }
    const inFlight = this._pending.get(key);
    if (inFlight) return inFlight;
    const promise = (async () => {
      const workspace = this._resolveWorkspace(workspaceId);
      const chat = readAgentChat(workspace.directory, id);
      if (!chat) throw new Error(`Agent chat not found: ${id}`);
      // Seed the display transcript from events.jsonl so a reload/restart shows
      // prior turns. No-op for Pi (it reloads its own on-disk chat); for Claude
      // this restores the visible history (context itself resumes via --resume).
      const entry = await this._buildEntry(workspaceId, workspace, chat, {
        seedTranscript: buildAgentTranscript(workspace.directory, chat.id),
      });
      this.live.set(key, entry);
      this._evictIdle(key);
      return entry;
    })().finally(() => this._pending.delete(key));
    this._pending.set(key, promise);
    return promise;
  }

  /**
   * Subscribe to one chat's event stream, or to every chat of the workspace with
   * `chatId` '*'. Every event carries `chatId`. The handler is registered
   * SYNCHRONOUSLY at the manager level and survives a rebuild of the chat's
   * entry. Subscribing builds nothing: a chat's entry is built by whatever first
   * drives it (prompt, getOrCreateAgent, openChat).
   * @param {string} workspaceId
   * @param {string} chatId - a chat id, or '*' for all chats of the workspace
   * @param {(event:object) => void} handler
   * @returns {() => void} unsubscribe
   */
  subscribe(workspaceId, chatId, handler) {
    if (typeof chatId !== 'string' || !chatId) {
      throw new Error(`subscribe needs a chat id or '*', got: ${chatId}`);
    }
    if (typeof handler !== 'function') throw new Error('subscribe needs a handler function');
    let byChat = this.wsSubscribers.get(workspaceId);
    if (!byChat) {
      byChat = new Map();
      this.wsSubscribers.set(workspaceId, byChat);
    }
    let handlers = byChat.get(chatId);
    if (!handlers) {
      handlers = new Set();
      byChat.set(chatId, handlers);
    }
    handlers.add(handler);
    const viewed = this.live.get(chatKey(workspaceId, chatId));
    if (viewed) viewed.lastUsed = Date.now();
    return () => {
      const set = this.wsSubscribers.get(workspaceId)?.get(chatId);
      if (set) set.delete(handler);
    };
  }

  /**
   * A person is watching this chat (its tab is on screen and visible): the
   * first watcher reads it, and a turn that ends while any watch is held is
   * idle rather than unread. Returns the release, which is idempotent.
   * @param {string} workspaceId
   * @param {string} chatId
   * @returns {() => void}
   */
  watch(workspaceId, chatId) {
    if (typeof chatId !== 'string' || !chatId) throw new Error(`watch needs a chat id, got: ${chatId}`);
    const key = chatKey(workspaceId, chatId);
    this._watchers.set(key, (this._watchers.get(key) ?? 0) + 1);
    this.markRead(workspaceId, chatId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this._watchers.get(key) ?? 1) - 1;
      if (left > 0) this._watchers.set(key, left);
      else this._watchers.delete(key);
    };
  }

  /**
   * Set the context-injection level for one chat's live entry.
   * Validates against CONTEXT_LEVELS (fail-fast on an unknown level).
   * @param {string} workspaceId
   * @param {string|null} chatId
   * @param {string} level
   */
  async setContextLevel(workspaceId, chatId, level) {
    if (!CONTEXT_LEVELS.includes(level)) {
      throw new Error(`Invalid context level: ${level} (expected one of ${CONTEXT_LEVELS.join(', ')})`);
    }
    const entry = await this.getOrCreateAgent(workspaceId, chatId);
    entry.contextLevel = level;
  }

  /**
   * Drive one turn: persist the ORIGINAL user_message, build a context prefix
   * for the entry's level, then prompt the backend with the prefixed text. The
   * assistant_message + tool lines are persisted via the subscription wired in
   * _buildEntry; streaming reaches subscribers the same way.
   */
  async prompt(workspaceId, chatId, { text, images, opts, messageId, phoenix } = {}) {
    // Resolve the default chat NOW, so the queue, the turn bit and the entry
    // below all name the same chat even if the default moves meanwhile.
    const id = this._chatIdOrDefault(workspaceId, chatId);
    // A chat being moved to another workspace takes no prompt (moveChat): refused, not held.
    this._refuseWhileMoving(chatKey(workspaceId, id));
    // Validate BEFORE any gate or bit: a prompt for an unknown workspace or a
    // chat that does not exist must be refused, not held, and must never take
    // the turn bit (a bit taken by a turn that cannot start latches a global
    // cap slot for good).
    this._requireChat(workspaceId, id);
    const key = chatKey(workspaceId, id);
    const payload = { text, images, opts, messageId, phoenix };
    // A prompt is HELD (queued, FIFO per chat and across chats) when:
    //  - a spin-off worktree is merging into the workspace (M7 collision
    //    guard; the owner chose queue + auto-run over block, and the UI already
    //    knows from workspace_busy);
    //  - the chat already has held prompts, so its own messages never overtake
    //    each other;
    //  - the chat has no turn of its own and `max_parallel_chats` turns are
    //    running anywhere;
    //  - the chat IS mid-turn, on EVERY harness. One queue, ours: a prompt
    //    handed to a harness's own follow-up queue (pi's) cannot be taken
    //    back by Stop -- it was persisted, and pi's abort() leaves its queue
    //    intact -- so it surfaced later as a message nobody saw answered.
    //    Held here it is unpersisted and abort() returns it to the composer.
    const active = this._turnActive.has(key);
    if (this.busyRegistry?.isMerging(workspaceId)
      || this._promptQueue.some((q) => q.workspaceId === workspaceId && q.chatId === id)
      || (!active && this._turnActive.size >= this._maxParallelChats())
      || active) {
      this._enqueuePrompt(workspaceId, id, payload);
      return;
    }
    return this._startTurn(workspaceId, id, payload);
  }

  /** Throw unless `workspaceId` is known and `chatId` is one of its chats. */
  _requireChat(workspaceId, chatId) {
    const workspace = this._resolveWorkspace(workspaceId);
    if (!readAgentChat(workspace.directory, chatId)) throw new Error(`Agent chat not found: ${chatId}`);
  }

  /**
   * Drive one turn, PAST every hold gate -- the one path both a fresh prompt
   * and the queue drain use, so a drained prompt can never be re-held by its
   * own chat's queue (that loop spun the event loop forever). Persists the
   * ORIGINAL user_message, builds a context prefix for the entry's level, then
   * prompts the backend with the prefixed text. The assistant_message + tool
   * lines are persisted via the subscription wired in _buildEntry; streaming
   * reaches subscribers the same way.
   */
  async _startTurn(workspaceId, id, { text, images, opts, messageId, phoenix }) {
    this._requireChat(workspaceId, id);
    const key = chatKey(workspaceId, id);
    // Mark the turn active BEFORE any await so a concurrent merge's
    // waitForAgentIdle always observes it -- otherwise a merge could slip into
    // the getOrCreateAgent / context-prefix gap and squash a half-written tree.
    // Balanced by _endTurn on the agent_end/error event in _buildEntry's
    // subscription, or below if anything up to backend.prompt throws -- but
    // ONLY if this call took the bit: a Pi follow-up into a running turn must
    // never end that turn when it fails.
    const tookBit = this._beginTurn(workspaceId, id);
    // A prompt that STARTS a run starts its activity afresh; a Pi follow-up that
    // joins a running turn (tookBit false) keeps the run's record.
    if (tookBit) {
      const running = this.live.get(key);
      if (running) { running.activity = null; running.runLastAssistantId = null; }
    }
    const gen = this._turnGen.get(key);
    // Stopped (or superseded) while we awaited: abort() already released the
    // bit it bumped the generation for, so bail without touching it.
    const stopped = () => this._turnGen.get(key) !== gen;
    try {
      const entry = await this.getOrCreateAgent(workspaceId, id);
      if (stopped()) return;
      const workspace = this._resolveWorkspace(workspaceId);

      // Vision guard. Until this existed, `images` went straight to
      // `entry.backend.prompt` and `pi-backend.js` accepted them on the strength
      // of `capabilities: { images: true }` -- a claim about the TRANSPORT that
      // says nothing about the model at the other end. A text-only pi model
      // therefore had every workspace image stripped by the SDK and answered as
      // though the screen were blank, with nothing anywhere reporting it.
      //
      // It runs BEFORE the user_message is persisted, so a refused turn leaves
      // no transcript claiming a turn happened; the throw reaches the client as
      // a visible error (routes/realtime/workspace-agent.js catches and sends
      // `{type:'error'}`), and the catch below releases the turn lock.
      const settings = this.readSettings(this.projectRoot);
      const screen = await planAndReadScreen({
        projectRoot: this.projectRoot,
        images,
        question: text || '',
        // The LIVE backend and the model the entry actually holds -- `setModel`
        // updates `entry.model` alongside the chat record, so this is never a
        // second, staler copy of the resolution rule.
        harness: entry.backend.name,
        reasoningModelSpec: entry.model || settings.default_model || null,
        // The every-surface vision stage. Without one, a blind workspace model
        // can only be refused -- the guard stops the silent drop but leaves the
        // person unable to ask about a screenshot at all.
        vision: resolveVisionConfig({}, settings),
        surface: 'workspace',
        resolveModel: this.resolveModel,
        createReader: this.createVisionReader,
      });
      if (stopped()) return;

      // Persist the ORIGINAL user text (not the injected prefix). Honor the
      // client-provided message id so the on-screen message shares the persisted
      // id -- making a just-sent live message directly rewindable (no reload).
      const persisted = appendAgentEvent(workspace.directory, entry.chatId, { type: 'user_message', text: text || '', id: messageId });
      // Every socket on this chat gets the words, the sender included (it skips
      // the id it already shows). A spoken turn rides the voice roster's socket
      // and desk chat has none, so without this the chat on screen showed no
      // message and no working indicator while the agent ran. After the persist,
      // as the main chat does: the id is then the one a later snapshot carries.
      this._emitToSubscribers(workspaceId, id, {
        type: 'user_message_received',
        message: { id: persisted.id, role: 'user', content: text || '', timestamp: Date.parse(persisted.ts) },
      });
      const prefix = await buildAgentContextPrefix(
        workspace.directory,
        entry.contextLevel,
        text || '',
        { memorySearch: this._memorySearchForTurn(workspaceId, id), hasDrawingSkill: this.hasDrawingSkill },
      );
      // The project's own MEMORY.md, read fresh every turn (never cached) so an edit
      // reaches a running chat. Level 'none' means inject nothing, this included;
      // null when the project has no MEMORY.md.
      const projectMemory = entry.contextLevel === 'none' ? null : await loadProjectMemoryBlock(workspace.directory);
      // The [Workspaces] block (docs/plans/2026-12-07-workspace-map.md). The live session keeps
      // every prompt it was sent, so the block goes on the FIRST turn of this live entry and
      // again only when it changes; a rebuilt entry (restart, rewind, fork) sends it again.
      const workspaceMap = entry.contextLevel === 'none' ? '' : workspaceMapFor(this.projectRoot, workspaceId);
      const mapToSend = workspaceMap && workspaceMap !== entry.sentWorkspaceMap ? workspaceMap : '';
      if (stopped()) return;
      // If this chat's entry was torn down while we were preparing this turn --
      // rewind() rebuilds it, deleteChat() and dispose() drop it -- abandon the
      // turn rather than driving a disposed backend (which would orphan a Claude
      // child and silently drop the response). Release the turn lock we took.
      if (this.live.get(key) !== entry) {
        if (tookBit) this._endTurn(workspaceId, id);
        return;
      }
      // A read screen is persisted BEFORE the turn, for the same reason Live
      // Assist stores it on the card: when the answer is wrong, the only way to
      // tell a bad READER from a bad REASONER is to have kept what the reader
      // said. buildAgentTranscript skips unknown types, so it never re-enters
      // the conversation as a message.
      const onScreen = buildOnScreenBlock(screen.onScreen);
      if (onScreen) {
        appendAgentEvent(workspace.directory, entry.chatId, {
          type: 'screen_description', text: screen.onScreen,
        });
      }
      // `screen.images` rather than `images`: the guard is what decides which
      // pixels (if any) travel. Forwarding the raw argument here would make the
      // guard advisory, which is the failure mode it was written to end.
      /**
       * Fast mode, injected PER TURN rather than at session bootstrap.
       *
       * agent-bootstrap deliberately excludes contextKey 'chat' for this exact
       * reason: a long-lived session baked at build time would only pick the
       * toggle up on the next rebuild. The workspace agent is equally
       * long-lived, so it gets the same treatment -- and it is what makes the
       * per-chat override take effect on the very next message.
       */
      const chatRecord = readAgentChat(workspace.directory, entry.chatId);
      const fastActive = resolveFast(
        this.readSettings(this.projectRoot).fast_mode_enabled,
        chatRecord?.fastOverride ?? null,
      );
      const fastBlock = fastBlockOrEmpty(fastActive);
      // Rich UI (core/rich-ui.js) rides the turn the same way, and only outside fast mode.
      const richUiBlock = richUiBlockOrEmpty({ fast: fastActive, canRender: true });
      // A VOICE-ROUTED turn carries the write-confirmation contract, exactly as
      // the chat path does (routes/realtime/chat.js). This agent has a working
      // directory and write powers, so the contract must travel with the turn
      // rather than being lost because the delivery socket changed -- a bypass
      // inherited by accident is not a safety posture. Like fastBlock, it
      // augments only what is SENT: the persisted user_message stays clean, or
      // every replayed and seeded transcript would re-inject it.
      const phoenixBlock = phoenixBlockOrEmpty(!!phoenix);
      // A new run: the stopped one's late events are behind us (the backend
      // serialises its own stream; see entry.stoppedRun).
      entry.stoppedRun = false;
      await entry.backend.prompt({
        text: phoenixBlock + fastBlock + richUiBlock + mapToSend + (projectMemory || '') + (prefix || '') + onScreen + (text || ''),
        images: screen.images,
        opts,
      });
      if (mapToSend) entry.sentWorkspaceMap = mapToSend;
    } catch (err) {
      if (tookBit && !stopped()) this._endTurn(workspaceId, id);
      throw err;
    }
  }

  /**
   * Take one chat's turn bit if it is free. Returns true when THIS call took it
   * (false: the chat was already mid-turn). The registry counts per WORKSPACE,
   * one begin per chat turn. ATOMIC: if anything after the bit is taken throws,
   * the bit and the registry count are given back before the throw leaves --
   * a half-taken bit is a cap slot held forever.
   */
  _beginTurn(workspaceId, chatId) {
    const key = chatKey(workspaceId, chatId);
    if (this._turnActive.has(key)) return false;
    this._turnActive.add(key);
    this.busyRegistry?.beginTurn(workspaceId);
    this._turnGen.set(key, (this._turnGen.get(key) ?? 0) + 1);
    try {
      this._setActivity(workspaceId, chatId, { type: 'start' });
    } catch (err) {
      this._turnActive.delete(key);
      this.busyRegistry?.endTurn(workspaceId);
      throw err;
    }
    return true;
  }

  /**
   * The `max_parallel_chats` cap, read PER CALL (like max_parallel_threads) so a
   * Settings change applies to the next prompt with no restart. The validator
   * refuses a bad value on the way in; a hand-edited file that slips past it
   * THROWS here rather than quietly queueing every chat forever.
   */
  _maxParallelChats() {
    const cap = this.readSettings(this.projectRoot).max_parallel_chats ?? DEFAULT_SETTINGS.max_parallel_chats;
    if (!Number.isInteger(cap) || cap < 1) {
      throw new Error(`max_parallel_chats must be a positive integer, got: ${JSON.stringify(cap)}`);
    }
    return cap;
  }

  /**
   * Is a turn in flight? With `chatId`, for that chat; without it, for ANY chat
   * of the workspace. The socket puts this on every `agent_history` so a client
   * that (re)connects mid-turn renders a working agent instead of an idle one --
   * text deltas are ephemeral, so a snapshot that omits this is silently wrong
   * until the next delta happens to arrive.
   *
   * Reads `_turnActive`, the manager's OWN balanced begin/end, not
   * `busyRegistry`: the registry is fed from here and is optional, so reading
   * it would be reading a mirror that may not exist.
   */
  isTurnActive(workspaceId, chatId) {
    if (chatId != null) return this._turnActive.has(chatKey(workspaceId, chatId));
    return chatIdsOf(this._turnActive, workspaceId).length > 0;
  }

  /** Release one chat's live turn (no-op if none is active). */
  _endTurn(workspaceId, chatId) {
    if (this._turnActive.delete(chatKey(workspaceId, chatId))) this.busyRegistry?.endTurn(workspaceId);
    // Aborted or torn down: no terminal event arrived, so the row is still
    // running. A turn_end/error already moved it, and this is then a no-op.
    this._setActivity(workspaceId, chatId, { type: 'stopped' });
    // A slot just freed: the oldest held prompt anywhere may now start.
    this._drainQueue();
  }

  /**
   * Hold a prompt on one chat (merge window, cap, mid-turn, or behind its own held
   * prompts) and announce it to the chat's subscribers as `prompt_queued {messageId,
   * text, position}` -- its 1-based place among that chat's held prompts (chat UX
   * plan L). A held prompt is NAMED from here on: one that came with no id (desk
   * chat sends none) is given one, and is persisted under it when its turn starts.
   */
  _enqueuePrompt(workspaceId, chatId, payload) {
    const held = { ...payload, messageId: payload.messageId ?? 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
    this._promptQueue.push({ workspaceId, chatId, payload: held });
    this._setActivity(workspaceId, chatId, { type: 'queued' });
    this._emitToSubscribers(workspaceId, chatId, {
      type: 'prompt_queued', messageId: held.messageId, text: held.text || '',
      position: this.getQueued(workspaceId, chatId).length,
    });
  }

  /** One chat's held prompts, oldest first: [{messageId, text, position}] (agent_history.queued). */
  getQueued(workspaceId, chatId) {
    const key = chatKey(workspaceId, this._chatIdOrDefault(workspaceId, chatId));
    return this._promptQueue.filter((q) => chatKey(q.workspaceId, q.chatId) === key)
      .map((q, i) => ({ messageId: q.payload.messageId, text: q.payload.text || '', position: i + 1 }));
  }

  /**
   * Take ONE held prompt back (the Queued chip's Remove / Edit, `cancel_queued`).
   * Announced to the chat's subscribers as `prompt_dequeued {messageId, cancelled:
   * true, text}`; a chat left holding nothing and running nothing goes idle. Returns
   * {messageId, text}, or null when that prompt is not held (it started, was already
   * taken back, or never existed) -- nothing is emitted then.
   */
  cancelQueued(workspaceId, chatId, messageId) {
    const id = this._chatIdOrDefault(workspaceId, chatId);
    const key = chatKey(workspaceId, id);
    const i = this._promptQueue.findIndex((q) => chatKey(q.workspaceId, q.chatId) === key && q.payload.messageId === messageId);
    if (i < 0) return null;
    const [q] = this._promptQueue.splice(i, 1);
    const text = q.payload.text || '';
    if (!this._promptQueue.some((r) => chatKey(r.workspaceId, r.chatId) === key)) {
      this._setActivity(workspaceId, id, { type: 'unqueued' });
    }
    this._emitToSubscribers(workspaceId, id, { type: 'prompt_dequeued', messageId, cancelled: true, text });
    return { messageId, text };
  }

  /**
   * React to a busy-state change. We only act on MERGING transitions (turnActive
   * toggles every turn and would be noisy): emit a `workspace_busy` event to the
   * UI and, when a merge clears, drain every chat of the workspace that queued
   * prompts during it.
   */
  _onBusyChange(workspaceId, state) {
    const prev = this._lastMerging.get(workspaceId) ?? false;
    if (state.merging === prev) return;
    this._lastMerging.set(workspaceId, state.merging);
    this._emitToWorkspace(workspaceId, { type: 'workspace_busy', merging: state.merging });
    if (!state.merging) this._drainQueue();
  }

  /**
   * Start every held prompt that may start now, oldest first across ALL
   * workspaces: skip one whose workspace is merging or whose chat is already
   * mid-turn (a backend allows one turn; its later prompts wait behind it),
   * and stop starting once the cap is full. `_startTurn` marks the turn active
   * synchronously, before its first await, so the cap check here sees each
   * start at once; and because a started chat is then mid-turn, its NEXT held
   * prompt is skipped, which keeps per-chat order. Chained: every _endTurn
   * calls this again.
   */
  _drainQueue() {
    const cap = this._maxParallelChats();
    for (let i = 0; i < this._promptQueue.length;) {
      if (this._turnActive.size >= cap) return;
      const { workspaceId, chatId, payload } = this._promptQueue[i];
      if (this.busyRegistry?.isMerging(workspaceId) || this._turnActive.has(chatKey(workspaceId, chatId))) {
        i++;
        continue;
      }
      this._promptQueue.splice(i, 1);
      // Every socket on the chat stops showing it as queued; user_message_received
      // follows once _startTurn has saved it.
      this._emitToSubscribers(workspaceId, chatId, { type: 'prompt_dequeued', messageId: payload.messageId });
      // _startTurn, NOT prompt(): prompt's "this chat still has held prompts"
      // gate would re-hold this very item behind its own successors.
      this._startTurn(workspaceId, chatId, payload).catch((err) => {
        this._emitToSubscribers(workspaceId, chatId, { type: 'error', error: err.message });
      });
    }
  }

  /**
   * Evict idle live entries, least recently used first, while more than
   * `max_parallel_chats * 2` are live. Dispose only: the transcript is on disk
   * and the next open re-seeds. NEVER a chat that is running, has held prompts,
   * or is still being built -- and never `keepKey`, the entry just built for a
   * caller that is about to use it.
   */
  _evictIdle(keepKey) {
    const limit = this._maxParallelChats() * 2;
    if (this.live.size <= limit) return;
    const held = new Set(this._promptQueue.map((q) => chatKey(q.workspaceId, q.chatId)));
    const victims = [...this.live.entries()]
      .filter(([k]) => k !== keepKey && !this._turnActive.has(k) && !held.has(k) && !this._pending.has(k))
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [k, entry] of victims) {
      if (this.live.size <= limit) return;
      this.live.delete(k);
      if (entry.unsubscribe) entry.unsubscribe();
      Promise.resolve(entry.backend.dispose()).catch((err) => {
        console.error(`[WorkspaceAgent] evicting ${k} failed to dispose its backend:`, err.message);
      });
    }
  }

  /**
   * Move one chat's activity row (lib/chat-activity.js#reduceActivity) and emit
   * 'change' on a real transition. `viewed` for a turn end = a person is
   * watching this chat (`watch`); a subscription alone is not one. Idle rows are dropped, so the map holds only what the topic
   * would send.
   */
  _setActivity(workspaceId, chatId, event) {
    const key = chatKey(workspaceId, chatId);
    const existing = this._activity.get(key);
    // reduceActivity leaves an idle row unchanged for these, so skip building
    // one (a chat.json read) on every ordinary turn end.
    if (!existing && IDLE_NOOP_EVENTS.has(event.type)) return;
    const before = existing || this._idleRowFor(workspaceId, chatId);
    const after = reduceActivity(before, event, {
      now: Date.now(),
      viewed: (this._watchers.get(key) ?? 0) > 0,
    });
    if (after === before) return;
    if (after.state === 'idle') this._activity.delete(key);
    else this._activity.set(key, after);
    this.events.emit('change', { workspaceId, chatId });
  }

  /** An idle row carrying the chat's harness and title from its record. */
  _idleRowFor(workspaceId, chatId) {
    const chat = readAgentChat(this._resolveWorkspace(workspaceId).directory, chatId);
    return idleRow({ workspaceId, chatId, harness: chat?.backend ?? null, title: chat?.title ?? null });
  }

  /** One chat's activity row (an idle row when there is nothing to report). */
  getActivity(workspaceId, chatId) {
    const id = this._chatIdOrDefault(workspaceId, chatId);
    return this._activity.get(chatKey(workspaceId, id)) || this._idleRowFor(workspaceId, id);
  }

  /** Every non-idle activity row, for the `chat-activity` topic. */
  activityRows() {
    return this._activity.values();
  }

  /**
   * Put back the unread and error marks saved by the last run
   * (lib/chat-activity-store.js; plan 2026-11-06-chat-nav-findability.md AC14).
   * Called once at boot. General rows are MainChatPool's; a mark whose workspace
   * or chat no longer exists is dropped. A restored row is an ordinary row: the
   * next read clears it through _setActivity.
   * @param {Array<{workspaceId:string, chatId:string, state:string, errorText:string|null}>} marks
   * @returns {number} how many were restored
   */
  restoreActivityMarks(marks) {
    let restored = 0;
    for (const m of marks) {
      const ws = this.wsManager.get(m.workspaceId);
      if (!ws?.directory) continue;
      const chat = readAgentChat(ws.directory, m.chatId);
      if (!chat) continue;
      const base = idleRow({ workspaceId: m.workspaceId, chatId: m.chatId, harness: chat.backend ?? null, title: chat.title ?? null });
      this._activity.set(chatKey(m.workspaceId, m.chatId), { ...base, state: m.state, errorText: m.state === 'error' ? m.errorText : null });
      restored++;
    }
    return restored;
  }

  /** Someone looked at this chat: an unread or error mark clears. */
  markRead(workspaceId, chatId) {
    this._setActivity(workspaceId, this._chatIdOrDefault(workspaceId, chatId), { type: 'read' });
  }

  /**
   * Stop the in-flight turn AND release the turn bit ourselves.
   *
   * The release is not belt-and-braces: an aborted turn emits no terminal event
   * to balance `_beginTurn` (the AgentBackend stop contract: claude drops
   * everything its child says until the interrupted turn's result, and the
   * stopped run's late events are dropped here via `entry.stoppedRun`) -- so
   * nothing arrives, and without this the bit latches. That was
   * invisible while only a waiting merge read it (a merge after an abort simply
   * waited out its timeout); it is visible the moment a client renders it, as an
   * agent reported working forever. `_endTurn` is idempotent, so a backend that
   * DOES emit a terminal event afterwards costs nothing.
   */
  async abort(workspaceId, chatId, { force = false } = {}) {
    const id = this._chatIdOrDefault(workspaceId, chatId);
    const key = chatKey(workspaceId, id);
    // A turn still being PREPARED has not reached the backend yet, so
    // backend.abort() cannot stop it: moving the generation makes it bail at
    // its next checkpoint instead of driving the backend after Stop.
    if (this._turnActive.has(key)) this._turnGen.set(key, (this._turnGen.get(key) ?? 0) + 1);
    // Held prompts go BACK to the user, never on to the agent. Left queued,
    // _endTurn's drain started the next one at once, so Stop appeared to do
    // nothing (OpenClaw shipped the same bug, openclaw#167859).
    const restored = [];
    this._promptQueue = this._promptQueue.filter((q) => {
      if (chatKey(q.workspaceId, q.chatId) !== key) return true;
      restored.push({ messageId: q.payload.messageId ?? null, text: q.payload.text || '' });
      return false;
    });
    // A chat that was only WAITING (the cap, a merge) is not running, so the stop
    // below leaves its row alone: it is idle now, not queued.
    if (restored.length > 0) this._setActivity(workspaceId, id, { type: 'unqueued' });
    const entry = this.live.get(key);
    let settled = null;
    if (entry) {
      entry.stoppedRun = true;
      entry.streamText = '';
      // Synchronously: the abort must land before anything else this tick does.
      try { settled = Promise.resolve(entry.backend.abort()); } catch (err) { settled = Promise.reject(err); }
    }
    this._endTurn(workspaceId, id);
    // The ONE terminal event of a stopped turn, from here and not from each
    // backend, so every harness (and the next one added) settles the client the
    // same way. Sent even when idle: a Stop press always gets an answer.
    this._emitToSubscribers(workspaceId, id, { type: 'turn_stopped', restored, cancelled: 0 });
    if (!entry) return;
    const confirmed = !force && await stopConfirmed(settled, this.stopGraceMs);
    // Escalate only on the entry we stopped; a rewind may have rebuilt it.
    if (!confirmed && this.live.get(key) === entry) {
      if (!force) console.warn(`[WorkspaceAgent] ${key}: stop not confirmed in ${this.stopGraceMs}ms; disposing the backend`);
      await this.dispose(workspaceId, id);
    }
  }

  /**
   * The text the chat's CURRENT turn has streamed so far ('' when idle or when
   * the chat has no live entry). Read by agent_history so a socket attaching
   * mid-turn can seed its stream buffer instead of rendering a blank answer.
   */
  /**
   * Save the run's activity (filtered by the `chat_activity_save` setting, re-read
   * per save) as an `activity` line naming the run's last assistant message, then
   * drop the recorder. A run that persisted no assistant message saves nothing.
   */
  _saveRunActivity(wsDir, chatId, entry) {
    const recorder = entry.activity;
    const forId = entry.runLastAssistantId;
    entry.activity = null;
    entry.runLastAssistantId = null;
    if (!recorder || !forId) return;
    const level = this.readSettings(this.projectRoot)?.chat_activity_save ?? DEFAULT_SAVE_LEVEL;
    try {
      const record = recorder.finish(level);
      if (record) appendAgentEvent(wsDir, chatId, { type: 'activity', forId, record });
    } catch (err) {
      // finish() throws on an unknown level -- the settings validator refuses one,
      // so this is a hand-edited config; say which, loudly, without breaking the stream.
      console.error(`[WorkspaceAgent] could not save activity for ${chatId} (chat_activity_save=${JSON.stringify(level)}):`, err.message);
    }
  }

  /** The running turn's activity record ('null' when no run is in flight) -- agent_history carries it. */
  getActivitySnapshot(workspaceId, chatId) {
    const entry = this.live.get(chatKey(workspaceId, chatId));
    return entry?.activity?.snapshot() ?? null;
  }

  getStreamText(workspaceId, chatId) {
    const id = this._chatIdOrDefault(workspaceId, chatId);
    return this.live.get(chatKey(workspaceId, id))?.streamText ?? '';
  }

  /**
   * chat_control's door for workspace chats ("start a fresh chat" / "rewind to my
   * last message" / "fork this" / "switch to <model>", asked of the agent; POST
   * /api/chat/control with a `workspaceId`). Validated now, run once that chat's turn
   * has ended (lib/chat-control.js). Synchronous: the store is. Returns {status, body}.
   * A prompt typed mid-turn is HELD unpersisted (see prompt), so the newest
   * persisted user message is the one that started the running turn.
   * @param {{ workspaceId?: any, chatId?: any, action?: any, count?: any, carrySummary?: any, harness?: any, model?: any }} [req]
   */
  requestControl({ workspaceId, chatId, action, count, carrySummary, harness, model } = {}) {
    const workspace = typeof workspaceId === 'string' ? this.wsManager.get(workspaceId) : null;
    if (!workspace?.directory) return refuse(404, `workspace not found: ${workspaceId}`);
    if (typeof chatId !== 'string' || !/^ac-[a-z0-9-]{4,64}$/.test(chatId)) return refuse(400, 'chatId is missing or invalid');
    const chat = readAgentChat(workspace.directory, chatId);
    if (!chat) return refuse(404, `chat not found: ${chatId}`);
    const plan = planChatControl({ action, count, carrySummary, harness, model }, {
      messages: buildAgentTranscript(workspace.directory, chatId), harness: chat.backend,
    });
    if (!plan.job) return plan;
    return this._controlQueue.enqueue(chatKey(workspaceId, chatId), { ...plan.job, workspaceId, chatId });
  }

  /**
   * Run one queued chat_control action, then tell the chat's subscribers as ONE
   * `chat_control` event: each bound socket turns it into what its tab understands
   * (routes/realtime/workspace-agent.js). A new chat (and a fork onto another
   * harness) and a model change go through the chat-kind adapter; a rewind and a
   * same-harness fork are this manager's own moves.
   */
  async _runControl({ workspaceId, chatId, action, targetMessageId, carrySummary, harness, model, crossHarness }) {
    const ref = { projectId: workspaceId, chatId };
    if (action === 'rewind') {
      const { rewoundPrompt } = await this.rewind(workspaceId, chatId, targetMessageId);
      this._emitToSubscribers(workspaceId, chatId, { type: 'chat_control', action, rewoundPrompt });
      return;
    }
    if (action === 'set_model') {
      await this._kind.setModel(ref, model);
      this._emitToSubscribers(workspaceId, chatId, { type: 'chat_control', action, model });
      return;
    }
    let newChatId;
    if (action === 'new_chat' || crossHarness) {
      newChatId = (await this._kind.newChat(ref, { harness, model, carrySummary })).chatId;
    } else {
      const workspace = this._resolveWorkspace(workspaceId);
      const last = buildAgentTranscript(workspace.directory, chatId).at(-1);
      if (!last) throw new Error('the chat is empty');
      newChatId = (await this.fork(workspaceId, chatId, last.id)).forkChatId;
      if (model !== undefined) await this._kind.setModel({ projectId: workspaceId, chatId: newChatId }, model);
    }
    this._emitToSubscribers(workspaceId, chatId, { type: 'chat_control', action, newChatId });
  }

  /**
   * Create a new chat on the given backend. Builds nothing and disposes
   * nothing: a new chat never costs another chat its running turn. Each chat is
   * single-backend for its lifetime (avoids reconciling Pi transcript vs Claude
   * session_id), so switching harness means a new chat; prior chats stay in
   * History. Its entry is built by whatever first drives it. `model` (optional) is
   * the chat's own model, as `setModel` would store it; null = the harness default.
   * @param {string} workspaceId
   * @param {{ backend?: string, model?: string|null }} [opts] backend required
   * @returns {Promise<object>} the new chat record
   */
  async createChat(workspaceId, { backend, model = null } = {}) {
    this._requireValidBackend(backend);
    const workspace = this._resolveWorkspace(workspaceId);
    return createAgentChat(workspace.directory, { backend, model: model || null });
  }

  /** Throw unless `backend` is a known harness (core/agent-harness.js). Each chat is single-backend for life. */
  _requireValidBackend(backend) {
    if (!AGENT_HARNESSES.includes(backend)) {
      throw new Error(`Invalid backend: ${backend} (expected ${legalHarnessesText()})`);
    }
  }

  /**
   * Put a chat on another backend. A chat is single-backend for as long as it
   * has a conversation (a Pi transcript and a Claude session id cannot be
   * reconciled), so: a chat WITH messages, a running turn or held prompts is
   * CONTINUED in a NEW chat on that backend, seeded with `carryExcerpt` of this
   * one (chat-kinds.js, the excerpt the General kind carries too) and returned
   * with `created: true` and `continuedFrom {chatId, title}`; an EMPTY chat is
   * rewritten IN PLACE -- same id, its live runtime disposed so the next use
   * builds the right backend. A chat already on `backend` is left as it is.
   * This is the workspace site of the one harness rule (chat UX plan E).
   * @returns {Promise<{chat:object, created:boolean, continuedFrom?:{chatId:string, title:string|null}}>}
   */
  async switchBackend(workspaceId, chatId, backend) {
    this._requireValidBackend(backend);
    const workspace = this._resolveWorkspace(workspaceId);
    const id = this._chatIdOrDefault(workspaceId, chatId);
    const key = chatKey(workspaceId, id);
    const chat = readAgentChat(workspace.directory, id);
    if (!chat) throw new Error(`Agent chat not found: ${id}`);
    if (chat.backend === backend) return { chat, created: false };
    const transcript = buildAgentTranscript(workspace.directory, id);
    const empty = transcript.length === 0
      && !this._turnActive.has(key)
      && !this._promptQueue.some((q) => q.workspaceId === workspaceId && q.chatId === id);
    if (!empty) {
      const { chatId: fresh } = await this._kind.newChat(
        { projectId: workspaceId, chatId: id },
        { harness: backend, carrySummary: carryExcerpt(transcript) },
      );
      return {
        chat: readAgentChat(workspace.directory, fresh),
        created: true,
        continuedFrom: { chatId: id, title: agentChatTitle(chat.title) },
      };
    }
    await this._pending.get(key)?.catch(() => {});
    // Record FIRST, then drop the entry: a getOrCreateAgent that arrives while
    // the old backend is being disposed then builds the NEW backend, never a
    // second copy of the old one.
    const updated = updateAgentChat(workspace.directory, id, { backend, claudeSessionId: null });
    await this.dispose(workspaceId, id);
    return { chat: updated, created: false };
  }

  /**
   * Set one chat's model and persist `model` on the chat record. Builds NO
   * session: a live entry is retuned in place (Pi: reloadModel, which refuses
   * a spec the registry lacks; Claude: respawn with --model on the next turn),
   * and a chat with no live entry just takes the new record -- its next build
   * reads `chat.model`. Building first, from the model the chat already had,
   * is what made a chat whose model had gone missing impossible to repair from
   * the picker: the build threw before the pick was applied (2026-10-18).
   */
  async setModel(workspaceId, chatId, spec) {
    const workspace = this._resolveWorkspace(workspaceId);
    const id = this._chatIdOrDefault(workspaceId, chatId);
    if (!readAgentChat(workspace.directory, id)) throw new Error(`Agent chat not found: ${id}`);
    const model = spec || null;
    const key = chatKey(workspaceId, id);
    // A build in flight settles first, so the pick lands on the entry it
    // produces rather than racing it; a build that fails is not this call's.
    await this._pending.get(key)?.catch(() => {});
    const entry = this.live.get(key);
    if (entry) {
      await entry.backend.setModel(model);
      entry.model = model;
    }
    updateAgentChat(workspace.directory, id, { model });
  }

  /**
   * Ensure a chat's live entry (seeded with its rebuilt transcript when built),
   * wired through the shared _buildEntry path so persistence + manager-level
   * fan-out stay identical. Disposes nothing: every other chat keeps running.
   */
  async openChat(workspaceId, chatId) {
    const workspace = this._resolveWorkspace(workspaceId);
    if (!chatId || !readAgentChat(workspace.directory, chatId)) {
      throw new Error(`Agent chat not found: ${chatId}`);
    }
    return this.getOrCreateAgent(workspaceId, chatId);
  }

  /**
   * Rewind a chat at a user message, IN PLACE: drop that prompt and everything
   * after it (kept on disk for undoRewind; no copy is made) and rebuild THIS
   * chat's entry seeded with the truncated transcript. Rejects if a merge is in
   * flight (rewinding into a half-merged tree is nonsensical). Returns
   * { rewoundPrompt } for the composer.
   */
  async rewind(workspaceId, chatId, messageId) {
    if (this.busyRegistry?.isMerging(workspaceId)) {
      throw new Error('Cannot rewind while a merge is in progress');
    }
    let rewoundPrompt = '';
    await this._rewriteAndRebuild(workspaceId, chatId, (dir, id) => {
      ({ rewoundPrompt } = rewindAgentChat(dir, id, messageId));
    });
    return { rewoundPrompt };
  }

  /** Put back what the chat's last rewind removed (agent-store#undoAgentRewind), then rebuild it. */
  async undoRewind(workspaceId, chatId) {
    if (this.busyRegistry?.isMerging(workspaceId)) {
      throw new Error('Cannot undo a rewind while a merge is in progress');
    }
    await this._rewriteAndRebuild(workspaceId, chatId, (dir, id) => undoAgentRewind(dir, id));
  }

  /**
   * Rewrite a chat's transcript on disk with `rewrite(dir, chatId)` and rebuild its
   * entry seeded from the result. Pi re-seeds a real session; Claude nulls its native
   * session id and re-seeds a FRESH session via the append-file rule in _buildEntry
   * (native --resume cannot partially rewind). Other chats of the workspace are untouched.
   */
  async _rewriteAndRebuild(workspaceId, chatId, rewrite) {
    const workspace = this._resolveWorkspace(workspaceId);
    // Resolve the chat (build if needed) BEFORE tearing down.
    const entry = await this.getOrCreateAgent(workspaceId, chatId);
    const id = entry.chatId;
    const key = chatKey(workspaceId, id);
    // Stop any in-flight turn, then drain a pending getOrCreateAgent so its late
    // live.set cannot clobber the rebuilt entry.
    this.abort(workspaceId, id);
    await this._pending.get(key)?.catch(() => {});

    // The teardown AND the rebuild are registered in _pending before this
    // method yields, and dispose() drops the live entry synchronously -- so a
    // getOrCreateAgent arriving mid-rewind (a tab switch) joins THIS rebuild
    // instead of building a second backend that the rebuild would then
    // overwrite without disposing (duplicate events, a leaked claude child).
    const rebuild = (async () => {
      await this.dispose(workspaceId, id);
      rewrite(workspace.directory, id);
      // Claude: forget the native session id so the rebuild re-seeds a fresh session.
      // updateAgentChat returns the fresh record; otherwise the first read is current
      // (the rewrite touches only events.jsonl, never chat.json).
      let refreshed = readAgentChat(workspace.directory, id);
      if (refreshed?.backend === 'claude-code' && refreshed.claudeSessionId) {
        refreshed = updateAgentChat(workspace.directory, id, { claudeSessionId: null });
      }
      const newEntry = await this._buildEntry(workspaceId, workspace, refreshed, {
        seedTranscript: buildAgentTranscript(workspace.directory, id),
      });
      this.live.set(key, newEntry);
      return newEntry;
    })();
    this._pending.set(key, rebuild);
    try {
      await rebuild;
    } finally {
      if (this._pending.get(key) === rebuild) this._pending.delete(key);
    }
    // EVERY socket on this chat re-reads its history: the requester gets its
    // own answer, but another socket bound to the same chat -- the chat panel
    // while a voice Undo rewinds through the roster host's socket, or a second
    // browser tab -- kept the removed messages on screen (2026-10-29). The
    // client answers with a `subscribe` (useWorkspaceAgentSocket).
    this._emitToSubscribers(workspaceId, id, { type: 'chat_rewritten' });
  }

  /**
   * Fork a chat from a message: create a new chat holding events up to the
   * target and its reply (agent-store#forkAgentChat) and build its entry
   * (seeded). The SOURCE chat keeps running -- it is neither aborted nor
   * disposed. Returns { forkChatId }.
   */
  async fork(workspaceId, chatId, messageId) {
    const workspace = this._resolveWorkspace(workspaceId);
    const sourceId = this._chatIdOrDefault(workspaceId, chatId);
    const fork = forkAgentChat(workspace.directory, sourceId, messageId);
    await this.getOrCreateAgent(workspaceId, fork.id);
    return { forkChatId: fork.id };
  }

  /**
   * Rename / pin / archive a chat. Patch-shaped so one path serves all three;
   * agent-store's allow-list is what decides which keys are legal.
   */
  async updateChat(workspaceId, chatId, patch) {
    const workspace = this._resolveWorkspace(workspaceId);
    return updateAgentChat(workspace.directory, chatId, patch);
  }

  /**
   * Move a chat to another workspace ("Move to workspace"): its folder moves, its id stays
   * (agent-store#moveAgentChat). Everything keyed `<workspaceId>/<chatId>` follows or is dropped:
   *  - BLOCKED WHILE MOVING: both keys are in `_moving` from the first await to the end, and
   *    `prompt` and `getOrCreateAgent` refuse a blocked key (409). Without it a prompt from another
   *    socket, arriving while the runtime is disposed, rebuilt the entry from the old folder and
   *    started a paid turn whose reply was lost;
   *  - refused (409) while it answers or has a held prompt -- checked before the dispose AND again
   *    after it;
   *  - its live runtime is disposed BEFORE the files move (it was built for the old folder), and the
   *    next open builds one in the new workspace, re-seeded from the transcript;
   *  - its unread or error mark moves to the new key; its own MCP config file of the old key is removed;
   *  - its banked cost follows it: the record lists the old workspace in `movedFrom`
   *    (chat-kinds.js#chatRow adds those ledger rows). The trigger subscriptions that name it are
   *    rewritten by the caller (routes/workspace/chat-projects.js `onChatMoved`).
   * A cross-drive move that copied the chat but could not delete the original ends as a
   * ChatMoveError 500 with `moved: true`, AFTER the bookkeeping: the chat does live in the target.
   * A socket still attached under the old key sees what it sees after a delete on another device.
   * @returns {Promise<object>} the moved chat record
   */
  async moveChat(workspaceId, chatId, toWorkspaceId) {
    const from = this._moveWorkspace(workspaceId);
    const to = this._moveWorkspace(toWorkspaceId);
    if (workspaceId === toWorkspaceId) throw new ChatMoveError('The chat is already in that workspace', 400);
    if (!isValidAgentChatId(chatId)) throw new ChatMoveError(`Agent chat not found: ${chatId}`, 404);
    const key = chatKey(workspaceId, chatId);
    const toKey = chatKey(toWorkspaceId, chatId);
    if (this._moving.has(key) || this._moving.has(toKey)) throw new ChatMoveError('This chat is already being moved', 409);
    this._moving.add(key);
    this._moving.add(toKey);
    try {
      if (!(await readAgentChatAsync(from.directory, chatId))) throw new ChatMoveError(`Agent chat not found: ${chatId}`, 404);
      if (await readAgentChatAsync(to.directory, chatId)) throw new ChatMoveError(`${to.name ?? toWorkspaceId} already has a chat ${chatId}; nothing was moved`, 409);
      const busy = () => this._turnActive.has(key) || this._promptQueue.some((q) => chatKey(q.workspaceId, q.chatId) === key);
      const refuseBusy = () => {
        if (busy()) throw new ChatMoveError('This chat is answering or has a message waiting; stop it, then move it', 409);
      };
      await this._pending.get(key)?.catch(() => {});
      refuseBusy();
      await this.dispose(workspaceId, chatId);
      // Again: the dispose was awaited, and a held prompt may have been queued or drained meanwhile.
      refuseBusy();
      let chat;
      let halfDone = null;
      try {
        chat = await moveAgentChat(from.directory, to.directory, chatId, { fromWorkspaceId: workspaceId, ops: this._moveOps });
      } catch (err) {
        if (!(err instanceof HalfDoneMoveError)) throw err;
        halfDone = err;
        chat = err.chat;
      }
      this._mcpConfigPromises.delete(key);
      const { removePiMcpConfig } = await import('./backends/pi-mcp-config.js');
      await removePiMcpConfig({ projectRoot: this.projectRoot, workspaceId, chatId });
      const row = this._activity.get(key);
      if (row) {
        this._activity.delete(key);
        this._activity.set(toKey, { ...row, workspaceId: toWorkspaceId });
      }
      this.events.emit('change', { workspaceId, chatId });
      this.events.emit('change', { workspaceId: toWorkspaceId, chatId });
      if (halfDone) throw Object.assign(new ChatMoveError(halfDone.message, 500), { moved: true });
      return chat;
    } finally {
      this._moving.delete(key);
      this._moving.delete(toKey);
    }
  }

  /** Refuse (409) anything that would start or build a runtime for a chat that is being moved. */
  _refuseWhileMoving(key) {
    if (this._moving.has(key)) throw new ChatMoveError('This chat is being moved to another workspace; try again in a moment', 409);
  }

  /** A workspace for a move, or a 404 ChatMoveError (the route's status). */
  _moveWorkspace(workspaceId) {
    const ws = this.wsManager.get(workspaceId);
    if (!ws || !ws.directory) throw new ChatMoveError(`Unknown workspace: ${workspaceId}`, 404);
    return ws;
  }

  /**
   * Delete a chat and its transcript.
   *
   * A LIVE chat is the case worth care: its backend is seeded from a
   * transcript that is about to stop existing, so its queued prompts are
   * dropped, its turn is aborted (releasing the turn bit -- a torn-down entry
   * emits no terminal event, so the bit would otherwise latch the workspace
   * busy) and its entry disposed BEFORE the files go. Leaving it live would keep
   * answering from a conversation with no record, and the next persisted event
   * would recreate the directory that was just removed. ONLY this chat's entry
   * is touched; no replacement is built eagerly -- the next caller that needs
   * the workspace's default chat resolves it.
   * @returns {Promise<{removed:boolean, wasActive:boolean}>} wasActive = it had a live entry
   */
  async deleteChat(workspaceId, chatId) {
    const workspace = this._resolveWorkspace(workspaceId);
    const key = chatKey(workspaceId, chatId);
    await this._pending.get(key)?.catch(() => {});
    const wasActive = this.live.has(key);
    this._promptQueue = this._promptQueue.filter((q) => chatKey(q.workspaceId, q.chatId) !== key);
    if (this._turnActive.has(key)) this.abort(workspaceId, chatId);
    // dispose() drops the live entry synchronously; the files go BEFORE the
    // backend finishes disposing, so a getOrCreateAgent arriving meanwhile
    // finds no chat to build rather than resurrecting a deleted one.
    const disposing = this.dispose(workspaceId, chatId);
    const removed = deleteAgentChat(workspace.directory, chatId);
    await disposing;
    // Its own Claude-lane config file goes with it (the main chat's rule).
    this._mcpConfigPromises.delete(key);
    const { removePiMcpConfig } = await import('./backends/pi-mcp-config.js');
    await removePiMcpConfig({ projectRoot: this.projectRoot, workspaceId, chatId });
    if (this._activity.delete(key)) this.events.emit('change', { workspaceId, chatId });
    return { removed, wasActive };
  }

  /**
   * Per-chat Fast override: true/false force it, null follows the app-wide
   * setting. Persisted on the chat record so it survives a reload.
   */
  async setFastOverride(workspaceId, chatId, value) {
    const workspace = this._resolveWorkspace(workspaceId);
    const id = this._chatIdOrDefault(workspaceId, chatId);
    const next = value === true || value === false ? value : null;
    updateAgentChat(workspace.directory, id, { fastOverride: next });
    const entry = this.live.get(chatKey(workspaceId, id));
    if (entry) entry.fastOverride = next;
    return next;
  }

  /** The {fastOverride, fastGlobal} pair the client's Fast button renders from, for one chat. */
  async getFastFields(workspaceId, chatId) {
    const workspace = this._resolveWorkspace(workspaceId);
    const id = this._chatIdOrDefault(workspaceId, chatId);
    const chat = readAgentChat(workspace.directory, id);
    return {
      fastOverride: chat?.fastOverride ?? null,
      fastGlobal: !!this.readSettings(this.projectRoot).fast_mode_enabled,
    };
  }

  /**
   * The chat list the workspace-agent socket sends: each stored record, with a
   * default title reported as untitled (null) plus the `preview` and
   * `messageCount` the history list names it by -- the same shape the chat
   * panel's projects route gives these chats (chat-kinds.js), so one chat does
   * not read "Agent chat" in one list and its first message in the other (CHAT-11).
   */
  async listChats(workspaceId) {
    const workspace = this._resolveWorkspace(workspaceId);
    const chats = await listAgentChatsAsync(workspace.directory);
    return Promise.all(chats.map(async (c) => {
      const { preview, messageCount } = await agentChatSummaryAsync(workspace.directory, c.id);
      return { ...c, title: agentChatTitle(c.title), preview, messageCount };
    }));
  }

  /**
   * Build the display transcript for one chat from the agent-store -- the
   * single source of truth. Unlike a backend's internal message history, this
   * reflects EVERY persisted turn (including those made during the current live
   * session), so reopening a chat always restores the full conversation
   * regardless of backend (Pi or Claude) or restart state.
   * @returns {Promise<Array<{role:string, content:string}>>}
   */
  async getTranscript(workspaceId, chatId) {
    const entry = await this.getOrCreateAgent(workspaceId, chatId);
    const workspace = this._resolveWorkspace(workspaceId);
    return buildAgentTranscript(workspace.directory, entry.chatId, { includeErrors: true });
  }

  /**
   * Promote a prompt into a full delegated coding Thread (worktree by default).
   * Marks the thread source:'agent' so it is distinguishable in the rail.
   */
  async runAsTask(workspaceId, { prompt, mode } = {}) {
    return this.threadManager.delegate(workspaceId, {
      prompt,
      mode: mode || 'worktree',
      planFirst: false,
      source: 'agent',
    });
  }

  /**
   * Dispose one chat's backend + delete its live entry. The entry leaves `live`
   * SYNCHRONOUSLY, before the backend's dispose is awaited, so nobody is handed
   * a backend that is being torn down. Does NOT touch `this.wsSubscribers`:
   * those belong to live WS connections that outlive a rebuild of the chat's
   * entry and must keep receiving events from it.
   */
  async dispose(workspaceId, chatId) {
    const key = chatKey(workspaceId, chatId);
    const entry = this.live.get(key);
    if (!entry) return;
    this.live.delete(key);
    if (entry.unsubscribe) entry.unsubscribe();
    await entry.backend.dispose();
  }
}
