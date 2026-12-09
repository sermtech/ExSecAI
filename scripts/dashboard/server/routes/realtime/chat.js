import { WebSocketServer } from 'ws';
import express from 'express';
import { validateChatSetting, applyChatSetting } from '../../lib/chat-settings.js';
import { logError } from '../../lib/log-error.js';
import path from 'path';
import * as chatStore from '../../lib/chat-store.js';
import { getSharedMemoryIndex } from '../../lib/memory-index-singleton.js';
import { readAdvancedSettings } from '../../../../core/file-ops.js';
import { selectModelTier } from '../../../../core/model-catalog.js';
import { SettingsManager, getAgentDir } from '../../../../core/pi-sdk-adapter.js';
import { DEFAULT_SAVE_LEVEL } from '../../../../core/agent-activity.js';
import { resolveFast, FAST_MODE_BLOCK, fastFields } from '../../../../core/fast-mode.js';
import { phoenixBlockOrEmpty } from '../../../../core/phoenix-contract.js';
import { resolveSkillSuggest, skillSuggestBlockOrEmpty } from '../../../../core/skill-suggest.js';
import { richUiBlockOrEmpty } from '../../../../core/rich-ui.js';
import { loadAgentRole } from '../../../../core/agent-role.js';
import { searchScope } from '../../../../core/memory-scope.js';
import { GENERAL_MANAGER_AGENT, isGeneralManagerChat } from '../../lib/general-manager.js';
import { AGENT_HARNESSES, legalHarnessesText } from '../../../../core/agent-harness.js';
import { planAndReadScreen, ScreenRefusedError, buildOnScreenBlock } from '../../lib/screen-attach.js';
import { resolveVisionConfig } from '../../lib/vision-config.js';
import { buildProactivePrompt, isChatScreenNoop } from '../../../../core/chat-screen-contract.js';
import { resolveRelEndpoint } from '../../../../core/entity-extractor.js';
import { reverseGeocode, formatLocationBlock } from '../../../../core/places.js';
import { broadcast, safeSend } from '../../lib/ws-helpers.js';
import { ServiceError } from '../../../../core/service-error.js';
import {
  runPrePromptPipeline,
  runPostResponsePipeline,
  createAbortHandle,
  mergeFactoryConfig,
  hasPrePromptStages,
} from '../../../../supervisor/factory-pipeline.js';
import { createProfileLogger, snapshotProcessMetrics } from '../../../../core/profiling.js';
import { attachRealtimeAV } from '../../lib/realtime-av.js';
import { createCaptureMarkerTap } from '../../lib/capture-marker-tap.js';
import { handleHistoryMessage, HISTORY_MESSAGE_TYPES, echo } from './chat-history-handlers.js';

/** Frame types whose handler must finish before the socket's next frame runs. */
const ORDERED_FRAME_TYPES = new Set(['new_session']);
/** Small text frames only: a large one (images) is never an ordered type. */
function isOrderedFrame(raw) {
  if (raw.length > 65536) return false;
  try {
    return ORDERED_FRAME_TYPES.has(JSON.parse(raw.toString()).type);
  } catch {
    return false;
  }
}
import { planChatControl, createChatControlQueue, refuse } from '../../lib/chat-control.js';
import { createGeneralChatKind, GENERAL_PROJECT_ID, carryExcerpt } from '../../lib/chat-kinds.js';

/**
 * The shape of an id the client mints for a message it shows (`msg-<ms>-<rand>`,
 * useChatSocket). A STRING check first: RegExp.test stringifies its argument, so
 * `['msg-x']` would otherwise pass and be stored as an array.
 */
const CLIENT_MESSAGE_ID = /^msg-[A-Za-z0-9_-]{1,64}$/;
const isClientMessageId = (v) => typeof v === 'string' && CLIENT_MESSAGE_ID.test(v);

const FACTORY_CONFIG_KEYS = ['multiagent', 'planning', 'evaluation', 'checkpoints', 'skill_extraction', 'model_per_role'];

/**
 * Set up WebSocket for the chat panel.
 *
 * Every connection SHOWS ONE CHAT (`views`), and each chat runs in its own runtime
 * in `mainChats` (lib/main-chat-pool.js) -- so New chat, opening a chat or deleting
 * one in this tab never stops a turn running in another chat, and never moves
 * another tab. Every stream event carries `chatId` and goes only to the sockets
 * showing that chat. Spec: docs/plans/2026-10-01-main-chat-parallel-and-delete.md.
 *
 * @param {string} projectRoot - Absolute path to the project root
 * @param {import('../../lib/main-chat-pool.js').MainChatPool} mainChats
 * @param {{ sttService?: any, ttsService?: any, turnService?: any }} [services]
 * @returns {{ wss: WebSocketServer, chatSettingsManager: object, chatControl: object }} the server for upgrade
 *   routing, and the chat-settings adapter the REST router applies settings through
 */
