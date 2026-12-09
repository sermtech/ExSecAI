# components/ambient -- ambient (hands-free) mode

## Purpose

- The full-screen face of the hands-free voice agent: the ambient surface, its
  state machine, and the components that draw it.
- Pairs with `lib/ambient/` (pure logic) and the voice hooks in `hooks/` that
  actually own the microphone, wake word and TTS.

## Ownership

- `components/ambient/**` -- the ambient-mode React surface
- Pure ambient logic lives in `src/lib/ambient/`; the capture/wake/TTS pipeline it
  drives is owned by `src/hooks/AGENTS.md`.
- Map: `AmbientOverlay` (surface + frame loop), `AmbientMicOrb.tsx` (wake lease
  switch); `lib/ambient/signal.ts` (`AmbientSignal`, `makeVoiceSignal`, `spread`),
  `state.ts`, `trace.ts`, `renderer.ts`, `palette.ts`, `voice-bus.ts`;
  `hooks/ambient/useAmbientPublisher.ts`, `hooks/ambient/useOutputPublisher.ts`.

## Local Contracts

- Opened only by a click (chat header Ambient button, or Ctrl+K palette Ambient
  action `chat-open#openAmbient`, intent `ambient`). Never on a wake fire.
- A portal, not a route; `ChatPanel` guards it with `{ambientOpen &&` -- NOT rendered
  while closed (it holds a `requestWaveform()` while mounted).
- `z-[10000]`, above the 9998/9999 modal tier; a global confirm dialog renders beneath it.
- It never opens a microphone. Microphones publish; the overlay reads. The bus is
  keyed by publisher (several can be mounted at once).
- No system adapter. The signal is `lib/ambient/signal.ts#AmbientSignal`
  (`pump/level/flash/waveAt/signed`), implemented once by `makeVoiceSignal`.
- `AmbientMicOrb.tsx` is the FOURTH caller of `useWakeLease` (sanctioned); it wires
  itself, `useWakeAgent` stays in `Layout`. It MUST render `UNNAMED_DEVICE_REFUSAL`
  when `setListening` returns false. Naming a device stays on `Layout#enablePhoenix`.
- Both microphones publish through ONE hook, `hooks/ambient/useAmbientPublisher.ts`;
  add a third microphone by calling it, never by copying its effects.
- The third publisher (`hooks/ambient/useOutputPublisher.ts`) taps kokoro playback
  (`useTtsPlayback#readOutputFrame` / `readOutputLevel`) for `speaking`. When the
  voice stops the slot MUST go idle. The browser TTS backend cannot be tapped
  (`seq` 0, `signed` false, renderers fall back to the declared gesture).
- The waveform is PULLED: publishers `registerWaveSource`, the overlay `readWaveform`s
  on its animation frame. `requestWaveform()` is ref-counted; the bus calls
  `setCapture` on every source. Registration re-runs on every `voiceState` change.
  `readWaveform()` returns the frame of the mic the LEVEL came from (`activeId`).
- `micIsSubject` (renamed `signalIsSubject`) gates what the chain is pumped with;
  outside `listening`/`armed` the chain is fed SILENCE.
- A state fed silence MUST declare its own level in BOTH places: `state.ts`
  (lattice, via `stateLevel`) and `trace.ts` gesture; `renderer.ts#drawWave`
  computes the band's own `amp` and never calls `stateLevel`.
- `armed` is its own state with a level floor above idle; it ranks BELOW agent phases.
- `signed` is load-bearing: true only once real samples arrived; false draws a
  mirrored ENVELOPE. Falls back when `readWaveform()` returns null.
- There is NO spectrum. `signal.ts#spread(p, level)` is a placement choice; a real
  analyser would replace that function.
- `index.css` `--ambient-*` and `lib/ambient/palette.ts` are ONE DECISION WRITTEN
  TWICE: change in one commit; `palette.drift.test.ts` guards; tokens stay
  one-per-line or `style-contract.test.ts` sees only the first. Warm end is GREEN.
- The three media queries are read EVERY FRAME on the canvas. Reduced motion
  damps; it never yields a still image.
- The band canvas is CLEARED, never alpha-faded.
- Waveform read path: `{type:'set-wave', enabled}` into
  `public/audio-processor.worklet.js` -> `{type:'wave', buffer}` of the newest 512
  samples -> `getWaveform()`/`setWaveCapture()` on `useAudioSession` via
  `useVoiceSession` -> `lib/ambient/voice-bus.ts`.
- A frame is identified by its SEQUENCE number, never its contents; held by
  reference, not copied.
- `data-ambient-wave` on the surface reports `wave` or `envelope`.
- Link stats drawn only with localStorage `exsecai-ambient-stats` = `1`.
- `docs/plans/2026-08-19-ambient-mocks/lattice.html` is a design reference; never import it.

## Work Guidance

- Fixing one renderer half leaves the other flat: check both `state.ts` and
  `renderer.ts#drawWave`/`trace.ts`.
- A state on the wrong side of `micIsSubject` may not compute anything from `live`.
- Do not revive band edges / spectrum apparatus.
- `makeVoiceSignal` triggers on the first rising zero crossing and auto-ranges on
  the peak; raw far-field samples drawn at literal height are a flat line.

## Verification

- The client-wide harness in the parent `../../AGENTS.md` Verification section applies.
  Run the build/lint/unit gates plus whichever real-Chrome smoke covers this surface.
- Guards: `state.test.ts`, `trace.test.ts`, `palette.drift.test.ts`, `style-contract.test.ts`.

## Child DOX Index

No child AGENTS.md.

## Detail

Full text: `docs/architecture/dox/scripts-dashboard-client-src-components-ambient.md`. Covers:
- Why click-only opening and why a portal guarded by mount.
- Why the system adapter was deleted.
- Output publisher (pull vs push) and the speaking/armed ranking.
- The `answering` flat-band bug and its two-half fix.
- Push-to-pull waveform history; why no spectrum.
- Palette colour choice; worklet wave framing and auto-ranging detail.
