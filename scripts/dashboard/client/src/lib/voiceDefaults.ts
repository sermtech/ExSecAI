/**
 * Client-side mirror of the server's VOICE_DEFAULTS
 * (scripts/core/voice-config.js). Kept in ONE place so the optimistic values a
 * hook shows before the GET resolves cannot drift from what the server would
 * actually return -- three copies of "what is the default volume" is how the
 * old stores diverged in the first place.
 */
import { DEFAULT_SERVER_ENGINE, DEFAULT_POCKET_VOICE } from './ttsEngines';
export const VOICE_INPUT_DEFAULTS = {
  defaultMode: 'dictation',
  vadMode: 'auto',
  preRecordingBufferMs: 500,
  silenceAfterSpeechMs: 600,
  vadSensitivity: 50,
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  /**
   * WHICH SILICON the live STT worker decodes on. 'cpu' is the shipped
   * default (owner decision 2026-08-27 -- the GPU is shared with an external
   * llama-server and nearly full); 'gpu' restores the previous behavior
   * (Vulkan if present, the worker picks the device -- never a stored index).
   * There is deliberately no TTS twin: kokoro's GPU path does not exist on
   * this stack (DML fails at ConvTranspose; test/manual/tts-device-probe.mjs).
   */
  sttDevice: 'cpu',
} as const;

export const VOICE_WAKE_DEFAULTS = {
  /**
   * WHO listens for the wake word: one declared capture device id, or null for
   * nobody. A device is armed if and only if this equals its own id, which is
   * why it replaced a boolean -- a boolean was one copy per device, so "two
   * devices are listening" was expressible, and two of them destroyed each
   * other's turns. Nothing is inferred from the old key on first run.
   */
  listener: null,
  /** openWakeWord's score bar only; sherpa has a fixed in-code tuning. */
  threshold: 0.5,
  /** Which detector listens. Mirrors VOICE_DEFAULTS.wake.engine in scripts/core/voice-config.js. */
  engine: 'sherpa',
  /** The sherpa engine's phrases. Ignored by openwakeword. */
  phrases: ['hey jarvis'],
  /** openWakeWord heads and their roles. Mirrors VOICE_DEFAULTS.wake.words
   *  (= DEFAULT_WAKE_WORDS in scripts/core/voice-wake-set.js). */
  words: { hey_jarvis: 'general' },
  /** How a WOKEN turn ends -- the wake agent's own mode, not `endpoint.mode`.
   *  Absence means 'vad', never "inherit". Why they had to split:
   *  VOICE_DEFAULTS.wake.endpoint in scripts/core/voice-config.js. */
  endpoint: 'vad',
  /** Shared DEFAULTS for the two per-device fields; the value in force may be
   *  overridden on this device -- the override lives on the server's capture
   *  device registry. See hooks/useDeviceWakeSettings.ts. */
  bargeIn: true,
  quickRearm: true,
} as const;

export const VOICE_ENDPOINT_DEFAULTS = {
  mode: 'vad',
  threshold: 0.6,
  // With input.silenceAfterSpeechMs 600 this is the panel's "Balanced" pair.
  maxWaitMs: 8000,
  /**
   * endword: the phrases that end a turn. Deliberately awkward -- a natural one
   * ("done", "okay") would submit a half-finished thought the first time it was
   * said in passing.
   */
  // Mirrors VOICE_DEFAULTS.endpoint.phrases in scripts/core/voice-config.js.
  // 'okay send it' is listed separately from 'send it' so longest-first ordering
  // strips the whole phrase instead of leaving a dangling 'okay'.
  // voiceSessionMachine.drift.test.ts fails if these two lists diverge.
  phrases: ['over to you', 'okay send it', 'send it', 'go ahead', 'over'],
  /** endword: the long-form ceiling. NOT maxWaitMs, which counts silence -- the
   *  thing this mode ignores. See ENDWORD_MAX_TURN_MS in voiceSessionMachine.ts. */
  maxTurnMs: 300000,
} as const;

