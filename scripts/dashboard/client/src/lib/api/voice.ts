import { ApiError, BASE, fetchJSON, JSON_HEADERS } from './base';
import type { CaptureAudioSettings } from '../types/capture';
import type { EndpointMode } from '../voiceSessionMachine';
import type {
  CaptureModel, RoutingMode, VoiceRoutingAgent, VoiceUnaddressedMode,
  VoiceSystemPasteMode,
} from '../voiceDefaults';
import type { CueManifest } from '../voiceCues';
import type { WakeRole, WakeWords } from '../voiceWakeSet';
import type { TtsBackend, ServerEngineId, ServerTtsEngineInfo } from '../ttsEngines';

/** A `wake.words` patch: per key, a role or `null` (off). */
export type WakeWordsPatch = Readonly<Record<string, WakeRole | null>>;

// Server-side Voice config (CONFIG/voice.json) -- the single source of truth for
// EVERY voice setting: input/mic, wake word, endpointing and output/TTS.
// Previously three separate localStorage stores held these and diverged (the
// wake agent read a different store than the mic did, so Language never reached
// it). The STT model is derived server-side from the language, read-only here.

export interface VoiceInputSettings {
  /** Where a final transcript goes. */
  defaultMode: 'dictation' | 'auto-send';
  /** auto = continuous listening; push-to-talk = hold the mic. */
  vadMode: 'auto' | 'push-to-talk';
  preRecordingBufferMs: number;
  silenceAfterSpeechMs: number;
  vadSensitivity: number;
  /** getUserMedia constraints -- these must reach the microphone request. */
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /**
   * WHICH SILICON the live STT worker decodes on. An intent, never a device
   * index; the server maps 'gpu' to the worker's Vulkan-if-present 'auto'.
   * Applies at the next worker (re)start -- in practice the next spoken turn.
   */
  sttDevice: 'cpu' | 'gpu';
}

export type WakeEngine = 'sherpa' | 'openwakeword';

export interface VoiceWakeSettings {
  /**
   * The ONE device listening for the wake word (a declared capture device id),
   * or null for nobody. Replaced a boolean on 2026-08-18: a boolean is one copy
   * per device, so two devices could both be armed, and two of them opened a
   * turn 62 ms apart and preempted each other's transcripts. A name cannot hold
   * two values, so claiming it here releases it there. Resolve "is this device
   * listening" through useWakeTuning, never by reading this alone.
   */
  listener: string | null;
  /** openWakeWord's score bar only; the sherpa engine has a fixed tuning. */
  threshold: number;
  /** Which detector listens. Shared, not per device. */
  engine: WakeEngine;
  /** The sherpa engine's phrases: 1..10 entries, stored lower-cased and single-spaced. */
  phrases: readonly string[];
  /** openWakeWord head id -> role; an absent id is off. scripts/core/voice-wake-set.js. */
  words: WakeWords;
  /**
   * How a WOKEN turn ends -- the wake agent's own end-of-turn mode, separate
   * from `endpoint.mode` since 2026-08-28. Same three spellings, because it is
   * the same question asked of a surface with different affordances: hands-free,
   * `endword` leaves the detector disarmed for the whole open turn, so a missed
   * phrase means a deaf agent until the ceiling. Absence means 'vad'.
   */
  endpoint: EndpointMode;
  /**
   * SHARED DEFAULTS for the two settings a device may override, because what is
   * safe depends on the room rather than on the account. The value actually in
   * force comes from useWakeTuning, which resolves this against the override
   * on the server's capture-device registry; see hooks/useDeviceWakeSettings.ts.
   */
  bargeIn: boolean;
  quickRearm: boolean;
}

export interface VoiceEndpointSettings {
  /**
   * vad = fixed silence; smartturn = neural end-of-turn (scored server-side);
   * endword = nothing is sent until you SAY a phrase and pause. The type comes
   * from the reducer that branches on it, so this is not a third hand mirror.
   */
  mode: EndpointMode;
  threshold: number;
  maxWaitMs: number;
  /** endword: the phrases that end a turn, longest match winning. */
  phrases: readonly string[];
  /** endword: how long one turn may run before the safety net ends it. */
  maxTurnMs: number;
}

