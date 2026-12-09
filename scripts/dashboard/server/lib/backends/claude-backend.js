/**
 * ClaudeBackend -- an AgentBackend (see scripts/core/agent-backend.js) that
 * drives a persistent local Claude Code session via the `claude` CLI in
 * stream-json mode. This is the "web interface on top of a local Claude Code
 * session" backend: it uses the user's logged-in SUBSCRIPTION (no API key --
 * the child inherits process.env, and ANTHROPIC_API_KEY is deliberately NOT
 * set), edits files in the workspace cwd, and resumes natively via session_id.
 *
 * Spawn (one persistent child per chat):
 *   claude --print --input-format stream-json --output-format stream-json
 *          --verbose --include-partial-messages --permission-mode bypassPermissions
 *          --add-dir <cwd> [--model <m>] [--mcp-config <path>] [--resume <sid>]
 *   cwd = workspace.directory, env = process.env (subscription).
 *
 * stdin : one JSON line per turn  {"type":"user","message":{"role":"user","content":...}}
 * stdout: newline-delimited stream-json. The meaningful lines (confirmed against
 *   a live claude v2.1.170 turn, and against v2.1.280 for activity -- see
 *   claude-translate.js) and their normalized AgentBackendEvent:
 *     system:init                         -> capture session_id (onSessionId)
 *     stream_event content_block_delta
 *       delta.type === 'text_delta'       -> { type:'text_delta', delta }
 *     stream_event content_block_start
 *       content_block.type === 'thinking' -> { type:'thinking_start' }
 *     system:thinking_tokens               -> remembered, attached to the next thinking_end
 *     stream_event content_block_stop (thinking)
 *                                          -> { type:'thinking_end', redacted:true, tokens? }
 *     stream_event content_block_stop (tool_use)
 *                                          -> { type:'tool_start', stepId:id, tool:name, input }
 *                                             (input = the accumulated input_json_delta fragments,
 *                                             parsed; the `assistant` echo is NOT read, so it
 *                                             cannot duplicate this)
 *     user message tool_result block       -> { type:'tool_end', stepId:tool_use_id, outcome, output }
 *     result                              -> { type:'turn_end', text, cost, usage }  (is_error -> error)
 *   All other lines (hooks, status, rate_limit, message_start/stop, signature_delta,
 *   full `assistant` echoes) are ignored -- text comes from text_delta and the final
 *   text from result.result. See claude-translate.js for the full translation and
 *   its fixture tests.
 */
import { safeSpawn } from '../../../../core/spawn-utils.js';
import { spawn as nativeSpawn } from 'child_process';
import { createClaudeTranslator, CLAUDE_ACTIVITY_CAPABILITIES } from './claude-translate.js';
import { writeAppendPromptFile } from './claude-seed.js';

/**
 * Default kill: tree-kill on Windows (claude spawns sub-processes; child.kill()
 * alone leaves zombies) via taskkill /F /T, else a plain SIGTERM. Best-effort.
 */
/**
 * How long abort() lets the CLI end an interrupted turn itself. Measured on claude
 * 2.1.294 (2026-10-18): 0.04-0.21s, mid-tool and mid-stream alike. Well under the
 * managers' STOP_GRACE_MS (5s, stop-turn.js), so this backend's own kill fallback
 * always runs first.
 */
const INTERRUPT_GRACE_MS = 3000;

function defaultKill(child) {
  try {
    if (process.platform === 'win32' && child.pid) {
      nativeSpawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill();
    }
  } catch {
    try { child.kill(); } catch { /* already dead */ }
  }
}

