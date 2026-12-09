# hooks -- voice, wake word, TTS and device capture

## Purpose

- The hands-free pipeline: the wake lease, the Hey Phoenix wake agent, the single
  capture hook and its policy, the capture claim, both TTS backends and their
  playback queue, the shared cue engine, and the one Voice settings surface.
- Also the device-permission siblings that share the secure-context constraint:
  location sharing and terminal dictation.

## Ownership

- `hooks/**`. Hooks not named here follow the naming and react-query rules in the parent.
- Ambient surface: `../components/ambient/AGENTS.md`; long-form recording: `../components/captures/AGENTS.md`.
- Chat capability card hooks (`useCapabilityCards`, `useCaptureControl`, `useOpenLiveAssistRequests`):
  `../components/chat/AGENTS.md` ("CAPABILITY CARDS").
- Map: `useChatSocket` / `useWorkspaceAgentSocket` (chat sockets, over `useWebSocketBase`);
  `useVoiceSession` + `lib/voiceSessionMachine.ts` (the ONE capture hook + pure policy);
  `useWakeAgent` + `wakeTurnDelivery.ts` (wake mode, delivery); `useWakeLease` / `useWakeTuning`;
  `useVoiceConfigStream`; `useAudioSession`; `useVad`; `useSpeechOutput` / `useTtsPlayback` /
  `useChatTts` / `useOwnTurn`; `useVoiceCuePlayer`; `useRosterChatHost`; `useVoiceSessionConfig`;
  `useLocationSharing` / `useLocationHeartbeat`; `useHeadsetButton`; `useChatActivity` / `useChatProjects`.

## Local Contracts

- The server marks an answer unread unless a client sent `{type:'watch', watching:true}`; `ChatPanel`
  is the ONE place that decides watching; it is re-sent on every reconnect; default false.
- `useChatSocket` keeps only ITS chat's messages (`CHAT_SCOPED_TYPES`); `chat_history` is the ONLY
  writer of `chatIdRef`; a chat-moving request goes through `requestSwitch` and `sendPrompt` returns
  false until the echo.
- A wake turn's PCM is buffered and sent only after `socket.sttAccepted` names the current turnId;
  liveness, not a clock, decides a turn is lost; a reconnect replays the buffer.
- The wake switch is a LEASE: `voice.json` `wake.listener` holds ONE declared capture device id or null;
  `useWakeLease#setListening` is the ONLY writer; `deviceId !== null` is checked first.
- Absence means nobody: a stored `wake.enabled` is ignored; nothing auto-claims a dead holder's lease.
- `useVoiceConfigStream` mounts ONCE in `Layout` and mirrors the `voice` topic into `['voice']`;
  no second EventSource, no poll.
- A remote disarm uses `pause()` (releases the mic); `pause({ keepMic: true })` is only for the detector re-arm.
- `StreamHubProvider` pauses only when hidden AND no microphone is live (`lib/micLiveness.ts`).
- `useWakeAgent` owns the per-turn `{ phoenix: true }` flag on `sendPrompt` (SAFETY; pinned by
  `useChatSocket.test.ts` and `test/chat-phoenix-flag.test.js`), the reply gate and the diag publishers.
- Where a turn goes is `wakeTurnDelivery.ts#deliverRoutedTurn`, a PURE function with a TS-exhaustive
  switch on the action type; routing and delivery use injected seams (`WakeAgentRoutingHost`).
- An UNADDRESSED turn (`fallback`) with a terminal displayed (`getDisplayedTerminal`) is TYPED there, never
  Enter ("run it" runs it; owner decision 2026-11-19), and expects no reply; a focused empty terminal tab
  cancels. Every terminal action and the early stop pass that displayed terminal's `sessionId` first.
- An addressed turn that cannot be delivered is CANCELLED LOUDLY and NEVER falls back to the main chat;
  it reports through `routingError`, not the session `errorMessage`.
- `useWakeAgent` switches Phoenix OFF on `'idle'` WITH an errorMessage, so every cancellation /
  empty-final report is a SIGNAL ONLY and must not change how the turn settles.
