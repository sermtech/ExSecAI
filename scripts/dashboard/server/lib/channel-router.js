import { isChatScreenNoop } from '../../../core/chat-screen-contract.js';
import { appendFileSync } from 'fs';
import { translatePiEvent, PI_ACTIVITY_CAPABILITIES } from './backends/pi-translate.js';
import { createActivityRecorder, isActivityEvent, DEFAULT_SAVE_LEVEL } from '../../../core/agent-activity.js';
import { logError } from './log-error.js';
import { createTurnWatchdog } from './turn-watchdog.js';
import { cleanupAllBrowserSessions } from '../../../core/browser-cleanup.js';
import { readAdvancedSettings } from '../../../core/file-ops.js';
import { resolveFast, FAST_MODE_BLOCK } from '../../../core/fast-mode.js';
import { richUiBlockOrEmpty } from '../../../core/rich-ui.js';
import { classifyError, shouldRetry, getBackoffMs } from '../../../core/error-classification.js';
import { tmpdir } from 'os';
import { join } from 'path';

const TOOL_LOG = join(tmpdir(), 'channel-router-tools.log');
function logTool(line) {
  const ts = new Date().toISOString();
  try { appendFileSync(TOOL_LOG, `${ts} ${line}\n`); } catch (e) { console.error('[ChannelRouter] logTool write failed:', e.message); }
  console.log(`[ChannelRouter] ${line}`);
}
// Write startup marker so we know the module loaded with logging active
logTool(`module loaded pid=${process.pid}`);

/**
 * Events withheld from every channel while a proactive interjection is in
 * flight. Its text is delivered as ONE delta at AGENT_END -- once the whole
 * agentic loop has settled -- if it survives; a decline broadcasts nothing.
 */
const SUPPRESSED_WHILE_INTERJECTING = new Set(['text_delta', 'thinking', 'tool_start', 'tool_end', 'activity']);

/** A dependency a router was built without: fails the call that needed it, by name. */
const missing = (what) => () => { throw new Error(`ChannelRouter was built without ${what} (pass a manager)`); };

/**
 * Routes ONE chat's Pi SDK session events to the channels (web, Telegram, WhatsApp).
 * Asks for that session's initialization; hears its events through the manager's
 * `onPiEvent` stream, which the manager keeps on whatever session is live. Handles
 * shared concerns (history, stream text buffer) before dispatching to every
 * registered channel.
 *
 * One router per main chat (lib/main-chat-pool.js): `manager` is that chat's pinned
 * ChatSessionManager, `chatId` tags every broadcast event, and `channels` is the
 * pool's shared registry, so a channel registered once hears every chat.
 */