/**
 * @param {Object} deps
 * @param {string} deps.cwd            workspace directory (claude runs + edits here)
 * @param {string} [deps.projectRoot]  root for local-CLI resolution (claude is a real binary)
 * @param {string|null} [deps.model]   --model alias/id (null = subscription default)
 * @param {string|null} [deps.sessionId] resume a prior claude session
 * @param {string|null} [deps.mcpConfigPath] --mcp-config JSON (Pi tools bridge)
 * @param {string|null} [deps.appendSystemPromptFile] --append-system-prompt-file (extra context)
 * @param {string|null} [deps.rolePrompt] the chat's agent role, appended on EVERY launch
 *   the seed file is not (a resume), so a compaction re-renders it. Written to a fresh
 *   temp file at each launch, because a file made once can be purged from %TEMP% while
 *   the chat lives. The seed file, when used, must already contain it -- only one
 *   append file is passed.
 * @param {(sid:string)=>void} [deps.onSessionId] fired once when session_id is first seen
 * @param {(deadSid:string)=>void} [deps.onSessionLost] fired when `--resume <sid>`
 *   is refused because that conversation no longer exists on disk. The owner of
 *   the persisted id MUST clear it, or the chat stays dead forever.
 *
 *   This is not hypothetical. The CLI keys transcripts by cwd under
 *   ~/.claude/projects/<escaped-cwd>/, so moving a workspace to another path
 *   orphans every session id stored for it; on 2026-08-06 that was 8 of 26
 *   workspace claude chats, each of which had been answering nothing at all
 *   since the move. Recovery is a FRESH session seeded from the app's own
 *   transcript -- see the appendSystemPromptFile guard below, which already
 *   existed for rewind/fork and was simply unreachable while a stale id sat in
 *   front of it.
 * @param {string} [deps.permissionMode] default 'bypassPermissions'
 * @param {'none'|string[]} [deps.restrictTools] limit the child's tools. `'none'`
 *   disables every built-in; an array is an explicit allow-list. Omitted (the
 *   default) leaves the args byte-identical to every pre-existing caller.
 *
 *   THIS TAKES TWO FLAGS, NOT ONE, and the second is the one that is easy to
 *   miss. `--tools ""` disables only the BUILT-IN set. Measured live against
 *   claude 2.1.219 on 2026-08-03: with an MCP config attached, a `--tools ""`
 *   child still held `mcp__pi__memory_write`, `create_task` and `settings_set`,
 *   and WITHOUT `--strict-mcp-config` the CLI additionally merged the user's
 *   ACCOUNT-LEVEL connectors -- about twenty `mcp__claude_ai_Canva__*` tools,
 *   including edit-design and export-design, that nothing in this repo
 *   configured. So a restricted child also pins the MCP surface, and asking for
 *   both `restrictTools` and an `mcpConfigPath` throws rather than quietly
 *   handing back a child that can still write. This is the claude-side analogue
 *   of the pi lesson in lib/capture-agent.js:9-21, where `tools: []` alone left
 *   the shared writers in and an organizer wrote to the user's ledger.
 * @param {boolean} [deps.stateless] one-shot mode: never capture a session_id,
 *   never `--resume`, pass `--no-session-persistence`, and drop the child when
 *   its turn ends. For a describer or any other caller that must not accumulate.
 *
 *   The persistence flag is not tidiness. The CLI writes every session
 *   transcript under ~/.claude/projects/, image blocks included as base64, so a
 *   caller that merely disposes the backend between calls still leaves the
 *   content on disk. Only the child can be told not to write it.
 * @param {number} [deps.interruptGraceMs] how long abort() waits for the CLI to end
 *   an interrupted turn before killing the child (default INTERRUPT_GRACE_MS).
 * @param {Function} [deps.spawnImpl]  injectable spawn (tests)
 * @param {Function} [deps.killImpl]   injectable kill (tests)
 * @returns {import('../../../../core/agent-backend.js').AgentBackend}
 */