export function setupChatWebSocket(projectRoot, mainChats, { sttService, ttsService, turnService, getTurnThreshold, capturesDir, createVisionReader,
  // Injectable so a test can make a chat's session read as busy (the proactive guard).
  _getSession = (chatId) => mainChats.runtime(chatId).manager.getSession() } = {}) {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set();
  /** ws -> the chat that socket shows. */
  const views = new Map();
  /**
   * Sockets whose client says a PERSON is watching the chat they show (`watch`:
   * panel open on it, page visible). Only these count as viewers for unread:
   * the app-wide socket keeps showing the last General chat with the panel
   * closed or the tab hidden, and counting it made every answer there end idle
   * (2026-10-20). Streaming still follows `views`.
   */
  const watching = new Set();
  /**
   * Sockets whose client says it READS its chat's replies aloud (`tts_auto.speaks`:
   * the chat is the one displayed and speech is on). Desk chat's one-speaker rule
   * counts these, not `views`: ChatPanel's socket keeps showing the main chat while
   * an agent is on screen, and it does not speak there (2026-10-25).
   */
  const speakers = new Set();
  /** ws -> its connection id (`conn=` in the log lines). */
  const connIds = new Map();
  /**
   * chatId -> the tab that started the chat's latest OWNER turn, and that turn's
   * message id. What `requestShow` answers to: only that tab, only while that turn runs.
   */
  const turnOrigins = new Map();
  /** chatId -> a show held for the end of the running turn: {ws, key}. */
  const pendingShows = new Map();
  // A held show goes out when the chat's turn ENDS (either lane: a Claude turn ends by
  // event, after its prompt call returned), so the reply finishes on screen first.
  mainChats.onLaneActivity((row) => {
    if (row.state === 'running') return;
    const show = pendingShows.get(row.chatId);
    if (!show) return;
    pendingShows.delete(row.chatId);
    safeSend(show.ws, { type: 'show_chat', key: show.key });
  });

  /**
   * Ask the tab that started `chatId`'s running owner turn to open chat `key`
   * (`<projectId>/<chatId>`), once that turn ends -- the General Manager's
   * `fleet show` ("Chief, show me the one that's waiting"). THROWS a 409 when no
   * owner turn from an open tab is running in `chatId`: a fleet-update turn has no
   * tab, so the manager can never move a screen on its own. A second request in the
   * same turn replaces the first.
   */
  function requestShow(chatId, key) {
    const origin = turnOrigins.get(chatId);
    const running = mainChats.peek(chatId)?.manager.turnRequestMessageId() ?? null;
    if (!origin || running !== origin.messageId || !clients.has(origin.ws)) {
      throw new ServiceError('show needs an owner turn from an open tab running in this chat; nothing was shown', 409);
    }
    pendingShows.set(chatId, { ws: origin.ws, key });
  }
  /** ws -> its realtime AV (voice) handle; the reply speaker lives in it. */
  const avs = new Map();
  const profile = createProfileLogger('ChatWS');

  /**
   * Send to every socket showing `chatId`, with the chat named on the event. This
   * is the ONE path a reply reaches a chat socket by, so it is also where each
   * socket's reply speaker sees it (live speech, realtime-av observeReply).
   */
  function sendToChat(chatId, event) {
    const tagged = { ...event, chatId };
    for (const [ws, viewed] of views) {
      if (viewed !== chatId) continue;
      safeSend(ws, tagged);
      avs.get(ws)?.observeReply(tagged);
    }
  }

  /** What a Pi turn in `chatId` has streamed so far ('' when idle; Claude keeps none). */
  function liveStreamText(chatId) {
    const mgr = mainChats.runtime(chatId).manager;
    return mgr.getActiveBackendName() === 'pi' ? mgr.getCurrentStreamText() : '';
  }

  const isViewed = (chatId) => [...views.values()].includes(chatId);
  const viewerCount = (chatId) => [...views].filter(([ws, v]) => v === chatId && watching.has(ws)).length;
  const showingCount = (chatId) => [...views.values()].filter((v) => v === chatId).length;
  const speakerCount = (chatId) => [...views].filter(([ws, v]) => v === chatId && speakers.has(ws)).length;

  /** Re-count the three per-chat numbers the pool keeps for `chatId`. */
  function recount(chatId) {
    mainChats.setViewers(chatId, viewerCount(chatId));
    mainChats.setShowing(chatId, showingCount(chatId));
    mainChats.setSpeakers(chatId, speakerCount(chatId));
  }

  /** Point a socket at a chat, keeping the pool's per-chat viewer counts right. */
  function view(ws, chatId) {
    const before = views.get(ws);
    views.set(ws, chatId);
    // Every move, one line: the 2026-10-19 chat_mismatch could not be traced
    // because no move was logged. Matches the `conn=` of the prompt lines.
    if (before !== chatId) console.log(`[Chat WS] view chat=${chatId} from=${before ?? '-'} conn=${connIds.get(ws) ?? '-'}`);
    if (before && before !== chatId) recount(before);
    recount(chatId);
    // The speaker follows the view. Not on a re-open of the same chat: that
    // would end the session it is speaking now.
    if (before !== chatId) avs.get(ws)?.joinReply(liveStreamText(chatId));
  }

  function unview(ws) {
    const before = views.get(ws);
    views.delete(ws);
    watching.delete(ws);
    speakers.delete(ws);
    connIds.delete(ws);
    if (before) recount(before);
  }

  /**
   * What the factory menu shows: session overrides merged over the app settings, so a
   * stage that is ON by default (Skill Extract) reads ON and can be switched off per chat.
   */
  function effectiveFactoryConfig(mgr) {
    const settings = readAdvancedSettings(projectRoot);
    return mergeFactoryConfig(mgr.getFactoryConfig(), (k, d) => (settings[k] !== undefined ? settings[k] : d));
  }

  /** The full chat_history payload for a chat (connect, open, new, rewind, fork, backend switch). */
  function historyPayload(chatId, extra = {}) {
    const mgr = mainChats.runtime(chatId).manager;
    const meta = mgr.getCurrentChatMeta();
    return {
      type: 'chat_history',
      messages: mgr.getMessageHistory(),
      // The viewed Pi chat's model (its own, else the global default); null on a Claude chat,
      // whose model is chatClaudeModel (getBackendExtras).
      chatModel: mgr.getActiveBackendName() === 'pi' ? mgr.getActiveModelOverride() : null,
      ...mgr.getBackendExtras(),
      factoryConfig: effectiveFactoryConfig(mgr),
      chatId: meta?.id ?? null,
      chatTitle: meta?.title ?? null,
      parentChatId: meta?.parentChatId ?? null,
      parentMessageId: meta?.parentMessageId ?? null,
      ...fastFields(projectRoot, meta?.fastOverride),
      // The chat's HELD prompts (MainChatPool#submit), so a reloaded or late tab
      // still shows each one as queued: [{messageId, text, position}].
      queued: mainChats.heldPrompts(chatId),
      ...extra,
    };
  }

  /**
   * Everything a socket needs to show `chatId`: history (with `extra`), status, and the
   * text of a Pi turn still streaming (its buffer is the chat's own). History FIRST: it
   * is what switches the client to the chat, and the status and stream text after it
   * name that chat (the client drops other chats'). On connect, every move, and
   * chat_control's moves.
   */
  function sendChatStateTo(ws, chatId, extra = {}) {
    const session = mainChats.runtime(chatId).manager.getSession();
    safeSend(ws, historyPayload(chatId, extra));
    safeSend(ws, { type: 'chat_status', chatId, hasSession: !!session, isStreaming: session ? session.isStreaming : false });
    const streamText = liveStreamText(chatId);
    if (streamText) safeSend(ws, { type: 'text_delta', delta: streamText, chatId });
  }

  /**
   * What `applyChatSetting` (chat-settings.js) applies through. HTTP has no socket, so
   * a backend switch sets the DEFAULT (new chats and fresh windows) and moves NO tab:
   * it used to move every tab on every device to the other backend's newest chat,
   * so a turn spoken at the Claude chat on screen could land in a pi chat
   * (2026-10-15). A tab changes chat only when that tab asks.
   */
  const chatSettingsManager = {
    setBackend: async (_root, name) => {
      mainChats.setDefaultBackend(name);
      broadcast(clients, { type: 'chat_list_updated' });
      return { backend: name };
    },
    // `chat_claude_model` / `chat_model_override` are the DEFAULTS for chats with no
    // model of their own (both lanes per chat since 2026-10-21, owner).
    setClaudeModel: (_root, spec) => mainChats.setDefaultClaudeModel(spec),
    reloadModel: (spec) => mainChats.setDefaultPiModel(spec),
  };

  // The websocket channel: every chat's router broadcasts here (Pi turns from the
  // web, Telegram and WhatsApp alike); a socket gets the events of the chat it shows.
  mainChats.registerChannel('websocket', (event) => {
    if (event.chatId) sendToChat(event.chatId, event);
  });

  // `prompt_queued` / `prompt_dequeued` from the chat's prompt queue, to every socket
  // showing that chat -- the sender's other tabs and devices included.
  mainChats.onQueueEvent((event) => sendToChat(event.chatId, event));

  /**
   * chatId -> the factory pre-prompt stages in flight for that chat's turn (skip_factory
   * and Stop abort it). Per CHAT, not per socket: a held prompt starts after the socket
   * that sent it may have closed or moved on.
   */
  const factoryAborts = new Map();

  /**
   * The chat surface's screen stage, for BOTH kinds of turn: the one a person
   * asked for, and a proactive one. ONE definition, so the two can never end up
   * resolving a different reasoning model, a different vision stage or a
   * different reader from each other.
   *
   * Throws `ScreenRefusedError` when the frames would otherwise be dropped in
   * silence; each caller decides how loudly to say so.
   *
   * @param {{images: any[], question: string, harness: string, chatId: string}} p
   */
  function readChatScreen({ images, question, harness, chatId }) {
    const settings = readAdvancedSettings(projectRoot);
    return planAndReadScreen({
      projectRoot,
      images,
      question,
      harness,
      reasoningModelSpec: mainChats.runtime(chatId).manager.getActiveModelOverride() || settings.default_model || null,
      // The every-surface vision stage. Without one, a blind chat model can
      // only be refused -- the guard stops the silent drop but leaves the
      // person unable to ask about a screenshot at all.
      vision: resolveVisionConfig({}, settings),
      surface: 'chat',
      createReader: createVisionReader,
    });
  }

  // Bridge normalized Claude backend events -> the exact client message types the
  // chat UI already renders (text_delta / tool_start / tool_end / turn_end +
  // agent_end). Registered once at manager level; survives chat switches. The Pi
  // path is unchanged (it flows through the chat's router, the websocket channel above).
  /**
   * ONE-SHOT, per chat: the Claude turn now in flight is a proactive interjection.
   * The Pi lane keeps this on the chat's ChannelRouter; the Claude bridge has no
   * router, so it lives here beside the bridge that has to honour it.
   */
  const claudeInterjection = new Set();
  /**
   * One proactive dispatch at a time per chat, across ALL connections on this
   * socket. The client's interval floor is per tab; this closure is not.
   */
  const proactiveInFlight = new Set();

  /**
   * Release the Claude proactive latches.
   *
   * `promptClaude` resolves at stdin-write, NOT when the turn finishes, so the
   * dispatch's own `finally` cannot know when a Claude interjection is over.
   * Both flags are therefore released by whichever TERMINAL EVENT arrives --
   * `turn_end` or `error`. `claude-backend.js` emits `error` with no `turn_end`
   * on an is_error result and on a non-zero child exit, so clearing only at
   * `turn_end` left the flag set after any failed interjection: the next answer
   * the person actually asked for would then not stream, and would be persisted
   * as an interjection.
   */
  function endClaudeProactive(chatId) {
    claudeInterjection.delete(chatId);
    proactiveInFlight.delete(chatId);
  }

  mainChats.onClaudeEvent((chatId, event) => {
    // The Claude turn always PERSISTS to its chat, but only STREAMS to the
    // sockets showing that chat -- symmetric with the Pi channel above.
    const viewing = isViewed(chatId);
    const mgr = mainChats.runtime(chatId).manager;
    // An interjection is delivered WHOLE at turn_end or not at all -- the same
    // rule the Pi lane applies in ChannelRouter._broadcastEvent, and for the
    // same reason: streaming would leak the NOOP token into the chat before the
    // turn was known to be a NOOP.
    if (claudeInterjection.has(chatId) && event.type !== 'turn_end' && event.type !== 'error') return;
    if (event.type === 'activity') {
      // The capped activity message ChatSessionManager#_emitClaude fans out.
      if (viewing) sendToChat(chatId, event);
    } else if (event.type === 'text_delta') {
      if (viewing) sendToChat(chatId, { type: 'text_delta', delta: event.delta });
    } else if (event.type === 'tool_start') {
      if (viewing) sendToChat(chatId, { type: 'tool_start', toolCallId: event.stepId, toolName: event.tool, toolInput: event.input || null });
    } else if (event.type === 'tool_end') {
      if (viewing) sendToChat(chatId, { type: 'tool_end', toolCallId: event.stepId, isError: event.outcome === 'error' });
    } else if (event.type === 'turn_end') {
      // Consumed before any early return, so a declined interjection cannot
      // leave the flag set and mute the next answer the person asked for.
      const interjection = claudeInterjection.has(chatId);
      endClaudeProactive(chatId);
      // The run's activity, filtered by `chat_activity_save` -- taken on EVERY
      // path so the next run starts fresh; kept only on a message this run
      // persists, and never for an interjection (delivered whole or not at all).
      const runActivity = mgr.takeClaudeActivity(readAdvancedSettings(projectRoot).chat_activity_save ?? DEFAULT_SAVE_LEVEL);
      if (interjection && isChatScreenNoop(event.text || '')) {
        // Looked, decided not to interrupt. NO trace: nothing streamed (above),
        // nothing persisted, and nothing broadcast -- ChatPanel chimes on
        // agent_end and finalises on turn_end, so either would be a trace of a
        // turn that decided to stay quiet. Symmetric with the Pi lane.
        return;
      }
      // Only persist a non-empty assistant turn (matches the Pi path in
      // channel-router.js) -- a tool-only/aborted turn must not leave a blank bubble.
      const content = event.text || '';
      if (content) {
        if (interjection && viewing) sendToChat(chatId, { type: 'text_delta', delta: content });
        mgr.appendHistoryForBackend('claude-code', {
          id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          role: 'assistant',
          content,
          timestamp: Date.now(),
          ...(interjection ? { interjection: true } : {}),
          ...(runActivity && !interjection ? { activity: runActivity } : {}),
        });
      }
      if (viewing) {
        sendToChat(chatId, { type: 'turn_end' });
        sendToChat(chatId, { type: 'agent_end' });
      }
      broadcast(clients, { type: 'chat_list_updated' });
    } else if (event.type === 'error') {
      // A TERMINAL event for this turn: claude-backend emits it with no
      // turn_end on an is_error result and on a non-zero exit.
      endClaudeProactive(chatId);
      mgr.takeClaudeActivity('none'); // a failed run saves no activity; the next starts fresh
      if (viewing) sendToChat(chatId, { type: 'error', error: event.error });
    }
  });

  // Chat subagent trace events -> the clients, so the Subagents panel the task
  // page already has can render a chat turn's subagents too. Registered once at
  // manager level, like the Claude bridge above.
  //
  // Deliberately NOT gated on which lane the web is viewing, unlike the two
  // bridges above. Those gate to keep one lane's TEXT out of the other's
  // transcript; these are activity rows for work that is still running, and a
  // dropped `subtask_complete` would leave the panel showing a subagent as
  // running forever -- the same phantom the registry reconcile exists to end.
  // Only the Pi lane can produce them (the Claude backend's MCP server does not
  // expose spawn_subagent), so there is no ambiguity about whose they are.
  mainChats.onSubagentEvent((chatId, event) => broadcast(clients, { ...event, chatId }));

  // ---------------------------------------------------------------- chat_control
  /**
   * "Start a fresh chat" / "rewind to my last message" / "fork this" / "switch to
   * <model>", ASKED OF THE AGENT (2026-10-18; harness, model and set_model
   * 2026-10-21). Its `chat_control` tool (supervisor/shared-agent-tools.js)
   * POSTs /api/chat/control, which lands in `request` below: validated now, run when
   * THAT chat's turn ends -- a rewind run mid-turn would tear down the very turn
   * that asked, and the agent's one-line reply must land in the chat it was said in.
   * A new chat (and a fork onto another harness) and a model change go through the
   * General chat-kind adapter (lib/chat-kinds.js); a rewind and a same-harness fork
   * are manager.rewindAtMessage and chatStore.forkChat, so a rewind can be undone in
   * place and a new chat leaves the old one whole. Every tab showing the chat
   * follows; so does a channel (Telegram) bound to it. The validation and the
   * wait-for-the-turn queue are lib/chat-control.js, shared with workspace agent
   * chats. Tests: test/chat-control-route.test.js.
   */
  const generalKind = createGeneralChatKind({ dataRoot: projectRoot, mainChats });

  /** Read `AGENTS/<name>.md` under the owner's `agent_role_max_chars` (the cap a session start applies too). */
  function loadRole(name) {
    return loadAgentRole(path.join(projectRoot, 'AGENTS'), name, { maxChars: readAdvancedSettings(projectRoot).agent_role_max_chars });
  }

  /**
   * Give chat `chatId` an agent role: the role's text into its history, the name on
   * its record -- the record is how a chat is known to be (say) the General Manager
   * (lib/general-manager.js). `set_agent` and a fork onto another harness (whose
   * history is not copied) both go through here. Throws on a failed write.
   */
  function applyAgentRole(chatId, agentName, roleText) {
    mainChats.runtime(chatId).manager.appendToHistory({
      id: 'msg-' + Date.now(),
      role: 'system',
      // Tagged so a transcript reads a field, not the `[Agent switched to` prefix.
      // The content stays as it was: the model reads the role text from it.
      kind: 'agent_role',
      agent: agentName,
      content: `[Agent switched to ${agentName}]

${roleText}`,
      timestamp: Date.now(),
    });
    chatStore.setAgent(projectRoot, chatId, agentName);
    mainChats.refreshMeta(chatId);
  }

  /**
   * A new chat started FROM a General Manager chat's own window (`new_session
   * {keepRole}`: the header's New chat, "Discard and start new") is a GM too, so
   * discarding the old one never leaves the owner without a manager. Returns the
   * applier, or null when `fromId` is not a GM. The role file is read HERE, before
   * any chat is made, so a missing one fails the whole request.
   */
  function prepareManagerRoleCarry(fromId) {
    if (!isGeneralManagerChat(chatStore.loadChat(projectRoot, fromId))) return null;
    const roleText = loadRole(GENERAL_MANAGER_AGENT).body;
    return (toId) => applyAgentRole(toId, GENERAL_MANAGER_AGENT, roleText);
  }

  /** Move every socket showing `fromId` to `toId` and give it that chat's state. */
  function moveViewers(fromId, toId, extra = {}) {
    for (const [ws, viewedId] of [...views]) {
      if (viewedId !== fromId) continue;
      if (toId !== fromId) view(ws, toId);
      sendChatStateTo(ws, toId, extra);
    }
  }

  /**
   * THE ONE HARNESS RULE for a General chat (chat UX plan E, 2026-10-29; it replaced a
   * switch that landed on the harness's MOST RECENT chat and rewrote `chat_backend`,
   * findings H1/H2). Puts the chat `ws` shows on `harness`:
   * - already on it: nothing changes;
   * - EMPTY (no messages, not running): converted IN PLACE, same id
   *   (MainChatPool#convertEmptyChat), and every socket on it is re-sent its state;
   * - USED: left whole. A NEW chat on `harness` continues it and THIS socket moves
   *   there; its state carries `continuedFrom {chatId, title}` (the client's toast).
   *   With `carry`, the new chat is seeded with `carryExcerpt` and keeps the source's
   *   agent role (as a chat_control cross-harness fork does).
   * Never writes `chat_backend` (Settings' "Default for new chats") and never lands
   * on an older chat. Refuses an unknown harness before anything changes. `extra`
   * rides the asking socket's state (the `requestId` echo).
   * @returns {Promise<string>} the chat the socket now shows
   */
  async function moveToHarness(ws, harness, { carry, extra = {} }) {
    const fromId = views.get(ws);
    const from = chatStore.loadChat(projectRoot, fromId);
    if (!from) throw new Error(`Chat not found: ${fromId}`);
    if (from.backend === harness) {
      sendChatStateTo(ws, fromId, extra);
      return fromId;
    }
    if (mainChats.isEmptyChat(fromId)) {
      await mainChats.convertEmptyChat(fromId, harness);
      for (const [other, viewedId] of [...views]) {
        if (viewedId === fromId) sendChatStateTo(other, fromId, other === ws ? extra : {});
      }
      return fromId;
    }
    const role = carry ? from.agent : null;
    const roleText = role ? loadRole(role).body : null;
    const { chatId: fresh } = await generalKind.newChat(
      { projectId: GENERAL_PROJECT_ID, chatId: fromId },
      { harness, carrySummary: carry ? carryExcerpt(from.messages) : undefined },
    );
    if (role) applyAgentRole(fresh, role, roleText);
    view(ws, fresh);
    sendChatStateTo(ws, fresh, { continuedFrom: { chatId: fromId, title: from.title ?? null }, ...extra });
    return fresh;
  }

  async function runControl(chatId, job) {
    const ref = { projectId: GENERAL_PROJECT_ID, chatId };
    const movedFrom = { chatId, title: chatStore.loadChat(projectRoot, chatId)?.title ?? null, action: job.action };
    if (job.action === 'new_chat' || job.crossHarness) {
      // A fork keeps the source's role on either path (a same-harness fork copies the
      // record and history, below). Read before anything is made, so a role file that
      // is gone fails the fork whole. A plain new_chat keeps ONLY a General Manager
      // role (prepareManagerRoleCarry), so the GM's own "new chat" stays a GM.
      const role = job.crossHarness ? chatStore.loadChat(projectRoot, chatId)?.agent : null;
      const roleText = role ? loadRole(role).body : null;
      const carryManager = role ? null : prepareManagerRoleCarry(chatId);
      const { chatId: fresh } = await generalKind.newChat(ref, { harness: job.harness, model: job.model, carrySummary: job.carrySummary });
      if (role) applyAgentRole(fresh, role, roleText);
      carryManager?.(fresh);
      mainChats.rebindChannels(chatId, fresh);
      moveViewers(chatId, fresh, { movedFrom });
    } else if (job.action === 'set_model') {
      await generalKind.setModel(ref, job.model);
      // Every tab on the chat re-reads it, so its header shows the new model.
      moveViewers(chatId, chatId);
    } else if (job.action === 'rewind') {
      const result = await mainChats.runtime(chatId).manager.rewindAtMessage(job.targetMessageId);
      moveViewers(chatId, chatId, { rewoundPrompt: result.rewoundPrompt });
    } else {
      const last = chatStore.loadChat(projectRoot, chatId)?.messages.at(-1);
      if (!last) throw new Error('the chat is empty');
      const { fork } = chatStore.forkChat(projectRoot, chatId, last.id);
      if (job.model !== undefined) await generalKind.setModel({ projectId: GENERAL_PROJECT_ID, chatId: fork.id }, job.model);
      mainChats.rebindChannels(chatId, fork.id);
      moveViewers(chatId, fork.id, { forkedFromChatId: chatId, movedFrom });
    }
    broadcast(clients, { type: 'chat_list_updated' });
  }

  const controlQueue = createChatControlQueue({
    label: '[Chat WS]',
    isRunning: (chatId) => !!mainChats.peek(chatId)?.manager.isRunning(),
    run: (job) => runControl(job.chatId, job),
    onError: (job, err) => sendToChat(job.chatId, { type: 'error', error: `Could not ${job.description}: ${err.message}` }),
  });

  /**
   * Validate and queue one action. Returns {status, body} for the REST route.
   * @param {{ chatId?: any, action?: any, count?: any, carrySummary?: any, harness?: any, model?: any }} [req]
   */
  function requestControl({ chatId, action, count, carrySummary, harness, model } = {}) {
    if (typeof chatId !== 'string' || !chatStore.isValidId(chatId)) return refuse(400, 'chatId is missing or invalid');
    const chat = chatStore.loadChat(projectRoot, chatId);
    if (!chat) return refuse(404, `chat not found: ${chatId}`);
    // Count back from the message that STARTED the running turn -- one typed during
    // the turn is not the request. With no turn running, the newest user message is.
    const anchorId = mainChats.peek(chatId)?.manager.turnRequestMessageId() ?? null;
    const plan = planChatControl({ action, count, carrySummary, harness, model }, { messages: chat.messages, anchorId, harness: chat.backend });
    if (!plan.job) return plan;
    return controlQueue.enqueue(chatId, { ...plan.job, chatId });
  }
  const chatControl = { request: requestControl };

  /**
   * ONE owner prompt's turn in chat `chatId`: the screen read, persisting the user
   * message, the factory pipeline, the context blocks, then the lane's dispatch. The
   * ONLY path an owner prompt runs by, whether it started at once or was held
   * (MainChatPool#submit calls it in both cases). Resolves when the dispatch returns
   * (pi: the end of the turn; claude: the hand-off). `msg` is the client's prompt
   * frame; `messageId` the id it is persisted under.
   */
  async function runOwnerTurn(chatId, msg, messageId) {
    const promptStartedAt = Date.now();
    let text = (msg.text || '').trim();
    const images = Array.isArray(msg.images) ? msg.images : [];
    const rt = mainChats.runtime(chatId);
    const mgr = rt.manager;
    const toChat = (event) => sendToChat(chatId, event);
    const activeBackend = mgr.getActiveBackendName();
    // Stop can land while this turn is still being PREPARED (the screen read
    // takes 43-58s here, then the factory pipeline); every checkpoint below
    // compares against this and bails if a stop moved it.
    const stopGen = mgr.stopGeneration;
    const stoppedSince = () => mgr.stopGeneration !== stopGen;

    // Fail-fast: if images are attached but the active chat model cannot see
    // images, the Pi SDK silently strips them (the model then replies "I
    // didn't see any photo"). Surface this clearly instead of dropping.
    //
    // The decision now lives in lib/screen-attach.js, shared with the
    // workspace agent (which had NO guard at all) and Live Assist. Two
    // deliberate changes came with the move:
    //   - the claude-code bypass is now HARNESS_SEES_IMAGES, one copy for
    //     all surfaces instead of an inline backend-name test here;
    //   - a model spec that FAILS TO RESOLVE is now refused. This branch
    //     used to require a successful lookup that said text-only, so an
    //     unresolvable spec fell through and the image was dropped in
    //     silence -- the exact failure the guard exists to prevent.
    let screen;
    try {
      screen = await readChatScreen({ images, question: text, harness: activeBackend, chatId });
    } catch (err) {
      // A REFUSAL is a durable fact about the configuration, so it is
      // persisted; any other read failure (timeout, provider error, empty
      // description -- all plain Errors from vision-reader.js) is transient
      // and only reported. Neither may be re-thrown: this handler has no
      // enclosing try/catch, so a re-throw became an unhandled rejection
      // and the user's message and screenshot vanished with no feedback at
      // all -- while the identical failure is visible on Live Assist.
      toChat({ type: 'error', error: err.message });
      if (err instanceof ScreenRefusedError) {
        mgr.appendToHistory({
          id: 'sys-novision-' + Date.now(),
          role: 'system',
          content: err.message,
          timestamp: Date.now(),
        });
      }
      return;
    }

    if (stoppedSince()) {
      // Nothing persisted yet: the words go back to the composer.
      toChat({ type: 'turn_stopped', restored: [{ messageId, text: msg.text || '' }], cancelled: 0 });
      return;
    }

    profile.event('prompt_received', {
      clients: clients.size,
      textLength: text.length,
      imageCount: images.length,
      process: snapshotProcessMetrics(),
    });

    // Add user message to history, under the id the client is SHOWING it
    // with (`messageId`), so a just-sent message is rewindable without a
    // reload -- the rewind looks the id up in this chat on disk.
    const wasEmpty = mgr.getMessageHistory().length === 0;
    const userMessage = {
      id: messageId,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      channelId: 'websocket',
      imageCount: images.length > 0 ? images.length : undefined,
    };
    mgr.appendToHistory(userMessage);
    // The chat is BUSY from here until this turn ends (AgentChat#beginTurn): the
    // preparation below can take seconds (a location lookup alone up to 15 s), and a
    // chat that read idle meanwhile let a delivered note (a fleet update) start a
    // turn ahead of this prompt. Ended by the turn's terminal event, or below when
    // none is coming (stopped while preparing, a dispatch that threw).
    mgr.beginTurn(userMessage.id);
    // Every tab on this chat shows the message, not only the one that sent it
    // (a prompt from the phone was invisible on the desktop while its answer
    // streamed there). The sender already shows it under this id and skips it.
    // Sent when the turn STARTS: a held prompt's tabs already show it as queued.
    toChat({ type: 'user_message_received', message: userMessage });
    // First message in a brand-new chat -- surface it in the history panel.
    if (wasEmpty) {
      broadcast(clients, { type: 'chat_list_updated' });
    }

    // --- Factory Pipeline: pre-prompt stages ---
    const originalText = text;
    // A read screen is persisted for the same reason Live Assist stores it
    // on the card: when the answer is wrong, the only way to tell a bad
    // READER from a bad REASONER is to have kept what the reader said.
    const onScreenBlock = buildOnScreenBlock(screen.onScreen);
    if (onScreenBlock) {
      text = onScreenBlock + text;
      mgr.appendToHistory({
        id: 'sys-onscreen-' + Date.now(),
        role: 'system',
        content: `[Screen read] ${screen.onScreen}`,
        timestamp: Date.now(),
      });
    }
    const factoryCtx = mgr.getFactoryContext(toChat);
    let factoryConfig = null;
    // Factory pipeline hooks the chat router's onResponseComplete (the Pi path),
    // so it is Pi-only; Claude turns skip it (documented scope limit).
    if (activeBackend !== 'claude-code' && factoryCtx) {
      factoryConfig = mergeFactoryConfig(mgr.getFactoryConfig(), factoryCtx.getAdvSetting, await factoryCtx.readAdvSettingsAsync?.());
    }

    // Shared output directory for this prompt's factory pipeline
    const factoryOutputDir = path.join(projectRoot, 'TASKS', '.chat-factory', String(Date.now()));

    if (factoryConfig && hasPrePromptStages(factoryConfig)) {
      toChat({ type: 'factory_pipeline_start' });
      try {
        const abortHandle = createAbortHandle();
        factoryAborts.set(chatId, abortHandle);
        const context = await runPrePromptPipeline(text, factoryConfig, factoryCtx, abortHandle, factoryOutputDir);
        if (context) {
          text = `${context}\n\n---\n\n${text}`;
          toChat({ type: 'factory_context_injected', hasMultiAgent: factoryConfig.multiagent, hasPlan: factoryConfig.planning });
        }
      } catch (err) {
        console.error('[Chat WS] Factory pre-prompt error:', err.message);
        toChat({ type: 'factory_stage_error', stage: 'pre-prompt', error: err.message });
      }
      factoryAborts.delete(chatId);
    }

    // --- Factory Pipeline: register post-response callback ---
    if (factoryConfig && factoryConfig.evaluation) {
      rt.router.onResponseComplete(async (responseText) => {
        try {
          const postResults = await runPostResponsePipeline(responseText, originalText, factoryConfig, factoryCtx, factoryOutputDir);
          if (postResults?.evaluation) {
            const evalMsg = postResults.evaluation.passed
              ? '[Factory Evaluation: PASSED]'
              : `[Factory Evaluation: FAILED] ${postResults.evaluation.feedback || ''}`;
            mgr.appendToHistory({
              id: 'sys-eval-' + Date.now(),
              role: 'system',
              content: evalMsg,
              timestamp: Date.now(),
            });
            toChat({
              type: 'factory_evaluation_result',
              passed: postResults.evaluation.passed,
              feedback: postResults.evaluation.feedback || '',
            });
          }
        } catch (err) {
          console.error('[Chat WS] Factory post-response error:', err.message);
        }
        toChat({ type: 'factory_pipeline_complete' });
      });
    } else if (factoryConfig && hasPrePromptStages(factoryConfig)) {
      // No post-response stages, but we started a pipeline -- complete it
      rt.router.onResponseComplete(() => {
        toChat({ type: 'factory_pipeline_complete' });
      });
    }

    // LOCATION: the client sends a real reading, not a flag -- the server has
    // no GPS. Guarded by the server setting as well as the client's send, so
    // switching it off stops attachment even for a tab that has not reloaded.
    // Reverse geocoding is best-effort by design: a missing street name must
    // not cost the user their turn, and the coordinates alone still work.
    if (msg.location && readAdvancedSettings(projectRoot).location_enabled) {
      try {
        const { latitude, longitude, accuracy } = msg.location;
        const placeName = await reverseGeocode(latitude, longitude, { accuracyM: accuracy });
        text = text + formatLocationBlock({
          lat: latitude, lon: longitude, accuracyM: accuracy, placeName,
        });
      } catch (err) {
        console.warn('[Chat WS] location injection error:', err.message);
      }
    }

    // Knowledge Graph: inject graph context if toggle is on
    if (msg.include_graph) {
      try {
        const memIdx = getSharedMemoryIndex(projectRoot);
        const advSettings = readAdvancedSettings(projectRoot);
        const kgSettings = advSettings.knowledge_graph || {};
        const maxE = kgSettings.auto_inject_max_entities || 5;
        const maxR = kgSettings.auto_inject_max_relationships || 10;
        const graphResult = await memIdx.graphSearch(text, { mode: 'hybrid', maxResults: maxE, hops: 2 });

        if (graphResult.entities.length > 0 || graphResult.relationships.length > 0) {
          let graphCtx = '\n\n---\n[Knowledge Graph Context]\n';
          if (graphResult.entities.length > 0) {
            graphCtx += 'Entities: ' + graphResult.entities.slice(0, maxE).map(
              e => `${e.entity_name} (${e.entity_type})`
            ).join(', ') + '\n';
          }
          if (graphResult.relationships.length > 0) {
            graphCtx += 'Relationships: ' + graphResult.relationships.slice(0, maxR).map(r =>
              `${resolveRelEndpoint(r, 'source')} -[${r.keywords}]-> ${resolveRelEndpoint(r, 'target')}`
            ).join('; ') + '\n';
          }
          graphCtx += '---\n';
          text = text + graphCtx;
        }
      } catch (err) {
        console.warn('[Chat WS] KG injection error:', err.message);
      }
    }

    // Self-Evolution: inject insights if toggle is on
    if (msg.include_insights) {
      try {
        const advSettings = readAdvancedSettings(projectRoot);
        const seSettings = advSettings.self_evolution || {};
        if (seSettings.enabled) {
          const memIdx = getSharedMemoryIndex(projectRoot);
          const maxChars = seSettings.insight_injection_max_chars || 1500;
          const maxResults = seSettings.insight_injection_max_results || 5;
          const results = await memIdx.search(text, maxResults, searchScope(chatStore.loadChat(projectRoot, chatId)?.agent));
          const insightChunks = results.filter(r => r.source && r.source.includes('evolution/'));
          if (insightChunks.length > 0) {
            let insightCtx = '\n\n---\n[Learned Insights]\n';
            insightCtx += insightChunks.map(r => r.text.slice(0, 300)).join('\n---\n');
            if (insightCtx.length > maxChars + 30) insightCtx = insightCtx.slice(0, maxChars + 30);
            insightCtx += '\n---\n';
            text = text + insightCtx;
          }
        }
      } catch (err) {
        console.warn('[Chat WS] Insight injection error:', err.message);
      }
    }

    // Fast mode for this chat: global setting overridable per-chat (both
    // ways) via the chat's fastOverride. Applied per-turn so the toggle
    // takes effect immediately on the long-lived session.
    const fastOverride = mgr.getCurrentChatMeta()?.fastOverride ?? null;
    const chatFastActive = resolveFast(readAdvancedSettings(projectRoot).fast_mode_enabled, fastOverride);

    // Hey Phoenix voice turn: prepend the write-confirmation contract so the
    // agent proposes (rather than executes) state-changing actions (B3). The
    // block augments only what is SENT to the model -- the persisted `text`
    // stays clean. Applies to whichever backend is active.
    const phoenixBlock = phoenixBlockOrEmpty(!!msg.phoenix);

    // Skill Extract toggle: a one-line hint, no extra model call; both backends.
    const skillBlock = skillSuggestBlockOrEmpty(
      resolveSkillSuggest(mgr.getFactoryConfig(), readAdvancedSettings(projectRoot)));

    // Stopped during the factory pipeline or the insight read: the message
    // is already in the transcript and the client was answered by the abort.
    if (stoppedSince()) {
      mgr.endTurn(userMessage.id, { type: 'stopped' });
      return;
    }

    try {
      if (activeBackend === 'claude-code') {
        // Drive the local `claude` CLI; its events are bridged to the client
        // via onClaudeEvent above. The chat's Pi router is untouched.
        // Rich UI is decided here for this lane; the Pi lane decides it in the
        // router, which also knows whether the reader is Telegram or WhatsApp.
        const richUiBlock = richUiBlockOrEmpty({ fast: chatFastActive, canRender: true });
        const claudeText = [phoenixBlock, chatFastActive ? FAST_MODE_BLOCK : '', richUiBlock, skillBlock, text]
          .filter(Boolean)
          .join('\n\n');
        await mgr.promptClaude(claudeText, screen.images);
      } else {
        // Pass images through as PromptOptions if present. The Pi path injects
        // Fast inside the router's prompt via meta.fastOverride (so Telegram
        // and other channels honour the global setting too); the Phoenix block
        // rides the turn text (per-turn instruction, not a persisted setting).
        // screen.images, not images: the guard decides which pixels travel.
        // Forwarding the raw argument would make the guard advisory, which
        // is the failure mode it was written to end.
        const options = screen.images.length > 0 ? { images: screen.images } : undefined;
        const piText = [phoenixBlock, skillBlock, text].filter(Boolean).join('\n\n');
        await rt.router.prompt('websocket', piText, options, { fastOverride });
      }
      profile.event('prompt_completed', {
        clients: clients.size,
        durationMs: Date.now() - promptStartedAt,
        textLength: text.length,
        process: snapshotProcessMetrics(),
      });
    } catch (err) {
      profile.event('prompt_failed', {
        clients: clients.size,
        durationMs: Date.now() - promptStartedAt,
        textLength: text.length,
        error: err.message,
        process: snapshotProcessMetrics(),
      });
      logError('[Chat WS] Prompt error:', err.message);
      mgr.endTurn(userMessage.id, { type: 'error', error: err.message });
      toChat({ type: 'error', error: err.message });
    }
  }

  wss.on('connection', (ws, req) => {
    clients.add(ws);
    // The tab NAMES its chat on the URL (`?chat=`, useChatSocket): a reconnect or
    // reload is shown that chat first. The default (most recent chat of the default
    // backend) is only for a tab that names none or one that no longer exists.
    // Landing on the default and letting the tab move back (2026-10-18) flipped the
    // screen to another agent and refused prompts typed in between.
    const namedChat = new URL(req?.url ?? '/', 'http://localhost').searchParams.get('chat');
    // All voice wiring (STT streaming, end-of-turn checks, TTS) uses this id too.
    const sttConnectionId = 'chat-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    connIds.set(ws, sttConnectionId);
    view(ws, namedChat && chatStore.loadChat(projectRoot, namedChat)
      ? namedChat
      : mainChats.defaultChatId(mainChats.defaultBackend()));
    /** The chat this socket shows. */
    const viewed = () => views.get(ws);
    const runtime = () => mainChats.runtime(viewed());
    profile.event('client_connected', {
      clients: clients.size,
      process: snapshotProcessMetrics(),
    });
    console.log(`[Chat WS] Client connected (${clients.size} total)`);

    // All voice wiring (STT streaming, end-of-turn checks, TTS) comes from the
    // ONE shared module, so this socket cannot drift from the workspace and
    // live-assist sockets the way three hand-rolled copies did.

    // The Phoenix marker tap. A capture running on THIS device gets an annotation
    // for each spoken turn, so the exchange appears in its merged transcript
    // labelled and legible instead of only as far-field room audio.
    //
    // The device is DECLARED on the URL and is the only routing signal accepted:
    // guessing would attribute one room's conversation to a different room's
    // recording. A socket without it contributes nothing (logged once). The tap
    // is one-way and best-effort by construction -- see capture-marker-tap.js.
    const declaredDevice = capturesDir
      ? new URL(req.url, 'http://localhost').searchParams.get('device')
      : null;
    const markerTap = capturesDir
      ? createCaptureMarkerTap({ capturesDir, deviceId: declaredDevice })
      : null;

    // The marker tap sees every tts message the socket acts on -- the client's
    // and the reply speaker's -- at the moment it arrives: what this socket is
    // about to SPEAK is what this device's capture microphone is about to hear,
    // so the marker is stamped then rather than after synthesis finishes.
    const av = attachRealtimeAV(ws, {
      sttService, ttsService, turnService, getTurnThreshold, sttConnectionId,
      ttsDeps: { profile },
      onSttResult: markerTap ? (result) => markerTap.onSttResult(result) : undefined,
      onTtsMessage: markerTap ? (m) => markerTap.onOutgoing(m) : undefined,
    });
    avs.set(ws, av);
    // A tab connecting mid-reply is REPLAYED the text so far (sendChatState),
    // never read it again: the speaker is primed with it instead.
    av.joinReply(liveStreamText(viewed()));

    /**
     * Everything a socket needs to show its chat: status, history, and the text of a
     * Pi turn still streaming (its buffer is the chat's own). Sent on connect and
     * whenever the socket moves to another chat.
     */
    const sendChatState = (extra = {}) => sendChatStateTo(ws, viewed(), extra);
    sendChatState();

    const onFrame = async (raw, isBinary) => {
      // Handle binary audio frames for server-side STT
      if (isBinary) {
        av.handleBinary(raw);
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        safeSend(ws, { type: 'error', error: 'Invalid JSON' });
        return;
      }

      // Client heartbeat: answer before any routing so a ping never reaches
      // another handler. The client tracks inbound traffic to detect a dead link.
      if (msg.type === 'ping') {
        safeSend(ws, { type: 'pong', t: msg.t });
        return;
      }

      // {watching}: a person has the chat this socket shows on screen in a
      // visible page. Re-counts that chat's viewers; becoming watched reads it.
      if (msg.type === 'watch') {
        if (msg.watching === true) watching.add(ws);
        else watching.delete(ws);
        const shown = views.get(ws);
        if (shown) mainChats.setViewers(shown, viewerCount(shown));
        return;
      }

      // A PROACTIVE turn: the screen changed and the agent is asked whether
      // that is worth interrupting for. Nobody asked anything, so this path
      // deliberately shares almost nothing with the `prompt` handler below --
      // no user message is persisted, no factory pipeline runs, no location or
      // insight context is injected. The turn either produces one unrequested
      // message or vanishes without trace.
      if (msg.type === 'proactive_prompt') {
        const frames = Array.isArray(msg.images) ? msg.images : [];
        // Nothing to look at is not an error; it is the ordinary case of a
        // share that has not captured a changed frame yet.
        if (frames.length === 0) return;

        const chatId = viewed();
        const rt = mainChats.runtime(chatId);
        const backend = rt.manager.getActiveBackendName();
        let screen;
        try {
          screen = await readChatScreen({
            images: frames,
            // No question: the reader is asked to describe, not to look for
            // something in particular.
            question: '',
            harness: backend,
            chatId,
          });
        } catch (err) {
          // EVERY failure, not only a refusal. `vision-reader.js` throws a plain
          // Error for a read timeout, a provider error and an empty description
          // -- all ordinary on a local model -- and this handler has no
          // enclosing try/catch, so re-throwing made them unhandled rejections
          // that the user never saw at all.
          //
          // Reported on the socket and NOT persisted: a turn nobody asked for
          // must not leave a configuration complaint in the transcript, and it
          // would otherwise repeat on every interval forever.
          safeSend(ws, { type: 'error', error: err.message });
          return;
        }

        const prompt = buildProactivePrompt({
          onScreen: screen.onScreen,
          hasFrames: screen.images.length > 0,
        });

        // NEVER onto a busy session. The client checks `turnInFlight` when it
        // FIRES, but the vision read that follows takes 43-58s on this
        // machine's local model, and a person can easily start typing inside
        // that window. Setting the interjection flag mid-answer suppresses the
        // rest of THEIR streaming reply, holds its text instead of persisting
        // it, and then overwrites that held text with the interjection's
        // decision -- so on a decline their answer is dropped entirely and is
        // gone from history after a reload.
        //
        // Dropping the interjection is the right trade: nobody asked for it,
        // and the next interval will try again.
        const live = _getSession(chatId);
        if (live?.isStreaming) return;
        // Nor ahead of a prompt the person has waiting (MainChatPool's queue), nor
        // into a turn that is still being prepared or handed off.
        if (mainChats.isBusy(chatId)) return;

        // ONE proactive turn at a time, server-side. The client has its own
        // five-minute floor, but that floor is per TAB and this closure is
        // shared by every connection -- so two tabs (or a vision read that
        // outruns the interval) could otherwise dispatch concurrently, and the
        // second one's failure would clear the flag the first still depends on.
        if (proactiveInFlight.has(chatId)) return;
        proactiveInFlight.add(chatId);
        try {
          if (backend === 'claude-code') {
            claudeInterjection.add(chatId);
            try {
              await mainChats.track(chatId, () => rt.manager.promptClaude(prompt, screen.images));
            } catch (err) {
              // Released HERE, by whoever set it, rather than in a shared catch
              // that would also fire for the Pi branch.
              endClaudeProactive(chatId);
              throw err;
            }
          } else {
            rt.router.markNextTurnInterjection();
            try {
              await mainChats.track(chatId, () => rt.router.prompt(
                'websocket',
                prompt,
                screen.images.length > 0 ? { images: screen.images } : undefined,
                {},
              ));
            } catch (err) {
              // Without this the router's flag stays set and the NEXT answer --
              // one the person actually asked for -- would not stream, and would
              // be dropped entirely if it began with the sentinel.
              rt.router.clearInterjection();
              throw err;
            }
          }
        } catch (err) {
          // The dispatch itself failed, so no terminal event is coming.
          endClaudeProactive(chatId);
          logError('[Chat WS] proactive turn failed', err);
          safeSend(ws, { type: 'error', error: err.message });
        } finally {
          // Only the Pi branch's await spans the whole turn. A Claude
          // interjection is still running here, and releases the latch from its
          // terminal event in endClaudeProactive.
          if (backend !== 'claude-code') proactiveInFlight.delete(chatId);
        }
        return;
      }

      if (msg.type === 'prompt') {
        // The turn runs in the chat the prompt NAMES (2026-10-15; by name alone
        // since 2026-10-20). The client names the chat on screen at the KEYPRESS
        // (useChatSocket#sendPrompt), so that is the person's intent and never a
        // server-side guess -- the 2026-10-15 failure was a guess. It is NOT
        // compared with the chat this socket shows when the prompt arrives: the
        // send path may await (a location fix, up to 15 s) while the person
        // clicks on to the next chat, and that comparison refused every such
        // prompt. A turn for a chat the tab left streams to whoever shows that
        // chat (sendToChat); the tab gets it on return (sendChatStateTo).
        // Captured once: if the tab moves on mid-turn, this turn keeps running.
        if (typeof msg.chatId !== 'string' || !msg.chatId) {
          safeSend(ws, { type: 'error', code: 'chat_required', error: 'Prompt names no chat: this page is out of date, reload it' });
          return;
        }
        const chatId = msg.chatId;
        try {
          mainChats.runtime(chatId);
        } catch (err) {
          // Deleted (or never existed) between the keypress and now: nothing persisted.
          safeSend(ws, {
            type: 'error', code: 'chat_missing',
            error: `That chat no longer exists; the message was not sent (${err.message})`,
            chatId, messageId: msg.messageId ?? null,
          });
          return;
        }
        console.log(`[Chat WS] prompt chat=${chatId} viewed=${viewed()} conn=${sttConnectionId} phoenix=${msg.phoenix === true} msg=${msg.messageId ?? '-'}`);
        const text = (msg.text || '').trim();
        const images = Array.isArray(msg.images) ? msg.images : [];
        if (!text && images.length === 0) {
          sendToChat(chatId, { type: 'error', error: 'Empty prompt' });
          return;
        }
        // The id the message is shown, held, cancelled and persisted under: the
        // client's (`messageId`), so a just-sent message is rewindable without a
        // reload. Client input: an id of any other shape is ignored and one minted.
        const messageId = isClientMessageId(msg.messageId)
          ? msg.messageId
          : 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
        // ONE QUEUE, OURS (chat UX plan L): idle, the turn starts now; busy, the prompt
        // is HELD unpersisted in the chat's FIFO (prompt_queued) and runs as its own
        // turn through this same function when every turn before it has ended. It is
        // never handed to pi as a follow-up, nor to a Claude CLI that would refuse it.
        mainChats.submit(chatId, { messageId, text, owner: true, run: () => {
          turnOrigins.set(chatId, { ws, messageId });
          return runOwnerTurn(chatId, msg, messageId);
        } })
          .settled.catch((err) => logError('[Chat WS] prompt turn failed', err));
        return;
      }

      if (msg.type === 'abort') {
        // One stop entry point, whatever the lane (agent-chat.js#stopTurn). The
        // answer goes out BEFORE the escalation is awaited: a claude kill emits
        // no terminal event, and without this the client spun forever.
        const chatId = viewed();
        factoryAborts.get(chatId)?.abort();
        // Held prompts go BACK to the person, never on to the agent -- taken first,
        // so the stop that frees the chat cannot start the next one.
        const restored = mainChats.takeHeld(chatId);
        const { cancelled, done } = runtime().manager.stopTurn({ force: msg.force === true });
        sendToChat(chatId, { type: 'turn_stopped', restored, cancelled });
        // This handler has no enclosing try/catch: a failed escalation (the pi
        // session's dispose) must be logged here, never re-thrown.
        await done.catch((err) => logError('[Chat WS] stop escalation failed', err));
        return;
      }

      // Take ONE held prompt back (the Queued chip's Remove / Edit). Every tab on the
      // chat is told, with its words; one no longer held (it started, or was already
      // taken back) is answered to the asker alone with `cancelled: false`.
      if (msg.type === 'cancel_queued') {
        const chatId = typeof msg.chatId === 'string' && msg.chatId ? msg.chatId : viewed();
        const taken = typeof msg.messageId === 'string' ? mainChats.cancelHeld(chatId, msg.messageId) : null;
        if (taken) sendToChat(chatId, { type: 'prompt_dequeued', messageId: taken.messageId, cancelled: true, text: taken.text });
        else safeSend(ws, { type: 'prompt_dequeued', chatId, messageId: msg.messageId ?? null, cancelled: false });
        return;
      }

      // The harness picked IN this chat (Pi <-> Claude Code): the one harness rule,
      // moveToHarness -- an empty chat converts in place, a used one is continued in
      // a new chat carrying an excerpt. Another chat's session is never touched. An
      // unknown name is REFUSED with the legal list, never coerced to pi.
      if (msg.type === 'set_backend') {
        try {
          await moveToHarness(ws, msg.backend, { carry: true, extra: echo(msg) });
          broadcast(clients, { type: 'chat_list_updated' });
        } catch (err) {
          safeSend(ws, { type: 'error', error: 'Failed to switch backend: ' + err.message, ...echo(msg) });
        }
        return;
      }

      // Per-chat Fast-mode override. value: true|false|null (inherit global).
      if (msg.type === 'set_fast_override') {
        try {
          const value = msg.value === true || msg.value === false ? msg.value : null;
          const resolved = runtime().manager.setFastOverride(value);
          sendToChat(viewed(), {
            type: 'fast_override_updated',
            ...fastFields(projectRoot, resolved),
          });
        } catch (err) {
          safeSend(ws, { type: 'error', error: 'Failed to set fast mode: ' + err.message });
        }
        return;
      }

      // --- Chat history panel: CRUD + rewind/fork + session lifecycle ---

      if (HISTORY_MESSAGE_TYPES.has(msg.type)) {
        await handleHistoryMessage(msg, ws, {
          projectRoot,
          mainChats,
          clients,
          views,
          view,
          historyPayload,
          sendToChat,
          sendChatState,
          prepareManagerRoleCarry,
        });
        return;
      }

      if (msg.type === 'set_agent') {
        const agentName = (msg.agent || '').trim();
        if (!agentName) {
          safeSend(ws, { type: 'error', error: 'Agent name required' });
          return;
        }
        // Shared reader: same rule as the supervisor, Live Assist and Ralph, and
        // the only one that strips frontmatter. Reading the file raw here put the
        // whole thing into history, so agent metadata would reach the model as
        // instructions.
        let agentContent;
        // The harness belongs to the chat, for EVERY agent (owner 2026-11-17): the
        // harness the "+" was picked on when it names one, else the chat's own.
        const wantedHarness = msg.harness ?? runtime().manager.getActiveBackendName();
        try {
          if (!AGENT_HARNESSES.includes(wantedHarness)) {
            throw new Error(`harness must be ${legalHarnessesText()}, got ${JSON.stringify(wantedHarness)}`);
          }
          agentContent = loadRole(agentName).body;
        } catch (err) {
          safeSend(ws, { type: 'error', error: err.message });
          return;
        }

        // Chat is the one surface that CAN honour an agent's harness, so it does,
        // by the one harness rule (moveToHarness): an empty chat (the Expert page's
        // Talk sends new_session first) converts in place; a used one is left whole
        // and a NEW chat on the agent's harness takes the role. No excerpt is carried
        // there: the role, not the old conversation, is that chat's context, and the
        // old chat stays one click away in the list.
        let target = viewed();
        if (wantedHarness !== runtime().manager.getActiveBackendName()) {
          try {
            target = await moveToHarness(ws, wantedHarness, { carry: false });
          } catch (err) {
            safeSend(ws, { type: 'error', error: `Could not open "${agentName}" on ${wantedHarness}: ${err.message}` });
            return;
          }
        }

        // `pin: true` pins the chat in the same step ("Ask manager" making a GM chat:
        // the client does not know the new chat's id yet).
        try {
          if (msg.pin === true) chatStore.setPinned(projectRoot, target, true);
          applyAgentRole(target, agentName, agentContent);
        } catch (err) {
          safeSend(ws, { type: 'error', error: `Agent "${agentName}" was loaded but not saved on the chat: ${err.message}` });
          return;
        }
        sendToChat(target, { type: 'agent_changed', agent: agentName });
        broadcast(clients, { type: 'chat_list_updated' });
        return;
      }

      if (msg.type === 'reload_model') {
        try {
          // The VIEWED chat only, on both lanes (per-chat model, owner 2026-10-21), so
          // only the tabs showing it are told. A refused pick throws (catch below).
          const spec = msg.modelSpec || null;
          const chatId = viewed();
          const result = await mainChats.setModel(chatId, spec);
          if (runtime().manager.getActiveBackendName() === 'claude-code') {
            sendToChat(chatId, { type: 'model_changed', provider: 'claude-code', modelId: spec || 'default' });
          } else if (result.changed) {
            sendToChat(chatId, { type: 'model_changed', provider: result.provider, modelId: result.modelId });
          } else {
            safeSend(ws, { type: 'model_unchanged' });
          }
        } catch (err) {
          safeSend(ws, { type: 'error', error: 'Failed to reload model: ' + err.message });
        }
        return;
      }

      if (msg.type === 'get_stats') {
        const session = runtime().manager.getSession();
        if (session) {
          try {
            const stats = session.getSessionStats();
            safeSend(ws, { type: 'session_stats', stats });
          } catch (err) {
            safeSend(ws, { type: 'error', error: 'Failed to get stats: ' + err.message });
          }
        } else {
          safeSend(ws, { type: 'session_stats', stats: null });
        }
        return;
      }

      // --- Factory pipeline control messages ---

      if (msg.type === 'set_factory_config') {
        const sanitized = msg.config
          ? Object.fromEntries(Object.entries(msg.config).filter(([k]) => FACTORY_CONFIG_KEYS.includes(k)))
          : null;
        const mgr = runtime().manager;
        mgr.setFactoryConfig(sanitized);
        sendToChat(viewed(), { type: 'factory_config_updated', config: effectiveFactoryConfig(mgr) });
        return;
      }

      if (msg.type === 'get_factory_config') {
        const mgr = runtime().manager;
        const factoryCtx = mgr.getFactoryContext();
        const merged = factoryCtx
          ? mergeFactoryConfig(mgr.getFactoryConfig(), factoryCtx.getAdvSetting)
          : null;
        safeSend(ws, { type: 'factory_config', config: merged, sessionOverrides: mgr.getFactoryConfig() });
        return;
      }

      if (msg.type === 'skip_factory') {
        const handle = factoryAborts.get(viewed());
        if (handle) {
          handle.abort();
          sendToChat(viewed(), { type: 'factory_pipeline_skipped' });
        }
        return;
      }

      // `tts_auto.speaks`: whether this socket reads its chat aloud (see
      // `speakers`). ABSENT counts as speaking -- a bundle older than the field
      // keeps the old "a tab showing it speaks it" rule. Not consumed: the
      // reply speaker below still takes `live` and `backend`.
      if (msg.type === 'tts_auto') {
        if (msg.speaks === false) speakers.delete(ws);
        else speakers.add(ws);
        const shown = views.get(ws);
        if (shown) mainChats.setSpeakers(shown, speakerCount(shown));
      }

      // --- Voice (STT streaming, end-of-turn, TTS) ---
      // Delegated to the shared module; it returns true when it consumed the
      // message. Kept at this position so message ordering is unchanged. The
      // marker tap runs inside it (onTtsMessage above).
      if (await av.handleMessage(msg)) return;
    };

    // Frames run as they arrive, EXCEPT behind a type whose handler must finish
    // first: the client sends set_agent right behind new_session and relies on the
    // socket handling them in order, and new_session awaits an async chat-list read.
    // Frames arriving meanwhile queue behind it, in order; an empty queue returns
    // the socket to the direct path.
    let orderedTail = null;
    ws.on('message', (raw, isBinary) => {
      if (!orderedTail && (isBinary || !isOrderedFrame(raw))) {
        onFrame(raw, isBinary);
        return;
      }
      const run = () => onFrame(raw, isBinary).catch((err) => {
        // Re-raised outside the queue: it reaches the process unhandledRejection
        // logger as an unqueued frame's error would, and the frames behind still run.
        Promise.reject(err);
      });
      const queued = (orderedTail || Promise.resolve()).then(run);
      orderedTail = queued;
      queued.then(() => { if (orderedTail === queued) orderedTail = null; });
    });

    ws.on('close', async () => {
      clients.delete(ws);
      unview(ws);
      avs.delete(ws);
      await av.cleanup();
      profile.event('client_disconnected', {
        clients: clients.size,
        process: snapshotProcessMetrics(),
      });
      console.log(`[Chat WS] Client disconnected (${clients.size} remaining)`);
    });

    ws.on('error', (err) => {
      console.error('[Chat WS] WebSocket error:', err.message);
      clients.delete(ws);
      unview(ws);
      avs.delete(ws);
    });
  });

  console.log('[Chat WS] WebSocket handler registered for /ws/chat');
  return { wss, chatSettingsManager, chatControl, requestShow };
}