- The empty-transcript exception for `view` lives in `voice-routing.js#hasDeliverableTurn`; both
  gates (`useVoiceSession`, `deliverRoutedTurn`) ask it.
- `dictate` inserts at the composer FIRST, clipboard second; `ClipboardOutcome` is declared only in
  `lib/clipboard.ts`.
- Spoken text lands via `ChatViewContext.seedDisplayedComposer` + `useComposerSeed`; it splices at the
  DOM caret when focused, appends otherwise, never replaces; the caret restore is a layout effect.
- Every reserved-target check uses `isReservedTarget`, never `=== MAIN_CHAT_WORKSPACE_ID`; the
  sentinel is excluded from `rosterIds` and never gets a socket.
- Reply gate reads `isStreaming` + `subscribeAnySpeechActivity` (aggregate over every speaker); never
  raw `tts_done`; do not collapse it with the aimed `subscribeSpeechActivity`.
- Cue reasons have ONE definition site: `lib/tts-event-source.ts#isCueActivityReason` + the
  `CUE_ACTIVITY_*_REASON` constants (trace vocabulary).
- Every mic open (wake fire, non-wake START) emits `stop-speech` before `open-turn`, through
  `stopAllSpeech(reason)`, the ONE loop over `ALL_TTS_SOURCES`.
- Affirmative-close rule: a wake turn delivers only on a user-signalled close; a close reason in
  `WATCHDOG_CLOSE_REASONS` PRESERVES to the composer and sends nothing (wake mode only).
- Recovery APPENDS via the composer-seed seam, never `openChatPanel(text)` (it replaces).
- A wake turn never takes the endword long rope: bounded by `ABSOLUTE_MAX_TURN_MS`.
- `wake.endpoint` absence means `'vad'`, never inherit `endpoint.mode`.
- Endword matcher is `scripts/core/endword.js` (`lib/endword.ts` re-exports); both delivery sites call
  `scripts/core/voice-routing.js#finalizeRoutedTranscript`.
- `ENDPOINT_MODES` mirrors core; `lib/voiceSessionMachine.drift.test.ts` fails on divergence.
  `CAPTURE_MODELS` mirror is pinned by `voiceDefaults.drift.test.ts`, order included.
- Positive routing may be concluded early from a live partial; a negative only from the final;
  `addressHeard` never drives delivery. Routing is WAKE TURNS ONLY.
- The fallback target is a one-shot snapshot (`getFallbackTarget()`); routing modules never import
  `chatViewModel` (pinned by `ChatViewSwitcher.test.tsx`).
- Delivery is TURN-ATTRIBUTED: `sttResult`, `turnVerdict`, `sttPeek` carry `turnId`; a session owns up
  to 8 turns (`ownedTurnsRef`); a session owning no turn ignores partials.
- ONE capture per socket (`lib/captureClaim.ts`), FIRST-WINS; the loser fails loudly.
  `useWorkspaceAgentSocket` exposes one memoized `voiceSocket` with its own claim.
- `agent_history.turnActive` restores `isStreaming`; guard on `typeof === 'boolean'` (absence is no info).
- A run is over on `agent_end` or `error`, NEVER on `turn_end`.
- `memory_skipped` (workspace socket) is a notice only; the turn is still running.
- Stop is two-step and confirmed (`useStopControl`, `lib/turn-stop.ts`): `abort`, then `force:true`;
  server answers `turn_stopped`; 10 s without confirmation clears the UI.
- `liveActivity` (via `lib/agent-activity.ts#reduceActivity`) is the ONE source of tool state on both sockets.
- Every workspace-agent socket is bound to one chat (`options.chatId`); `chatId: null` opens no socket.
- `sendPrompt` returns whether the frame was written; callers keep the words on false.
- `useChatSocket.sendPrompt` sends the on-screen `messageId` and attaches the location; callers never do.
- ONE `useLocationSharing` instance behind `LocationProvider`; enabled flag is SERVER state
  (`location_enabled`); the reading is per device, never persisted.
