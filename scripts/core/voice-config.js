/**
 * voice-config.js -- server-side Voice config at CONFIG/voice.json: the SINGLE
 * source of truth for every voice setting (input/mic, wake word, endpointing,
 * output/TTS).
 *
 * Why server-side rather than localStorage: the app previously kept voice
 * settings in three separate browser stores plus this file, and they provably
 * diverged -- the wake-word agent read a different store than the microphone
 * did, so changing the language never reached it. One server-owned file also
 * means the same settings apply on the desktop and the phone.
 *
 * The STT model is DERIVED from the language and never stored (resolveSttModel
 * is pure, so route and callers cannot disagree).
 *
 * Fail-fast: writeVoiceConfig validates and throws on a bad value instead of
 * coercing it. A silently clamped endpoint threshold is an hour of debugging.
 * Writes MERGE over the stored config, so a settings UI can save one field
 * without wiping the rest, and unknown keys are preserved so an older server
 * does not delete a newer client's setting.
 */
import path from 'path';
import { readJsonFile, atomicWrite, ensureDir } from './file-ops.js';
import { cueLineError, wakePhraseIn } from './voice-cue-lint.js';
import {
  DEFAULT_WAKE_WORDS, WAKE_HEAD_ID_RE, wakePhrasesOf, mergeWakeWords,
} from './voice-wake-set.js';
import {
  ACTION_TYPES, TERMINAL_ACTION_TYPES, actionNamesWorkspace, isReservedTarget,
  UNADDRESSED_MODES, DEFAULT_UNADDRESSED,
  SYSTEM_PASTE_MODES, DEFAULT_SYSTEM_PASTE,
} from './voice-routing.js';
import { parseHotkey, DEFAULT_DESK_HOTKEY, DEFAULT_DESK_CHAT_HOTKEY, HEADSET_HOTKEY } from './desk-hotkeys.js';
import { SERVER_TTS_ENGINES, DEFAULT_SERVER_ENGINE, POCKET_VOICES, DEFAULT_POCKET_VOICE } from './tts-engines.js';

// Re-exported so the route layer and tests reach the cue-line rule through the
// file every voice setting is validated in. The definitions live in
// voice-cue-lint.js, which is pure (no node deps) so the client's cue editor
// imports the SAME rule instead of mirroring it. The phrases it refuses are the
// CONFIGURED wake vocabulary (voice-wake-set.js#wakePhrasesOf), not a list here.
export { cueLineError };

// Same posture for the routing vocabulary: this file VALIDATES against these
// lists, `voice-routing.js` BRANCHES on them, and the client imports them from
// there. They live with the matcher rather than here because this module pulls
// in `fs` through file-ops and the client cannot import it -- so a definition
// here would need a client mirror, and a mirror is what drift tests exist to
// catch rather than what a design should create.
export {
  ACTION_TYPES, TERMINAL_ACTION_TYPES, UNADDRESSED_MODES, DEFAULT_UNADDRESSED,
  SYSTEM_PASTE_MODES, DEFAULT_SYSTEM_PASTE,
};

// 'auto' (2026-11-29): the multilingual model detects the spoken language and
// Pocket voices each reply in its own (core/tts-engines.js#SPEECH_LANGUAGE_AUTO).
// An English locale brings back the English-only model.
const DEFAULT_LANGUAGE = 'auto';

// The two transcribe.cpp model ids (the only STT engine). English selects the
// English-only parakeet-unified model; every other locale selects the
// multilingual nemotron streaming model.
const ENGLISH_MODEL = 'parakeet-unified-en-0.6b';
const MULTILINGUAL_MODEL = 'nemotron-3.5-asr-streaming-0.6b';

/**
 * The background recorder's audio chain: the SHARED FLOOR that every declared
 * capture device inherits from and may override key by key.
 *
 * These are tuned for a ROOM, not for a close-talking microphone, and each one
 * is a judgement worth stating rather than a browser default inherited by
 * accident (which is exactly what they were -- `openMic` hardcoded three of
 * them and nothing could change any).
 *
 * A DECLARED DEVICE OVERRIDES THEM, because gain, echo cancellation and noise
 * suppression are properties of the room and the microphone rather than of the
 * account: a phone on a meeting table and a desk PC want different values. The
 * override lives on the device registry (`CONFIG/capture-devices.json`) rather
 * than in the browser, because localStorage is per ORIGIN and this app answers
 * on four of them -- the wake-word tuning kept its overrides there and one
 * laptop provably ended up holding four different copies of one setting.
 */
export const CAPTURE_AUDIO_DEFAULTS = Object.freeze({
  // ON: a speaker across a table is quiet, and the far end of a meeting is what
  // this feature exists to record.
  autoGainControl: true,
  // OFF, and this FLIPS the old hardcoded value. Echo cancellation assumes a
  // known reference signal to subtract; a room recorder has none, so it removes
  // wanted audio and can gate out whoever is furthest from the microphone.
  echoCancellation: false,
  // OFF: noise suppression is tuned for a near microphone and treats far-field
  // speech as the noise.
  noiseSuppression: false,
  // The browser picks ~211 kbps unasked -- 127 MB for 84 minutes of one voice,
  // measured on a real recording. 32 kbps opus is transparent for speech and
  // for ASR, and this number is also the phone's upload and the disk ceiling.
  bitsPerSecond: 32000,
  // A software stage before the encoder, for when the OS will not cooperate in
  // either direction. 1 means no gain node is built at all.
  gain: 1,
  levelMeter: true,
});

/** Per-key rules for the audio block. ONE statement, because the shared floor
 *  and every device override are validated against the same thing. */
const CAPTURE_AUDIO_BOOLEANS = Object.freeze([
  'autoGainControl', 'echoCancellation', 'noiseSuppression', 'levelMeter',
]);
const CAPTURE_AUDIO_RANGES = Object.freeze({
  bitsPerSecond: [8000, 256000],
  gain: [0.25, 4],
});

/**
 * Validate an audio patch, throwing on the first thing wrong with it.
 *
 * `null` for a value is ALLOWED and means "stop overriding this" -- only a
 * device override can express that, and it is how a device goes back to
 * inheriting the shared floor.
 *
 * @param {object} patch
 */