export class ChannelRouter {
  constructor(projectRoot, {
    manager, chatId = null, channels, session, piEvents,
    appendHistory, streamText, laneActivity, attachActivity, readSettings,
  } = {}) {
    this.projectRoot = projectRoot;
    /** The chat this router serves; stamped on every broadcast event. */
    this.chatId = chatId;
    /** The chat's Pi session: injectable for tests, else the manager's. */
    this._session = session || (manager ? {
      get: () => manager.getSession(),
      getOrCreate: () => manager.getOrCreateSession(),
      reset: () => manager._teardownPiSession(),
    } : { get: missing('a session'), getOrCreate: missing('a session'), reset: missing('a session') });
    /**
     * Where a finished run's activity record is attached to the assistant message
     * it persisted, and where the save level is read. Injectable for the same
     * reason as `_appendHistory` (the real ones reach a module-global manager and
     * the data root's config).
     */
    this._attachActivity = attachActivity
      || (manager ? (id, record) => manager.attachActivityToMessage('pi', id, record) : missing('attachActivity'));
    this._readSettings = readSettings || (() => readAdvancedSettings(this.projectRoot));
    /**
     * The RUN's activity (core/agent-activity.js): created on its first activity
     * event, reset at `agent_start`, saved and dropped at agent_end. Not kept for
     * a proactive interjection. `_runLastMessageId` is the assistant message this
     * run persisted -- the record attaches to exactly that one.
     */
    this._activity = null;
    this._runLastMessageId = null;
    /**
     * Where the Pi lane's broadcast events go for the `chat-activity` topic
     * (running / unread / error on the General project's Pi chat). Injectable
     * for the same reason as `_appendHistory`.
     */
    this._laneActivity = laneActivity || (manager ? (event) => manager.reportLaneEvent('pi', event) : missing('laneActivity'));
    /**
     * Where a finished assistant turn is persisted. Injectable because the real
     * `appendPiHistory` forwards to a module-global chat manager that does not
     * exist until a session has been created -- so a test asserting "nothing
     * was persisted" would otherwise pass no matter what this code did.
     */
    this._appendHistory = appendHistory || (manager ? (msg) => manager.appendHistoryForBackend('pi', msg) : missing('appendHistory'));
    /**
     * The turn's accumulating text. Same reason as `_appendHistory`: the real
     * accessors forward to a module-global chat manager that does not exist in
     * a test, so a driven turn would always read as empty and every assertion
     * about its text would be vacuous.
     */
    this._stream = streamText || (manager ? {
      get: () => manager.getCurrentStreamText(),
      set: (t) => manager.setCurrentStreamText(t),
      clear: () => manager.clearCurrentStreamText(),
    } : { get: missing('streamText'), set: missing('streamText'), clear: missing('streamText') });
    /**
     * ONE-SHOT: the next turn is a proactive interjection, not something the
     * person asked for. Set by the chat socket immediately before firing a
     * proactive prompt, consumed at that turn's end. It changes two things --
     * the turn does not stream, and a declined one leaves no trace at all.
     */
    this._interjection = false;
    /**
     * The latest turn's text during an interjection run, held rather than
     * delivered: only the LAST turn is the decision.
     */
    this._interjectionText = '';
    /** @type {Map<string, function>} channelId -> event handler (the pool's shared map) */
    this.channels = channels || new Map();
    /** @type {string|null} channel that owns the current turn */
    this.activeChannel = null;
    /** @type {boolean} set true on any assistant text/tool output during a run;
     *  used to detect & retry empty completions (cold-start / model returns nothing) */
    this._sawOutputThisRun = false;
    /**
     * @type {string|null} the terminal error of the CURRENT run, or null.
     *
     * Set from the message_end handler, which is the only place an upstream
     * failure appears: the pi agent loop RETURNS on `stopReason: 'error'`
     * rather than throwing, so `_promptWithRetry`'s catch never sees it. Read
     * by `_runPrompt` to tell "the model said nothing" (retry it) from "the
     * turn died" (do not). Cleared at the START of every run -- left set, one
     * 503 would quietly disable the empty-completion guard for the rest of the
     * session.
     */
    this._lastRunError = null;
    /**
     * Counts session teardowns. `_runPrompt` compares it before and after its run:
     * a run whose session ended said nothing because it was STOPPED, so it must not
     * re-prompt the dead session as an empty completion. A counter, not a flag, so
     * a NEWER run starting first cannot clear the older run's evidence.
     */
    this._sessionEnds = 0;
    /** Between a run's `agent_start` and its `agent_end`. */
    this._runActive = false;
    /** @type {function|null} callback fired with accumulated response text on agent_end */
    this._responseCompleteCallback = null;
    /**
     * The chat's Pi events: the MANAGER's stream (`onPiEvent`), which follows every
     * session it builds, so this router subscribes once for its whole life and a
     * session teardown cannot leave it deaf (docs/plans/2026-10-16-pi-session-events.md).
     * Injectable for tests; a router built with neither hears nothing.
     */
    const events = piEvents || (manager ? (fn) => manager.onPiEvent(fn) : null);
    this._unsubPi = events ? events((event) => this._onPiEvent(event)) : null;
  }

  /**
   * Register a channel's event handler.
   * @param {string} channelId - e.g. 'websocket', 'telegram'
   * @param {function} eventHandler - receives simplified event objects
   */
  registerChannel(channelId, eventHandler) {
    this.channels.set(channelId, eventHandler);
    console.log(`[ChannelRouter] Registered channel: ${channelId} (${this.channels.size} total)`);
  }

  /**
   * Unregister a channel.
   * @param {string} channelId
   */
  unregisterChannel(channelId) {
    this.channels.delete(channelId);
    console.log(`[ChannelRouter] Unregistered channel: ${channelId}`);
  }

  /** @returns {number} number of registered channels */
  get channelCount() {
    return this.channels.size;
  }