export interface VoiceOutputSettings {
  enabled: boolean;
  /**
   * Who speaks: 'browser' (this device) or a server engine. Headless consumers
   * (Telegram voice notes, cues) use the server engine, or the default one when
   * this is 'browser' (core/tts-engines.js#resolveServerEngine).
   */
  backend: TtsBackend;
  /** The kokoro voice. */
  voice: string;
  /** The pocket voice. Each engine's voice is in the field its table entry names (`voiceField`). */
  pocketVoice: string;
  speed: number;
  volume: number;
  autoplay: boolean;
  /** 'live' = read notes and reply as written; 'final' = final reply only. */
  autoplayMode: 'live' | 'final';
}

/** Long-form recording (Captures). Mirrors VOICE_DEFAULTS.capture. */
export interface VoiceCaptureSettings {
  sources: 'mic' | 'system' | 'both';
  /**
   * WHICH engine transcribes a recording. The union comes from the same constant
   * the picker renders and the drift test pins to the server's allowlist, so a
   * value this type accepts is a value PUT /api/voice will store -- it was a
   * bare `string`, which typed a rejected save as fine.
   */
  model: CaptureModel;
  /** 'both' runs the iGPU + CPU pool; vulkan0 shares the card with Phoenix. */
  device: 'both' | 'vulkan1' | 'cpu' | 'vulkan0';
  windowSec: number;
  transcribePeriodMin: number;
  /** AUDIO only. Transcripts and notes are kept indefinitely. */
  retentionDays: number;
  /** Counted in LANES, not captures: a lane is what costs transcription compute. */
  maxLiveLanes: number;
  diskCeilingGb: number;
  /**
   * The recorder's audio chain: the SHARED FLOOR that each declared device
   * inherits from and may override key by key (`CaptureDevice.audio`). It
   * replaces a flat `echoCancellation` that used to sit here and was read by
   * nothing, while `openMic` hardcoded the value.
   */
  audio: CaptureAudioSettings;
  /** Cron, or '' for off. Both default to off. */
  organizeSchedule: string;
  digestSchedule: string;
}

/**
 * Agent routing: WHERE a finished wake turn goes. `single` (and absence of the
 * whole section server-side) is today's behavior; `multi` makes the head
 * phrase of the final transcript pick a rostered workspace agent. Not a fourth
 * `endpoint.mode` -- that field answers "how does a turn end", this one "where
 * does it go", and they compose.
 */
export interface VoiceRoutingSettings {
  mode: RoutingMode;
  agents: readonly VoiceRoutingAgent[];
  /**
   * What a turn that matched NO phrase means. 'current' delivers it to the chat
   * on screen and names that chat in the spoken cue; 'cancel' keeps the
   * fail-fast posture -- nothing delivered, text kept for the composer.
   */
  unaddressed: VoiceUnaddressedMode;
  /**
   * How far dictated text is allowed to travel off the page. 'off' keeps it in
   * the composer and the browser's own clipboard; 'clipboard' has the SERVER
   * put it on the Windows system clipboard; 'paste' does that and then sends
   * Ctrl+V to whatever window has focus. Defaults to 'off' -- a synthetic
   * keystroke lands in an application this app did not open and cannot see, so
   * it is asked for rather than inherited.
   */
  systemPaste: VoiceSystemPasteMode;
  /** Spoken cue lines per boundary stage, pre-rendered server-side;
   *  `{agent}` is the one recognized placeholder. */
  cues: {
    sent: readonly string[];
    sentFallback: readonly string[];
    switched: readonly string[];
    captured: readonly string[];
    cancelled: readonly string[];
    replyFinished: readonly string[];
    typed: readonly string[];
    ran: readonly string[];
    stopped: readonly string[];
    terminalSwitched: readonly string[];
    terminalShown: readonly string[];
  };
}

/**
 * Voice terminal control (docs/plans/2026-08-28-voice-terminal-control-design.md).
 * `earlyStop`: Ctrl+C fired from a live partial matching a terminalStop row.
 * `speakCommand`: say what a terminalRun just executed. `readLines` /
 * `readMaxChars`: how much of the terminal tail "read it" speaks aloud.
 */
export interface VoiceTerminalSettings {
  earlyStop: boolean;
  speakCommand: boolean;
  readLines: number;
  readMaxChars: number;
}

