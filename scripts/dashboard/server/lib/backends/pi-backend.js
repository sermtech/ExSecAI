/**
 * PiBackend -- wraps the in-process Pi ChatSessionManager as an AgentBackend
 * (see scripts/core/agent-backend.js for the contract). It listens to the
 * manager's Pi event stream (`onPiEvent`, which follows every session the manager
 * builds) and translates Pi SDK events into the normalized AgentBackendEvent
 * stream, fanning out to backend-level subscribers.
 *
 * Text, thinking and tool events go through backends/pi-translate.js (shared
 * with channel-router.js); turn_end (text + cost) and agent_end stay here.
 *
 * @param {Object} deps
 * @param {Object} deps.chatManager  a ChatSessionManager (injected for testing)
 * @returns {import('../../../../core/agent-backend.js').AgentBackend}
 */
import { createSessionCostWatermark } from '../../../../core/cost-tracking.js';
import { translatePiEvent, PI_ACTIVITY_CAPABILITIES } from './pi-translate.js';

export function createPiBackend({ chatManager }) {
  if (!chatManager) throw new Error('createPiBackend requires { chatManager }');

  const subscribers = new Set();
  let liveSession = null;
  let turnText = '';
  // A turn that ended in a provider error, HELD until the SDK has said whether
  // it will recover it. After agent_end, in the same call stack
  // (agent-session.js#_processAgentEvent), the SDK either retries (429/5xx:
  // auto_retry_start, or auto_retry_end {success:false} once retries are
  // exhausted) or, for a context overflow, compacts and continues
  // (_checkCompaction: compaction_start {reason:'overflow'}, or a compaction_end
  // {reason:'overflow', willRetry:false} when recovery is already spent) -- and
  // says nothing for any other failure. So the run's verdict is known one
  // microtask after agent_end. Reporting the first failed attempt as terminal
  // showed a reply that succeeded on retry as failed, and failed automation pi
  // steps (2026-10-18). `recovering` marks a held failure an overflow
  // compaction is working on: its compaction_end decides it.
  let heldFailure = null;
  // Set by this backend's abort(), cleared at the next run's agent_start. A run
  // the user stopped reports no failure: the SDK ends a retry cancelled by
  // abort() with auto_retry_end 'Retry cancelled', and both consumers
  // (workspace-agent-manager#abort, automation-agent's onAbort) end the turn
  // themselves -- the shape claude-backend#abort already has.
  let abortRequested = false;
  // The SDK's abort() settles only once the run is idle (waitForIdle). A prompt
  // sent before then saw isStreaming and went in as a follow-up of the run
  // being stopped, whose loop exits before it reads follow-ups -- so it sat in
  // the SDK queue unanswered. prompt() waits for this instead.
  let stopping = null;
  // The SDK's session cost is cumulative; each turn_end carries the DELTA.
  const cost = createSessionCostWatermark();

  // Each subscriber is isolated, as in ChatSessionManager#_emitPi: a throw must
  // not starve the others, and the held failure is emitted from a microtask,
  // where an escaping throw is an uncaughtException that exits the dashboard.
  function emit(event) {
    for (const handler of subscribers) {
      try {
        handler(event);
      } catch (err) {
        console.error(`[pi-backend] subscriber threw on '${event.type}':`, err);
      }
    }
  }

  // The run's one terminal `error` -- unless the user stopped it.
  function reportFailure(error) {
    heldFailure = null;
    if (abortRequested) return;
    emit({ type: 'error', error });
  }

  // Translate one Pi SDK session event into AgentBackendEvent(s).
  function handleSessionEvent(event) {
    try {
      // Manager-synthesized on teardown: an aborted turn's partial text must not
      // prefix the next session's first turn.
      if (event.type === 'session_ended') {
        turnText = '';
        heldFailure = null;
        abortRequested = false;
        return;
      }
      // The SDK serialises its event processing (_agentEventQueue), so a stopped
      // run's late auto_retry_end always arrives before the next run starts.
      if (event.type === 'agent_start') abortRequested = false;
      // Text, thinking and tool events: the ONE Pi translation (pi-translate.js).
      for (const out of translatePiEvent(event)) {
        if (out.type === 'text_delta') turnText += out.delta;
        emit(out);
      }
      if (event.type === 'turn_end') {
        const text = turnText.trim();
        turnText = '';
        // A provider failure (a 401, an outage) ends the turn with stopReason
        // 'error'. As a turn_end it became an EMPTY reply and the cause was
        // never shown (2026-10-17). It becomes the run's one terminal `error`,
        // as the Claude lane does, once the SDK has declined to retry it.
        if (event.message?.stopReason === 'error') {
          heldFailure = { error: event.message.errorMessage || 'The model provider returned an error' };
          return;
        }
        emit({ type: 'turn_end', text, cost: cost.delta() });
        return;
      }
      if (event.type === 'auto_retry_start') {
        // The SDK is retrying the held turn; the retried attempt reports itself.
        heldFailure = null;
        return;
      }
      if (event.type === 'auto_retry_end' && event.success === false) {
        reportFailure(event.finalError || 'The model provider returned an error');
        return;
      }
      if (event.type === 'compaction_start' && event.reason === 'overflow' && heldFailure) {
        // The SDK is compacting to continue the held turn (a threshold
        // compaction does not retry it, so only 'overflow' counts).
        heldFailure = { ...heldFailure, recovering: true };
        return;
      }
      if (event.type === 'compaction_end' && event.reason === 'overflow' && heldFailure) {
        // Recovered: the continued run reports itself. Otherwise the SDK's own
        // explanation (recovery spent, compaction failed) beats the raw error.
        if (event.willRetry && !event.aborted && !event.errorMessage) heldFailure = null;
        else reportFailure(event.errorMessage || heldFailure.error);
        return;
      }
      if (event.type === 'agent_end' && heldFailure) {
        const failure = heldFailure;
        queueMicrotask(() => {
          // Still held: no retry started and none was finalised in the SDK's
          // synchronous retry check, so this failure is the run's end.
          if (heldFailure !== failure) return;
          reportFailure(failure.error);
        });
        return;
      }
      if (event.type === 'agent_end') {
        // Fires ONCE when the whole agentic loop settles (after the last
        // turn_end). Consumers that announce completion (workspace-agent chime +
        // TTS) ride this, not per-turn. turn_end already flushed turnText.
        emit({ type: 'agent_end' });
        return;
      }
    } catch (err) {
      emit({ type: 'error', error: err.message });
    }
  }

  // Once, for the backend's whole life: the manager re-points it at each new session.
  let unsubFromManager = chatManager.onPiEvent(handleSessionEvent);

  return {
    name: 'pi',
    // followUp: a prompt sent mid-turn joins the running turn (streamingBehavior 'followUp').
    capabilities: { images: true, toolStreaming: true, nativeResume: false, activity: PI_ACTIVITY_CAPABILITIES },

    async getOrCreateSession() {
      const session = await chatManager.getOrCreateSession();
      liveSession = session;
      cost.attach(session);
      return session;
    },

    async prompt({ text, images }) {
      if (stopping) await stopping.catch(() => {});
      const session = await this.getOrCreateSession();
      const opts = {};
      if (session.isStreaming) opts.streamingBehavior = 'followUp';
      if (images && images.length > 0) opts.images = images;
      await session.prompt(text, opts);
    },

    subscribe(handler) {
      subscribers.add(handler);
      return () => subscribers.delete(handler);
    },

    abort() {
      abortRequested = true;
      if (!liveSession) return Promise.resolve();
      const settling = Promise.resolve(liveSession.abort());
      stopping = settling;
      settling.catch(() => {}).finally(() => { if (stopping === settling) stopping = null; });
      return settling;
    },

    async setModel(spec) {
      // reloadModel answers `{ error }` for a spec the registry lacks and never
      // throws; a caller that persists the pick must see that as a failure.
      const result = await chatManager.reloadModel(spec);
      if (result?.error) throw new Error(result.error);
    },

    getMessageHistory() {
      return chatManager.getMessageHistory();
    },

    seedTranscript(messages) {
      // Seed the Pi lane with the workspace agent's source-of-truth transcript
      // (the agent-store), so getMessageHistory returns it AND the Pi SDK session
      // is created with the prior conversation as context. Must run before
      // getOrCreateSession (the manager's _buildEntry guarantees this ordering).
      // Guarded: a chatManager without the seam (legacy/test) is a safe no-op.
      chatManager.seedPiTranscript?.(messages);
    },

    async resume() {
      // No-op: see seedTranscript. The manager layer (M1) picks the chat to
      // resume; ChatSessionManager rebuilds the Pi session from it.
    },

    async dispose() {
      if (unsubFromManager) {
        unsubFromManager();
        unsubFromManager = null;
      }
      subscribers.clear();
    },
  };
}