  /** Mark the next turn as a proactive interjection. See `_interjection`. */
  markNextTurnInterjection() {
    this._interjection = true;
    this._interjectionText = '';
  }

  /**
   * Release the interjection state without a turn having run.
   *
   * Needed because `markNextTurnInterjection()` is set BEFORE the prompt is
   * dispatched: if that dispatch throws, `agent_end` never arrives, and the
   * flag would otherwise mute every later answer the person actually asked for
   * -- the exact failure the flag exists to prevent, inverted.
   */
  clearInterjection() {
    this._interjection = false;
    this._interjectionText = '';
  }

  /**
   * Broadcast an event to ALL registered channels.
   * Each channel's handler is responsible for filtering/handling appropriately.
   * Includes sourceChannel metadata so channels can identify the origin.
   * @param {object} event - the event object
   */
  _broadcastEvent(event) {
    // An interjection is delivered WHOLE at turn_end, or not at all. Streaming
    // it would push the NOOP token itself into the chat before the turn was
    // known to be a NOOP, and an unrequested message appearing character by
    // character while someone is typing is worse than one arriving at once.
    if (this._interjection && SUPPRESSED_WHILE_INTERJECTING.has(event.type)) return;
    const enrichedEvent = { ...event, sourceChannel: this.activeChannel, ...(this.chatId ? { chatId: this.chatId } : {}) };
    // After the interjection filter on purpose: a declined interjection
    // broadcasts nothing, so it must not light the chat as running either.
    this._laneActivity(enrichedEvent);
    for (const [channelId, handler] of this.channels.entries()) {
      try {
        handler(enrichedEvent);
      } catch (err) {
        console.error(`[ChannelRouter] Error dispatching ${event.type} to ${channelId}:`, err.message);
      }
    }
  }

  /**
   * Broadcast a user message to all channels.
   * Used by channel handlers to notify other channels of incoming user messages
   * (e.g. Telegram message appears in WebUI in real-time).
   * @param {object} message - message object { id, role, content, timestamp, channelId }
   */
  broadcastUserMessage(message) {
    this._broadcastEvent({ type: 'user_message_received', message });
  }

  /**
   * Register a one-shot callback fired when the agent completes a response (agent_end).
   * The callback receives the accumulated response text. Cleared after firing.
   * @param {function} callback - (responseText: string) => Promise<void>
   */
  onResponseComplete(callback) {
    this._responseCompleteCallback = callback;
  }

  /**
   * This chat's runtime is gone (deleted, or released idle): unsubscribe for good, and
   * never prompt again. Without it, a turn aborted by a delete reads as an EMPTY run
   * and `_runPrompt` re-prompts the session that was just released.
   */
  close() {
    this._closed = true;
    if (this._unsubPi) {
      this._unsubPi();
      this._unsubPi = null;
    }
    this._endRunState();
    cleanupAllBrowserSessions((...args) => console.log('[ChannelRouter]', ...args)).catch(() => {});
  }

  /**
   * Forget the run in flight: its session is gone, so its `agent_end` never comes.
   * A run abandoned mid-flight must not leave the lane muted (interjection) or hand
   * its completion callback to the next, unrelated run.
   */
  _endRunState() {
    this._responseCompleteCallback = null;
    this.clearInterjection();
    this._activity = null;
    this._runLastMessageId = null;
  }

  /**
   * Fold one normalized event into the run's activity record and broadcast the
   * capped event as `activity`. A proactive interjection keeps no activity: it is
   * delivered whole or not at all, and a declined one must leave no trace.
   */
  _recordActivity(out) {
    if (this._interjection || !isActivityEvent(out)) return;
    if (!this._activity) this._activity = createActivityRecorder({ harness: 'pi', reported: PI_ACTIVITY_CAPABILITIES });
    const wire = this._activity.apply(out);
    if (wire) this._broadcastEvent({ type: 'activity', harness: 'pi', reported: PI_ACTIVITY_CAPABILITIES, event: wire });
  }

  /** Attach the run's record (filtered by `chat_activity_save`) to the message it persisted, then drop it. */
  _saveRunActivity() {
    const recorder = this._activity;
    const id = this._runLastMessageId;
    this._activity = null;
    this._runLastMessageId = null;
    if (!recorder || !id) return;
    const level = this._readSettings()?.chat_activity_save ?? DEFAULT_SAVE_LEVEL;
    try {
      const record = recorder.finish(level);
      if (record) this._attachActivity(id, record);
    } catch (err) {
      console.error(`[ChannelRouter] could not save activity (chat_activity_save=${JSON.stringify(level)}):`, err.message);
    }
  }

