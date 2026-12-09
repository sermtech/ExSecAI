/**
 * /ws/workspace-agent -- read-write per-workspace agent WebSocket.
 *
 * Drives the WorkspaceAgentManager (one live runtime per CHAT). EVERY
 * connection is BOUND to one chat (`?ws=<id>&chat=<chatId>`, required) and IS
 * that chat for its whole life: every message acts on it, passed to the
 * manager explicitly, and no server-side default or mutable per-socket state
 * ever chooses where a prompt goes. Changing chats is opening another socket.
 * Creating, resetting, forking, or a backend switch on a used chat answers
 * `chat_created` with the new id and chats[]; deleting this chat answers
 * `chat_deleted`.
 *
 * WHY NO UNBOUND MODE (removed 2026-10-15): an unbound socket routed `prompt`
 * to a "viewed chat" that `open_chat` moved. Message handlers run
 * concurrently, so two quick `open_chat`s could finish out of order and leave
 * the server on chat A while the screen showed chat B -- the owner's typed
 * message landed in the other agent -- and a reconnect's bare `subscribe` fell
 * back to the workspace's default chat. A socket whose chat cannot change has
 * neither failure.
 *
 * A client subscribes, then sends prompts; backend turn events (text_delta,
 * tool_start, tool_end, turn_end, error) for the chat stream back via the
 * manager subscription, each carrying its `chatId`. Voice (STT/TTS) is delegated to the
 * shared realtime-av helper so this socket gets full voice parity with the chat
 * socket without duplication.
 *
 * Structure mirrors routes/realtime/workspace-ask.js: a WebSocketServer with
 * noServer:true, a per-connection handler, and a setup factory that the
 * dashboard controller (index.js) wires into the centralized upgrade router. The
 * shared `manager` is created in index.js and injected -- it is NOT created here.
 */
import { WebSocketServer } from 'ws';
import { safeSend } from '../../lib/ws-helpers.js';
import { attachRealtimeAV } from '../../lib/realtime-av.js';
import { createProfileLogger } from '../../../../core/profiling.js';

/** Monotonic counter for unique STT/TTS connection ids per process. */
let connCounter = 0;

// Same telemetry mechanism the chat socket uses (routes/realtime/chat.js:61,
// `createProfileLogger('ChatWS')`): a lightweight, always-callable event
// emitter that no-ops unless EXSECAI_PROFILE is set. handleTtsMessage (shared
// with the chat socket via chat-tts-handlers.js) calls `profile.event(...)`
// unconditionally on tts_speak, so this socket needs the same real profiler
// object in its ttsDeps bundle -- not an empty {} default.
const profile = createProfileLogger('WorkspaceAgentWS');

/**
 * Per-connection handler for the workspace-agent socket. Testable in isolation:
 * pass a fake ws (records ws.send) and a fake manager (records calls, captures
 * the subscribe handler). sttService/ttsService may be null (voice no-op).
 *
 * @param {import('ws').WebSocket} ws
 * @param {object} deps
 * @param {string} deps.workspaceId
 * @param {string} deps.chatId - the chat this connection IS (required, see header)
 * @param {import('../../lib/workspace-agent-manager.js').WorkspaceAgentManager} deps.manager
 * @param {any} deps.sttService - shared STT service (or null)
 * @param {any} deps.ttsService - shared TTS service (or null)
 * @param {any} [deps.turnService] - shared Smart Turn service (or null -> fixed-silence endpointing)
 */
