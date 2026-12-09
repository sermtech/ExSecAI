# components/captures -- long-form recording

## Purpose

- CAPTURES: the long-form recording surface. A second, fully separate audio path
  from the live voice agent -- do not merge the two.

## Ownership

- `components/captures/**` and the capture surface on `pages/CapturesPage.tsx`.
- The live voice/wake/TTS path is owned by `src/hooks/AGENTS.md`; they share no
  capture session.
- Map: `hooks/useCaptureRecorder.ts` (recorder, mounted once in `Layout.tsx`),
  `hooks/useCaptureControl.ts` (the one start path), `hooks/useCaptureDevice.ts`,
  `useCaptureAudioSettings`, `hooks/useCaptures.ts` (reads); pure
  `lib/captureUploader.ts`, `lib/capture-view.ts`, `lib/captureDeviceId.ts`,
  `lib/captureSources.ts`, `captures/capture-title.ts`; components
  `CaptureDevicePicker`, `CaptureRecIndicator`, `CaptureCard`, `CaptureTranscript`,
  `CaptureAudio`; header `components/HeaderTransport.tsx`.

## Local Contracts

- Separation is the feature: `useCaptureRecorder` opens its OWN `getUserMedia` +
  `MediaRecorder`, POSTs opus over HTTP, holds NO `captureClaim`, opens no STT turn,
  feeds nothing into `useVoiceSession`. Anything that couples the two undoes the premise.
- Mounted ONCE in `Layout.tsx` (beside `useWakeAgent`) so a recording survives navigation.
- ONE start path: `hooks/useCaptureControl.ts` (declared device -> `resolveAudio` ->
  `recorder.start`), shared by the Rec key and a chat card's
  `exsecai:start-recording` event (contract in `../chat/AGENTS.md`); `start`
  resolves with the capture.
- Rules deciding whether a user keeps their audio live in the PURE
  `lib/captureUploader.ts`; the hook owns only the real world.
- Rec key and Phoenix key are two real buttons in `components/HeaderTransport.tsx`,
  each with its own `aria-pressed`, NO shared gesture (no long press). The Rec key
  reads `recorder.recording`, holds a busy lock during start, never folds into the
  More menu.
- Device identity is DECLARED, never inferred. `useCaptureDevice` caches only a
  `deviceId` pointer; `CaptureDevicePicker` makes picking an EXISTING name primary.
- `CaptureRecIndicator` reads SERVER truth off the `captures` stream topic, never the
  local recorder; no way to hide it. Below `sm` it is the pulsing dot alone in a
  44px box.
- `lib/capture-view.ts` functions are claims to the user (`audioStatus`,
  `describeLag`, `groupCaptures`, `describeGaps`); tests in `lib/capture-view.test.ts`.
- `lib/captureDeviceId.ts` carries the device id to `useChatSocket` via localStorage
  plus ONE EVENT; declaring it reconnects the chat socket once, which is correct.
- `interruptedLanes` + `resume()`: resuming opens a NEW track, never a revived one.
  The affordance sits in the header beside the REC pill. `isResumableStop` fails
  CLOSED on an unknown code. `resume()` DRAINS the reaped lane's queue first.
- An ended capture (ended elsewhere, upload refused as not resumable) finishes on
  this device too: wait for the late drain, release the mic, clear the capture.
- Untitled capture title = start time ("Capture - Oct 25, 10:02"), local, ASCII;
  device name belongs in the meta line.
- Audio chain is PER DEVICE from the server (`useCaptureAudioSettings`); read at
  START. `openMic` applies the three processors (mic lane ONLY); `makeRecorder` the
  bitrate.
- Gain/meter graph: `gain === 1` with meter off builds NOTHING; the context is the
  capture's OWN, never the voice stack's; a failed build falls back to the RAW
  stream and says so (documented exception to no-fallback) and CLOSES the context.
- A context born SUSPENDED REFUSES the gain path (iOS Safari guard; do not relax it
  on desktop behaviour). A meter-only graph is kept and nudged with `resume()`.
- Teardown stops the SOURCE stream; restart/resume rebuilds with the SAME chain.
- ONLY THE FIRST BLOB of a MediaRecorder session carries a container header, so
  only it may open a segment, and EVERY such blob opens one:
  `enqueue(chunk, { sessionFirst })`. A 409 purges the queue to the first blob that can.
- `stats().restartOwed` is the SINGLE restart signal. Restart builds a FRESH recorder
  with the old `ondataavailable` detached BEFORE `stop()` (`silence()`) -- REQUIRED,
  the flush tail carries no header. Never restart into a full backlog; acknowledge
  with `recorderRestarted()`.
- A terminal refusal does not discard the queue: it keeps yielding `put-chunk`
  actions marked `late` (`?late=1`), HALTS at a chunk needing a new segment, and a
  refusal of a late action ends the drain, dropping the remainder COUNTED.
- `stop()`/`resume()` wait on a WALL CLOCK (`STOP_DRAIN_MS`/`RESUME_DRAIN_MS`), not a
  pass count. `stop()` awaits each recorder's `stop` event (`stopAndAwaitFlush`)
  before draining; the drain loop sleeps one real task per unfinished pass
  (`DRAIN_POLL_MS`). Still-queued audio at teardown is reported.
- `CapturesPage` puts `notes.md` first; transcript and players below, collapsed.
  One player PER SEGMENT, never concatenated. The live tail is labelled.
- Every read goes through `hooks/useCaptures.ts` (react-query over
  `lib/api/captures.ts`). Only the LIST is SSE-backed (`useSSEBackedQuery` on
  `STREAM_TOPICS.captures`) and carries the server's BOUNDED summary row.
- `lib/captureSources.ts` (`SYSTEM_AUDIO_DISPLAY_CONSTRAINTS`,
  `shareKindFromDisplaySurface`, `describeShareResult`) is a snapshot of browser
  behaviour. THE SYSTEM LANE HAS NEVER RECORDED A BYTE; do not build on it as proven.

## Work Guidance

- Never let a non-header blob open a segment: ffprobe rejects the WHOLE segment.
- A drain loop awaiting only resolved promises starves the task queue; keep `DRAIN_POLL_MS`.
- `MediaRecorder.stop()` queues the final `dataavailable` as a task; do not drain on
  the next line.
- The system-audio checkbox cannot be automated; proving that lane needs a human.

## Verification

- The client-wide harness in the parent `../../AGENTS.md` Verification section applies.
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.
- Guards: `test/capture-header-integrity.test.js` (real opus + ffprobe),
  `hooks/useCaptureRecorder.test.tsx`, `lib/capture-view.test.ts`.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-captures.md`. Covers:
- Why Rec and Phoenix keys split (long press removal).
- Why declared device identity and four origins.
- REC indicator server truth and the 375px header gate.
- Resume/reap semantics; ended-capture finish (LIBB-07).
- Per-device audio chain, bitrate measurements, suspended-context guard.
- Container-header segment bugs and the measured flush-tail finding.
- Late-drain design and the two stop-path fixes.
- Captures page layout and SSE list; system-audio lane evidence.