/**
 * Desk dictation (docs/plans/2026-10-16-desk-dictation.md): hold a hotkey in
 * any Windows app on the PC the dashboard server runs on, and the transcript is
 * pasted at the cursor. Mirrors VOICE_DEFAULTS.desk.
 */
export type DeskCues = 'marimba' | 'pop' | 'beeps' | 'off';

/**
 * How a desk capture ends (docs/plans/2026-10-21-headset-button.md). The values
 * the server accepts are SERVED (`DeskDictationInfo.stopModes`); this union only
 * types them. 'hold' is refused for the headset binding: its lost key-up is measured.
 */
export type DeskStopMode = 'hold' | 'toggle' | 'silence' | 'endword' | 'smartturn';

/** Where a desk transcript goes; served as `DeskDictationInfo.outputs`. The two
 *  `composer` outputs are delivered to ONE open dashboard tab (useDeskDeliveryStream). */
export type DeskOutput = 'paste' | 'paste_enter' | 'composer' | 'composer_send' | 'agent';

/** Whether each desk chat press continues the agent's chat or opens a new one. */
export type DeskChatConversation = 'continue' | 'new';

export interface VoiceDeskSettings {
  enabled: boolean;
  /** Chord string `[ctrl+][alt+][shift+][win+]key`; the server refuses an invalid one with a 400. */
  hotkey: string;
  cues: DeskCues;
  /** Audio kept from just before the key press, 0..2000. */
  prerollMs: number;
  /** Ceiling for one dictation, 10..600. */
  maxSeconds: number;
  /** How a Numpad * (`hotkey`) capture ends; 'hold' is today's behaviour. */
  stop: DeskStopMode;
  output: DeskOutput;
  /** While on, the media Play/Pause key (the EarPods middle button) is the
   *  dictation button and no longer reaches media apps. */
  headsetEnabled: boolean;
  headsetStop: Exclude<DeskStopMode, 'hold'>;
  headsetOutput: DeskOutput;
  /** Silence after speech that ends a 'silence' capture, 500..5000, both bindings. */
  silenceMs: number;
  /** Desk chat (docs/plans/2026-10-21-desk-chat-hotkey.md): a third dictate key. */
  chatEnabled: boolean;
  chatHotkey: string;
  chatStop: DeskStopMode;
  chatOutput: DeskOutput;
  /** 'general' or 'workspace:<id>'; where an 'agent' output is sent. */
  chatTarget: string;
  chatConversation: DeskChatConversation;
}

export interface VoiceConfig {
  language: string; // BCP-47, e.g. 'en-US'
  model: string;    // server-derived, read-only from the client's point of view
  input: VoiceInputSettings;
  wake: VoiceWakeSettings;
  endpoint: VoiceEndpointSettings;
  output: VoiceOutputSettings;
  capture: VoiceCaptureSettings;
  routing: VoiceRoutingSettings;
  terminal: VoiceTerminalSettings;
  desk: VoiceDeskSettings;
}

/** A partial update. The server MERGES, so send only what changed. */
export interface VoiceConfigPatch {
  language?: string;
  input?: Partial<VoiceInputSettings>;
  /** `words` merges PER KEY on the server, and `null` turns that word off. */
  wake?: Partial<Omit<VoiceWakeSettings, 'words'>> & { words?: WakeWordsPatch };
  endpoint?: Partial<VoiceEndpointSettings>;
  output?: Partial<VoiceOutputSettings>;
  capture?: Partial<VoiceCaptureSettings>;
  /**
   * A partial section like the others -- but `agents` within it is always sent
   * WHOLE. A partial patch of a LIST has no meaning the server could act on:
   * "remove the second one" and "these are the two" arrive looking identical.
   * So the caller sends the roster it wants to exist, and `mode` travels
   * alongside it so the pair cannot land half-applied -- multi mode with an
   * empty roster is refused server-side and would cancel every turn it heard.
   * `cues` is partial PER STAGE for the same reason: each stage's list is sent
   * whole, and the server merges untouched stages through.
   */
  routing?: {
    mode?: RoutingMode;
    agents?: readonly VoiceRoutingAgent[];
    unaddressed?: VoiceUnaddressedMode;
    systemPaste?: VoiceSystemPasteMode;
    cues?: Partial<VoiceRoutingSettings['cues']>;
  };
  terminal?: Partial<VoiceTerminalSettings>;
  desk?: Partial<VoiceDeskSettings>;
}