  /** The running turn's activity record, null outside a run -- the main chat's reconnect seed. */
  getActivitySnapshot() {
    return this._activity?.snapshot() ?? null;
  }

  /**
   * Broadcast one normalized Pi event (pi-translate.js) in this wire's
   * EXISTING main-chat shape. `raw` is the SDK event it came from: tool_end's
   * toolName and toolResult (the JSON of the whole result object, which the
   * client summarizer reads) are taken from it, not from the normalized output.
   */
  _broadcastTranslated(out, raw) {
    switch (out.type) {
      case 'text_delta':
        this._sawOutputThisRun = true;
        this._stream.set(this._stream.get() + out.delta);
        this._broadcastEvent({ type: 'text_delta', delta: out.delta });
        return;
      case 'thinking_start':
        this._broadcastEvent({ type: 'thinking', isThinking: true });
        return;
      case 'thinking_end':
        this._broadcastEvent({ type: 'thinking', isThinking: false });
        return;
      case 'tool_start':
        logTool(`tool_start: ${raw.toolName} input=${JSON.stringify(out.input)}`);
        this._broadcastEvent({
          type: 'tool_start',
          toolName: raw.toolName,
          toolCallId: out.stepId,
          toolInput: out.input,
        });
        return;
      case 'tool_end': {
        this._sawOutputThisRun = true;
        const toolResult = raw.result != null
          ? (typeof raw.result === 'string' ? raw.result : JSON.stringify(raw.result))
          : null;
        logTool(`tool_end: ${raw.toolName} isError=${!!raw.isError} result=${toolResult}`);
        this._broadcastEvent({
          type: 'tool_end',
          toolName: raw.toolName,
          toolCallId: out.stepId,
          isError: out.outcome === 'error',
          toolResult,
        });
        return;
      }
      default:
        // thinking_delta / tool_update: a later phase sends them as `activity`.
        return;
    }
  }

