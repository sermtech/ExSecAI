# backends -- Pi and Claude agent backends

## Purpose

- The `AgentBackend` implementations (Pi in-process, Claude child process) plus the
  Pi-tools MCP config/server bridge, the vision/screen-attach path they share, and
  the session and model seams around them.
- Map: `pi-backend.js` (wraps in-process `ChatSessionManager`, Pi SDK); `claude-backend.js`
  (spawns local `claude` CLI, `--input-format stream-json`, subscription, no API key);
  `pi-mcp-config.js` + `pi-mcp-server.js` (stdio MCP bridge of Pi's custom tools into Claude);
  `pi-translate.js` / `claude-translate.js` (event translation). Both backends implement
  `scripts/core/agent-backend.js`, driven by `thread-manager.js`, `workspace-agent-manager.js`
  and `agent-chat.js`'s two-lane chat manager.

## Ownership

- `backends/**`, plus the caller-side guards in `workspace-agent-manager.js` and
  `screen-attach.js` / `vision-reader.js` that these backends depend on.

## Local Contracts

- THE STOP CONTRACT (every backend, incl. the next one): `abort()` returns a Promise resolving once
  the harness stopped and emits NO terminal event; the caller sends the one `turn_stopped` and drops
  the stopped run's late events (`entry.stoppedRun`).
  - Claude: `control_request` interrupt on stdin (`interruptTurn`); child, context and session
    survive; everything until that `result` is dropped. Not answered within `INTERRUPT_GRACE_MS`
    (3 s) the backend kills the child and the next prompt `--resume`s (keyed on the turn ENDING,
    not on `control_response`). Idle `abort()` writes nothing; `stateless` still stops by kill.
    `prompt()` waits for a stop in progress.
  - Pi: SDK `abort()` promise; `prompt()` WAITS for a pending abort.
  - A harness with its own queue or pending tool approvals must drop them in `abort()`; an approval
    granted after Stop must not run its tool. A never-settling stop escalates to `dispose()` after
    `STOP_GRACE_MS` (`../stop-turn.js`).
- Restricting a claude child takes THREE things (`claude-backend.js`, `restrictTools`): `--tools ""`
  (built-ins only), `--strict-mcp-config` (else account connectors merge in), AND no
  `mcpConfigPath`. `restrictTools` + `mcpConfigPath` THROWS at construction.
- Read-only built-in names are `Read,Grep,Glob`; do not extend that list from memory.
- `stateless: true` keeps a one-shot claude caller one-shot: no `--resume`, plus
  `--no-session-persistence` (else transcripts with base64 images land in `~/.claude/projects/`).
  It is ENFORCED: a supplied `sessionId` THROWS at construction and `resume()` THROWS.
- Every claude child owns its buffers and exit handling (`spawnChild`); handlers bail on
  `child !== c`, so a superseded child cannot null or corrupt its successor.
- Dead stored session (`onSessionLost`): verdict taken on the child's `close`, not the `result` line;
  ONLY `/No conversation found with session ID/` may discard a stored id; recovery = fresh session
  seeded from the app's own transcript via `appendSystemPromptFile` (so
  `workspace-agent-manager.js#_buildEntry` and `agent-chat.js#ensureClaude` build the seed even when
  a session id exists); the turn is replayed ONCE per backend from the verbatim stdin line.
- Vision cascades PER FIELD: session -> `screen_vision` -> legacy `live_assist_vision` -> off
  (`vision-config.js#resolveVisionConfig`). The HARNESS is the on switch, not the model.
  `live_assist_vision` is honoured forever. Blank strings normalise to null; unknown harness THROWS;
  `validateVisionConfig(raw, field)` takes the field it reports on.
- `planScreenAttachment` takes a `surface` (`'live-assist' | 'chat' | 'workspace'`) selecting
  wording from `REFUSAL_SURFACES`; unknown key throws.
- `screen-attach.js` is the ONE decision how an attached image reaches a model (chat socket,
  workspace agent, Live Assist). `planAndReadScreen(...)` returns
  `{mode:'none'|'direct'|'vision', onScreen, images}` and THROWS `ScreenRefusedError`, never returns
  an error value. Short-circuits to `none` before any registry lookup. Owns wiring only; the pure
  decision stays in `vision-config.js#planScreenAttachment`.
- `HARNESS_SEES_IMAGES` is the single copy of "the Claude CLI picks its model from the subscription".
- `buildOnScreenBlock` is the ONE definition of `## On screen`; the direct path uses `## Their screen`.
- A configured vision stage WINS over a sighted reasoning model, and pixels are then NOT attached.
  The reader is disposed in a `finally`.
- `vision-reader.js` returns TEXT, read-only on both harnesses: pi `tools: []` AND
  `sharedTools: false`; claude `restrictTools: 'none'` + `stateless: true` + no `mcpConfigPath`, in
  `neutralCwd('vision')`. ONE SESSION PER CALL; continuity only via explicit `priorDescription`.
  - A pi turn's authoritative text is the finished `turn_end` message, not `message_update` deltas;
    `stopReason: 'error'` carries `errorMessage` -- surface it.
  - The 60s timeout CANCELS the work via an `onCancel` registered before the prompt (claude:
    `dispose()`; pi: `abort()` then `dispose()`).
- `workspace-agent-manager.js#prompt` runs the vision guard BEFORE `user_message` is persisted and
  forwards `screen.images`, NEVER the raw `images` argument. `resolveModel`, `readSettings`,
  `createVisionReader` are injectable. A read screen is persisted as a `screen_description` event;
  `buildAgentTranscript` skips unknown types.