export const getVoiceConfig = () => fetchJSON<VoiceConfig>(`${BASE}/voice`);

export const updateVoiceConfig = (patch: VoiceConfigPatch) =>
  fetchJSON<VoiceConfig>(`${BASE}/voice`, {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch),
  });

/**
 * One installed openWakeWord head, as GET /api/voice/wake-heads lists it: the
 * built-in hey_jarvis (public/models) plus every trained `<id>.onnx` in
 * `<DATA_ROOT>/CONFIG/wake-heads`. `url` carries a content version (`?v=`), so the
 * service worker's cache-first never serves a retrained head's old bytes.
 */
export interface WakeHeadInfo {
  id: string;
  phrase: string;
  names: readonly string[];
  url: string;
  builtIn?: boolean;
  sha256?: string;
  bytes?: number;
}

export const fetchWakeHeads = () =>
  fetchJSON<{ heads: WakeHeadInfo[] }>(`${BASE}/voice/wake-heads`).then((r) => r.heads);

/**
 * The rendered-cue manifest: which cue lines actually have audio on disk, and
 * the `note` naming a disabled or failed render. The cue editor shows it so
 * three typed lines and a silent room are distinguishable from "no cues".
 */
export const getCueManifest = () => fetchJSON<CueManifest>(`${BASE}/voice/cues`);

/** One server speech engine, as GET /api/tts/engines describes it. */
export interface TtsEngineInfo {
  id: ServerEngineId;
  label: string;
  capabilities: ServerTtsEngineInfo;
  /** Empty until a kokoro catalogue has been loaded once. */
  voices: { id: string; group: string }[];
  /** The engine voice.json selects. */
  active: boolean;
}

/** Every server speech engine; loads no model. The settings panel draws from this. */
export const getTtsEngines = () => fetchJSON<TtsEngineInfo[]>(`${BASE}/tts/engines`);

/**
 * Ask the server to render one roster agent's `{agent}` cue lines, and get the
 * manifest that names them. Agent lines are rendered lazily (2026-10-08): the
 * eager render of every line for every roster row was 258 files per save.
 * Rejects with `ApiError` 400 for a phrase that is not in the roster.
 */
export const ensureAgentCues = (phrase: string) =>
  fetchJSON<{ manifest: CueManifest }>(`${BASE}/voice/cues/agent`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ phrase }),
  });

/**
 * What the server did with the text, echoed back as it ACTUALLY reached the
 * clipboard -- the route sanitises server-side whatever the client sent, so a
 * caller showing a confirmation shows the truth rather than what it posted.
 *
 * `mode` cannot be 'off': that answers 409 and never reaches this shape.
 */
export interface SystemPasteResult {
  ok: true;
  mode: Exclude<VoiceSystemPasteMode, 'off'>;
  /** True only in 'paste' mode -- 'clipboard' writes and presses nothing. */
  pasted: boolean;
  text: string;
}

/**
 * Put a dictated transcript on the WINDOWS system clipboard, and -- when
 * `routing.systemPaste` says 'paste' -- press Ctrl+V into whatever window has
 * focus. The one thing the browser cannot do: `navigator.clipboard.writeText`
 * is refused while the tab is backgrounded, which is exactly the state the
 * owner dictates in (see `lib/clipboard.ts`).
 *
 * THE BODY CARRIES ONLY THE TEXT, and that is the contract, not an omission.
 * The server reads the mode from voice.json per request and REFUSES to take one
 * from the body -- a request that could name its own mode would be a request
 * that can make the owner's machine press keys, and the setting would be
 * decoration. So there is nothing here to pass it in.
 *
 * Rejects with `ApiError`: 409 when the gate is off, 400 when nothing survived
 * sanitising, 500 when the paste itself failed.
 */
export const systemPasteText = (text: string) =>
  fetchJSON<SystemPasteResult>(`${BASE}/voice/system-paste`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ text }),
  });

export type DeskState =
  | 'off' | 'starting' | 'armed' | 'recording' | 'processing' | 'no_desktop' | 'no_mic'
  | 'hook_failed' | 'conflict' | 'unsupported' | 'stopped' | 'error';