export function validateCaptureAudio(patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined || value === null) continue;
    if (!(key in CAPTURE_AUDIO_DEFAULTS)) {
      throw new Error(`unknown capture audio setting: ${key}`);
    }
    if (CAPTURE_AUDIO_BOOLEANS.includes(key)) {
      if (typeof value !== 'boolean') throw new Error(`${key} must be true or false`);
      continue;
    }
    const [min, max] = CAPTURE_AUDIO_RANGES[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${key} must be a number between ${min} and ${max}`);
    }
  }
}

/**
 * The values a device actually records with: its overrides over the shared floor.
 *
 * `??`, NEVER `||`. Four of these six are booleans whose entire purpose is
 * being turned OFF, and `||` would silently discard every one of those -- the
 * mistake `useWakeTuning` already had to avoid on the same shape of data.
 *
 * @param {object} shared - the `capture.audio` block from voice.json
 * @param {object|null} override - what one device stored, or nothing
 * @returns {object}
 */
export function resolveCaptureAudio(shared, override) {
  const out = {};
  for (const key of Object.keys(CAPTURE_AUDIO_DEFAULTS)) {
    out[key] = override?.[key] ?? shared?.[key] ?? CAPTURE_AUDIO_DEFAULTS[key];
  }
  return Object.freeze(out);
}

/**
 * The wake settings a DECLARED DEVICE may override, and nothing else.
 *
 * `wake.listener` is deliberately absent: it is a LEASE naming the one device
 * that listens, so it cannot be per-device by construction. These two are the
 * opposite -- several devices may legitimately hold different answers, because
 * what is safe depends on the room.
 */
const DEVICE_WAKE_KEYS = Object.freeze(['bargeIn', 'quickRearm']);

/**
 * Validate a per-device wake patch, throwing on the first thing wrong with it.
 *
 * `null` for a value is ALLOWED and means "stop overriding this", exactly as it
 * does for the audio chain: it is the only way to express going back to the
 * shared default, since `undefined` cannot survive JSON.
 *
 * @param {object} patch
 */
export function validateDeviceWake(patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined || value === null) continue;
    if (!DEVICE_WAKE_KEYS.includes(key)) {
      throw new Error(`unknown device wake setting: ${key}`);
    }
    if (typeof value !== 'boolean') throw new Error(`${key} must be true or false`);
  }
}

/**
 * The headset button on a BROWSER device (capture-devices.json `headset`),
 * docs/plans/2026-10-21-headset-button.md. Per device because only the device
 * the headset is plugged into should react to Media Session play/pause.
 */
export const DEVICE_HEADSET_KEYS = Object.freeze(['enabled', 'output']);
/**
 * A browser cannot paste into another window, so a device offers only the
 * composer outputs; paste / paste_enter are the PC helper's (`desk.headsetOutput`).
 */
export const HEADSET_BROWSER_OUTPUTS = Object.freeze(['composer', 'composer_send']);

/**
 * Validate a per-device headset patch, throwing on the first thing wrong with
 * it. `null` clears a key, for the same reason as validateDeviceWake.
 * @param {object} patch
 */
export function validateDeviceHeadset(patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined || value === null) continue;
    if (!DEVICE_HEADSET_KEYS.includes(key)) {
      throw new Error(`unknown device headset setting: ${key}`);
    }
    if (key === 'enabled' && typeof value !== 'boolean') throw new Error('enabled must be true or false');
    if (key === 'output' && !HEADSET_BROWSER_OUTPUTS.includes(value)) {
      throw new Error(`output must be one of: ${HEADSET_BROWSER_OUTPUTS.join(', ')}`);
    }
  }
}

/**
 * Auto-play of spoken replies on a BROWSER device (capture-devices.json `speech`),
 * docs/plans/2026-10-27-tts-per-device-spec.md D2. ABSENT means off: a new or
 * undeclared browser stays silent until the owner switches it on.
 */
export const DEVICE_SPEECH_KEYS = Object.freeze(['autoplay']);

/**
 * Validate a per-device speech patch, throwing on the first thing wrong with
 * it. `null` clears a key, for the same reason as validateDeviceWake.
 * @param {object} patch
 */
export function validateDeviceSpeech(patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined || value === null) continue;
    if (!DEVICE_SPEECH_KEYS.includes(key)) {
      throw new Error(`unknown device speech setting: ${key}`);
    }
    if (typeof value !== 'boolean') throw new Error(`speech.${key} must be true or false`);
  }
}

/**
 * Defaults for every section. `output.backend` defaults to the pocket server
 * engine (2026-10-30, owner decision): it reaches first audio in ~76 ms, which
 * removed the reason the browser's own voice was the default ("starts speaking
 * effectively instantly"). The list of server engines lives in
 * `core/tts-engines.js`; `browser` is the device's voice. Headless consumers
 * (Telegram voice notes, cue renders) speak with `output.backend` when it is a
 * server engine and with the default server engine otherwise
 * (`tts-engines.js#resolveServerEngine`). ABSENCE of `backend` means pocket: a
 * stored file that never chose keeps no old engine. `output.voice` is the KOKORO
 * voice; `output.pocketVoice` is pocket's (voice ids belong to an engine).
 *
 * `output.enabled` is the opposite and became so on 2026-08-20: it is the SYSTEM
 * switch, and the server gates its kokoro worker pool on it (see
 * `dashboard/server/lib/tts-service.js`), so with it off nothing loads the model
 * -- not a browser, not a REST caller, and not a Telegram voice note, which now
 * needs this AND its own `channels-config.json` `tts_enabled`. That is the point
 * of it: a warm pool holds ~723MB whether or not anyone is listening.
 */
export const VOICE_DEFAULTS = Object.freeze({
  language: DEFAULT_LANGUAGE,
  input: Object.freeze({
    defaultMode: 'dictation',      // where a final transcript goes: dictation | auto-send
    vadMode: 'auto',               // auto = continuous; push-to-talk = hold the mic
    preRecordingBufferMs: 500,
    silenceAfterSpeechMs: 600,
    vadSensitivity: 50,
    noiseSuppression: true,        // these three are getUserMedia constraints
    echoCancellation: true,
    autoGainControl: true,
    /**
     * WHICH SILICON the live STT worker decodes on: 'cpu' | 'gpu'. An INTENT,
     * never a Vulkan device index -- the index is not stable across boots (two
     * enumerations in one session ordered the 1080 Ti and the Intel UHD 770
     * oppositely), so 'gpu' resolves to the worker's own 'auto' backend and
     * the worker picks the device (resolveSttBackend below).
     *
     * DEFAULT 'cpu' IS A BEHAVIOR CHANGE, accepted knowingly by the owner on
     * 2026-08-27: parakeet ran on the 1080 Ti via Vulkan by default, sharing
     * 94%-full VRAM with an external llama-server. Absence means 'cpu'.
     *
     * There is deliberately NO TTS twin: kokoro under transformers.js/
     * onnxruntime-node fails on the DML execution provider at ConvTranspose
     * for every dtype (measured 2026-08-27, test/manual/tts-device-probe.mjs),
     * so a TTS device control would be a control with no capability behind it.
     */
    sttDevice: 'cpu',
  }),
  wake: Object.freeze({
    /**
     * WHO listens for the wake word: one declared capture device id (the ones in
     * CONFIG/capture-devices.json, e.g. "dev-xxxxxxxxxxxx"), or null for nobody.
     * A device is armed IF AND ONLY IF this equals its own id.
     *
     * It replaced a boolean on 2026-08-18, and the shape is the whole fix. A
     * boolean is one copy per device, so "two devices are listening" was a state
     * the config could express and something else had to detect and refuse --
     * which it never did. Two connections opened a turn 62 ms apart, both fed
     * real audio, both scored complete above 0.98, and NEITHER produced a
     * character: one finalized `not_owner` (preempted) and the other heard
     * nothing. A NAME cannot hold two values, so arming the phone writes the
     * phone's id, which by definition stops being the desktop's id, and the
     * desktop disarms itself. There is no rule to enforce.
     *
     * NOTHING AUTO-CLAIMS IT. If the holder sleeps or dies the field stays as it
     * is and nobody takes over: a device grabbing it would open a microphone in a
     * room nobody is standing in, which is exactly what the per-device switch was
     * built to prevent.
     *
     * A stored `wake.enabled` from before this merges through and is IGNORED --
     * it names no device, so inferring a listener from it would arm whichever
     * room the guess landed in. On first run nobody listens until a device says
     * so, in one tap.
     */
    listener: null,
    /** openWakeWord's score bar ONLY; the sherpa engine has a fixed, in-code tuning. */
    threshold: 0.5,
    /**
     * WHICH detector listens: 'sherpa' (keyword spotting on the typed phrases) or
     * 'openwakeword' (the trained "hey jarvis" model, scored against `threshold`).
     * SHARED, not per device (see DEVICE_WAKE_KEYS). No fallback between them.
     */
    engine: 'sherpa',
    /** The phrases the sherpa engine listens for. Ignored by openwakeword. */
    phrases: Object.freeze(['hey jarvis']),
    /**
     * The openWakeWord heads and their ROLES: head id -> 'general' (wake, then
     * route by voice) | { workspaceId } (bound: the turn goes to that roster
     * target unless its head names another). An absent id is OFF and is not
     * loaded. ABSENCE OF THE FIELD is jarvis as the one general word -- exactly
     * the behaviour before words were configurable. A patch merges PER KEY and
     * `null` deletes one. sherpa loads `phrases`, not these; the roles are still
     * validated. Spec: docs/plans/2026-10-25-rebindable-wake-words.md; helpers
     * in voice-wake-set.js.
     */
    words: DEFAULT_WAKE_WORDS,
    /**
     * HOW A WOKEN TURN ENDS -- the wake agent's own copy of `endpoint.mode`,
     * added 2026-08-28.
     *
     * It was the SAME field as the composer's until then, and the two surfaces
     * do not have the same affordances. `endword` means "nothing is sent until
     * you SAY a phrase", which is a fine bargain at a keyboard, where a missed
     * phrase costs a mouse click. Hands-free it is unrecoverable: the reducer
     * disarms the wake detector for the whole open turn (`WAKE_FIRED` emits
     * `stop-wake`), so the one control the room has -- saying the wake word
     * again -- reaches nothing, and under endword nothing else ends the turn
     * either. Measured on the owner's voice trace over 381 wake turns: 20 ran
     * the full 300 s ceiling with the microphone deaf throughout, and each was
     * then DISCARDED, because a ceiling close is a watchdog close and the
     * affirmative-close rule forbids it delivering.
     *
     * ABSENCE MEANS 'vad', NOT "inherit endpoint.mode". Inheriting would leave
     * every already-stored file -- which is exactly the set that has the bug --
     * behaving as before while the field claimed to fix it.
     */
    endpoint: 'vad',
    // Both of these are a SHARED SEED rather than a lease: the value in force is
    // overridable per DECLARED DEVICE, on the capture-device registry beside the
    // recorder's audio chain (`CONFIG/capture-devices.json`, see
    // validateDeviceWake above), because what is safe depends on the room --
    // speaker volume, mic distance, and how good that platform's echo canceller
    // is. Unlike `listener`, more than one device may legitimately hold an
    // answer, so a seed plus an override is the right shape for them and the
    // wrong one for the switch above. The override lived in the BROWSER until
    // 2026-08-20, which was the per-origin bug this file's header warns about:
    // one laptop answering on four origins held four copies of it.
    //
    // bargeIn shipped OFF on the theory that a television could cut an answer
    // short. It is ON from 2026-07-26 (owner decision) because the opposite
    // failure is worse and was the one actually hit: with it off, NOTHING
    // listens for the whole reply -- the reducer only pushes start-wake-bargein
    // when this is true -- so a wake word spoken while the agent is working is
    // dropped, and the trace shows `FINAL_SETTLED ... effects=1` with no
    // `wake.barge listening` line. A device that suffers false interruptions can
    // still turn it off for itself.
    bargeIn: true,                 // the wake word may interrupt a reply
    quickRearm: true,              // listen again ~2s after a reply, not ~5s
  }),
  endpoint: Object.freeze({
    // vad = fixed silence; smartturn = neural end-of-turn; endword = nothing is
    // sent until you SAY a phrase and pause (see ENDPOINT_MODES).
    mode: 'vad',
    threshold: 0.6,                // P(turn complete) at/above which the turn ends
    // Hard cap so a turn ALWAYS ends. 8000 with silenceAfterSpeechMs 600 is the
    // panel's "Balanced" Patience pair; at 6000 a fresh install highlighted no
    // preset (2026-10-21). 8000 was the 2026-07-29 intent, which had only ever
    // reached the data root. Mirrored in client lib/voiceDefaults.ts.
    maxWaitMs: 8000,
    /**
     * endword: the phrases that end a turn. Deliberately AWKWARD, and butler's
     * own four. A natural phrase ("done", "okay") submits your half-finished
     * thought the first time you say it in passing, and the whole point of the
     * mode is that nothing submits until you mean it. Matched at the TAIL only
     * and longest-first, so "over to you" wins over "over" -- see the client's
     * lib/endword.ts, which is the one implementation of that rule.
     */
    // 'okay send it' is listed SEPARATELY even though 'send it' would already
    // fire on it: longest-first ordering then strips the whole thing, instead of
    // leaving a dangling 'okay' in the instruction the agent reads.
    phrases: Object.freeze(['over to you', 'okay send it', 'send it', 'go ahead', 'over']),
    /**
     * endword: how long ONE turn may run before the safety net ends it.
     *
     * Its own number rather than `maxWaitMs`, which tops out at 30 s and counts
     * SILENCE -- the thing this mode ignores entirely. butler defined exactly
     * this value and had nothing read it, so long-form turns were cut at the
     * conversational ceiling and the mode quietly failed at its one job.
     */
    maxTurnMs: 300000,
  }),
  /**
   * Long-form recording (the Captures feature). Lives here rather than in
   * localStorage for this file's own reason: per-origin storage provably
   * diverged, and this app is reachable on four origins -- a capture on the
   * phone and one on the desktop must agree about the engine and the retention
   * window.
   *
   * `model` and `device` defaults come from the measured spike, not a guess
   * (spikes/capture-stt/, results in the design doc's section 13): the CPU beat
   * the Intel iGPU 2.93x to 2.22x, and the two devices genuinely parallelize, so
   * the default pool is BOTH at roughly 5.1x realtime aggregate.
   */
  capture: Object.freeze({
    sources: 'mic',                // mic | system | both
    model: 'whisper-large-v3-turbo-q8',
    device: 'both',                // both | vulkan1 | cpu | vulkan0
    windowSec: 60,
    transcribePeriodMin: 5,
    retentionDays: 7,              // AUDIO only; transcripts and notes are kept
    // Counted in LANES, not captures, because a lane is what costs compute. The
    // measured pool sustains about 5x realtime, so 5 is break-even and 4 leaves
    // margin. Capping CAPTURES instead would have allowed 3 x 2 = 6 lanes, a
    // permanent backlog as the default configuration.
    maxLiveLanes: 4,
    diskCeilingGb: 40,
    // The recorder's audio chain, and the SHARED FLOOR every declared device
    // inherits from -- see CAPTURE_AUDIO_DEFAULTS. It replaces the old flat
    // `capture.echoCancellation`, which was validated, stored and served over
    // /api/voice and read by NOTHING while openMic hardcoded the value.
    audio: CAPTURE_AUDIO_DEFAULTS,
    organizeSchedule: '',          // cron; '' = OFF (owner decision)
    digestSchedule: '',            // cron; '' = OFF
  }),
  /**
   * Agent addressing. ABSENCE OF THIS SECTION MEANS 'single', which is today's
   * behavior byte for byte -- a wake turn goes to the one chat agent and no
   * transcript is ever examined for an address.
   *
   * `agents` maps a spoken call phrase to a WORKSPACE ID and nothing else.
   * There is deliberately no harness or working directory here: CONFIG/
   * workspaces.json already holds `{id, name, directory, agent, model}` per
   * workspace and workspace-agent-manager.js already runs that workspace's
   * agent chats (a spoken turn lands in its default chat). A second copy of
   * "which harness, which folder" is how the two copies start disagreeing.
   */
  routing: Object.freeze({
    mode: 'single',                // single | multi
    // What an unmatched multi-mode turn means. See UNADDRESSED_MODES in
    // voice-routing.js for the two values and what each costs.
    unaddressed: DEFAULT_UNADDRESSED,
    /**
     * How far dictated text travels off the page: 'off' (nowhere), 'clipboard'
     * (the WINDOWS system clipboard, put there by the server), or 'paste'
     * (that, plus a Ctrl+V into the focused window). See SYSTEM_PASTE_MODES in
     * voice-routing.js for what each costs.
     *
     * OFF by default, and this is the one default here chosen for safety
     * rather than continuity: a synthetic keystroke lands in a window this app
     * did not open and cannot see, so it must be asked for rather than
     * inherited by upgrade.
     */
    systemPaste: DEFAULT_SYSTEM_PASTE,
    agents: Object.freeze([]),     // [{ phrase, workspaceId?, action? }]
    /**
     * WHAT AN UNWRITTEN CUE STAGE MEANS (decided 2026-08-27).
     *
     * "An empty stage plays the beep" is still the runtime rule and cues are
     * still optional. What is decided here is what an ABSENT KEY means, which
     * used to be indistinguishable from a deliberate one because the default was
     * also `[]`: absence now means "the owner has not chosen" and gets a line, an
     * explicitly stored `[]` means "the owner chose silence" and survives every
     * later read (withDefaults spreads stored OVER these).
     *
     * It is decided this way because the three stages this feature added had no
     * prompt to type into. `sent`, `cancelled` and `replyFinished` shipped empty
     * too, but the owner filled them, so nobody noticed the default; the new ones
     * left every view, dictate and fallback turn BEEPING -- one undifferentiated
     * sound for "sent it somewhere you did not name", "moved the window" and
     * "put it on your clipboard", on a root where 112 other cue WAVs rendered
     * fine. A stage nobody was told about is not a stage anybody chose.
     *
     * WHY ONLY `sentFallback` NAMES THE AGENT: `{agent}` expands to the ROW'S
     * PHRASE (voice-cue-render.js#plan), and the manifest key is that same
     * phrase. A view row's phrase already begins "switch to", so "Switched to
     * {agent}." renders -- measured -- as "Switched to switch to anita.", which
     * is the exact file that row's lookup then selects. A row carries no agent
     * NAME and inventing one means stripping a prefix, i.e. the superseded
     * two-slot grammar. So `switched` is agentless and the moved window says
     * where; `sentFallback` resolves against the DISPLAYED workspace's first
     * roster row (the "agent X" one) and reads correctly, which matters because
     * it is the only defence against a silent misroute.
     */
    cues: Object.freeze({
      sent: Object.freeze([]),
      sentFallback: Object.freeze(['No address. Sent to {agent}.']),
      switched: Object.freeze(['Switched.']),
      captured: Object.freeze(['Captured. On your clipboard.']),
      cancelled: Object.freeze([]),
      replyFinished: Object.freeze([]),
      // The terminal stages ship WITH default lines, per the 2026-08-27
      // absent-vs-empty rule: a stage nobody was told about is not a stage
      // anybody chose, and a beep for "I just typed into your shell" is not
      // feedback. All four are agentless -- a terminal's name is dynamic and
      // pre-rendered cues cannot carry it; the command echo (spoken live) is
      // what names things.
      typed: Object.freeze(['Typed.']),
      ran: Object.freeze(['Running.']),
      stopped: Object.freeze(['Interrupted.']),
      terminalSwitched: Object.freeze(['Terminal switched.']),
      terminalShown: Object.freeze(['Terminal on screen.']),
    }),
  }),
  /**
   * Voice terminal control (docs/plans/2026-08-28-voice-terminal-control-design.md).
   * `earlyStop`: fire Ctrl+C from a LIVE PARTIAL that matches a terminalStop
   * row -- the one sanctioned bend of positive-early/negative-late, defensible
   * only because Ctrl+C at an idle prompt is harmless and near-idempotent.
   * `speakCommand`: after a terminalRun, SAY what executed, so a misheard
   * command is audible within seconds -- detection, the design's whole answer
   * to running without a confirmation ceremony.
   * `readLines` / `readMaxChars`: how much of the tail "read it" speaks.
   */
  terminal: Object.freeze({
    earlyStop: true,
    speakCommand: true,
    readLines: 15,
    readMaxChars: 1500,
  }),
  output: Object.freeze({
    enabled: false,                // TTS master toggle (matches today's default)
    backend: DEFAULT_SERVER_ENGINE, // browser | kokoro | pocket (core/tts-engines.js)
    voice: 'af_heart',             // the kokoro voice
    pocketVoice: DEFAULT_POCKET_VOICE,
    speed: 1.0,
    volume: 80,                    // playback volume, 0-100
    autoplay: true,
    // What auto-play reads: 'live' = the notes the agent writes between tool
    // calls AND the final reply, sentence by sentence as written; 'final' = only
    // the final reply, once the whole answer is finished.
    autoplayMode: 'live',
  }),
  /**
   * Desk dictation (docs/plans/2026-10-16-desk-dictation.md): hold `hotkey`
   * anywhere in Windows on the server's PC, speak, release, and the transcript
   * is pasted at the cursor. OFF by default: arming installs a system-wide
   * keyboard hook that swallows the key, and a `prerollMs` above 0 also holds
   * the microphone open all the time (0, the default, opens it only while a
   * dictation is captured; docs/plans/2026-10-25-desk-mic-on-demand.md).
   * Neither may be inherited by accident.
   * `cues` is the start/stop sound: Handy's marimba or pop WAVs, Butler's
   * short beeps, or none.
   *
   * The headset button (docs/plans/2026-10-21-headset-button.md) is a SECOND
   * dictate binding on Media Play/Pause, stored FLAT beside the first so the
   * section spread in withDefaults/writeVoiceConfig round-trips it with no
   * nested-merge rule. `stop`/`output` belong to `hotkey`; `headset*` to the
   * button; `silenceMs` (the `silence` mode's quiet window) to both. The
   * defaults are today's behaviour: hold-to-talk, paste, headset off -- off
   * because enabling it takes Play/Pause away from every media app.
   *
   * Desk CHAT (docs/plans/2026-10-21-desk-chat-hotkey.md) is a THIRD binding,
   * flat `chat*` keys for the same reason: `chatHotkey` (Ctrl+Numpad * by
   * default, so bare Numpad * still pastes) with its own `chatStop` and
   * `chatOutput` ('agent' = the transcript is sent to `chatTarget` server-side),
   * `chatTarget` ('general' or 'workspace:<id>', read ONLY by
   * parseDeskChatTarget) and `chatConversation` (same chat each press, or a new
   * one). Off by default for the same reason `enabled` is.
   */
  desk: Object.freeze({
    enabled: false,
    hotkey: DEFAULT_DESK_HOTKEY,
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
    chatHotkey: DEFAULT_DESK_CHAT_HOTKEY,
    chatStop: 'hold',
    chatOutput: 'agent',
    chatTarget: 'general',
    chatConversation: 'continue',
  }),
});

/** The desk dictation start/stop sound themes, in the order the page lists them. */
export const DESK_CUES = Object.freeze(['marimba', 'pop', 'beeps', 'off']);
/**
 * How a desk capture ends. `hold` = the key-up; `toggle` = a second press;
 * `silence` = `silenceMs` of quiet after speech; `endword` / `smartturn` = the
 * server's end phrase / turn model on each pause. A press stops every mode.
 */
export const DESK_STOP_MODES = Object.freeze(['hold', 'toggle', 'silence', 'endword', 'smartturn']);
/**
 * Where a desk transcript goes: the cursor (helper), a dashboard tab's
 * composer, or `agent` -- sent server-side as a turn to `desk.chatTarget`.
 */
export const DESK_OUTPUTS = Object.freeze(['paste', 'paste_enter', 'composer', 'composer_send', 'agent']);
/** Desk chat: `continue` = the same chat every press; `new` = a fresh chat per press. */
export const DESK_CHAT_CONVERSATIONS = Object.freeze(['continue', 'new']);

/**
 * The ONE reader of `desk.chatTarget`: the config validator calls it on save
 * and the desk chat sender on every press, so the string grammar lives here
 * and nowhere else. Whether the workspace EXISTS is not this module's to know
 * (it has no registry); the route checks that on save.
 * @param {unknown} value - 'general' | 'workspace:<id>'
 * @returns {{kind: 'general'} | {kind: 'workspace', workspaceId: string}}
 */
export function parseDeskChatTarget(value) {
  if (value === 'general') return { kind: 'general' };
  if (typeof value === 'string' && value.startsWith('workspace:')) {
    const workspaceId = value.slice('workspace:'.length).trim();
    if (workspaceId) return { kind: 'workspace', workspaceId };
  }
  throw new Error(`chatTarget must be "general" or "workspace:<id>", got ${JSON.stringify(value)}`);
}

/** The config's sections, in one place: read, write and the route all use it. */
export const VOICE_SECTIONS = Object.freeze(['input', 'wake', 'endpoint', 'output', 'capture', 'routing', 'terminal', 'desk']);

/**
 * Selectable background transcription engines. Every id maps to a GGUF that
 * really exists under `handy-computer/` on the HF hub (verified 2026-07-30) --
 * an id outside this list fails LOUD in the worker, so accepting one here would
 * only move the failure somewhere less legible.
 */
export const CAPTURE_MODELS = Object.freeze([
  'whisper-large-v3-turbo-q8',    // default: best accuracy per second measured here
  'whisper-large-v3-q8',
  'canary-1b-v2-q8',
  'qwen3-asr-1.7b-q8',
  'parakeet-tdt-0.6b-v3-q8',      // fastest; the fallback if the pool cannot keep up
]);

/**
 * The live-STT compute devices a user may choose. 'cpu' first: it is the
 * shipped default. Distinct from `capture.device` ON PURPOSE -- that setting
 * names concrete background workers (both/vulkan1/cpu/vulkan0) because the
 * capture pool schedules across devices; this one is a two-value intent for
 * the ONE live worker, and storing an index here is the trap it exists to
 * avoid.
 */
export const STT_DEVICES = Object.freeze(['cpu', 'gpu']);

/**
 * Map the stored intent to the STT_BACKEND value stt-worker.py understands
 * ('cpu', or 'auto' = Vulkan if present, else CPU -- the worker resolves the
 * device, so no Vulkan index is ever stored). FAILS CLOSED to 'cpu':
 * readVoiceConfig does not validate, so a hand-edited voice.json reaches this
 * with anything at all, and an unrecognised value must not select the GPU
 * (the resolveSystemPasteMode posture).
 * @param {string|null|undefined} sttDevice
 * @returns {'cpu'|'auto'}
 */
export function resolveSttBackend(sttDevice) {
  return sttDevice === 'gpu' ? 'auto' : 'cpu';
}

/**
 * The end-of-turn policies, in one place.
 *
 * HAND-MIRRORED by `ENDPOINT_MODES` in the client's lib/voiceSessionMachine.ts,
 * which is where the reducer branches on them and which cannot import this file
 * (it sits outside the Vite root). `voiceSessionMachine.drift.test.ts` imports
 * both and fails if they ever disagree -- a mode this list accepted and the
 * reducer did not would be a setting that silently does nothing.
 */
export const WAKE_ENGINES = Object.freeze(['sherpa', 'openwakeword']);

export const ENDPOINT_MODES = Object.freeze(['vad', 'smartturn', 'endword']);

/**
 * WHERE a finished turn goes -- deliberately NOT a fourth ENDPOINT_MODES value.
 *
 * `endpoint.mode` answers "how does a turn end"; this answers "where does it
 * go", and the two compose (a routed turn can end by silence, by smart turn or
 * by end phrase). Collapsing two independent dimensions into one field is the
 * mistake `useVoiceSession`'s mode/sink pair exists to avoid -- doing it there
 * would have deleted dictation.
 *
 * 'single' is the whole of today's behavior: one wake word, one destination.
 */
export const ROUTING_MODES = Object.freeze(['single', 'multi']);

/** The cue stages that carry SPOKEN lines. See the design doc, section C. */
export const ROUTING_CUE_STAGES = Object.freeze([
  'sent',
  // The terminal four: typed (terminal), ran (terminalRun), stopped
  // (terminalStop), terminalSwitched (terminalSelect). terminalRead has no
  // stage -- the read-back content IS the audio.
  'typed',
  'ran',
  'stopped',
  'terminalSwitched',
  'terminalShown',
  // A FALLBACK delivery gets its own stage rather than reusing 'sent', and the
  // distinct wording is the design's only answer to the hazard that comes with
  // `unaddressed: 'current'`: a misheard head phrase now DELIVERS instead of
  // cancelling, so a misroute must never sound like an addressed send. It is
  // detection, not prevention -- there is no undo.
  'sentFallback',
  // A `view` action fired: the window moved and NOTHING was sent. Spoken rather
  // than silent because an action whose success is "nothing happened" is
  // otherwise indistinguishable from a turn that died.
  'switched',
  // A `dictate` action fired: the payload went to the composer and the
  // clipboard. It names no agent, so its line is rendered ONCE and shared.
  'captured',
  'cancelled',
  'replyFinished',
]);

const ENUMS = {
  'output.autoplayMode': ['live', 'final'],
  // These spellings are LOAD-BEARING: they are what useSttSettings already
  // persists in localStorage and what useSTT/VoiceInput consume. Inventing new
  // ones server-side would silently reset every user's settings on migration.
  'input.defaultMode': ['dictation', 'auto-send'],
  'input.vadMode': ['auto', 'push-to-talk'],
  'input.sttDevice': STT_DEVICES,
  'endpoint.mode': ENDPOINT_MODES,
  // The SAME three spellings, deliberately: one vocabulary for "how does a turn
  // end", two surfaces that may answer it differently. A separate enum here
  // would be a second copy of the list to drift from the reducer's.
  'wake.endpoint': ENDPOINT_MODES,
  'wake.engine': WAKE_ENGINES,
  // Derived from the ONE engine table, so a new engine needs no edit here.
  'output.backend': ['browser', ...Object.keys(SERVER_TTS_ENGINES)],
  'output.pocketVoice': POCKET_VOICES,
  'capture.sources': ['mic', 'system', 'both'],
  // 'both' runs the two-worker pool (iGPU + CPU). vulkan0 is the 1080 Ti and is
  // permitted but contends with Phoenix streaming and kokoro.
  'capture.device': ['both', 'vulkan1', 'cpu', 'vulkan0'],
  'capture.model': CAPTURE_MODELS,
  'desk.cues': DESK_CUES,
  'desk.stop': DESK_STOP_MODES,
  'desk.output': DESK_OUTPUTS,
  // `hold` is refused with its own message in validateSection, before this.
  'desk.headsetStop': DESK_STOP_MODES.filter((m) => m !== 'hold'),
  'desk.headsetOutput': DESK_OUTPUTS,
  // A key binding like `hotkey`, so every stop mode `stop` allows, hold included.
  'desk.chatStop': DESK_STOP_MODES,
  'desk.chatOutput': DESK_OUTPUTS,
  'desk.chatConversation': DESK_CHAT_CONVERSATIONS,
};

/** Numeric fields: [min, max]. */
const RANGES = {
  'input.preRecordingBufferMs': [0, 2000],
  'input.silenceAfterSpeechMs': [200, 3000],
  'input.vadSensitivity': [0, 100],
  'wake.threshold': [0, 1],
  'endpoint.threshold': [0, 1],
  'endpoint.maxWaitMs': [1000, 30000],
  // The FLOOR is the point: it sits above maxWaitMs's whole range, so the
  // long-form ceiling can never be set to the conversational one by accident.
  'endpoint.maxTurnMs': [60000, 1800000],
  'output.speed': [0.5, 2.0],
  'output.volume': [0, 100],
  'capture.windowSec': [15, 300],
  'capture.transcribePeriodMin': [1, 60],
  'capture.retentionDays': [1, 365],
  'capture.maxLiveLanes': [1, 8],
  'capture.diskCeilingGb': [5, 500],
  // Read-back bounds. Floors keep the feature audible (a 1-line read is a
  // beep with words); ceilings keep it listenable (60 lines is already a
  // couple of minutes aloud).
  'terminal.readLines': [3, 60],
  'terminal.readMaxChars': [200, 4000],
  'desk.prerollMs': [0, 2000],
  'desk.maxSeconds': [10, 600],
  'desk.silenceMs': [500, 5000],
};

/**
 * Fields that name something, where `null` means "nothing". Kept apart from the
 * strings validated by an enum: the value is an id minted elsewhere (the capture
 * device registry), so this file can check its SHAPE and nothing more.
 */
const NULLABLE_NAMES = ['wake.listener'];

/**
 * Fields holding a list of non-empty strings. EMPTY IS REFUSED: an empty phrase
 * list matches nothing, so endword would have no way to end a turn at all except
 * the five-minute ceiling -- a setting that silently disables the feature it
 * belongs to.
 */
const STRING_LISTS = ['endpoint.phrases'];

/**
 * Lists with a stricter per-item rule than "non-empty string". `wake.phrases` is
 * spelled into a keyword spotter's dictionary, so only letters, spaces and
 * apostrophes can ever be looked up; anything else would load as a dictionary
 * miss at the next arm instead of a refusal here.
 */
const PHRASE_LIST_RULES = {
  'wake.phrases': { max: 10, maxLen: 40, pattern: /^[A-Za-z' ]+$/ },
};

/** Stored form of a wake phrase: trimmed, lower-cased, single-spaced. */
const normalizeWakePhrase = (p) => p.trim().toLowerCase().replace(/\s+/g, ' ');

const BOOLEANS = [
  'input.noiseSuppression', 'input.echoCancellation', 'input.autoGainControl',
  'wake.bargeIn', 'wake.quickRearm', 'output.autoplay', 'output.enabled',
  'terminal.earlyStop', 'terminal.speakCommand', 'desk.enabled', 'desk.headsetEnabled', 'desk.chatEnabled',
  // `wake.enabled` was here until 2026-08-18 and is GONE: a boolean is one copy
  // per device, so it could express "two devices are listening" and that state
  // destroyed both turns. `wake.listener` names the ONE device instead. A stored
  // file may still carry the old key; it merges through and is ignored.
  // `capture.echoCancellation` was here and is GONE. It was read by nothing --
  // openMic hardcoded the value -- and `capture.audio.echoCancellation` now
  // carries it, with the opposite default for the reason recorded there. A
  // stored voice.json may still hold the old key; it merges through and is
  // ignored, which is harmless and cheaper than a migration.
];

export function filePath(configDir) {
  return path.join(configDir, 'voice.json');
}

/**
 * Pure language -> STT model mapping. Falsy or an 'en*' locale (case-insensitive)
 * selects the English model; any other non-empty locale selects the
 * multilingual model.
 * @param {string} [language]
 * @returns {string}
 */
export function resolveSttModel(language) {
  if (!language || String(language).toLowerCase().startsWith('en')) {
    return ENGLISH_MODEL;
  }
  return MULTILINGUAL_MODEL;
}

/** Validate one section of a patch against the enum/range/boolean rules. */
/**
 * SHAPE checks for the routing section, plus the cue lint.
 *
 * Semantic checks that need the WHOLE config (an empty roster under multi
 * mode, phrase collisions, a call phrase containing an end phrase) are NOT
 * here -- they live in validateRoutingCoherence, which runs on the merged
 * object. Either half of those collisions can arrive in a patch of its own, so
 * validating the patch alone is a hole.
 */
function validateRoutingSection(values) {
  const { mode, unaddressed, systemPaste, agents, cues } = values;

  if (mode !== undefined && !ROUTING_MODES.includes(mode)) {
    throw new Error(`mode must be one of: ${ROUTING_MODES.join(', ')}`);
  }

  if (unaddressed !== undefined && !UNADDRESSED_MODES.includes(unaddressed)) {
    throw new Error(`unaddressed must be one of: ${UNADDRESSED_MODES.join(', ')}`);
  }

  // A plain enum check, so it belongs here rather than in the coherence pass:
  // it needs no second value to agree with. REFUSED, never coerced -- read as
  // 'off' a typo would be a feature that silently does nothing, and read as
  // anything else it would be keystrokes nobody asked for.
  if (systemPaste !== undefined && !SYSTEM_PASTE_MODES.includes(systemPaste)) {
    throw new Error(`systemPaste must be one of: ${SYSTEM_PASTE_MODES.join(', ')}`);
  }

  if (agents !== undefined) {
    if (!Array.isArray(agents)) throw new Error('agents must be an array');
    for (const entry of agents) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('each agent must be an object with phrase and workspaceId');
      }
      if (typeof entry.phrase !== 'string' || !entry.phrase.trim()) {
        throw new Error('each agent needs a non-empty phrase');
      }
      // Other spellings of the phrase (the transcriber's V for a W). Each one is
      // matched exactly like the phrase, so it is held to the same rules here
      // and in the coherence pass below.
      if (entry.aliases !== undefined) {
        if (!Array.isArray(entry.aliases)
          || entry.aliases.some((al) => typeof al !== 'string' || !al.trim())) {
          throw new Error(`aliases of "${entry.phrase}" must be an array of non-empty strings`);
        }
      }
      if (entry.action !== undefined && !ACTION_TYPES.includes(entry.action)) {
        throw new Error(`action must be one of: ${ACTION_TYPES.join(', ')}`);
      }
      // ABSENCE MEANS ROUTE. The live roster's rows carry no action field and
      // they are exactly the records that must keep working unedited, so the
      // default is decided here rather than left to the reader.
      const action = entry.action === undefined ? 'route' : entry.action;
      if (!actionNamesWorkspace(action)) {
        // REFUSED, not ignored. A dictate or terminal row sends to no agent,
        // so a workspaceId on one means the author believed something that is
        // not true about where their words will go -- and a silently ignored
        // field is how they keep believing it. The rule is asked of
        // voice-routing.js, the same function the resolver asks, so the
        // validator and the matcher cannot disagree about which rows name one.
        if (entry.workspaceId !== undefined) {
          throw new Error(`a "${action}" action names no agent and must not carry a workspaceId`);
        }
      } else if (typeof entry.workspaceId !== 'string' || !entry.workspaceId.trim()) {
        throw new Error(`a "${action}" action needs a non-empty workspaceId`);
      }
    }
  }

  if (cues !== undefined) {
    if (typeof cues !== 'object' || cues === null || Array.isArray(cues)) {
      throw new Error('cues must be an object');
    }
    for (const [stage, lines] of Object.entries(cues)) {
      if (!ROUTING_CUE_STAGES.includes(stage)) {
        throw new Error(`unknown cue stage "${stage}"; expected one of: ${ROUTING_CUE_STAGES.join(', ')}`);
      }
      if (!Array.isArray(lines)) throw new Error(`cues.${stage} must be an array`);
      // Each LINE is linted in validateRoutingCoherence: its self-wake refusal
      // depends on the configured wake words, which this patch may not carry.
    }
  }
}

/**
 * Desk rules about two values agreeing, on the EFFECTIVE config for the same
 * reason as validateRoutingCoherence below. With the headset on, its binding
 * owns Media Play/Pause, so `hotkey` there would be two bindings on one chord
 * -- the helper's Table refuses that at arming time, after the save looked
 * accepted. Refused here instead, whichever of the two the patch carried.
 */
function validateDeskCoherence(effective) {
  const desk = effective.desk || {};
  if (desk.headsetEnabled && parseHotkey(desk.hotkey).canonical === HEADSET_HOTKEY) {
    throw new Error(`desk.hotkey cannot be ${HEADSET_HOTKEY} while the headset button is on: the headset binding owns that key`);
  }
  // The chat key is a third binding: refused on a chord another ENABLED binding
  // already owns, for the same arming-time reason. Either side off leaves the
  // stored chord inert, so it is allowed.
  if (desk.chatEnabled) {
    const chat = parseHotkey(desk.chatHotkey).canonical;
    if (desk.enabled && chat === parseHotkey(desk.hotkey).canonical) {
      throw new Error(`desk.chatHotkey ${chat} already starts dictation; pick another chat hotkey or turn dictation off`);
    }
    if (desk.headsetEnabled && chat === HEADSET_HOTKEY) {
      throw new Error(`desk.chatHotkey ${chat} is already the headset button while it dictates; pick another chat hotkey or turn the headset off`);
    }
  }
}

/**
 * Semantic checks over the EFFECTIVE config -- the stored+patch merge with
 * every default filled in, exactly what readVoiceConfig would return.
 *
 * Every rule here is about two values agreeing, and either value can be
 * written by a patch that does not carry the other -- so this runs on the
 * merged object, never on the patch. It must be the EFFECTIVE view, not the
 * raw merge: a fresh install stores only { language, routing }, so a raw
 * `next.endpoint` is absent -- but the matcher runs against
 * VOICE_DEFAULTS.endpoint.phrases at run time, and reading absence as "no end
 * phrases" left this guard dead on every install that never wrote the
 * section. writeVoiceConfig passes `withDefaults(next)`, so an absent section
 * is unrepresentable here by construction.
 */
function validateRoutingCoherence(effective) {
  const routing = effective.routing || {};
  const agents = Array.isArray(routing.agents) ? routing.agents : [];
  // Every spoken form the owner CONFIGURED -- phrases and their aliases -- is
  // held to the duplicate and prefix rules. Derived "switch to" phrases are not
  // listed here: effectiveRoutingAgents skips any that would collide.
  const phrases = agents.flatMap((a) => [a.phrase, ...(Array.isArray(a.aliases) ? a.aliases : [])])
    .map((p) => String(p).trim().toLowerCase());

  // A mode that can never route is the unreachable-control shape this codebase
  // names as its most-repeated defect: the feature looks enabled and does
  // nothing, and every turn cancels.
  if (routing.mode === 'multi' && phrases.length === 0) {
    throw new Error('routing.mode "multi" needs at least one agent in the roster');
  }

  for (let i = 0; i < phrases.length; i++) {
    for (let j = 0; j < phrases.length; j++) {
      if (i === j) continue;
      if (phrases[i] === phrases[j] && i < j) {
        throw new Error(`duplicate call phrase "${phrases[i]}"`);
      }
      // The matcher tries phrases longest-first, so a prefix is reachable --
      // but the SPEAKER cannot tell which they addressed, and the failure is a
      // silently misrouted turn. Refuse the ambiguity at save time instead.
      if (phrases[i] !== phrases[j] && phrases[j].startsWith(`${phrases[i]} `)) {
        throw new Error(`call phrase "${phrases[i]}" is a prefix of "${phrases[j]}"`);
      }
    }
  }

  // A call phrase saying the WAKE phrase fires the detector inside the turn it
  // is meant to address: the user says "jarvis notes", the armed detector hears
  // its own name, and the turn the phrase was supposed to open is instead
  // interrupted by a second one. Refused at save time, using the SAME matcher
  // the cue lint uses (voice-cue-lint.js#wakePhraseIn) so the two cannot drift.
  // It is the PHRASE and the name, never the bare word "hey" -- that is
  // ordinary English, and refusing it is a documented past bug.
  // The vocabulary is the CONFIGURED one (voice-wake-set.js#wakePhrasesOf), so a
  // word turned off stops being refused and a word turned on starts being.
  const wakePhrases = wakePhrasesOf(effective);
  for (const phrase of phrases) {
    const wake = wakePhraseIn(phrase, wakePhrases);
    if (wake) {
      throw new Error(`call phrase "${phrase}" says the wake phrase "${wake}" -- it would wake the app`);
    }
  }

  // Every effective cue line, stored ones included: ONE definition site
  // (voice-cue-lint.js), shared with the client's cue editor -- empty line,
  // unknown placeholder, and the self-wake refusal (the full wake PHRASE,
  // punctuation-tolerant, never the bare word "hey"). Linting the stored lines
  // too is what refuses turning on a word a saved cue already says.
  for (const [stage, lines] of Object.entries(routing.cues || {})) {
    for (const line of lines) {
      const problem = cueLineError(line, wakePhrases);
      if (problem) throw new Error(`${stage} cue: ${problem}`);
    }
  }

  // A call phrase containing an end phrase would end the turn while the user is
  // still naming the agent. `effective.endpoint.phrases` is always present --
  // defaults filled -- which is the point of validating the effective view.
  const endPhrases = (Array.isArray(effective.endpoint?.phrases) ? effective.endpoint.phrases : [])
    .map((p) => String(p).trim().toLowerCase()).filter(Boolean);
  for (const phrase of phrases) {
    for (const end of endPhrases) {
      if (phrase === end || phrase.includes(end)) {
        throw new Error(`call phrase "${phrase}" contains the end phrase "${end}"`);
      }
    }
  }
}

/**
 * Wake-word rules about two values agreeing, on the EFFECTIVE config for the
 * same reason as validateRoutingCoherence: a roster save can strand a word
 * bound by an earlier save. Whether a head id is INSTALLED is not checked here
 * -- this module does no disk scan; PUT /api/voice refuses that against the
 * catalog.
 */
function validateWakeCoherence(effective) {
  const { words, engine } = effective.wake;
  const roles = Object.entries(words);
  // A detector with no general word can only open bound turns: nothing would
  // ever open an unaddressed one, and "bind" is spoken after a general word.
  if (engine === 'openwakeword' && !roles.some(([, role]) => role === 'general')) {
    throw new Error('wake.words needs at least one "general" word under the openwakeword engine');
  }
  const routing = effective.routing;
  const routeTargets = new Set((routing.agents || [])
    .filter((a) => (a.action === undefined ? 'route' : a.action) === 'route')
    .map((a) => a.workspaceId));
  for (const [id, role] of roles) {
    if (role === 'general') continue;
    if (routing.mode !== 'multi') {
      throw new Error(`wake word "${id}" is bound, which needs routing.mode "multi"`);
    }
    if (!isReservedTarget(role.workspaceId) && !routeTargets.has(role.workspaceId)) {
      throw new Error(`wake word "${id}" is bound to "${role.workspaceId}", which no route row in the roster names`);
    }
  }
}

/**
 * Shape of a `wake.words` PATCH: id -> 'general' | null (delete) | { workspaceId }.
 * Nothing else, and no extra keys on a binding -- a field the owner believes is
 * honoured and is ignored is how a config lies.
 */
function validateWakeWords(words) {
  if (!words || typeof words !== 'object' || Array.isArray(words)) {
    throw new Error('wake.words must be an object of head id -> role');
  }
  for (const [id, role] of Object.entries(words)) {
    if (!WAKE_HEAD_ID_RE.test(id)) {
      throw new Error(`wake.words key "${id}" is not a head id (${WAKE_HEAD_ID_RE})`);
    }
    if (role === null || role === 'general') continue;
    const bound = role && typeof role === 'object' && !Array.isArray(role)
      && Object.keys(role).length === 1
      && typeof role.workspaceId === 'string' && role.workspaceId.trim();
    if (!bound) {
      throw new Error(`wake.words.${id} must be "general", null, or { workspaceId }, got ${JSON.stringify(role)}`);
    }
  }
}

function validateSection(section, values) {
  if (section === 'routing' && values) {
    validateRoutingSection(values);
    return;
  }
  for (const [key, value] of Object.entries(values || {})) {
    if (value === undefined) continue;
    const dotted = `${section}.${key}`;
    // The one NESTED block. Its rules live with the defaults so that the shared
    // floor here and a per-device override are checked against the same thing.
    if (dotted === 'capture.audio') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('audio must be an object');
      }
      validateCaptureAudio(value);
      continue;
    }
    // `null` is a VALUE here, not an absence: it is how the listening device
    // hands the wake lease back, so it must reach this check rather than being
    // skipped with `undefined` above.
    // The chord grammar and the bare-safe rule live with the key table; this
    // only asks it. A refused chord is a 400 naming why, never a stored key
    // that the helper would then refuse at arming time.
    if (dotted === 'desk.hotkey' || dotted === 'desk.chatHotkey') {
      parseHotkey(value);
      continue;
    }
    // `null` here is a VALUE (the patch shape, not the word's role), so it must
    // reach this check rather than the `undefined` skip above.
    if (dotted === 'wake.words') {
      validateWakeWords(value);
      continue;
    }
    if (dotted === 'desk.chatTarget') {
      parseDeskChatTarget(value);
      continue;
    }
    // Hold-to-talk on the headset is MEASURED unsafe, not merely unusual: a
    // fast double tap over RDP lost its second key-up (probe 2026-10-21), and a
    // suppressed key cannot be polled, so the capture would run to the ceiling.
    if (dotted === 'desk.headsetStop' && value === 'hold') {
      throw new Error('headsetStop cannot be "hold": the headset button key-up is lost on a fast double tap over RDP (measured), so a hold would never end; use toggle, silence, endword or smartturn');
    }
    if (NULLABLE_NAMES.includes(dotted)) {
      if (value !== null && (typeof value !== 'string' || !value.trim())) {
        throw new Error(`${key} must be a device id or null`);
      }
      continue;
    }
    if (PHRASE_LIST_RULES[dotted]) {
      const { max, maxLen, pattern } = PHRASE_LIST_RULES[dotted];
      if (!Array.isArray(value) || value.length < 1 || value.length > max) {
        throw new Error(`${dotted} must be a list of 1 to ${max} phrases, got ${JSON.stringify(value)}`);
      }
      for (const item of value) {
        const text = typeof item === 'string' ? item.trim() : '';
        if (!text || text.length > maxLen || !pattern.test(text)) {
          throw new Error(`${dotted} entry ${JSON.stringify(item)} must be 1 to ${maxLen} characters of letters, spaces and apostrophes`);
        }
      }
      continue;
    }
    if (STRING_LISTS.includes(dotted)) {
      if (!Array.isArray(value) || value.length === 0
          || value.some((item) => typeof item !== 'string' || !item.trim())) {
        throw new Error(`${key} must be a non-empty list of non-empty strings`);
      }
      continue;
    }
    if (ENUMS[dotted] && !ENUMS[dotted].includes(value)) {
      throw new Error(`${key} must be one of: ${ENUMS[dotted].join(', ')}`);
    }
    if (RANGES[dotted]) {
      const [min, max] = RANGES[dotted];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${key} must be a number between ${min} and ${max}`);
      }
    }
    if (BOOLEANS.includes(dotted) && typeof value !== 'boolean') {
      throw new Error(`${key} must be a boolean`);
    }
  }
}

/**
 * The ONE definition of what a stored object MEANS: every default filled in,
 * nested blocks included. Both readers use it -- readVoiceConfig on the file,
 * and writeVoiceConfig's coherence pass on the stored+patch merge -- so a
 * semantic check can never again read an absent section as "no values" while
 * the matcher reads it as the defaults.
 * @param {object} stored
 */
function withDefaults(stored) {
  const language =
    typeof stored.language === 'string' && stored.language.trim()
      ? stored.language
      : DEFAULT_LANGUAGE;

  const out = { language };
  for (const section of VOICE_SECTIONS) {
    out[section] = { ...VOICE_DEFAULTS[section], ...(stored[section] || {}) };
  }
  // `capture.audio` is the one NESTED block, and the section spread above is
  // shallow -- so a stored file holding only the keys that differ would
  // otherwise read back as ONLY those keys, and every other setting would
  // arrive undefined at the recorder.
  out.capture.audio = { ...CAPTURE_AUDIO_DEFAULTS, ...(stored.capture?.audio || {}) };
  // `routing.cues` is nested for the same reason `capture.audio` is: the
  // section spread above is shallow, so a stored file holding only the stages
  // the user wrote would read back missing the others.
  out.routing.cues = { ...VOICE_DEFAULTS.routing.cues, ...(stored.routing?.cues || {}) };
  return out;
}

/**
 * Read the full voice config, filling in defaults for anything absent. Safe on a
 * legacy file that only carried { language }.
 * @param {string} configDir
 */
export function readVoiceConfig(configDir) {
  const stored = readJsonFile(filePath(configDir), {}) || {};
  return withDefaults(stored);
}

/**
 * Merge a patch into the stored config and persist it.
 * @param {string} configDir
 * @param {object} patch - any subset of { language, input, wake, endpoint, output }
 * @returns {object} the full config as now stored
 */
export function writeVoiceConfig(configDir, patch) {
  const p = patch || {};

  if (p.language !== undefined) {
    if (typeof p.language !== 'string' || !p.language.trim()) {
      throw new Error('language must be a non-empty string');
    }
  }
  for (const section of VOICE_SECTIONS) {
    validateSection(section, p[section]);
  }

  // Merge over what is on disk, preserving unknown keys (forward compatibility).
  const stored = readJsonFile(filePath(configDir), {}) || {};
  const next = { ...stored };
  if (p.language !== undefined) next.language = p.language;
  else if (typeof next.language !== 'string' || !next.language.trim()) next.language = DEFAULT_LANGUAGE;

  for (const section of VOICE_SECTIONS) {
    if (p[section]) {
      next[section] = { ...VOICE_DEFAULTS[section], ...(stored[section] || {}), ...p[section] };
    }
  }
  // The nested block again: the spread above would REPLACE the whole audio
  // object with whatever the patch carried, so saving one field would silently
  // reset the other five.
  if (p.capture?.audio) {
    next.capture.audio = {
      ...CAPTURE_AUDIO_DEFAULTS,
      ...(stored.capture?.audio || {}),
      ...p.capture.audio,
    };
  }
  if (p.routing?.cues) {
    next.routing.cues = {
      ...VOICE_DEFAULTS.routing.cues,
      ...(stored.routing?.cues || {}),
      ...p.routing.cues,
    };
  }
  // Stored CANONICAL ("Ctrl+Space" -> "ctrl+space"), so the page reads back
  // exactly the chord the helper was armed with.
  if (p.desk?.hotkey !== undefined) next.desk.hotkey = parseHotkey(p.desk.hotkey).canonical;
  if (p.desk?.chatHotkey !== undefined) next.desk.chatHotkey = parseHotkey(p.desk.chatHotkey).canonical;
  if (p.wake?.phrases !== undefined) next.wake.phrases = p.wake.phrases.map(normalizeWakePhrase);
  // PER KEY, so binding one word does not unload the others; `null` deletes the
  // key (that word off). The base is what is stored, or the default set when
  // nothing is -- absence MEANS the default, so it is what a patch extends.
  if (p.wake?.words !== undefined) {
    next.wake.words = mergeWakeWords(stored.wake?.words, p.wake.words);
  }
  // Phrases are STORED in the form the matcher matches. Storing "Agent Work"
  // would look accepted in the panel and never fire -- the same rule, and the
  // same reason, as endpoint.phrases.
  if (next.routing && Array.isArray(next.routing.agents)) {
    next.routing.agents = next.routing.agents.map((a) => ({
      ...a,
      phrase: String(a.phrase).trim().toLowerCase(),
      ...(Array.isArray(a.aliases) ? { aliases: a.aliases.map((al) => String(al).trim().toLowerCase()) } : {}),
    }));
  }

  // Coherence runs on the EFFECTIVE view of the merge -- the same defaults
  // readVoiceConfig fills in -- so a section the file never stored is checked
  // against what the matcher will actually use, not against an empty list.
  const effective = withDefaults(next);
  validateRoutingCoherence(effective);
  validateWakeCoherence(effective);
  validateDeskCoherence(effective);

  ensureDir(configDir);
  atomicWrite(filePath(configDir), JSON.stringify(next, null, 2));
  return readVoiceConfig(configDir);
}