export function createClaudeBackend({
  cwd, projectRoot, model = null, sessionId = null, mcpConfigPath = null,
  appendSystemPromptFile = null, rolePrompt = null, restrictTools, stateless = false,
  onSessionId, onSessionLost, permissionMode = 'bypassPermissions', spawnImpl, killImpl,
  interruptGraceMs = INTERRUPT_GRACE_MS,
} = {}) {
  if (!cwd) throw new Error('createClaudeBackend requires { cwd }');
  if (stateless && sessionId) {
    throw new Error(
      'createClaudeBackend: stateless cannot be combined with a sessionId -- ' +
      'resuming a prior session is exactly what stateless exists to prevent.',
    );
  }
  if (restrictTools !== undefined && mcpConfigPath) {
    throw new Error(
      'createClaudeBackend: restrictTools cannot be combined with mcpConfigPath -- ' +
      '--tools does not restrict MCP tools, so the result would be a child that ' +
      'still holds every tool the bridge exposes.',
    );
  }
  // Default spawn: the repo's Windows-safe spawn (no shell; claude resolves via PATH).
  const doSpawn = spawnImpl || safeSpawn;
  const doKill = killImpl || defaultKill;

  const subscribers = new Set();
  const history = [];
  let child = null;
  let currentSessionId = sessionId;     // used for --resume on the NEXT spawn
  let sessionIdAnnounced = false;       // onSessionId fires once per backend
  let turnInFlight = false;
  let initSeenThisSpawn = false;        // did THIS child ever announce a session?
  let startupFailure = null;            // a result:is_error seen before any init line
  let lastTurnMessage = null;           // the exact stdin line, for a one-shot replay
  let resumeRecoveryUsed = false;       // at most one dead-session replay per backend
  // A stop in progress: { child, promise, finish }. While set, everything the
  // child says belongs to the turn being stopped and is dropped -- its closing
  // `result` is is_error:true with NO text, which surfaced as an
  // "error_during_execution" toast for a turn the user stopped on purpose.
  let interrupt = null;
  let interruptSeq = 0;

  const emit = (event) => { for (const handler of subscribers) handler(event); };

  function buildArgs() {
    const args = [
      '--print',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode', permissionMode,
      '--add-dir', cwd,
    ];
    if (model) args.push('--model', model);
    if (mcpConfigPath) args.push('--mcp-config', mcpConfigPath);
    if (restrictTools !== undefined) {
      // An empty allow-list, never a deny-list: `--disallowed-tools` fails OPEN
      // the day a new built-in ships, this fails closed.
      args.push('--tools', restrictTools === 'none' ? '' : restrictTools.join(','));
      args.push('--strict-mcp-config');
    }
    if (stateless) args.push('--no-session-persistence');
    // Context control (council seats): append extra system prompt from a file
    // (dodges arg-length limits). CLAUDE.md suppression is done via a neutral cwd
    // upstream (no CLI flag suppresses it cleanly), not here.
    // The append-file is "seed context for a FRESH session" (rewind/fork/council).
    // Once the first post-seed turn captures a session_id, later turns --resume it
    // and must NOT re-append the transcript -- so only seed while there is no id.
    if (appendSystemPromptFile && !currentSessionId) args.push('--append-system-prompt-file', appendSystemPromptFile);
    else if (rolePrompt) args.push('--append-system-prompt-file', writeAppendPromptFile(rolePrompt));
    if (currentSessionId) args.push('--resume', currentSessionId);
    return args;
  }

  function handleLine(line, translator) {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { return; } // ignore non-JSON noise
    if (interrupt) {
      // The interrupted turn's own end. Its terminal_reason (aborted_tools /
      // aborted_streaming) is not checked: whatever ended it, it is the turn
      // the user stopped, and the child is ready for the next prompt.
      if (m.type === 'result') interrupt.finish();
      return;
    }
    try {
      if (m.type === 'system' && m.subtype === 'init') {
        // A child that announces a session STARTED. Its absence is what marks a
        // failure as a startup failure rather than a failed turn (see `result`).
        initSeenThisSpawn = true;
        // A stateless child's id is deliberately dropped on the floor: capturing
        // it is exactly what puts --resume on the next spawn and turns a one-shot
        // reader into one that remembers every frame it has ever been shown.
        if (m.session_id && !stateless) {
          currentSessionId = m.session_id;
          if (!sessionIdAnnounced) {
            sessionIdAnnounced = true;
            if (onSessionId) onSessionId(m.session_id);
          }
        }
        return;
      }
      if (m.type === 'result') {
        // An error BEFORE any `system:init` means the child never started a
        // session at all -- a refused `--resume` looks exactly like this, and
        // the whole of its stdout is this one line. Do not rule on it here: the
        // sentence that says WHY ("No conversation found with session ID: ...")
        // is on the other pipe and may not have arrived yet. Defer to `close`,
        // which cannot fire before stdio is flushed.
        //
        // Only when there is a session id to lose. With none, `--resume` was
        // never passed, so this cannot be a dead resume target and there is
        // nothing to deliberate: surface it immediately, as before.
        if (m.is_error && !initSeenThisSpawn && currentSessionId) {
          startupFailure = { subtype: m.subtype || 'claude turn failed', wasInFlight: turnInFlight };
          turnInFlight = false;
          return;
        }
        turnInFlight = false;
        const text = typeof m.result === 'string' ? m.result : '';
        if (m.is_error) {
          emit({ type: 'error', error: text || m.subtype || 'claude turn failed' });
          return;
        }
        if (text) history.push({ role: 'assistant', content: text });
        emit({ type: 'turn_end', text, cost: m.total_cost_usd, usage: m.usage });
        // A stateless turn ends with the process. A live stream-json child keeps
        // its context in memory whether or not we pass --resume, so the only
        // real reset is a new process; killing here is what makes the NEXT call
        // genuinely independent rather than merely un-resumed.
        if (stateless) killChild();
        // Claude's CLI runs its own agentic loop and surfaces one `result` per
        // prompt, so a successful turn_end IS the end of all responses -- emit
        // agent_end right after (mirrors the Pi loop's terminal agent_end) so the
        // workspace-agent chime + TTS fire exactly once per response.
        emit({ type: 'agent_end' });
        return;
      }
      // Everything else -- stream_event (text/thinking/tool_use deltas and
      // block starts/stops), system:thinking_tokens, assistant echoes, user
      // tool_result lines, and anything the translator does not recognize --
      // goes through the one Claude translator (claude-translate.js) so tool
      // input/output and redacted thinking surface identically to Pi's
      // activity contract.
      for (const event of translator.translate(m)) emit(event);
    } catch (err) {
      emit({ type: 'error', error: err.message });
    }
  }

  /**
   * Spawn a child, with EVERY piece of its mutable state owned by this call.
   *
   * The buffers and the exit handling used to live in the closure and be shared
   * by every child the backend ever spawned, which is only safe if a killed
   * child is instantly and completely gone. It is not: `doKill` on Windows
   * hands off to a separate `taskkill` process, so a child killed at time T can
   * still emit for a while. Two things then went wrong, both silent. Its `exit`
   * fired and nulled `child` -- by then the handle of the LIVE successor, so a
   * later abort() or dispose() no-opped and left a real process running. And
   * its trailing stdout went on appending to the shared buffer, where an
   * unterminated fragment prefixes the successor's next line, JSON.parse fails,
   * `handleLine` swallows it by design, and that turn simply never ends.
   *
   * The race predates stateless mode. Stateless makes it happen on EVERY turn
   * rather than only when a user aborts, which is what promoted it from
   * theoretical to expected.
   */
  function spawnChild() {
    const c = doSpawn('claude', buildArgs(), {
      cwd,
      projectRoot,
      env: process.env, // subscription auth; ANTHROPIC_API_KEY intentionally not added
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Per-spawn, not per-backend: whether a session started is a fact about THIS
    // child, and a backend that recovers from a dead resume outlives several.
    initSeenThisSpawn = false;
    startupFailure = null;
    // Per-child, so a dead child's dribble cannot corrupt its successor's framing.
    let outBuf = '';
    let errBuf = '';
    // Per-child translator: open thinking/tool_use blocks are tracked by index
    // WITHIN one child's stream, so a superseded child's half-finished tool call
    // must never bleed into its successor's (same rule as outBuf/errBuf above).
    const translator = createClaudeTranslator();
    c.stdout.on('data', (chunk) => {
      // A superseded child's output is no longer anyone's turn. Drop it rather
      // than routing it into handleLine, where a stray `result` would end a turn
      // that belongs to a different process.
      if (child !== c) return;
      outBuf += chunk.toString();
      let i;
      while ((i = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, i);
        outBuf = outBuf.slice(i + 1);
        handleLine(line, translator);
      }
    });
    c.stderr.on('data', (d) => { errBuf += d.toString(); });
    // Absorb EPIPE (child died mid-write) so it doesn't crash the process; the
    // exit handler surfaces the user-facing error.
    if (c.stdin && c.stdin.on) c.stdin.on('error', () => {});
    c.on('error', (err) => { if (child === c) emit({ type: 'error', error: err.message }); });
    c.on('exit', (code) => {
      if (child !== c) { c.superseded = true; return; } // never null the live handle
      if (interrupt?.child === c) {
        // Died while being stopped: the stop is done, and it is not a failure.
        interrupt.finish();
        child = null;
        return;
      }
      // A non-zero exit while a turn was in flight is a real failure to surface.
      // A deferred startup failure is NOT that: `close` rules on it below, once
      // stderr is flushed, and emits there.
      if (turnInFlight && code && code !== 0 && !startupFailure) {
        emit({ type: 'error', error: errBuf.trim() || `claude exited with code ${code}` });
        turnInFlight = false;
      }
      child = null;
    });
    // `close` fires only after stdio is flushed, so this is the first moment the
    // stderr sentence explaining a startup failure is guaranteed to be readable.
    c.on('close', () => {
      if (c.superseded || !startupFailure) return;
      const failure = startupFailure;
      startupFailure = null;
      const stderr = errBuf.trim();
      const deadSession = currentSessionId;
      // Narrow on purpose: only the CLI's own words for "that conversation is
      // gone" may discard a stored session id. Every other startup failure (a
      // bad model, an expired login) leaves the id alone -- throwing it away
      // would cost the user their context for a reason unrelated to it.
      if (deadSession && /No conversation found with session ID/i.test(stderr)) {
        currentSessionId = null;                  // never --resume it again
        try { if (onSessionLost) onSessionLost(deadSession); } catch { /* best-effort */ }
        console.warn(`[claude] session ${deadSession} no longer exists; starting a fresh one seeded from the transcript`);
        if (failure.wasInFlight && lastTurnMessage && !resumeRecoveryUsed) {
          resumeRecoveryUsed = true;              // one replay per backend, never a loop
          child = null;
          spawnChild();                           // no --resume; the seed file now applies
          turnInFlight = true;
          child.stdin.write(lastTurnMessage);
          return;
        }
      }
      if (failure.wasInFlight) turnInFlight = false;
      emit({ type: 'error', error: stderr || failure.subtype });
    });
    child = c;
  }

  /**
   * Kill the current child (if any) and clear the handle. The handle is cleared
   * BEFORE the kill, so a kill implementation that emits `exit` synchronously
   * takes the superseded-child path in spawnChild's exit handler instead of
   * being handled as the live child dying.
   */
  function killChild() {
    if (child) { const c = child; child = null; c.superseded = true; doKill(c); }
    // A kill ends any stop in progress (dispose, setModel, the fallback below).
    if (interrupt) interrupt.finish();
  }

  /**
   * Stop the in-flight turn by asking the CLI (`control_request` interrupt on
   * stdin), keeping the process -- and the context it holds in memory -- alive.
   * Resolves when the CLI ends the turn; past `interruptGraceMs` the child is
   * killed instead and the next prompt respawns with --resume. The fallback is
   * keyed on the turn ENDING, not on the control_response: anthropics/claude-code
   * #98713 reports an interrupt acknowledged with success and then ignored.
   */
  function interruptTurn() {
    const c = child;
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    const timer = setTimeout(() => {
      if (interrupt?.child !== c) return;
      console.warn(`[claude] interrupt not honoured in ${interruptGraceMs}ms; killing the child`);
      killChild();
    }, interruptGraceMs);
    interrupt = {
      child: c,
      promise,
      finish() {
        clearTimeout(timer);
        if (interrupt?.child === c) interrupt = null;
        turnInFlight = false;
        resolve();
      },
    };
    try {
      c.stdin.write(JSON.stringify({ type: 'control_request', request_id: `int-${++interruptSeq}`, request: { subtype: 'interrupt' } }) + '\n');
    } catch {
      killChild();
    }
    return promise;
  }

  function toContent(text, images) {
    if (!images || images.length === 0) return text;
    const blocks = [{ type: 'text', text }];
    for (const img of images) {
      // img.data may be a bare base64 string or a `data:<mime>;base64,<...>` URL.
      const data = typeof img.data === 'string' ? img.data.replace(/^data:[^;]+;base64,/, '') : '';
      // `mimeType` FIRST: it is what every producer in this repo actually emits
      // (client useAttachments.ts, channels/telegram.js, channels/whatsapp.js).
      // Reading only `mime` -- the key AgentImage's JSDoc documents but nothing
      // sends -- meant every image reaching claude was declared image/png
      // whatever its bytes, WhatsApp and Telegram JPEGs included. `mime` is still
      // honoured so the documented shape keeps working.
      const mediaType = img.mimeType || img.mime || 'image/png';
      blocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
    }
    return blocks;
  }

  return {
    name: 'claude-code',
    // A prompt mid-turn THROWS (see prompt below), so callers must hold it.
    capabilities: {
      images: true, toolStreaming: true, nativeResume: true,
      activity: CLAUDE_ACTIVITY_CAPABILITIES,
    },

    async getOrCreateSession() {
      if (!child) spawnChild();
    },

    async prompt({ text, images } = {}) {
      // A stop still settling: the new turn waits for the CLI to end the old one.
      if (interrupt) await interrupt.promise;
      // One turn at a time: a second stream-json user line mid-turn corrupts the
      // child's input. Callers abort() before re-prompting.
      if (turnInFlight) throw new Error('A turn is already in progress; abort it before sending another.');
      await this.getOrCreateSession();
      // The child can die during startup (bad --model, auth failure): the exit
      // handler nulls it. Fail fast rather than throwing a null deref.
      if (!child) throw new Error('claude process failed to start');
      const userText = text || '';
      history.push({ role: 'user', content: userText });
      turnInFlight = true;
      const message = { type: 'user', message: { role: 'user', content: toContent(userText, images) } };
      // Kept verbatim so a turn refused by a dead `--resume` target can be
      // replayed byte-for-byte on the fresh session -- images included, which a
      // replay rebuilt from `history` (text only) would silently drop.
      lastTurnMessage = JSON.stringify(message) + '\n';
      child.stdin.write(lastTurnMessage);
    },

    subscribe(handler) {
      subscribers.add(handler);
      return () => subscribers.delete(handler);
    },

    abort() {
      if (interrupt) return interrupt.promise;
      // Nothing running: nothing to stop, and the warm child is kept.
      if (!turnInFlight) return Promise.resolve();
      // A stateless child ends every turn by dying anyway, and must not carry
      // the stopped turn into a next one: the kill is the stop.
      if (stateless || !child) {
        killChild();
        turnInFlight = false;
        return Promise.resolve();
      }
      return interruptTurn();
    },

    async setModel(spec) {
      model = spec;
      // Model is a spawn arg -- drop the child so the next prompt respawns with
      // the new --model (and --resume to preserve context).
      killChild();
    },

    getMessageHistory() {
      return history.slice();
    },

    seedTranscript(messages) {
      // Display-only seed; actual context is restored via --resume <session_id>.
      history.length = 0;
      for (const msg of messages) history.push({ role: msg.role, content: msg.content });
    },

    async resume(ref) {
      // `resume` is on the generic AgentBackend contract, so nothing stops a
      // caller reaching for it. On a stateless backend that would quietly undo
      // the guarantee -- one call and every later turn carries the last one.
      if (stateless) {
        throw new Error('This claude backend is stateless; resume() would defeat that. Build a stateful one instead.');
      }
      if (typeof ref === 'string') currentSessionId = ref;
      // No spawn here -- getOrCreateSession (next prompt) uses --resume.
    },

    async dispose() {
      killChild();
      subscribers.clear();
    },
  };
}
