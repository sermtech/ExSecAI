/**
 * AgentBackend -- the contract for a persistent, streaming, multi-turn agent
 * session that the per-workspace agent runs on. Two implementations exist:
 *   - PiBackend     (wraps the in-process Pi ChatSessionManager)
 *   - ClaudeBackend (the @anthropic-ai/claude-agent-sdk streaming-input session)
 *
 * The shape deliberately mirrors what ChatSessionManager already exposes
 * (getOrCreateSession / prompt / subscribe / abort / reloadModel / history) so
 * PiBackend is a thin adapter. Events are normalized so a single UI renders both.
 *
 * @typedef {Object} AgentBackendEvent
 * @property {'text_delta'|'thinking_start'|'thinking_delta'|'thinking_end'|'tool_start'|'tool_update'|'tool_end'|'turn_end'|'agent_end'|'error'} type
 * @property {string} [delta]      text_delta / thinking_delta: streamed chunk
 * @property {boolean} [redacted]  thinking_end: the harness streamed a thinking block but NOT its
 *                                 text (Claude Code: measured 2026-09-28, empty `thinking`)
 * @property {number} [tokens]     thinking_end: the harness's own token estimate, if it gives one
 * @property {string} [stepId]     tool_*: the harness's own tool-call id (Pi toolCallId, Claude tool_use id)
 * @property {string} [tool]       tool_start: tool name, as the harness names it
 * @property {*} [input]           tool_start: the tool's arguments as the harness gave them, or null
 * @property {string} [output]     tool_update: CUMULATIVE output so far (replace, never append);
 *                                 tool_end: the final output text, when the harness reports it
 * @property {string} [outcome]    tool_end: 'ok' | 'error'
 * @property {string} [text]       turn_end: final assistant text for the turn
 * @property {number} [cost]       turn_end: USD cost for the turn, if known
 * @property {Object} [usage]      turn_end: token usage, if known
 * @property {string} [error]      error: message
 *
 * agent_end fires ONCE after the final turn_end when the agent has finished all
 * its responses (Pi: the loop's terminal agent_end; Claude: right after the sole
 * per-prompt turn_end). It carries no payload. A failed turn emits `error`, not
 * agent_end. Consumers that announce completion (workspace-agent chime + TTS
 * auto-play) ride agent_end so an N-tool answer announces once, not per turn.
 *
 * @typedef {Object} AgentImage
 * @property {string} data         base64 (no data: prefix) or data URL
 * @property {string} mime         e.g. 'image/png'
 *
 * @typedef {Object} PromptInput
 * @property {string} text
 * @property {AgentImage[]} [images]
 * @property {Object} [opts]       per-turn options (e.g. context-injection flags)
 *
 * @typedef {Object} BackendCapabilities
 * @property {boolean} images        accepts image content
 * @property {boolean} toolStreaming emits tool_start/tool_end
 * @property {boolean} nativeResume  resumes via a native session id (vs transcript)
 * @property {ActivityCapabilities} [activity] what this harness reports while it works, so the
 *                                   UI can say what is NOT reported instead of showing nothing
 *
 * @typedef {Object} ActivityCapabilities
 * @property {'text'|'redacted'|'none'} thinking  text = thinking_delta carries text; redacted =
 *                                   thinking blocks are signalled (thinking_start/_end) without text
 * @property {boolean} toolInput     tool_start carries input
 * @property {boolean} toolOutput    tool_end carries output
 * @property {boolean} toolProgress  tool_update is emitted while a tool runs
 *
 * @typedef {Object} AgentBackend
 * @property {'pi'|'claude-code'} name
 * @property {BackendCapabilities} capabilities
 * @property {() => Promise<void>} getOrCreateSession   lazily start the session
 * @property {(input: PromptInput) => Promise<void>} prompt   drive one turn
 * @property {(handler: (e: AgentBackendEvent) => void) => (() => void)} subscribe
 * @property {() => Promise<void>} abort   stop the running turn; resolves once the harness
 *           has stopped (a caller escalates to dispose() if it never does). Emits NO terminal
 *           event of its own: the CALLER sends the one `turn_stopped` and drops the stopped
 *           run's late events. A harness with its own message queue or pending tool
 *           approvals must drop them here -- the caller never hands a harness a prompt
 *           mid-turn, so nothing queued may survive a stop.
 * @property {(spec: string|null) => Promise<void>} setModel
 * @property {() => Array<{role:string, content:string}>} getMessageHistory
 * @property {(messages: Array<{role:string, content:string}>) => void} seedTranscript
 * @property {(ref?: *) => Promise<void>} resume
 * @property {() => Promise<void>} dispose
 */

/**
 * Build an in-memory fake backend conforming to the AgentBackend contract.
 * Used by tests (and as the executable reference for the interface). Each call
 * to prompt() emits the scripted events (default: one text_delta then turn_end)
 * to every current subscriber, unless aborted first.
 *
 * @param {Object} [options]
 * @param {(input: PromptInput) => AgentBackendEvent[]} [options.script]
 *        Produce the events for a given prompt. Defaults to echoing the text.
 * @param {Partial<BackendCapabilities>} [options.capabilities]
 * @param {'pi'|'claude-code'} [options.name]
 * @returns {AgentBackend & { prompts: PromptInput[], started: boolean, aborted: boolean }}
 */
export function makeFakeBackend(options = {}) {
  const subscribers = new Set();
  const history = [];
  const prompts = [];
  let aborted = false;
  let started = false;
  let model = null;

  const script = options.script
    || ((input) => [
      { type: 'text_delta', delta: input.text },
      { type: 'turn_end', text: input.text },
    ]);

  const emit = (event) => {
    for (const handler of subscribers) handler(event);
  };

  return {
    name: options.name || 'pi',
    capabilities: {
      images: true,
      toolStreaming: true,
      nativeResume: false,
      ...(options.capabilities || {}),
    },
    get started() { return started; },
    get aborted() { return aborted; },
    get prompts() { return prompts; },
    get model() { return model; },

    async getOrCreateSession() {
      started = true;
    },

    async prompt(input) {
      if (!started) await this.getOrCreateSession();
      aborted = false;
      prompts.push(input);
      history.push({ role: 'user', content: input.text });
      const events = script(input);
      for (const event of events) {
        if (aborted) return;
        emit(event);
        if (event.type === 'turn_end') {
          history.push({ role: 'assistant', content: event.text || '' });
        }
      }
    },

    subscribe(handler) {
      subscribers.add(handler);
      return () => subscribers.delete(handler);
    },

    abort() {
      aborted = true;
      return Promise.resolve();
    },

    async setModel(spec) {
      model = spec;
    },

    getMessageHistory() {
      return history.slice();
    },

    seedTranscript(messages) {
      history.length = 0;
      for (const m of messages) history.push({ role: m.role, content: m.content });
    },

    async resume() {
      started = true;
    },

    async dispose() {
      subscribers.clear();
      started = false;
    },
  };
}