/**
 * REST companion router for the chat history panel. Provides read-only
 * endpoints so the panel can render before a WS connection is established.
 * Mutations still happen over the WS (so all clients see broadcasts).
 */
export function createChatRestRouter(projectRoot, {
  mainChats, getChatSettingsManager, getChatControl = () => null, getWorkspaceControl = () => null,
  piSettingsFor = (root) => SettingsManager.create(root, getAgentDir()),
}) {
  const router = express.Router();

  /**
   * GET /api/chat/default-models -> { pi: '<provider/model>' | null }
   * What a Pi chat with NO model of its own runs on (chat UX plan F): the Settings
   * `default_model`, else pi's ~/.pi/agent/settings.json default -- the tiers
   * `core/model-catalog.js#selectModelTier` hands every session, read here because
   * only the server can see pi's file. `chat_model_override` is not a tier: the main
   * chat reports it as the chat's own model and a workspace chat never reads it.
   * Null = nothing configured (such a chat refuses to start). Claude Code has no
   * entry: a Claude chat's model already arrives with the chat, and none means
   * Claude Code's own built-in default, which this server cannot name.
   */
  router.get('/default-models', (_req, res) => {
    const tier = selectModelTier({ advSettings: readAdvancedSettings(projectRoot), settingsManager: piSettingsFor(projectRoot) });
    res.json({ pi: tier?.spec ?? null });
  });

  /**
   * POST /api/chat/settings { key, value }
   *
   * The AGENT-AGNOSTIC door onto a live chat-setting change. Every harness can make an
   * HTTP call; not every harness can hold this process's ChatSessionManager singleton
   * -- the Claude lane's tools run in the MCP server, a separate process -- which is
   * why the first cut of `settings_set` was Pi-only.
   *
   * It exists at all because on 2026-08-02 an agent asked to switch the backend found
   * no endpoint for it and improvised `curl -X PUT /api/settings`, writing a value
   * nothing accepts. Its instinct to call the API was right; the API had no door.
   */
  router.post('/settings', async (req, res) => {
    const { key, value } = req.body || {};
    if (key === undefined || value === undefined) {
      return res.status(400).json({ error: 'key and value are both required' });
    }
    const problem = validateChatSetting(key, value);
    if (problem) return res.status(400).json({ error: problem });
    const manager = getChatSettingsManager();
    if (!manager) return res.status(503).json({ error: 'the chat socket is not set up yet' });
    try {
      const outcome = await applyChatSetting(projectRoot, key, value, { manager });
      res.json({ applied: { key, value }, outcome });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/chat/control { chatId, workspaceId?, action: 'new_chat'|'rewind'|'fork'|'set_model', count?, carrySummary?, harness?, model? }
   * The `chat_control` tool's door (both backends reach it; the Claude lane's tools
   * run in a separate process). Queued, then run when that chat's turn ends --
   * setupChatWebSocket#requestControl, or with `workspaceId` a workspace agent chat's
   * WorkspaceAgentManager#requestControl.
   */
  router.post('/control', (req, res) => {
    // A workspace agent chat's tool also posts `workspaceId`; it is that workspace's door.
    const control = req.body?.workspaceId !== undefined ? getWorkspaceControl() : getChatControl();
    if (!control) return res.status(503).json({ error: 'the chat socket is not set up yet' });
    const { status, body } = control.request(req.body || {});
    res.status(status).json(body);
  });

  router.get('/sessions', async (_req, res) => {
    try {
      res.json({ chats: await chatStore.listChatsAsync(projectRoot) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/sessions/:id', (req, res) => {
    try {
      const id = req.params.id;
      if (!chatStore.isValidId(id)) {
        res.status(400).json({ error: 'Invalid chat id' });
        return;
      }
      const chat = chatStore.loadChat(projectRoot, id);
      if (!chat) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.json(chat);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // The chat a NEW tab lands on. Each tab shows its own chat; there is no
  // server-wide "current chat" any more.
  router.get('/current', (_req, res) => {
    try {
      const chatId = mainChats.defaultChatId(mainChats.defaultBackend());
      res.json({
        chatId,
        meta: mainChats.runtime(chatId).manager.getCurrentChatMeta(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