export const VOICE_OUTPUT_DEFAULTS = {
  enabled: false,
  /** Who speaks: 'browser' or a server engine (core/tts-engines.js). */
  backend: DEFAULT_SERVER_ENGINE,
  /** The kokoro voice. */
  voice: 'af_heart',
  /** The pocket voice: voice ids belong to an engine. */
  pocketVoice: DEFAULT_POCKET_VOICE,
  speed: 1.0,
  volume: 80,
  autoplay: true,
  autoplayMode: 'live',
} as const;

/** Long-form recording (Captures). Mirrors VOICE_DEFAULTS.capture. */
export const VOICE_CAPTURE_DEFAULTS = {
  sources: 'mic',
  model: 'whisper-large-v3-turbo-q8',
  /** 'both' = the two-worker pool (Intel iGPU + CPU), measured at about 5.1x realtime. */
  device: 'both',
  windowSec: 60,
  transcribePeriodMin: 5,
  retentionDays: 7,
  /** Counted in LANES, not captures: a lane is what costs transcription compute. */
  maxLiveLanes: 4,
  diskCeilingGb: 40,
  /**
   * The recorder's audio chain, and the SHARED FLOOR each declared device
   * inherits from. Tuned for a ROOM: auto gain because a speaker across a table
   * is quiet, echo cancellation and noise suppression OFF because both are built
   * for a mouth close to a microphone and remove whoever is furthest away.
   *
   * This REPLACES the flat `echoCancellation` that used to sit here, which was
   * read by nothing while openMic hardcoded the value -- and its default is the
   * other way round for the reason above.
   */
  audio: {
    autoGainControl: true,
    echoCancellation: false,
    noiseSuppression: false,
    bitsPerSecond: 32000,
    gain: 1,
    levelMeter: true,
  },
  organizeSchedule: '',
  digestSchedule: '',
} as const;

/**
 * The selectable background transcription engines, mirroring `CAPTURE_MODELS`
 * in scripts/core/voice-config.js -- which is also the ALLOWLIST that PUT
 * /api/voice validates `capture.model` against, so anything outside this list is
 * refused rather than stored.
 *
 * Hand-mirrored for the same reason the defaults above are: the client cannot
 * import a server module (node deps, outside the Vite root).
 * `voiceDefaults.drift.test.ts` imports both and fails if they disagree, in
 * order as well as membership -- the first entry is the shipped default, and the
 * list reads top-down from most accurate to fastest.
 */
export const CAPTURE_MODELS = [
  'whisper-large-v3-turbo-q8',    // default: best accuracy per second measured here
  'whisper-large-v3-q8',
  'canary-1b-v2-q8',
  'qwen3-asr-1.7b-q8',
  'parakeet-tdt-0.6b-v3-q8',      // fastest; the fallback if the pool cannot keep up
] as const;

export type CaptureModel = typeof CAPTURE_MODELS[number];

/**
 * WHERE a finished wake turn goes. Mirrors `ROUTING_MODES` in
 * scripts/core/voice-config.js; pinned by voiceDefaults.drift.test.ts in order
 * as well as membership, because the first entry is the shipped default.
 *
 * Not a fourth `endpoint.mode`: that field answers "how does a turn end", this
 * one answers "where does it go", and they compose.
 */
export const ROUTING_MODES = ['single', 'multi'] as const;

export type RoutingMode = typeof ROUTING_MODES[number];

/**
 * One row of the voice action table: a spoken phrase and what it does.
 *
 * NOTE these are re-exports, not mirrors. `ACTION_TYPES`, `UNADDRESSED_MODES`
 * and `SYSTEM_PASTE_MODES` live in `scripts/core/voice-routing.js`, which the
 * client already imports through `lib/voiceRouting.ts` -- unlike `ROUTING_MODES`
 * and `CAPTURE_MODELS` above, which are hand-mirrored because `voice-config.js`
 * pulls in `fs` and cannot be imported here. A drift test pins a mirror; having
 * no mirror is the stronger outcome, so these get imported instead -- which is
 * also why the drift test pins an ORDER for the two mirrored lists and for none
 * of these.
 */
export type { VoiceActionType, VoiceUnaddressedMode, VoiceSystemPasteMode } from './voiceRouting';
export {
  ACTION_TYPES, UNADDRESSED_MODES, DEFAULT_UNADDRESSED,
  SYSTEM_PASTE_MODES, DEFAULT_SYSTEM_PASTE,
} from './voiceRouting';