- The chat shown by a window lives in sessionStorage (`MAIN_CHAT_ID_STORAGE_KEY`), not localStorage.
- `chatProjectsQuery` is the ONE definition shared with Ctrl+K; `useChatMessageSearch` is the only fetch
  of `/api/chat-search`.
- Config-derived options come from ONE hook, `useVoiceSessionConfig`; spread it at call sites.
- Terminal dictation TYPES and never sends a return; the rule is `scripts/core/terminal-dictation.js`
  (`lib/terminal-dictation.ts` re-exports).
- Per-device wake toggles (`bargeIn`, `quickRearm`) and `speech.autoplay`/`headset` live on the
  capture-device registry, never localStorage; resolve with `??`, not `||`.
- Roster host holds selected-plus-settling sockets only, each its OWN `useWorkspaceAgentSocket`;
  cold delivery waits `CONNECT_TIMEOUT_MS` then fails loudly.
- Spoken cues play only where no turn is open, via `useSpeechOutput#playCueFile`, NEVER `chime.ts`;
  `useVoiceCuePlayer` is the one caller. Never `new AudioContext()` per cue (`lib/chime.ts`).
- TTS events are surface-tagged (`isTtsEventForSource`). `useSpeechOutput` is the ONE place that
  decides who speaks; test server TTS with `isServerTts(backend)`; the client sends no voice/speed.
- A tab auto-speaks only its own turn (`useOwnTurn`), on a switched-on device, for the chat on screen;
  never derive `displayed` from page visibility.
- Live auto-read: the SERVER cuts sentences; the client only opts in with `tts_auto`.
- The stop square keys on `useSpeechOutput#speaking`, never `isPlaying`.
- TTS playback is ONE AudioWorklet queue; no client backpressure.
- A headset stop is ALWAYS `stop({ sink: 'dictate' })`; `armHeadset()` must run in a click.
- Sherpa wake detector: a missing word REJECTS; never a fallback to the other engine or the main thread.

## Work Guidance

- jsdom cannot prove cross-switch seeding or the caret restore; acoustic journeys are the gate.
- `vadSensitivity` maps UP to a lower threshold and also lowers `negativeSpeechThreshold`; say what a
  change does to end-of-speech.
- A wake-mode test that wants openWakeWord must SAY `wakeEngine: 'openwakeword'`.
- `wakeDetectorKey` compares the key the current detector was BUILT with.
- `armWakeDetector` resets only when the gate was `'off'`.
- `ChatMessageRow`'s memo comparator must name every field the row displays.
- Re-run `scripts/pack-kws-model.py`, never hand-edit the pack; `en.extra.phone` is the one hand-edited file.
- `onRestoreDraftRef`, `onTurnEndRef`, `onAgentEndRef` are single slots per socket.
- `lib/endpointing.ts` and `lib/endpointHold.ts` are unreferenced.

## Verification

- The client-wide harness in the parent `../AGENTS.md` Verification section applies.
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-hooks.md`. Open it for:
- Chat sockets: watching, chat scoping, switch window, ack-gated audio, heartbeat, queue, stop, echo.
- Wake lease rules and propagation; mic liveness vs SSE pause.
- Wake agent delivery: actions (route/view/dictate/terminal six/stop), chat numbers, manager/General
  targets, undo, near-miss addresses, live preview, composer seeding and splice.
- Reply gate: aggregate speech, watchdog, unstarted-reply grace, barge-in gates, quick re-arm.
- Mic failure shapes: release on off, dropped track re-acquire, audio stall, deaf-session rebuild.
- Endpointing: vad/smartturn/endword, level trigger, drift bound, ceilings, close reasons.
- Wake engines: worker inference, sherpa detector, rebindable wake words, accuracy measurements.
- Capture hook: sawWords, VAD frame stats, realtime guard, empty-final reporting, turn attribution.
- Routing capture half and the view-as-fallback contract.
- Capture claim, workspace socket contracts, activity, bound chats.
- Location sharing, terminal dictation, Voice settings panel and its editors, per-device overrides.
- Roster socket host, cue sound classes and cue player, TTS backends, per-device autoplay, live
  auto-read, AudioWorklet playback, headset button.