export async function handleAgentConnection(ws, { workspaceId, chatId, manager, sttService, ttsService, turnService }) {
  if (typeof chatId !== 'string' || !chatId) {
    throw new Error('handleAgentConnection needs a chatId: every workspace-agent socket is bound to one chat');
  }
  const sttConnectionId = 'wsagent-' + workspaceId + '-' + (++connCounter);
  const av = attachRealtimeAV(ws, { sttService, ttsService, turnService, sttConnectionId, ttsDeps: { profile } });

  // Subscribe from the first moment to exactly this chat (its events, plus
  // workspace-level ones such as workspace_busy, stream to this client in wire
  // shape; other chats keep running unseen). Subscribing is NOT watching: a
  // voice-roster socket carries a reply nobody is looking at, so the chat is
  // read, and a turn ending here is idle rather than unread, only while the
  // client says a person watches it (`watch`, below; 2026-10-20). An unknown
  // workspace is answered, not thrown into a connection handler nobody awaits;
  // an unknown chat fails on the first message that touches it
  // (getOrCreateAgent / prompt throw "not found").
  let unsub = null;
  /** The release of this socket's watch on its chat, while one is held. */
  let unwatch = null;
  try {
    // The speaker is primed with a run already streaming, not re-read
    // (sendHistory replays its text as streamText).
    av.joinReply(manager.getStreamText(workspaceId, chatId));
    // Every event this socket is sent is also seen by its reply speaker, which
    // reads the reply aloud once the client opts in (tts_auto).
    unsub = manager.subscribe(workspaceId, chatId, (event) => {
      // The agent moved this chat (chat_control): tell the tab the way it already
      // understands -- a new chat or fork as chat_created (the panel opens it), a
      // rewind as agent_history carrying rewoundPrompt (the composer refills).
      if (event.type === 'chat_control') {
        answerControl(event).catch((err) => safeSend(ws, { type: 'error', error: err.message }));
        return;
      }
      safeSend(ws, event);
      av.observeReply(event);
    });
  } catch (err) {
    safeSend(ws, { type: 'error', error: err.message });
  }

  /**
   * A chat was made from this one (create_chat, reset, fork, set_backend on a
   * used chat). This socket stays on its chat; the reply names the new one,
   * with chats[] (every mutating reply carries the list -- the 2026-08 "three
   * sessions showed as one" lesson), and the client opens a socket bound to it.
   */
  async function answerCreated(newChatId, extra = {}) {
    const chats = await manager.listChats(workspaceId);
    const chat = chats.find((c) => c.id === newChatId);
    safeSend(ws, { type: 'chat_created', chatId: newChatId, backend: chat?.backend ?? null, chats, ...extra });
  }

  // Send an agent_history snapshot carrying the active backend + model so the
  // client picker reflects the live state (used by subscribe and every
  // mutating case).
  async function sendHistory(agent, extra = {}) {
    safeSend(ws, {
      type: 'agent_history',
      chatId,
      chats: await manager.listChats(workspaceId),
      // Display history comes from the agent-store (source of truth) via the
      // manager -- NOT the backend's internal session state, which for Pi lives
      // in a separate store and goes stale across reopens/restarts.
      messages: await manager.getTranscript(workspaceId, chatId),
      backend: agent?.backendName || 'pi',
      model: agent?.model ?? null,
      // Is a turn RUNNING right now. This socket is closed and reopened every
      // time the user leaves the chat and comes back, and text deltas are
      // ephemeral -- so without this the returning client renders a settled
      // agent over a turn that is still working, and nothing corrects it until
      // the next delta happens to arrive (never, inside a long tool call).
      // Read unguarded on purpose: a manager that cannot answer this should
      // fail loudly here rather than quietly stop reporting liveness.
      turnActive: manager.isTurnActive(workspaceId, chatId),
      // What the running turn has streamed so far, so a socket attaching
      // mid-answer (the chat panel mounts only its active tab) seeds its buffer
      // rather than showing nothing until the next delta. '' when idle.
      streamText: manager.getStreamText(workspaceId, chatId),
      // The running turn's activity record (thinking, tools; null when no run is
      // in flight), so a socket attaching mid-run shows the steps already taken.
      // `runActivity`, not `activity`: that key is the chat-activity ROW below.
      runActivity: manager.getActivitySnapshot(workspaceId, chatId),
      // This chat's chat-activity row (running / queued / error, with
      // startedAt and lastAction), so a reconnecting client can render a
      // queued or errored chat, not only a running one.
      activity: manager.getActivity(workspaceId, chatId),
      // The chat's HELD prompts, oldest first ([{messageId, text, position}]), so a
      // returning or second socket still shows each one as queued (chat UX plan L).
      queued: manager.getQueued(workspaceId, chatId),
      // The {fastOverride, fastGlobal} pair the header's tri-state Fast button
      // reads, in the same shape the main chat's payload carries it.
      ...(manager.getFastFields ? await manager.getFastFields(workspaceId, chatId) : {}),
      ...extra,
    });
  }

  /** Re-read this chat's entry and answer with its history (every mutating case). */
  async function answerHistory(extra = {}) {
    await sendHistory(await manager.getOrCreateAgent(workspaceId, chatId), extra);
  }

  /** A `chat_control` event from the manager, in the shapes the rewind/fork/reset replies use. */
  async function answerControl(event) {
    if (event.action === 'rewind') {
      await answerHistory({ rewoundPrompt: event.rewoundPrompt });
    } else if (event.action === 'set_model') {
      await answerHistory(); // carries the chat's new model, as the set_model case does
    } else {
      await answerCreated(event.newChatId, event.action === 'fork' ? { forkedFromChatId: chatId } : {});
    }
  }

  ws.on('message', async (raw, isBinary) => {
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

    // Voice (stt_*/tts_*) messages are consumed by the AV helper first.
    if (await av.handleMessage(msg)) return;

    try {
      switch (msg.type) {
        case 'subscribe': {
          await answerHistory();
          return;
        }
        case 'watch': {
          // {watching}: a person has this chat on screen in a visible page.
          if (msg.watching === true && !unwatch) unwatch = manager.watch(workspaceId, chatId);
          else if (msg.watching !== true && unwatch) { unwatch(); unwatch = null; }
          return;
        }
        case 'prompt': {
          // `phoenix` marks a VOICE-ROUTED turn, and the manager turns it into
          // the write-confirmation contract. It is passed through here rather
          // than inferred, for the same reason the chat route reads `msg.phoenix`:
          // only the client knows whether the words were spoken or typed.
          await manager.prompt(workspaceId, chatId, {
            text: msg.text, images: msg.images, opts: msg.opts,
            messageId: msg.messageId, phoenix: msg.phoenix,
          });
          return;
        }
        case 'cancel_queued': {
          // Take ONE held prompt back (the Queued chip's Remove / Edit). The manager
          // tells every socket on the chat; one no longer held is answered here alone.
          const taken = manager.cancelQueued(workspaceId, chatId, String(msg.messageId || ''));
          if (!taken) safeSend(ws, { type: 'prompt_dequeued', chatId, messageId: msg.messageId ?? null, cancelled: false });
          return;
        }
        case 'abort': {
          // Awaited so an escalation failure reaches this handler's catch. The
          // client's turn_stopped is emitted before the first await inside.
          await manager.abort(workspaceId, chatId, { force: msg.force === true });
          return;
        }
        case 'reset': {
          // A fresh chat on this chat's backend. This chat is NOT disposed -- a
          // turn running here finishes.
          const current = await manager.getOrCreateAgent(workspaceId, chatId);
          const chat = await manager.createChat(workspaceId, { backend: current.backendName });
          await answerCreated(chat.id);
          return;
        }
        case 'create_chat': {
          const chat = await manager.createChat(workspaceId, { backend: msg.backend });
          await answerCreated(chat.id);
          return;
        }
        case 'rewind_to_message': {
          // Drop this prompt + everything after it IN PLACE (undo_rewind puts it
          // back), and reply with the truncated history (messages carry ids) + the
          // rewound prompt (for the composer).
          const { rewoundPrompt } = await manager.rewind(workspaceId, chatId, String(msg.messageId || ''));
          await answerHistory({ rewoundPrompt });
          return;
        }
        case 'undo_rewind': {
          await manager.undoRewind(workspaceId, chatId);
          await answerHistory();
          return;
        }
        case 'fork_from_message': {
          // The fork is a new chat; this one keeps running.
          const { forkChatId } = await manager.fork(workspaceId, chatId, String(msg.messageId || ''));
          await answerCreated(forkChatId, { forkedFromChatId: chatId });
          return;
        }
        case 'set_context_level': {
          await manager.setContextLevel(workspaceId, chatId, msg.level);
          return;
        }
        case 'set_backend': {
          // manager.switchBackend owns the rule: an EMPTY chat is rewritten in
          // place (same id), a chat with a conversation is continued in a NEW chat
          // on that backend, reported as chat_created with `continuedFrom`.
          const { chat, created, continuedFrom } = await manager.switchBackend(workspaceId, chatId, msg.backend);
          if (created) {
            await answerCreated(chat.id, { continuedFrom });
            return;
          }
          await answerHistory();
          return;
        }
        case 'set_model': {
          await manager.setModel(workspaceId, chatId, msg.modelSpec ?? null);
          await answerHistory();
          return;
        }
        case 'set_fast_override': {
          await manager.setFastOverride(workspaceId, chatId, msg.fastOverride ?? null);
          await answerHistory();
          return;
        }
        case 'rename_chat': {
          await manager.updateChat(workspaceId, String(msg.chatId || ''), { title: String(msg.title || '').trim() });
          await answerHistory();
          return;
        }
        case 'set_pinned': {
          await manager.updateChat(workspaceId, String(msg.chatId || ''), { pinned: !!msg.pinned });
          await answerHistory();
          return;
        }
        case 'set_archived': {
          await manager.updateChat(workspaceId, String(msg.chatId || ''), { archived: !!msg.archived });
          await answerHistory();
          return;
        }
        case 'delete_chat': {
          const deletedId = String(msg.chatId || '');
          await manager.deleteChat(workspaceId, deletedId);
          if (deletedId === chatId) {
            // The chat this socket IS no longer exists. Say so with the list,
            // and let the client close the socket.
            safeSend(ws, { type: 'chat_deleted', chatId: deletedId, chats: await manager.listChats(workspaceId) });
            return;
          }
          await answerHistory();
          return;
        }
        case 'run_as_task': {
          const thread = await manager.runAsTask(workspaceId, { prompt: msg.prompt, mode: msg.mode });
          safeSend(ws, { type: 'task_spawned', thread });
          return;
        }
        default:
          safeSend(ws, { type: 'error', error: 'unknown message: ' + msg.type });
          return;
      }
    } catch (err) {
      safeSend(ws, { type: 'error', error: err.message });
    }
  });

  ws.on('close', async () => {
    try { await av.cleanup(); } catch { /* ignore on disconnect */ }
    if (unsub) unsub();
    if (unwatch) unwatch();
  });
}