  /**
   * One Pi event from the manager's stream: shared concerns (history, stream text)
   * first, then a broadcast to all channels.
   */
  _onPiEvent(event) {
    logTool(`event: ${event.type}`);
    // Manager-synthesized: the session was torn down (agent-chat.js#_teardownPiSession).
    if (event.type === 'session_ended') {
      this._sessionEnds++;
      // The torn-down run's own agent_end will never arrive (the manager stopped
      // listening first), so end it here on the ordinary path: the UI leaves
      // "answering", the turn's cost is banked, a waiting response callback (the
      // factory pipeline) completes. An interjection ends silently instead.
      if (this._runActive && !this._interjection) this._onPiEvent({ type: 'agent_end' });
      this._runActive = false;
      this._endRunState();
      return;
    }
    // Text, thinking and tool events: the ONE Pi translation
    // (backends/pi-translate.js), mapped back onto this wire's own shapes.
    // thinking_delta and tool_update are not broadcast here yet.
    if (event.type === 'agent_start') { this._activity = null; this._runLastMessageId = null; this._runActive = true; }
    if (event.type === 'agent_end') this._runActive = false;
    const translated = translatePiEvent(event);
    if (translated.length > 0) {
      for (const out of translated) {
        this._recordActivity(out);
        this._broadcastTranslated(out, event);
      }
      return;
    }
    // Every message_update ends here, as it always did (an empty delta, a
    // toolcall_* partial, ...); tool_execution_* always translates above.
    if (event.type === 'message_update') return;

    // Flush any buffered stream text into history
    if (event.type === 'turn_end' || event.type === 'agent_end') {
      const text = this._stream.get().trim();

      // Detect live-assist session contamination
      if (text && text.startsWith('LIVE_ASSIST_NOOP')) {
        this._stream.clear();
        // Cleared here as well as by the reset's `session_ended`: a reset
        // injected without a manager (tests) emits none, and a flag that
        // survived into the fresh session muted the next real answer.
        this.clearInterjection();
        // Auto-reset so next prompt creates a fresh session (same chat)
        this._session.reset();
        this._broadcastEvent({ type: 'session_contaminated', reason: 'live_assist_noop' });
        return;
      }

      if (this._interjection) {
        // A run emits `turn_end` ONCE PER TURN and `agent_end` once, after the
        // last of them (pi-backend.js says exactly that). An agent that
        // narrates or calls a tool before deciding therefore produces several
        // turns, and only the LAST one is the decision -- everything before
        // it is working-out nobody asked to see.
        //
        // This flag used to be consumed on the FIRST turn_end, so a tool-using
        // interjection persisted its narration as the interjection and then
        // ran its real decision unflagged: streamed live, NOOP check skipped,
        // sentinel token visible in the chat.
        if (event.type === 'turn_end') {
          // Held, and NOT announced. A per-turn turn_end here would be a
          // trace of a turn that may yet decide to say nothing; the speaking
          // path below emits one itself, once, so the client can still
          // finalise the message it delivers.
          if (text) this._interjectionText = text;
          this._stream.clear();
          return;
        }

        // agent_end: the loop has settled, so the held text is the decision.
        const decided = (this._interjectionText || text || '').trim();
        this._interjection = false;
        this._interjectionText = '';
        this._stream.clear();

        if (!decided || isChatScreenNoop(decided)) {
          // Looked, decided not to interrupt. The NORMAL outcome, and it must
          // leave NO trace: nothing streamed (suppressed in _broadcastEvent),
          // nothing persisted, no empty bubble -- and NOTHING BROADCAST. It
          // used to emit a bare `agent_end`, and ChatPanel plays the
          // completion chime on every one of those, so a share that correctly
          // stayed quiet dinged at the person every interval. "No trace" has
          // to include sound.
          return;
        }

        this._appendHistory({
          id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          role: 'assistant',
          content: decided,
          timestamp: Date.now(),
          // Marks a message NOBODY ASKED FOR, so the UI can present it as
          // such rather than as a reply to whatever is above it.
          interjection: true,
        });
        // Withheld while in flight; the whole thing is delivered now, with
        // the turn_end the client needs to finalise it.
        this._broadcastEvent({ type: 'text_delta', delta: decided });
        this._broadcastEvent({ type: 'turn_end' });
        this._broadcastEvent({ type: 'agent_end' });
        return;
      }

      if (text) {
        // channelRouter only ever drives the Pi session (web-Pi + Telegram +
        // WhatsApp), so its turns belong to the Pi lane regardless of which
        // lane the web UI is currently viewing.
        const id = 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
        // Cleared BEFORE the save: a save that throws must not leave the text
        // to be appended a second time at agent_end.
        this._stream.clear();
        try {
          this._appendHistory({ id, role: 'assistant', content: text, timestamp: Date.now() });
        } catch (err) {
          // The reply is in the lane's memory (pushed before the disk write), so
          // the next save carries it. What must not happen is the throw skipping
          // the broadcast below: no client then hears the turn end and the chat
          // shows "running" forever (2026-10-25, EPERM on the chat file's rename).
          console.error('[ChannelRouter] saving the reply failed:', err.message);
          this._broadcastEvent({ type: 'api_error', stopReason: 'error', error: `The reply could not be saved: ${err.message}` });
        }
        this._runLastMessageId = id;
      }
      // turn_end always clears (even if empty); agent_end only clears if there was text
      if (event.type === 'turn_end') this._stream.clear();
      if (event.type === 'agent_end') this._saveRunActivity();
      // NOTE: Do NOT clear activeChannel on agent_end. A followUp prompt may
      // already be queued. activeChannel is overwritten by the next prompt().
      this._broadcastEvent({ type: event.type });

      // Fire one-shot response-complete callback on agent_end
      if (event.type === 'agent_end' && this._responseCompleteCallback) {
        const cb = this._responseCompleteCallback;
        this._responseCompleteCallback = null;
        // Fire asynchronously -- don't block the event loop
        Promise.resolve(cb(text || '')).catch(err => {
          console.error('[ChannelRouter] onResponseComplete error:', err.message);
        });
      }
      return;
    }

    // Surface API errors (aborted/error stop reasons) to the UI
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const stopReason = event.message.stopReason;
      const errorMessage = event.message.errorMessage;
      if ((stopReason === 'error' || stopReason === 'aborted') && errorMessage) {
        let displayError = errorMessage;
        try {
          const parsed = JSON.parse(errorMessage);
          const inner = parsed?.error?.message || parsed?.message;
          if (inner) displayError = inner;
        } catch {}
        // Recorded as well as broadcast: the broadcast tells the USER, this
        // tells `_runPrompt` that the run had a known cause and must not be
        // re-prompted as if the model had simply gone quiet.
        this._lastRunError = displayError;
        this._broadcastEvent({ type: 'api_error', stopReason, error: displayError });
      }
      return;
    }

