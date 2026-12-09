# scripts/dashboard/server/lib/tts -- DOX

## Purpose

- The server's speech engines behind ONE facade. Every caller (chat, live assist,
  the workspace dock, desk chat, Telegram voice notes, cue renders, the REST
  routes) holds `ttsService` from `index.js`, which is `speech-service.js`, and
  never an engine. Two engines today: `kokoro` (the existing `../tts-service.js`
  pool) and `pocket` (kyutai pocket-tts, the pinned Rust binary run as a loopback
  HTTP server). Pocket is the default (owner decision 2026-10-30).
- Design, phase-0 measurements and acceptance criteria:
  `docs/plans/2026-10-29-pocket-tts-rust-engine.md`. Record:
  `docs/decisions/2026-10.md` (2026-10-30).

## Ownership

- Owns: `contract.js` (the PORT), `speech-service.js` (the FACADE),
  `local-server-process.js` + `local-server-seams.js` (a generic supervisor for a
  local exe serving HTTP on loopback), `policies/` (engine-agnostic rules shared by
  both engines), `engines/kokoro.js` (adapter over `../tts-service.js`),
  `engines/pocket/` (the pocket adapter).
- Does NOT own: the engine table, defaults and selection rules --
  `scripts/core/tts-engines.js` (L0); the kokoro pool itself -- `../tts-service.js`,
  `../tts-worker.js`, `../tts-sentence-stream.js` (contracts in `../AGENTS.md`);
  `voice.json` validation -- `scripts/core/voice-config.js`.

## Local Contracts

- **LAYERS, imports DOWN only** (`test/tts-layering.test.js` fails on a violation):
  L0 `core/tts-engines.js` imports nothing; L1 `contract.js` core only; L2
  `policies/*` and `local-server-*` never an engine or the facade; L3
  `engines/<id>/` never the facade or another engine; L4 `speech-service.js` the
  port and core only (engines are INJECTED). `index.js` is the composition root,
  the only place that names concrete engines.
- **ONE ENGINE TABLE.** `core/tts-engines.js#SERVER_TTS_ENGINES` declares every
  engine (label, `speed`, `languages`, `cloning`, `voiceField`, `pieces` -- how a
  reply is cut for it, read by every `segmentForSpeech` caller). `voice-config.js`
  derives the `output.backend` enum from it; the client re-exports it
  (`client/src/lib/ttsEngines.ts`); `createSpeechService` REFUSES to wire an engine
  set that differs from it. Adding an engine = one entry there + one adapter here +
  one line in `index.js`.
- **THE PORT** (`contract.js#SpeechEngine`): `start`, `isReady`, `currentVoice`,
  `listVoices` (synchronous), `voiceGroup`, `stream`, `synthesize` (one-shot WAV,
  `priority: 'live'|'background'`), `release` (non-terminal), `shutdown`
  (terminal). Every adapter passes `test/tts-engine-contract.test.js`, one suite run
  against both. Two rules it enforces, both from kokoro incidents: an abort must
  stop the engine's WORK, not only the forwarding; a failure is a thrown error
  (`TtsError` with a `code`), never a clean early end.
- **VOICE AND SPEED COME FROM voice.json.** The facade resolves the engine, voice,
  speed and language on EVERY call (`core/tts-engines.js#resolveServerEngine`); a
  caller passes its own only to override (a voice preview, a cue's speed). Each
  engine's voice lives in its own `output` field (`voiceField`: kokoro `voice`,
  pocket `pocketVoice`). A browser sends no voice or speed; a stale bundle that
  sends a kokoro voice to pocket gets `VOICE_UNKNOWN`, loudly.
- **SWITCHING ENGINE** takes effect on the next call with no restart, and the
  facade releases the engine no longer selected (never two models resident).
- **SPEED.** An engine whose `speed` is false is resolved at 1.0 by construction
  and refuses any other speed (`SPEED_UNSUPPORTED`); it never silently drops one.
  Pocket has none: it speaks at about kokoro's 1.3x by nature (measured).