export interface DeskStatus {
  enabled: boolean;
  state: DeskState;
  detail: string;
  mic: string | null;
  hotkey: string | null;
  chatHotkey: string | null;
  pid: number | null;
  /**
   * The live words of a capture whose output is the composer, while it is
   * streaming; `sends` for `composer_send`. Null otherwise. Absent from a
   * server that predates it (docs/plans/2026-10-29-live-preview-everywhere.md).
   */
  partial?: { text: string; sends: boolean } | null;
}

export interface DeskKey {
  name: string;
  label: string;
  /** True when the key may be bound with NO modifier. */
  bareSafe: boolean;
}

export interface DeskDictationInfo {
  status: DeskStatus;
  keys: DeskKey[];
  modifiers: string[];
  cues: string[];
  stopModes: DeskStopMode[];
  outputs: DeskOutput[];
  /** The chord the headset binding listens on (the media Play/Pause key). */
  headsetHotkey: string;
}

/** Live helper status plus the server's key table (the one source of valid keys). */
export const getDeskDictationStatus = () =>
  fetchJSON<DeskDictationInfo>(`${BASE}/voice/desk-dictation`);

/**
 * A desk transcript waiting for a dashboard tab (output `composer` or
 * `composer_send`). Pushed on the `desk-delivery` topic as `{pending: [...]}`;
 * the first tab to claim it wins, and after 4 s unclaimed the server puts the
 * text on the Windows clipboard instead.
 */
export interface DeskDelivery {
  id: string;
  text: string;
  output: Extract<DeskOutput, 'composer' | 'composer_send'>;
  createdAt: number;
}

export interface DeskDeliverySnapshot {
  pending: DeskDelivery[];
}

/** What a tab tells the server when it claims, so a settle can be traced to it. */
export interface DeskDeliveryClaim {
  tab: string;
  visibility: DocumentVisibilityState;
  focused: boolean;
}

/**
 * Claim one delivery. Resolves to the delivery when THIS tab won, null when
 * another tab already did (409) or it is gone (404, delivered to the clipboard
 * or settled). Every other failure rejects.
 */
export async function claimDeskDelivery(id: string, claim: DeskDeliveryClaim): Promise<DeskDelivery | null> {
  try {
    return await fetchJSON<DeskDelivery>(`${BASE}/voice/desk-delivery/${encodeURIComponent(id)}/claim`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(claim),
    });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 409 || err.status === 404)) return null;
    throw err;
  }
}

export type DeskDeliveryOutcome = 'sent' | 'seeded' | 'failed';

/** Report what the winning tab did with a claimed delivery. Answers 204. */
export async function settleDeskDelivery(id: string, outcome: DeskDeliveryOutcome, detail?: string): Promise<void> {
  const res = await fetch(`${BASE}/voice/desk-delivery/${encodeURIComponent(id)}/settle`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify(detail === undefined ? { outcome } : { outcome, detail }),
  });
  if (!res.ok) throw new ApiError(res.status, await res.text());
}

/**
 * Desk shortcuts (docs/plans/2026-10-16-desk-terminal-shortcuts.md): a chord
 * anywhere in Windows opens a terminal in `path` running `agent`. The server
 * owns the agent list and the key table; the client keeps no copy of either.
 */
export interface DeskShortcutRow {
  id: string;
  label: string;
  path: string;
  agent: string;
  chord: string;
}

/** A row as sent: a new row has no id yet, the server assigns one. */
export type DeskShortcutRowInput = Omit<DeskShortcutRow, 'id'> & { id?: string };

export interface DeskShortcutsDoc {
  enabled: boolean;
  rows: DeskShortcutRowInput[];
}

export interface DeskShortcutsInfo {
  enabled: boolean;
  rows: DeskShortcutRow[];
  /** Rows skipped from a hand-edited file, one sentence each. */
  problems: string[];
  agents: string[];
  keys: DeskKey[];
  modifiers: string[];
  /** The chord dictation uses, or null when dictation is off. */
  dictationHotkey: string | null;
  chatHotkey: string | null;
  status: DeskStatus;
}

export const getDeskShortcuts = () =>
  fetchJSON<DeskShortcutsInfo>(`${BASE}/voice/desk-shortcuts`);

/** Whole-document replace; a 400 carries the server's reason as the error message. */
export const putDeskShortcuts = (doc: DeskShortcutsDoc) =>
  fetchJSON<DeskShortcutsInfo>(`${BASE}/voice/desk-shortcuts`, {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(doc),
  });