- Tool bridge config variants (`pi-mcp-config.js`): plain `pi-mcp-config.json` (council seats, other
  Claude sessions); CHAT `pi-mcp-config-chat.json` (adds `--capability-tools`, parsed by
  `parsePiMcpServerArgs`); per-chat `pi-mcp-config-chat-<chatId>.json` (main chat) and
  `pi-mcp-config-ws-<workspaceId>-<chatId>.json` (workspace chat). Separate files so writers do not
  overwrite each other. Only `ChatSessionManager({ capabilityTools: true })` and
  `workspace-agent-manager.js#defaultMcpConfigBuilder` ask for the chat variant.
- Deliberately UNRESTRICTED (do not re-open): `agent-chat.js#ensureClaude` and
  `workspace-agent-manager.js#defaultBackendFactory` keep full tools, `bypassPermissions` and the
  user's account connectors.
- `claude-translate.js` is the ONE translation of Claude CLI stream-json to activity events.
  Thinking is REDACTED (`capabilities.activity.thinking = 'redacted'`). `tool_start` fires at the
  tool_use block's `content_block_stop` with complete parsed input (falls back to start input, then
  null; never throws). The `assistant` echo is never read for activity data.
  `createClaudeTranslator()` is per-call state; one per child.
- `pi-translate.js#translatePiEvent` is the ONE Pi SDK event translation (used by `pi-backend.js` and
  `channel-router.js`; `thread-manager.js` still has its own copy). Pure; text, thinking and tool
  events only; `turn_end`/`agent_end` stay with callers. `stepId` = SDK `toolCallId`.
  `PI_ACTIVITY_CAPABILITIES` = `{thinking:'text', toolInput:true, toolOutput:true, toolProgress:true}`.
- `agent-chat.js` keeps BOTH backends warm per chat (`_lanes.pi` / `_lanes['claude-code']`).
- No caller hands a backend a prompt mid-turn: `WorkspaceAgentManager` holds it for every harness,
  the main chat via `MainChatPool#submit`; only a channel prompt into a running main-chat pi turn
  becomes the SDK follow-up (`channel-router.js`).
- Both backends put turn spend on `turn_end.cost`: Claude from `total_cost_usd`; Pi as the DELTA of
  `getSessionStats().cost` (`core/cost-tracking.js#createSessionCostWatermark`), so a fake Pi session
  must expose `getSessionStats`.
- Both emit a terminal `agent_end` ONCE after the final `turn_end` (Claude never on an error result).
- A FAILED RUN ENDS WITH `error` ALONE: a Pi `turn_end` with `stopReason: 'error'` becomes
  `{type:'error', error: errorMessage}`, no `agent_end`.
- The Pi failure is HELD until the SDK says whether it recovers: `auto_retry_start` cancels it,
  `auto_retry_end {success:false}` finalises with `finalError`; `compaction_start {reason:'overflow'}`
  marks it recovering and `compaction_end` decides it. A threshold compaction never touches it.
  Silence for one microtask after `agent_end` means the run ended. The hold lives in
  `pi-backend.js`, not `pi-translate.js`.
- A run stopped by the backend's own `abort()` reports NO failure; the flag is told by WHO aborted,
  never by SDK wording, and is cleared at the next run's `agent_start`. `session_ended` drops a held
  failure and the flag.
- `emit` isolates each subscriber and `console.error`s a throw naming the event.
- `workspace-agent-manager.js` persists `error` as an event; `agent-store.js#buildAgentTranscript(...,
  { includeErrors: true })` replays it only in DISPLAYED history, never in the seed transcript.
- Workspace-agent chime + TTS auto-play ride `agent_end`; do not drop these emissions in refactors.
- `ChatSessionManager.reloadModel(spec)`: `null` means RESET TO DEFAULT. All three branches (no
  session / streaming / live) persist the override, INCLUDING null, BEFORE any `changed:false`
  return. Check the no-session branch first. `pi-backend.js#setModel` THROWS on an `{ error }` answer.

## Work Guidance

- `pi-backend.js` `capabilities: { images: true }` is about the TRANSPORT, not the model's eyes.
- A test without `initModelCatalog` sees every image refused as "the model cannot see".
- `??` does not treat `''` as nullish (the council cascade shipped that bug).
- Racing a timer against a promise abandons the loser; cancel the work itself.
- `test/claude-backend-dead-session.test.js` catches widening the dead-session trigger.

## Verification

- The dashboard-server harness in the parent `../AGENTS.md` Verification section applies.
- Guards: `test/pi-backend.test.js`, `test/workspace-agent-manager.test.js`,
  `test/claude-backend.test.js` ("Stop, phase 2"), `test/chat-stop-turn.test.js`,
  `test/claude-backend-dead-session.test.js`, `test/chat-session-manager.test.js`,
  `test/pi-translate.test.js`, `test/channel-router-pi-wire.test.js`.
- Live: `node --import tsx/esm test/manual/claude-interrupt-live.mjs`,
  `test/manual/claude-dead-session-live-smoke.mjs`, `test/manual/chat-model-reset-live-smoke.mjs`.

## Child DOX Index

No child AGENTS.md.

## Detail

`docs/architecture/dox/scripts-dashboard-server-lib-backends.md` (BINDING) covers:
- claude restriction measurements (connector leak) and stateless/transcript evidence
- per-child buffer race and the dead-session incident (`C:` -> `E:` move)
- vision cascade, screen-attach and vision-reader rationale; reader latency measurements
- workspace vision-guard history
- Claude stream-json measured event order; Pi translation details
- Pi held-failure ordering (retry, compaction, abort) in full
- `reloadModel` reset bugs; stop-contract measurements and upstream issue references