- **SHARED POLICIES** (`policies/`, each ONE copy): `priority-lane.js` (live never
  waits behind background renders), `idle-release.js`, `live-deadline.js`
  (`deadlineEach` for streams, over `core/live-deadline.js`), `edge-silence.js`
  (`trimEdgeSilence` and the streaming `createEdgeTrimmer`, equal at every split),
  `collect.js` (stream to WAV), `thread-budget.js` (kokoro's OMP and pocket's
  RAYON threads). `../tts-service.js` imports these; it has no private copies.
- **POCKET FACTS (phase 0, 2026-10-30)** the adapter relies on: dropping the HTTP
  request stops generation (barge-in is an abort, no kill); the server is SERIAL
  (so the lane matters: while the boot cue render runs, a live reply's first audio
  is ~300-350 ms, after it ~70-160 ms); `RAYON_NUM_THREADS` is honoured; every
  piece carries ~200 ms lead / ~350 ms tail silence (trimmed when streamed,
  untrimmed one-shot, as kokoro); a local voice file per request is refused (400);
  the server splits text into sentences itself and warns past 50 tokens per
  sentence that it may skip words (25 words of prose fit, 30 were 52 tokens, and
  the audio stopped growing past ~40), which is why pocket's `pieces` are whole
  sentences up to 24 words, not kokoro's 8-then-16.
- **POCKET PROCESS RULES** (`local-server-process.js`): IPv4 loopback only; the
  port's LISTENING pid must be our child (a stranger answering is refused); kill
  by pid only; a pid file per model in `CONFIG/.pocket-tts-<model>.pid`, reaped at
  boot only if that pid is still `pocket-tts.exe`; a start breaker (3 in 60 s).
  Measured: killing the dashboard by pid also ends its pocket server (Node's
  Windows spawn job object), so the reaper covers the other ways a process dies.
- **THE BINARY IS PINNED** (`engines/pocket/pin.js`): release v4.0.1, asset built as
  3.3.0, SHA256 checked by `scripts/install-pocket-tts.js` into CODE_ROOT
  `vendor/pocket-tts/` (gitignored). Missing or another version is
  `ENGINE_NOT_INSTALLED` naming the install command; nothing falls back to kokoro.
- **THE WEIGHTS ARE PINNED WITH IT** (`pin.js#POCKET_WEIGHTS`, revisions read out of
  the exe). Per language the binary loads the GATED model and falls back to the
  UNGATED one, so the installer caches BOTH, plus tokenizer and all voices, hash-checked
  (`prefetchWeights`); a start then needs no network. Re-pinning the binary means
  re-reading these revisions. On this machine the three `models--kyutai--*` cache dirs
  are junctions to `D:\models\hf-hub\`.
- **THE SERVER IS TOLD WHERE THE CACHE IS** (`HF_HUB_CACHE` from
  `engines/pocket/hf-cache.js#hfHubCacheDir`, the same resolver the installer fills).
  Left alone the exe finds the cache through `HOME`, which Git Bash sets and cmd.exe
  does not: a dashboard started from cmd missed every cached file and died on the
  network while every shell test passed (2026-10-30). Test a pocket start with
  `env -u HOME`, or it proves nothing about the real launcher.

## Work Guidance

- Re-pinning pocket is a deliberate act: change `pin.js`, re-run
  `spikes/pocket-tts/` (bench + phase0) and the live smoke, and record the numbers.
- A new policy that both engines need goes in `policies/`, not into an adapter.

## Verification

- Unit and contract: `npx tsx --test test/tts-engines.test.js test/tts-policies.test.js test/tts-engine-contract.test.js test/pocket-engine.test.js test/pocket-wav-stream.test.js test/local-server-process.test.js test/speech-service.test.js test/tts-layering.test.js test/tts-engines-route.test.js test/install-pocket-tts.test.js`
- Live, real binary, throwaway data root and port (never :3001):
  `node test/manual/pocket-tts-live.mjs` (AC1/5/7/10, 13 checks) and the settings
  UI walk `node test/manual/pocket-tts-ui-walk.mjs` (desktop + phone, 18 checks).

## Child DOX Index

- None.
