/**
 * Shared scaffolding for the voice capture suites. These three helpers were
 * VERBATIM duplicates across four files -- `voiceSessionMachine{,.wake}.test.ts`
 * and `useVoiceSession{,.wake}.test.ts` -- so a field added to `VoiceSocket` had
 * to be added to two doubles, and the reducer driver existed twice.
 *
 * Deliberately NARROW. The `useAudioSession` and `useVad` doubles stay in each
 * suite: `vi.mock` is hoisted per file, and more importantly each suite drives the
 * microphone differently -- the dictation suite needs a permission-prompt gate and
 * an injectable failure, the wake suite needs the audio callback captured so it can
 * push frames. Behind a shared options bag those become harder to read, not easier,
 * and what a test drives should be visible in the test.
 *
 * Not itself a test file, so vitest does not collect it (`*.test.*` only).
 */
import { vi } from 'vitest';
import {
  voiceInitialState, voiceReduce,
  type VoiceMachineConfig, type VoiceMachineState, type VoiceEvent, type VoiceEffect,
} from './voiceSessionMachine';
import type { VoiceSocket } from '../hooks/useVoiceSession';
import type { VoiceConfig } from './api/voice';
import { EMPTY_VOICE_PEEK } from './voiceTurn';
import { createCaptureClaim } from './captureClaim';
import {
  VOICE_INPUT_DEFAULTS, VOICE_WAKE_DEFAULTS, VOICE_ENDPOINT_DEFAULTS,
  VOICE_OUTPUT_DEFAULTS, VOICE_LANGUAGE_DEFAULT, VOICE_DEFAULT_STT_MODEL, VOICE_CAPTURE_DEFAULTS,
  VOICE_ROUTING_DEFAULTS,
  VOICE_TERMINAL_DEFAULTS,
  VOICE_DESK_DEFAULTS,
} from './voiceDefaults';

/**
 * A promise a test holds open and later releases, for driving the WINDOW in which
 * an async collaborator has not resolved yet: the /api/voice GET (so the hook is
 * observed on optimistic defaults), the three-model ONNX wake load (so the
 * threshold can change during it), the microphone permission prompt. Each of
 * those windows hid a real defect, and each suite had written this same four-line
 * helper under a different name.
 */
export interface TestGate {
  promise: Promise<void>;
  release: () => void;
}

export function createGate(): TestGate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

/** Apply a sequence of events, returning the final state and the LAST effects. */
export function runVoiceMachine(
  config: VoiceMachineConfig,
  events: VoiceEvent[],
  from: VoiceMachineState = voiceInitialState(),
): { state: VoiceMachineState; effects: VoiceEffect[] } {
  let state = from;
  let effects: VoiceEffect[] = [];
  for (const event of events) {
    const out = voiceReduce(state, event, config);
    state = out.state;
    effects = out.effects;
  }
  return { state, effects };
}

/** The effect TYPES, in order: what the reducer asked for, not its parameters. */
export function effectKinds(effects: VoiceEffect[]): VoiceEffect['type'][] {
  return effects.map((e) => e.type);
}

/**
 * A VoiceSocket of spies. ONE definition of the shape the hook is driven with, so
 * the two suites cannot drift into disagreeing about what a socket provides.
 * `overrides` may set a field to `undefined` on purpose -- that is how a surface
 * without Smart Turn (`checkTurn: undefined`) or without a connection flag
 * (`isConnected: undefined`) is tested.
 */
export function makeVoiceSocket(overrides: Partial<VoiceSocket> = {}) {
  const startStt = vi.fn();
  const stopStt = vi.fn();
  const checkTurn = vi.fn();
  const sendAudioBinary = vi.fn();
  // The REAL claim, not a spy: it is the thing that decides which of two sessions
  // may open a turn, and a double that always says yes is the defect.
  const captureClaim = createCaptureClaim();
  const socket: VoiceSocket = {
    startStt,
    stopStt,
    checkTurn,
    sendAudioBinary,
    captureClaim,
    sttPeek: EMPTY_VOICE_PEEK,
    sttResult: null,
    turnVerdict: null,
    isConnected: true,
    ...overrides,
  };
  return { socket, startStt, stopStt, checkTurn, sendAudioBinary, captureClaim };
}

/**
 * What GET /api/voice returns on an untouched install: every section at its
 * default. FRESH nested objects each call, because the suite that fakes a
 * stateful server mutates them section by section.
 *
 * Shared so that adding a section to voice.json does not need remembering in two
 * places -- the panel suite and the wake-settings suite both stand up this shape.
 */
export function defaultVoiceConfig(): VoiceConfig {
  return {
    language: VOICE_LANGUAGE_DEFAULT,
    model: VOICE_DEFAULT_STT_MODEL,
    input: { ...VOICE_INPUT_DEFAULTS },
    wake: { ...VOICE_WAKE_DEFAULTS },
    endpoint: { ...VOICE_ENDPOINT_DEFAULTS },
    output: { ...VOICE_OUTPUT_DEFAULTS },
    capture: VOICE_CAPTURE_DEFAULTS,
    routing: { ...VOICE_ROUTING_DEFAULTS, cues: { ...VOICE_ROUTING_DEFAULTS.cues } },
    terminal: { ...VOICE_TERMINAL_DEFAULTS },
    desk: { ...VOICE_DESK_DEFAULTS },
  };
}