/**
 * Set up the workspace-agent WebSocket. The shared WorkspaceAgentManager is
 * created in index.js and injected via `manager`. The workspace id is parsed
 * from the upgrade URL query (?ws=<id>), and the REQUIRED `&chat=<chatId>` binds
 * the connection to one chat.
 *
 * @param {string} projectRoot
 * @param {object} deps
 * @param {any} deps.wsManager
 * @param {any} deps.threadManager
 * @param {any} deps.sttService
 * @param {any} deps.ttsService
 * @param {any} [deps.turnService]
 * @param {() => number} [deps.getTurnThreshold] - Reads the live end-of-turn threshold.
 * @param {import('../../lib/workspace-agent-manager.js').WorkspaceAgentManager} deps.manager
 * @returns {{ wss: WebSocketServer }}
 */
export function setupWorkspaceAgentWebSocket(projectRoot, { wsManager, threadManager, sttService, ttsService, turnService, manager }) {
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws, req) => {
    let workspaceId = null;
    let chatId = null;
    try {
      const params = new URL(req.url, 'http://localhost').searchParams;
      workspaceId = params.get('ws');
      // Required: the chat this connection IS (see handleAgentConnection).
      chatId = params.get('chat') || null;
    } catch {
      workspaceId = null;
    }
    if (!workspaceId) {
      safeSend(ws, { type: 'error', error: 'workspaceId (?ws=) is required' });
      ws.close();
      return;
    }
    if (!chatId) {
      // An old bundle (pre-2026-10-15) still opens unbound sockets; refuse it
      // rather than pick a chat for it, and tell the person how to recover.
      safeSend(ws, { type: 'error', error: 'chat id (&chat=) is required: this page is out of date, reload it' });
      ws.close();
      return;
    }
    handleAgentConnection(ws, { workspaceId, chatId, manager, sttService, ttsService, turnService });
  });

  console.log('[WorkspaceAgent WS] WebSocket handler registered for /ws/workspace-agent');
  return { wss };
}