/**
 * One rostered row. `workspaceId` is required for `route` and `view` and absent
 * for `dictate`, which names no agent; ABSENCE of `action` means `route`, which
 * is what keeps the existing roster working unedited.
 */
export interface VoiceRoutingAgent {
  phrase: string;
  workspaceId?: string;
  action?: import('./voiceRouting').VoiceActionType;
  /** Other spellings of `phrase`; each is matched exactly like it (core effectiveRoutingAgents). */
  aliases?: string[];
}

/**
 * Agent addressing defaults. ABSENCE of the section server-side means exactly
 * these values, i.e. today's behavior: one wake word, one destination, and no
 * transcript ever examined for an address.
 *
 * There is no harness or working directory here on purpose -- a roster entry
 * points at a workspace id, and CONFIG/workspaces.json already owns
 * `{directory, agent, model}` for it.
 */
export const VOICE_ROUTING_DEFAULTS = {
  mode: 'single',
  // What an unmatched multi-mode turn means. 'current' delivers to the chat
  // the window is showing and names it in the spoken cue; 'cancel' restores
  // the old fail-fast posture in one field.
  unaddressed: 'current',
  // How far dictated text travels off the page: 'off' (nowhere), 'clipboard'
  // (the server puts it on the WINDOWS clipboard) or 'paste' (that, plus a
  // Ctrl+V into the focused window). OFF by default, and unlike every other
  // default here that is a SAFETY choice rather than a continuity one -- a
  // synthetic keystroke lands in a window this app did not open and cannot see.
  systemPaste: 'off',
  agents: [] as VoiceRoutingAgent[],
  // An ABSENT stage means "the owner has not chosen" and gets a line; an
  // explicitly stored [] means "the owner chose silence" and keeps it. See the
  // long note on VOICE_DEFAULTS.routing.cues in core/voice-config.js for why
  // only sentFallback names the agent -- {agent} expands to the ROW'S PHRASE.
  cues: {
    sent: [] as string[],
    sentFallback: ['No address. Sent to {agent}.'] as string[],
    switched: ['Switched.'] as string[],
    captured: ['Captured. On your clipboard.'] as string[],
    cancelled: [] as string[],
    replyFinished: [] as string[],
    // The terminal four. Agentless -- a terminal's name is dynamic and a
    // pre-rendered cue cannot carry it; the live command echo names things.
    typed: ['Typed.'] as string[],
    ran: ['Running.'] as string[],
    stopped: ['Interrupted.'] as string[],
    terminalSwitched: ['Terminal switched.'] as string[],
    terminalShown: ['Terminal on screen.'] as string[],
  },
} as const;

/**
 * Voice terminal control (mirror of VOICE_DEFAULTS.terminal; the drift test
 * pins it). `earlyStop` fires Ctrl+C off a live partial matching a
 * terminalStop row; `speakCommand` says what a terminalRun just executed;
 * the read bounds cap how much of the tail "read it" speaks.
 */
export const VOICE_TERMINAL_DEFAULTS = {
  earlyStop: true,
  speakCommand: true,
  readLines: 15,
  readMaxChars: 1500,
} as const;

/** Desk dictation (mirror of VOICE_DEFAULTS.desk; the drift test pins it). */
export const VOICE_DESK_DEFAULTS = {
  enabled: false,
  hotkey: 'numpad_multiply',
  cues: 'marimba',
  prerollMs: 0,
  maxSeconds: 120,
  stop: 'hold',
  output: 'paste',
  headsetEnabled: false,
  headsetStop: 'toggle',
  headsetOutput: 'paste',
  silenceMs: 1500,
  chatEnabled: false,
  chatHotkey: 'ctrl+numpad_multiply',
  chatStop: 'hold',
  chatOutput: 'agent',
  chatTarget: 'general',
  chatConversation: 'continue',
} as const;

export const VOICE_LANGUAGE_DEFAULT = 'auto';
/** Must equal resolveSttModel(VOICE_LANGUAGE_DEFAULT) in core/voice-config.js. */
export const VOICE_DEFAULT_STT_MODEL = 'nemotron-3.5-asr-streaming-0.6b';