    // auto_compaction
    if (event.type === 'auto_compaction_start') {
      this._broadcastEvent({ type: 'status', status: 'compacting' });
      return;
    }
    if (event.type === 'auto_compaction_end') {
      if (event.errorMessage) {
        this._broadcastEvent({ type: 'status', status: 'compaction_failed', error: event.errorMessage });
      } else {
        this._broadcastEvent({ type: 'status', status: 'ready' });
      }
      return;
    }

    // auto_retry
    if (event.type === 'auto_retry_start') {
      this._broadcastEvent({ type: 'status', status: 'retrying' });
      return;
    }
    if (event.type === 'auto_retry_end') {
      this._broadcastEvent({ type: 'status', status: 'ready' });
      return;
    }
  }

  /**
   * Send a prompt to the agent on behalf of a channel.
   * Handles session init, subscription, source tagging, and active channel tracking.
   *
   * @param {string} channelId - which channel is sending
   * @param {string} text - the prompt text
   * @param {object} [options] - passed through to session.prompt() (e.g. { streamingBehavior: 'followUp' })
   * @param {object} [meta] - per-prompt metadata (e.g. { chatId } for telegram)
   * @returns {Promise<void>}
   */
  async prompt(channelId, text, options, meta) {
    if (this._closed) throw new Error(`chat ${this.chatId} is closed (deleted or released)`);
    // Ensure the session exists. Its events reach this router through the
    // manager's stream (constructor), whichever session this turns out to be.
    let session = this._session.get();
    if (!session) {
      // Notify the calling channel that we're initializing
      const handler = this.channels.get(channelId);
      if (handler) handler({ type: 'status', status: 'initializing' });

      session = await this._session.getOrCreate();

      // If the resumed session has a stale isStreaming flag (from a previous
      // server instance that was killed mid-stream), abort it so the new
      // prompt can proceed normally instead of queuing as followUp forever.
      if (session.isStreaming) {
        console.log('[ChannelRouter] Clearing stale streaming state from resumed session');
        try { session.abort(); } catch {}
      }

      if (handler) handler({ type: 'status', status: 'ready' });
    }
    // Set active channel for event routing
    this.activeChannel = channelId;

    // Store per-prompt metadata on the channel handler if needed
    const handler = this.channels.get(channelId);
    if (handler && /** @type {any} */ (handler).setPromptMeta && meta) {
      /** @type {any} */ (handler).setPromptMeta(meta);
    }

    // Bootstrap context (SOUL.md, core.md) is now injected into the system prompt
    // via appendSystemPromptOverride in agent-bootstrap.js (survives compaction).
    let taggedText = text;

    // Fast mode: the Pi session is long-lived and shared across channels (web,
    // Telegram, WhatsApp), so it is NOT injected at bootstrap; inject per-turn
    // here instead. Global setting, overridable per-chat via meta.fastOverride
    // (the web chat button passes it; other channels pass nothing -> global).
    const fastActive = resolveFast(
      readAdvancedSettings(this.projectRoot).fast_mode_enabled,
      meta ? meta.fastOverride : undefined
    );
    if (fastActive) {
      taggedText = `${FAST_MODE_BLOCK}\n\n${taggedText}`;
    }
    // Rich UI (core/rich-ui.js): show_ui by default, but only outside fast mode and
    // only for the web chat -- Telegram and WhatsApp never see a block.
    const richUiBlock = richUiBlockOrEmpty({ fast: fastActive, canRender: channelId === 'websocket' });
    if (richUiBlock) {
      taggedText = `${richUiBlock}\n\n${taggedText}`;
    }

    // Source tagging: only when more than one channel is registered
    if (this.channels.size > 1) {
      const tag = meta && meta.sourceTag ? meta.sourceTag : `[via ${channelId}]`;
      taggedText = `${tag} ${taggedText}`;
    }

    // Merge streamingBehavior if session is already streaming
    const promptOptions = { ...options };
    if (session.isStreaming && !promptOptions.streamingBehavior) {
      promptOptions.streamingBehavior = 'followUp';
    }

    // Inactivity watchdog: abort only if no session events for N minutes
    // (catches stuck sessions without killing active multi-tool work)
    const settings = readAdvancedSettings(this.projectRoot);
    let inactivityMin = 5;
    if (settings.chat_inactivity_timeout_minutes != null) {
      inactivityMin = settings.chat_inactivity_timeout_minutes;
    } else if (settings.chat_prompt_timeout_minutes != null) {
      inactivityMin = settings.chat_prompt_timeout_minutes;
    }

    if (inactivityMin > 0) {
      const toolMin = settings.subagents_timeout_minutes || 15;
      // lib/turn-watchdog.js: the tool clock runs from TOOL START and is not
      // moved by progress ticks or queued messages (it used to be, which let a
      // hung grep block a turn indefinitely).
      const watchdog = createTurnWatchdog({
        inactivityMs: inactivityMin * 60 * 1000,
        toolTimeoutMs: toolMin * 60 * 1000,
        onTimeout: (reason) => {
          logError(reason === 'tool_timeout'
            ? `[ChannelRouter] Tool execution exceeded ${toolMin} min since it started. Aborting.`
            : `[ChannelRouter] No session activity for ${inactivityMin} minutes. Aborting.`);
          try { session.abort(); } catch {}
        },
      });
      let unsubWatchdog = null;
      try {
        watchdog.start();
        unsubWatchdog = session.subscribe((event) => watchdog.onEvent(event));
        await this._runPrompt(session, taggedText, promptOptions);
      } finally {
        watchdog.stop();
        if (unsubWatchdog) unsubWatchdog();
      }
    } else {
      await this._runPrompt(session, taggedText, promptOptions);
    }
  }

  /**
   * Run a prompt and guard against EMPTY completions. If the run produced no
   * assistant text and no tool output (cold-start / model returned nothing),
   * surface it to the UI (instead of a silent "no answer") and auto-retry once.
   * The bridge also retries empties; this is the client-side safety net.
   */
  async _runPrompt(session, text, options) {
    // Captured BEFORE the run, because the turn consumes the flag at agent_end.
    const wasInterjection = this._interjection;
    this._sawOutputThisRun = false;
    this._lastRunError = null;
    const endsBefore = this._sessionEnds;
    await this._promptWithRetry(session, text, options);
    if (this._closed || this._sessionEnds !== endsBefore || this._sawOutputThisRun) return;
    // An interjection that produced nothing IS a decline, and retrying it would
    // re-prompt with the flag already consumed: the retry would stream its
    // working-out live, raise an "empty response" error about a turn nobody
    // asked for, and put the sentinel in the chat if it declined again.
    if (wasInterjection) return;
    // A run that DIED is not a run that said nothing. Its cause has already
    // been broadcast, and re-prompting it costs a second upstream request --
    // with zero delay, at a service that just reported it was unavailable.
    if (this._lastRunError) return;
    this._broadcastEvent({ type: 'api_error', stopReason: 'empty', error: 'Model returned an empty response - retrying.' });
    this._sawOutputThisRun = false;
    this._lastRunError = null;
    await this._promptWithRetry(session, text, options);
    if (!this._sawOutputThisRun && !this._lastRunError) {
      this._broadcastEvent({ type: 'api_error', stopReason: 'empty', error: 'Model returned an empty response again. Try resending or switch model.' });
    }
  }

  async _promptWithRetry(session, text, options) {
    let attempt = 0;
    while (true) {
      try {
        return await session.prompt(text, options);
      } catch (err) {
        const errorType = classifyError(err);
        if (!shouldRetry(errorType, attempt)) throw err;
        const backoffMs = getBackoffMs(attempt);
        logError(`[ChannelRouter] Transient ${errorType} from session.prompt (attempt ${attempt + 1}): ${err.message}. Retrying in ${backoffMs}ms.`);
        await new Promise((r) => setTimeout(r, backoffMs));
        attempt++;
      }
    }
  }
}
