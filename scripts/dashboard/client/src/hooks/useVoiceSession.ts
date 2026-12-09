/**
 * useVoiceSession -- the ONE capture hook. Every microphone in the app runs
 * through it: the chat composer, the workspace agent lane, the space dock and
 * Live Assist. The hands-free wake agent is not a separate surface either -- it
 * is this hook in `wake` mode, driven by `useWakeAgent` on the VISIBLE chat
 * socket (Phase 4d), not a second hidden connection of its own.
 *
 * It is the IO half of a two-part design. The policy -- when a turn ends -- is a
 * pure reducer in `lib/voiceSessionMachine.ts`, testable without a browser. This
 * file owns the real world the reducer describes: the microphone
 * (useAudioSession), the end-of-speech detector (useVad), the wake-word detector
 * (lib/wakeWord or lib/sherpaWake, chosen by `wakeEngine`), the socket, and the timers.
 *
 * Two dimensions, deliberately independent:
 *
 *   mode  -- how capture is driven: 'ptt' (hold the mic), 'direct' (press once
 *            and keep listening, each pause ending a phrase) or 'wake' (the wake
 *            word gates capture, and every turn re-arms it).
 *   sink  -- where a finished transcript GOES: 'dictate' types it into the
 *            composer for the user to edit, 'turn' sends it as a conversational
 *            turn. These are genuinely different jobs, and collapsing them is
 *            how a rewrite deletes dictation by accident.
 *
 * The guards, each of which exists because of a real bug:
 *
 *   - TURN ATTRIBUTION. `sttResult` and `turnVerdict` are shared socket state
 *     that every mounted instance sees, and two sessions can share one socket.
 *     A session consumes a result only when its turn id matches ONE OF the turns
 *     it opened (see ownsTurn and ownedTurnsRef -- matching only the turn open
 *     right now is what made continuous dictation deliver nothing); an
 *     unattributed result falls back to the state check below. Without it one
 *     surface's dictation gets auto-sent by another.
 *   - SESSION OWNERSHIP. A session that is 'idle' never consumes a result at all.
 *   - RECONNECT RE-ARM. A server restart tears down the server-side stream; the
 *     client goes on "listening" into nothing unless it re-sends the start.
 *   - THE DEFERRED FINAL. After stop() the transcript is still in flight, so the
 *     session stays alive to receive it, with a timeout so it cannot hang there.
 *   - AUDIO CONTAINMENT (wake mode). While armed, frames go to the wake detector
 *     and NOWHERE else; outbound audio is gated on actually capturing. See
 *     handleAudioData -- it is the line that keeps speech on the machine until
 *     the user addresses the app.
 *   - ONE CAPTURE PER SOCKET. The connection has exactly ONE server-side STT
 *     stream, and since Phase 4d two sessions share the chat socket. A session
 *     must hold the socket's `captureClaim` before it opens a turn, and it
 *     releases it the moment it stops owning one. Without this the wake agent
 *     and the composer streamed into the same server stream and the spoken
 *     command was typed into the composer. See lib/captureClaim.ts.
 *   - NO SELF-WAKE (wake mode). The microphone stays open while the agent
 *     answers, so the detector is held OFF for the whole 'speaking' state and
 *     only re-arms after the consumer reports the answer finished (or the
 *     reply-wait backstop fires). Without this the app woke on its own voice.
 *     ONE exception, and only where the user switched it on: with barge-in the
 *     detector IS fed through the reply, under the stricter gate in
 *     wakeFiredUnderGate, so the wake word alone can interrupt it.
 */
import { useState, useRef, useCallback, useEffect, type RefObject } from 'react';
import { useAudioSession } from './useAudioSession';
import { useVad } from './useVad';
import { resampleSinc, float32ToPcm16, TARGET_SAMPLE_RATE } from '../lib/audio-utils';
import {
  voiceInitialState, voiceReduce, WATCHDOG_CLOSE_REASONS, ABSOLUTE_MAX_TURN_MS,
  type VoiceMachineConfig, type VoiceMachineState, type VoiceEvent, type VoiceEffect,
  type VoiceMode, type EndpointMode, type VoiceState, type VoiceCloseReason,
} from '../lib/voiceSessionMachine';
import { nextVoiceTurnId, type TurnVerdict, type VoicePeek } from '../lib/voiceTurn';
import {
  finalizeRoutedTranscript,
  hasDeliverableTurn,
  effectiveRoutingAgents,
  type VoiceRoutingConfig, type VoiceRoutedAction, type VoiceWakeBinding,
} from '../lib/voiceRouting';
import {
  BUILTIN_WAKE_HEADS, loadedWakeHeads, leadInWordsOf, wakeRole,
  type WakeHead, type WakeWords,
} from '../lib/voiceWakeSet';
import { bindingTargetPhrase } from './wakeTurnDelivery';
import { VOICE_ENDPOINT_DEFAULTS, VOICE_WAKE_DEFAULTS } from '../lib/voiceDefaults';
import type { WakeEngine } from '../lib/api/voice';
import type { CaptureClaim } from '../lib/captureClaim';
import { voiceLog, voiceCaller } from '../lib/voiceLog';
import {
  loadWakeWordDetector, WAKE_WORD_MODEL_URLS,
  type WakeWordDetector, type WakeResult,
} from '../lib/wakeWord';
import { loadSherpaWakeDetector } from '../lib/sherpaWake';
import { beep, offlineCue } from '../lib/chime';
import { stopAllSpeech } from '../lib/tts-event-source';

export type { VoiceMode, EndpointMode } from '../lib/voiceSessionMachine';

/** Where a finished transcript goes. */
export type VoiceSink = 'dictate' | 'turn';

/** What the mic button shows. */
export type VoiceStatus = 'idle' | 'loading' | 'listening' | 'error';

/** The voice surface of a chat/workspace/live-assist socket. */
export interface VoiceSocket {
  startStt: (config?: {
    model?: string; language?: string; vadMode?: string; initialBufferMs?: number;
    /** Which client session owns this turn; echoed back on every result. */
    turnId?: number | null;
  }) => void;
  /** Close the open stream. `turnId` names the turn being closed, so a stop
   *  the server has no stream for is answered with a `no_stream` final FOR
   *  THAT TURN (2026-10-08) instead of for whatever it saw last. */
  stopStt: (opts?: { turnId?: number | null }) => void;
  sendAudioBinary: (buffer: ArrayBuffer) => void;
  /** Live partial text plus the turn it belongs to. Attributed for the same
   *  reason the transcript is: two sessions can share this socket. */
  sttPeek: VoicePeek;
  /**
   * `turnId` is the server echoing back which session opened the turn.
   *
   * `reason` is OPTIONAL and means the server can SAY why a final came back with
   * no text. Absent means "no reason given", never an error: every socket that
   * predates the field, and every ordinary successful final, simply omits it.
   *
   * ABSENT (undefined) means finals never reach this hook -- Live Assist
   * delivers them server-side -- so a closed turn settles at once instead of
   * waiting FINAL_MAX_WAIT_MS for one that cannot come. `null` means "none yet".
   */
  sttResult?: {
    text: string; chunkId: string; timestamp: string;
    turnId?: number | null; reason?: string;
  } | null;
  /** Live socket state. A false -> true edge while capturing means re-arm. */
  isConnected?: boolean;
  /** Ask whether the utterance so far sounds finished (Smart Turn). */
  checkTurn?: (id: number) => void;
  /** The answer to the most recent `checkTurn`. */
  turnVerdict?: TurnVerdict | null;
  /**
   * The server's ack of `startStt` (`stt_accepted`), a NEW object per message.
   * ABSENT means the socket never acks (Live Assist predating the field): the
   * session then streams immediately, as it always did.
   */
  sttAccepted?: { turnId: number | null; at: number } | null;
  /**
   * The server's `stt_error`, a NEW object per message, carrying the turn it
   * failed. Same shape and plumbing as `sttAccepted`. It ends the final wait for
   * that turn early: the server's finalize watchdog answers with this when it
   * kills a wedged worker. ABSENT means the socket does not report it, and the
   * wait then runs to FINAL_MAX_WAIT_MS.
   */
  sttError?: { turnId: number | null; message: string; at: number } | null;
  /**
   * Arbitrates the connection's ONE server-side STT stream between the capture
   * sessions riding this socket. Absent means the socket is asserting it has
   * exactly one capture session (Live Assist, the workspace agent lane), and the
   * session then behaves as it always did.
   */
  captureClaim?: CaptureClaim;
}

export interface TranscriptMeta {
  chunkId: string;
  timestamp: string;
  /**
   * Multi-mode wake routing: the table row this turn ADDRESSED -- what to do
   * (route / view / dictate) and, for the first two, where. Resolved from the
   * final transcript by the shared finalize helper. Null on every unaddressed
   * turn (single mode, routing absent, non-wake surfaces, and an unmatched
   * multi turn under the 'current' policy, where the delivery layer picks the
   * destination because only it knows what is displayed).
   *
   * The consumer ACTS on it; this hook only resolves it.
   */
  action?: VoiceRoutedAction | null;
}

export interface UseVoiceSessionOptions {
  /** Null on a surface with no voice transport; start() then fails loudly. */
  socket: VoiceSocket | null;
  mode: VoiceMode;
  sink: VoiceSink;
  language?: string;
  /** Server-side STT model id; derived from the language by the server. */
  sttModel?: string;
  /** 'vad' = the detector's own end-of-speech; 'smartturn' = ask the server;
   *  'endword' = nothing is sent until the user SAYS a phrase and pauses. */
  endpoint?: EndpointMode;
  /** How often to re-ask while the silence continues (smartturn). */
  recheckMs?: number;
  /** Hard cap on a pause, so a turn always ends (smartturn). */
  maxWaitMs?: number;
  /** endword: the phrases that end a turn, longest match winning. */
  endPhrases?: readonly string[];
  /** endword: how long one turn may run before the safety net ends it. */
  endwordMaxTurnMs?: number;
  /**
   * Agent routing (voice.json `routing`). WAKE TURNS ONLY (design section 8):
   * the composer, the workspace lane and terminal dictation run this same hook,
   * and a dictation cancelled for lacking an address it was never supposed to
   * carry would delete dictation -- so outside wake mode this is ignored
   * entirely. Absent, or `mode: 'single'`, is today's behavior byte for byte.
   * In multi mode the head phrase of the FINAL transcript decides where the
   * turn goes, and a turn with no address is cancelled loudly, never guessed.
   */
  routing?: VoiceRoutingConfig;
  /**
   * Wake mode: a call phrase was heard at the head of the live partial, the
   * first time this turn. The per-agent earcon seam (rendered cues are a later
   * phase) -- one-shot per turn, non-authoritative like the addressHeard pill.
   * `workspaceId` is present only for the cue a bound wake word seeds at fire.
   */
  onAddressCue?: (phrase: string, workspaceId?: string) => void;
  /**
   * A spoken-cue boundary was reached. Fired only with NO open STT turn (here:
   * after the final settled the decision), because a spoken cue against an open
   * turn would be transcribed into the very partial the head matcher reads.
   * This phase fires only 'cancelled'; later phases add the other stages.
   */
  onCueBoundary?: (
    stage: 'cancelled',
    detail: { reason: 'no_address' | 'empty_payload' | 'watchdog_close' | 'dangling_binding' | 'uncertain_address' },
  ) => void;
  /**
   * Wake mode: the head was a roster phrase the recogniser DAMAGED (leading
   * word lost, or one word off) and core named the one route it points at
   * (`cancelled: 'uncertain_address'` with a `suggestion`, 2026-10-29). The
   * turn is NOT delivered; the consumer puts `text` UNSENT in that agent's
   * composer and says so. Absent, or with no suggestion, the words take the
   * `onDiscardedTranscript` path like a no-address turn.
   */
  onUncertainAddress?: (text: string, suggestion: VoiceRoutedAction) => void;
  /**
   * A cancelled turn's words, preserved (owner decision 7.1): the turn is NOT
   * delivered, but the text is handed here so the consumer can seed the
   * composer -- a five-minute dictation lost to one misheard address is how a
   * feature gets switched off permanently.
   */
  onDiscardedTranscript?: (text: string) => void;
  /**
   * A NON-error notice for the user -- something went wrong and was recovered
   * without them, e.g. a dropped microphone that was re-opened. Absent means
   * the surface shows none; the voice trace records it either way.
   */
  onNotice?: (message: string) => void;
  /** Wake mode: fire threshold in [0,1]. openWakeWord only; sherpa ignores it. */
  wakeThreshold?: number;
  /** Wake mode: which detector listens. Absent means the config default
   *  (VOICE_WAKE_DEFAULTS.engine), never "whatever was loaded last". */
  wakeEngine?: WakeEngine;
  /** Wake mode: the phrases the sherpa engine spots. Ignored by openWakeWord.
   *  Absent means the config default (VOICE_WAKE_DEFAULTS.phrases). */
  wakePhrases?: readonly string[];
  /**
   * Wake mode, openWakeWord: voice.json `wake.words` -- each head's role
   * (spec docs/plans/2026-10-25-rebindable-wake-words.md). The non-off words
   * are what the detector loads; a word's ROLE is read at FIRE time, so a
   * re-bind that keeps the loaded set rebuilds nothing. Absent means the config
   * default (`{ hey_jarvis: 'general' }`). Ignored by sherpa.
   */
  wakeWords?: WakeWords;
  /**
   * Wake mode, openWakeWord: the installed head CATALOG (GET
   * /api/voice/wake-heads). NULL means not loaded yet: the detector is NOT
   * armed -- a guessed catalog would load or omit a head that may not exist --
   * and the change to a loaded catalog re-arms through `wakeDetectorKey`.
   * Absent means the heads shipped with the code (`BUILTIN_WAKE_HEADS`), for a
   * caller with no catalog to offer. Ignored by sherpa.
   */
  wakeHeads?: readonly WakeHead[] | null;
  /** Why the catalog could not be loaded; with `wakeHeads` null it fails the
   *  arm as `Wake word unavailable: <this>`, the same surface as a model load. */
  wakeHeadsError?: string | null;
  /** Wake mode: delay before the detector is re-armed after a turn. */
  cooldownMs?: number;
  /** Wake mode: listen again ~2s after a reply instead of ~5s, by warming the
   *  detector through the cooldown. Per device; see hooks/useDeviceWakeSettings. */
  quickRearm?: boolean;
  /** Wake mode: the wake word may INTERRUPT a reply being read aloud. Per device
   *  and default off -- whether the detector false-fires on the app's own voice
   *  depends on the room. The silencing itself needs no wiring: the hook runs
   *  the reducer's `stop-speech` through `stopAllSpeech` (see runEffect). */
  bargeIn?: boolean;
  /** Wake mode: how long a woken turn may hear nothing before it is abandoned. */
  noSpeechMs?: number;
  /** Wake mode: backstop for an answer nobody reports finishing. See the
   *  'speaking' state in voiceSessionMachine and notifyReplyFinished below. */
  replyTimeoutMs?: number;
  /**
   * Wake mode: every wake-detector result, throttled by NOTHING -- it fires per
   * ~80 ms audio chunk. The consumer is expected to accumulate into refs and
   * publish on an interval; do not setState from here.
   */
  onWakeScore?: (score: number | null, fired: boolean) => void;
  preRecordingBufferMs?: number;
  silenceAfterSpeechMs?: number;
  vadSensitivity?: number;
  noiseSuppression?: boolean;
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  /**
   * How this session names itself when it holds -- or is denied -- the socket's
   * capture claim. It is the text the OTHER session shows the user, so it should
   * read as a thing that is using the microphone.
   */
  label?: string;
  /**
   * Wake mode: is the answer still being produced or spoken? Asked when the
   * reply-wait backstop fires, so a genuinely long answer extends the wait
   * instead of re-arming the detector into the app's own voice. Absent means
   * "assume not", i.e. the old unconditional behaviour.
   */
  isReplyActive?: () => boolean;
  /** sink 'dictate': insert into the composer for the user to edit. */
  onDictate: (text: string, meta?: TranscriptMeta) => void;
  /** sink 'turn': send immediately as a conversational turn. */
  onTurn: (text: string, meta?: TranscriptMeta) => void;
}

/** What a consumer can see of the microphone and the wake detector, for a
 *  diagnostics readout on a device whose console is unreachable (an iPhone). */
export interface VoiceSessionDiagnostics {
  /** The live AudioContext's rate, or null when no session is open. */
  sampleRate: number | null;
  /** 'running' / 'suspended' / iOS's non-standard 'interrupted', or null. */
  audioState: string | null;
  /** Total audio frames delivered by the microphone since mount. A delta of 0
   *  over time is the classic iOS "mic allowed but silent" failure. */
  frames: number;
  /** Whether the three wake ONNX models have actually loaded. */
  wakeModelLoaded: boolean;
}

/**
 * Is the open microphone actually delivering? 'stalled' = frames stopped while
 * the wake session is on, and a rebuild is pending (design 2026-10-08, 3.6).
 * Published so the header pill and the ambient surface can say "Mic paused --
 * reconnecting" instead of claiming to listen.
 */
export type VoiceMicState = 'ok' | 'stalled';

export interface UseVoiceSessionReturn {
  start: () => Promise<void>;
  /** Finalize. `sink` overrides the configured sink for THIS transcript only --
   *  that is the hold-to-talk gesture: release sends, even in dictation mode. */
  stop: (opts?: { sink?: VoiceSink }) => void;
  /**
   * Cancel: end without wanting the transcript.
   *
   * In WAKE mode this also RELEASES the microphone, because the session being
   * over is the whole of what "Phoenix is off" means -- see the pause
   * implementation. `keepMic` opts out for a caller that is about to start again
   * immediately (the threshold re-arm), which the reducer cannot distinguish: it
   * sees one PAUSE for both intentions.
   */
  pause: (opts?: { keepMic?: boolean }) => void;
  /**
   * Wake mode: the agent has finished answering -- generated AND spoken aloud.
   * Only the consumer knows that (it owns the conversation), and until it says so
   * the wake detector stays disarmed so the app cannot wake itself on its own
   * voice. A no-op outside the wait; the reply-wait timeout is the backstop.
   */
  notifyReplyFinished: () => void;
  isListening: boolean;
  audioLevel: number;
  /**
   * The microphone's last raw frame and its sequence number, passed straight
   * through from `useAudioSession`. `audioLevel` beside it is a scalar RMS and
   * cannot produce a wave: it says how loud, never what shape. Off until
   * setWaveCapture(true).
   */
  getWaveform: () => { data: Float32Array; seq: number };
  /** Ask the worklet for waveform frames, or stop asking. Pass-through; see
   *  `useAudioSession` for why this is off by default. */
  setWaveCapture: (enabled: boolean) => void;
  currentPeek: string;
  /**
   * endword only: the end phrase is at the tail of what has been said, so the
   * next pause ends the turn. Always false in the other modes. Surfaced so the
   * user can SEE that it heard them -- and keep talking if it did not mean it,
   * which puts this back to false.
   */
  endPhraseHeard: boolean;
  /**
   * Wake mode + multi routing: the call phrase heard in this turn's live
   * partial, for the UI pill. NON-AUTHORITATIVE -- an early positive only, never
   * what the turn is routed on (that is the final transcript's job), and null
   * again the moment the turn ends. Always null everywhere else.
   */
  addressHeard: string | null;
  /**
   * Wake mode: the lead-in words the address matcher and the final's finalize
   * read a head with. Exposed so a consumer that strips the head from a LIVE
   * partial strips it exactly as the final will. Undefined outside wake mode.
   */
  leadInWords: string[] | undefined;
  status: VoiceStatus;
  /** The capture machine's own state. `status` is what a mic BUTTON shows; this
   *  is what the session is actually doing, which a hands-free surface needs
   *  (armed / capturing / speaking are all "on" but look different). */
  voiceState: VoiceState;
  errorMessage: string | null;
  /** Wake mode: see VoiceMicState. Always 'ok' on the other surfaces. */
  micState: VoiceMicState;
  getDiagnostics: () => VoiceSessionDiagnostics;
}

/** Fallback STT model, matching the server's own default. */
const DEFAULT_STT_MODEL = 'parakeet-unified-en-0.6b';
const DEFAULT_RECHECK_MS = 450;
/** Mirrors VOICE_DEFAULTS.endpoint.maxWaitMs in scripts/core/voice-config.js. */
const DEFAULT_MAX_WAIT_MS = 6000;
/** endword's phrases, taken from the ONE client mirror of the server defaults
 *  (a drift test holds it to voice.json) rather than restated here. */
const DEFAULT_END_PHRASES: readonly string[] = VOICE_ENDPOINT_DEFAULTS.phrases;
/**
 * How long a closed turn waits for its transcript before the last words shown
 * are kept for the composer and the turn is written off.
 *
 * ABOVE the server's own 30 s finalize watchdog (`stt-service.js`
 * REQUEST_TIMEOUT_MS), so on a live link an `stt_final` or an `stt_error`
 * always lands first and this is only the backstop for a link that died. It
 * was a 5 s clock, and that is what lost 179 characters on 2026-10-08: the
 * client gave up at 15:11:58 and the server's 18.7 s finalize answered at
 * 15:12:11, into a turn nothing owned any more. In wake mode the wait costs
 * nothing audible -- the wake word stays live through it.
 */
export const FINAL_MAX_WAIT_MS = 45000;
/**
 * How many turns one session may own at once -- see ownedTurnsRef. Continuous
 * dictation has ONE turn in flight behind the open one in practice (a phrase
 * finalizes in well under the time it takes to speak the next), so this is not a
 * working depth: it is what EVICTS the ids that nothing will ever retire. A
 * SILENT phrase still mints a turn and produces no transcript to retire it, so
 * an ordinary long dictation reaches this bound and keeps evicting.
 */
const MAX_OWNED_TURNS = 8;
/** How long the microphone may take to open before the attempt is declared
 *  failed. See awaitMicOpen below for why this watchdog exists. */
const MIC_OPEN_TIMEOUT_MS = 15000;
/** How many times the reply-wait backstop may be extended while the consumer
 *  still reports the answer in progress. Bounded on purpose: see armReplyWait. */
const MAX_REPLY_WAIT_EXTENSIONS = 4;

// --- wake mode ---
/** Mirrors VOICE_DEFAULTS.wake.threshold. */
const DEFAULT_WAKE_THRESHOLD = 0.5;
/** Minimum gap between wake fires: debounces one utterance into a single wake. */
const WAKE_REFRACTORY_MS = 2000;
/** openWakeWord's own chunk size: 80 ms at 16 kHz. */
const WAKE_CHUNK_SAMPLES = 1280;
/** How many times ensureWakeDetector may re-check before giving up on matching
 *  the current threshold. Bounds a slider being dragged during a load. */
const MAX_WAKE_LOAD_PASSES = 4;
// --- barge-in (interrupting a reply with the wake word) ---------------------
/**
 * How much higher the bar sits while the app is speaking. A guess, chosen to be
 * re-tuned by ear: no test can pick it, because what the echo residual of your
 * own voice scores depends on your speaker, your room and your platform's echo
 * canceller. Too low and the app interrupts itself; too high and it will not
 * listen to you.
 */
const BARGE_IN_THRESHOLD_BOOST = 0.15;
/** Never so high that the wake word cannot realistically clear it. */
const BARGE_IN_MAX_BAR = 0.95;
/** Qualifying frames in a row before it counts. An echo residual is a spike;
 *  a spoken wake word is not. Two frames is 160 ms at the detector's chunk size. */
const BARGE_IN_MIN_FRAMES = 2;
/** The reply's first moments are ignored: that is where the echo canceller has
 *  converged least, and where the onset is loudest. */
const BARGE_IN_ONSET_GRACE_MS = 700;

/**
 * What the user is told when a turn produced words on screen -- or a reason from
 * the server -- and then no transcript at all. It names the LOSS, because what
 * shipped in its place was nothing: no chirp, no chat row, no error.
 *
 * A module-level function so the wording has ONE definition site and can be
 * asserted without mounting the hook.
 */
function lostTranscriptMessage(reason: string | undefined, kept: boolean): string {
  // The wire codes are stt-worker.py's, and they are NOT sentences. Putting
  // "no_stream" in front of the user explains nothing to the one person who
  // cannot read the source. An unrecognised code is still shown verbatim rather
  // than swallowed -- a reason we cannot phrase is better than no reason.
  const CAUSES: Record<string, string> = {
    no_stream: 'the speech recogniser had no live stream for this turn',
    not_owner: 'another microphone took the recogniser over mid-turn',
    finalize_failed: 'the speech recogniser failed to finish this turn',
  };
  const cause = reason
    ? (CAUSES[reason] ?? reason)
    : 'your words appeared but the transcript came back empty';
  // When the words the user WATCHED appear were kept, say so: "say that again"
  // would send them to repeat a paragraph that is already in the composer.
  return kept
    ? `The transcript was lost: ${cause}. Nothing was sent -- the last words shown were kept for the composer.`
    : `The transcript was lost: ${cause}. Nothing was sent -- please say that again.`;
}

/**
 * The chips for the three ways a turn's words are KEPT rather than sent, beside
 * the watchdog closes below. Each says the turn was not sent and where the words
 * went, because the user has just spoken them and needs to know they exist.
 */
const FINALIZE_FAILED_MESSAGE =
  'The recogniser failed to finish -- the last words it showed were kept for the composer';
const FINAL_EXPIRED_MESSAGE =
  'The transcript never came back -- the last words shown were kept for the composer';
const LATE_FINAL_MESSAGE =
  'The transcript arrived after the turn had ended and was NOT sent -- it was kept for the composer';
/** The non-error notice when the server has not acknowledged a turn yet. */
const ACK_PENDING_NOTICE = 'Still connecting to the server -- keep talking, nothing is lost';

/**
 * A MICROPHONE THAT STALLS WHILE NO TURN IS OPEN (design 2026-10-08, 3.6).
 * Measured: 2026-10-07 21:04:49Z the AudioContext suspended while ARMED and the
 * session sat deaf for 11.5 minutes (`mic.audio RECOVERED` at 21:16:17Z) with
 * the pill saying ON; 2026-10-08 17:53:45Z the same stall never recovered
 * before the next page load. useAudioSession's resume() every 500 ms did not
 * bring that context back, while every re-enable in the same trace opened a
 * fresh context in 20-70 ms without a gesture -- so the repair is a REBUILD
 * (release the device, open it again): the pause + start the threshold re-arm
 * uses, minus keepMic.
 *
 * The wait before each attempt, from the stall for the first and from the
 * previous attempt's failure after that. 10 s first, so the resume() retry
 * wins the common blip; three attempts, then the failed-session path (the
 * agent switches itself off naming MIC_STALL_FAILED_MESSAGE) -- a one-click
 * recovery instead of a refresh.
 */
export const MIC_STALL_REBUILD_MS = 10000;
export const MIC_STALL_REBUILD_BACKOFF_MS = [MIC_STALL_REBUILD_MS, 30000, 60000] as const;
/** A rebuild that comes due while a turn is still in flight (speaking, a final
 *  still owed) is re-checked this often instead: pausing then would forget the
 *  turn and drop its final with no trace line. Not counted as an attempt. */
const MIC_STALL_DEFER_MS = 1000;
/** The notice, and the words the pill and the ambient surface show. */
export const MIC_STALLED_NOTICE = 'Mic paused -- reconnecting';
const MIC_STALL_FAILED_MESSAGE =
  'The microphone went silent and could not be reopened -- switch it back on';

/** The score a frame must reach to interrupt a reply. */
function bargeBar(wakeThreshold: number): number {
  return Math.min(BARGE_IN_MAX_BAR, wakeThreshold + BARGE_IN_THRESHOLD_BOOST);
}

/**
 * Everything a wake detector is BUILT with, as one comparable string: the
 * engine, plus what that engine bakes in at load -- the phrases for sherpa; the
 * threshold and the LOADED HEAD SET (each non-off word's id and model URL, or
 * null while the catalog has not loaded) for openWakeWord. Each value is
 * irrelevant to the other engine, so it is left out of that engine's key:
 * moving the threshold slider must not rebuild a sherpa detector. A word's ROLE
 * is deliberately NOT in it -- roles are read at fire time -- so re-pointing a
 * bound word rebuilds nothing, while turning a word on or off does. ONE
 * definition, read by `ensureWakeDetector` (rebuild at the next arm) and
 * `useWakeAgent` (force that arm while merely armed).
 *
 * Never throws: an id the catalog lacks keys as a null URL (the load then
 * fails naming it), so a bad config cannot crash a render.
 */
export function wakeDetectorKey(
  engine: WakeEngine,
  phrases: readonly string[],
  threshold: number,
  words: WakeWords,
  catalog: readonly WakeHead[] | null,
): string {
  if (engine === 'sherpa') return JSON.stringify(['sherpa', phrases]);
  const heads = catalog === null ? null : Object.keys(words)
    .filter((id) => words[id] !== null && words[id] !== undefined)
    .sort()
    .map((id) => [id, catalog.find((h) => h.id === id)?.url ?? null]);
  return JSON.stringify(['openwakeword', threshold, heads]);
}

/** The wake chirp -- short and high, so it cannot be mistaken for the reply. */
const WAKE_CUE_HZ = 880;
const WAKE_CUE_MS = 120;
/** The softer "turn abandoned, listening again" chirp. Same two tones the
 *  previous wake agent used, so the sounds the owner learned are unchanged. */
const SOFT_CUE_HZ = 440;
const SOFT_CUE_MS = 120;

/**
 * How long a turn waits for the server's `stt_accepted` before the user is TOLD
 * -- the offline cue once, and a notice. NOT a close any more (2026-10-08). The
 * clock alone cannot tell a dead link from a stalled server, and it guessed
 * wrong: at 15:01:16Z the link was up, the server's main thread was blocked
 * 74 s, and the 3 s timeout declared the turn unreachable and discarded ~3 s of
 * the owner's speech. The heartbeat owns "the link is dead"; the ceiling owns
 * "unreachable". Exported so tests and the AGENTS.md contract name one number.
 */
export const STT_ACK_NOTICE_MS = 3000;
/**
 * Cap on the per-turn PCM replay buffer: the whole conversational ceiling of
 * 16 kHz 16-bit mono (120 s = 3.84 MB), so nothing is discarded before the
 * ceiling. It was 60 s, so a long turn replayed after a reconnect lost its head.
 */
export const TURN_PCM_BUFFER_MAX_BYTES = (ABSOLUTE_MAX_TURN_MS / 1000) * 16000 * 2;

/**
 * What the chip says after a WATCHDOG close -- one line per reason in
 * `WATCHDOG_CLOSE_REASONS`, and every one of them says the turn was NOT sent and
 * where the words went. That second half is the whole recovery surface: the user
 * has just spoken a paragraph and needs to know it still exists.
 *
 * A `default` rather than an exhaustive switch, deliberately: a watchdog reason
 * added without a line here would otherwise fail the BUILD, and the reducer
 * gaining a safety net must never be blocked on prose. The generic line is
 * correct for any watchdog, just less specific.
 */
function watchdogCloseMessage(closedBy: VoiceCloseReason): string {
  switch (closedBy) {
    case 'ceiling':
      return 'The turn ran out its time limit and was NOT sent -- the words were kept for the composer.';
    case 'noSpeechWords':
      return 'No clear speech was confirmed -- the turn was NOT sent; the words were kept for the composer.';
    case 'unreachable':
      return "Can't reach the server -- nothing was sent";
    case 'audioStall':
      return 'The microphone stopped sending audio mid-turn, so the turn was NOT sent -- what was transcribed before it stopped was kept for the composer.';
    case 'rewake':
      return 'Started over -- what you said before was kept for the composer';
    default:
      return 'The turn was closed automatically and was NOT sent -- the words were kept for the composer.';
  }
}

type TimerRef = RefObject<ReturnType<typeof setTimeout> | null>;

/** Arm a timer held in a ref, cancelling whatever it held first. Re-arming always
 *  replaces, which is how a re-check cannot end up scheduled twice for one pause. */
function armTimer(ref: TimerRef, ms: number, fire: () => void): void {
  if (ref.current) clearTimeout(ref.current);
  ref.current = setTimeout(fire, ms);
}

function cancelTimer(ref: TimerRef): void {
  if (ref.current) {
    clearTimeout(ref.current);
    ref.current = null;
  }
}

/** Per-turn records are bounded like ownedTurnsRef, and for the same reason: a
 *  long session mints a turn per phrase and nothing retires a silent one. A Map
 *  iterates in insertion order, so the first key is the oldest; re-setting a key
 *  moves it to the end. */
function rememberForTurn<V>(map: Map<number | null, V>, turnId: number | null, value: V): void {
  map.delete(turnId);
  map.set(turnId, value);
  while (map.size > MAX_OWNED_TURNS) map.delete(map.keys().next().value as number | null);
}

/** The wire spelling of a capture mode. Load-bearing: the server, the stored
 *  settings and useVad all use these exact strings. */
function wireVadMode(mode: VoiceMode): 'push-to-talk' | 'auto' {
  return mode === 'ptt' ? 'push-to-talk' : 'auto';
}

/** The states in which this session owns a server-side turn, and therefore the
 *  connection's single capture stream. 'stopping' counts: the turn is closed but
 *  its finalize is still in flight, and a competing stt_start would kill it. */
function holdsTurn(state: VoiceState): boolean {
  return state === 'capturing' || state === 'stopping';
}

/**
 * The states a successful start() lands in, and therefore the states in which a
 * microphone that has finished opening is still WANTED: 'capturing' for dictation
 * and push-to-talk, 'armed' for wake mode, which opens the mic without opening a
 * turn so the detector has something to listen to. Anything else means the
 * session ended while the mic was opening (a released hold, a mic error that
 * already reported itself) -- and testing only for 'capturing' made wake mode
 * completely inert: no recorder, so no frames, so the detector was never fed and
 * the wake word could never fire.
 *
 * NOT the same as "the mic is running": wake mode keeps it open through
 * 'speaking' and 'cooldown' too. This predicate is only about the start path.
 */
function startTookEffect(state: VoiceState): boolean {
  return state === 'capturing' || state === 'armed';
}

/**
 * Await the microphone, failing loudly if it never opens. getUserMedia and
 * AudioWorklet.addModule can both stall forever (an unanswered permission
 * prompt, a module that never loads) and neither reports it; without this the
 * button spins with no error and no way to retry, which is exactly the symptom
 * the watchdog was added for.
 *
 * The timer MUST be cleared on the winning path: a dangling reject fires 15s
 * later with nobody awaiting it, which the browser reports as an unhandled
 * rejection on every single mic press.
 */
async function awaitMicOpen(opening: Promise<void> | null): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      opening,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`The microphone did not open within ${MIC_OPEN_TIMEOUT_MS / 1000} seconds`)),
          MIC_OPEN_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function useVoiceSession({
  socket,
  mode,
  sink,
  language = 'en-US',
  sttModel = DEFAULT_STT_MODEL,
  endpoint = 'vad',
  recheckMs = DEFAULT_RECHECK_MS,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  endPhrases = DEFAULT_END_PHRASES,
  endwordMaxTurnMs,
  routing,
  onAddressCue,
  onCueBoundary,
  onDiscardedTranscript,
  onUncertainAddress,
  onNotice,
  wakeThreshold = DEFAULT_WAKE_THRESHOLD,
  wakeEngine = VOICE_WAKE_DEFAULTS.engine,
  wakePhrases = VOICE_WAKE_DEFAULTS.phrases,
  wakeWords = VOICE_WAKE_DEFAULTS.words,
  wakeHeads = BUILTIN_WAKE_HEADS,
  wakeHeadsError = null,
  cooldownMs,
  quickRearm,
  bargeIn,
  noSpeechMs,
  replyTimeoutMs,
  label,
  isReplyActive,
  onWakeScore,
  preRecordingBufferMs = 500,
  silenceAfterSpeechMs = 600,
  vadSensitivity = 50,
  noiseSuppression = true,
  echoCancellation = true,
  autoGainControl = true,
  onDictate,
  onTurn,
}: UseVoiceSessionOptions): UseVoiceSessionReturn {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [currentPeek, setCurrentPeek] = useState('');
  const [endPhraseHeard, setEndPhraseHeard] = useState(false);
  const [addressHeard, setAddressHeard] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [micState, setMicState] = useState<VoiceMicState>('ok');

  // --- latest-value refs (callbacks below are stable and read through these) ---
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const sinkRef = useRef(sink);
  sinkRef.current = sink;
  const onDictateRef = useRef(onDictate);
  onDictateRef.current = onDictate;
  const onTurnRef = useRef(onTurn);
  onTurnRef.current = onTurn;
  const onWakeScoreRef = useRef(onWakeScore);
  onWakeScoreRef.current = onWakeScore;
  const routingRef = useRef(routing);
  routingRef.current = routing;
  const onAddressCueRef = useRef(onAddressCue);
  onAddressCueRef.current = onAddressCue;
  const onCueBoundaryRef = useRef(onCueBoundary);
  onCueBoundaryRef.current = onCueBoundary;
  const onDiscardedTranscriptRef = useRef(onDiscardedTranscript);
  onDiscardedTranscriptRef.current = onDiscardedTranscript;
  const onUncertainAddressRef = useRef(onUncertainAddress);
  onUncertainAddressRef.current = onUncertainAddress;
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  /**
   * Smart Turn needs a socket that can actually ask. A surface without
   * `checkTurn` falls back to fixed-silence endpointing -- a capability check,
   * not a swallowed error: the alternative is a pause that never ends a turn,
   * i.e. dictation silently not working there.
   */
  // 'endword' passes through: it asks the server nothing, so a socket without
  // `checkTurn` is no obstacle to it.
  const effectiveEndpoint: EndpointMode =
    endpoint === 'smartturn' && typeof socket?.checkTurn !== 'function' ? 'vad' : endpoint;

  // The reducer takes a RESOLVED phrase list, never the routing config itself:
  // routing.mode stays interpreted in exactly one place per side (the shared
  // helper for the final, this line for the peek), so the reducer carries no
  // mirror of ROUTING_MODES to drift (design section 5). Wake mode only -- the
  // other surfaces must never grow an address pill.
  const callPhrases = mode === 'wake' && routing?.mode === 'multi'
    ? effectiveRoutingAgents(routing.agents).map((a) => a.phrase)
    : undefined;

  // The loaded wake words' distinctive tokens, which the head lead-in may absorb
  // (the pre-roll hands the ASR the tail of whichever word fired). ONE value for
  // the reducer's address peek and the final's finalize, so the pill and the
  // route read a sentence alike. Computed from the words alone: a trained head's
  // phrase IS its id by the naming contract, so the catalog adds nothing here,
  // and an id the catalog lacks must fail the detector load, not this render.
  // Default config: ['jarvis'], the core default -- today's reading.
  const leadInWords = mode === 'wake'
    ? leadInWordsOf({ wake: { engine: wakeEngine, phrases: wakePhrases, words: wakeWords } })
    : undefined;

  const machineConfig: VoiceMachineConfig = {
    mode, endpoint: effectiveEndpoint, recheckMs, maxWaitMs, cooldownMs, noSpeechMs, replyTimeoutMs,
    quickRearm, bargeIn, endPhrases, endwordMaxTurnMs, callPhrases, leadInWords,
  };
  const machineConfigRef = useRef<VoiceMachineConfig>(machineConfig);
  machineConfigRef.current = machineConfig;

  const machineRef = useRef<VoiceMachineState>(voiceInitialState());
  /** Read the CURRENT session state. Always call it -- never hold the value
   *  across an await, because dispatch mutates the machine underneath (which is
   *  also why reading the ref inline let TypeScript narrow a later check to
   *  something it thought was unreachable). */
  const sessionState = useCallback((): VoiceState => machineRef.current.state, []);
  const mountedRef = useRef(true);

  /** Sink for the NEXT transcript only, when stop() overrode it. */
  const pendingSinkRef = useRef<VoiceSink | null>(null);

  const recheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * endword's long-form ceiling. NOT cleared by `clear-endpoint-timers`, and that
   * is deliberate: SPEECH_START emits that effect to abandon a pending decision,
   * and it lands right after the turn that just opened armed this timer -- so
   * folding the two would disarm the ceiling on the first word of every turn.
   * A stale fire is harmless instead (the reducer ignores MAX_TURN unless it is
   * CAPTURING -- endpoint mode has nothing to do with it, in either direction:
   * every mode has armed a ceiling since 2026-08-23, and a wake turn arms one
   * whatever its mode says) and re-arming replaces it.
   */
  const maxTurnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * One FINAL_MAX_WAIT_MS deadline per closed turn still owed a transcript. Per
   * TURN, not one timer: a re-wake closes a turn and opens the next in one
   * dispatch, so the old turn's wait runs while the new turn captures, and its
   * expiry must not settle the turn that is open now.
   */
  const finalWaitTimersRef = useRef(new Map<number | null, ReturnType<typeof setTimeout>>());
  const replyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioLevelRafRef = useRef<number | null>(null);
  const micPromiseRef = useRef<Promise<void> | null>(null);
  /** Every frame the microphone has delivered. Diagnostics only: a delta of zero
   *  while recording is the iOS "allowed but silent" failure, and on a phone this
   *  counter is the only way to see it. */
  const framesRef = useRef(0);

  /**
   * The turn THIS session has open right now. The server echoes it on every
   * result, which is the only way to tell one session's transcript from another's
   * once they share a socket -- and one of those sinks sends what it receives.
   * It is also the id a reconnect must re-arm with.
   */
  const turnIdRef = useRef<number | null>(null);
  /**
   * Ack gating. The server answers `stt_start` with `stt_accepted {turnId}`
   * BEFORE its slow model load; until it does, PCM is buffered and not sent, so
   * a half-open socket (readyState OPEN, nothing arriving) cannot swallow a
   * woken turn. The buffer is kept for the whole turn so a reconnect can replay
   * it. Sockets that do not expose `sttAccepted` are not gated at all.
   */
  const turnPcmRef = useRef<ArrayBuffer[]>([]);
  const turnPcmBytesRef = useRef(0);
  const turnPcmOverflowLoggedRef = useRef(false);
  /** The CURRENT stream of the open turn is acked (reset on a reconnect re-send). */
  const sttAcceptedRef = useRef(false);
  /** The open turn has been acked AT LEAST ONCE, on any stream. A turn that
   *  reaches its ceiling without this is the one the server never heard. */
  const ackEverSeenRef = useRef(false);
  /** The turn the ack notice was already given for: once per turn, not per
   *  reconnect re-send. */
  const ackNoticedTurnRef = useRef<number | null>(null);
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Every turn this session opened that may STILL produce a result -- which is
   * more than the one open right now.
   *
   * Continuous dictation ends a phrase with `close-turn` AND `open-turn` in a
   * single dispatch, so the next id is minted before the finished phrase's
   * transcript has travelled back (the server finalizes in ~75 ms). Attributing
   * against the current id alone therefore rejected every phrase's own transcript
   * as somebody else's, and dictation delivered nothing at all while every
   * attribution test passed -- each drove ONE turn and delivered its transcript
   * while that turn was still current.
   *
   * A bounded list rather than an unbounded set because a SILENT phrase produces
   * no transcript to retire its id (the server emits a final only when there is
   * text), so a long dictation session would otherwise remember every turn it
   * ever opened.
   */
  const ownedTurnsRef = useRef<number[]>([]);

  const rememberTurn = useCallback((id: number) => {
    const owned = ownedTurnsRef.current;
    owned.push(id);
    if (owned.length > MAX_OWNED_TURNS) owned.splice(0, owned.length - MAX_OWNED_TURNS);
  }, []);

  /**
   * A result for `id` arrived, so that turn and every OLDER one are finished:
   * ids are minted in order, so nothing earlier can still be coming.
   *
   * The exception is load-bearing. The buffered STT path auto-flushes at 15
   * seconds and emits a transcript while the turn is STILL OPEN (_transcribeBuffer
   * in server/lib/stt-service.js), so retiring the open turn on its first result
   * would drop everything a long phrase said after that first flush.
   *
   * A turn still WAITING for its final is kept too: after a re-wake the new
   * turn can close and finalize before the old one's slow finalize answers, and
   * retiring the old id there would turn its transcript into "somebody else's".
   */
  const retireTurnsThrough = useCallback((id: number) => {
    ownedTurnsRef.current = ownedTurnsRef.current.filter(
      (owned) => owned > id || owned === turnIdRef.current || finalWaitTimersRef.current.has(owned),
    );
  }, []);

  /**
   * The turns of ours that actually PUT WORDS ON SCREEN, with the LAST words
   * each one showed. A turn the user watched transcribe itself, which then
   * finalizes with nothing, is a LOST transcript rather than silence -- and this
   * is the only difference between those two that the client can see. The text
   * is what is KEPT for the composer when the final never comes, fails, or
   * comes back empty (2026-10-08): "the last words it showed".
   *
   * It cannot be a single "did we see text" flag, and sawPeekRef below is exactly
   * such a flag for a different job. `stt_final` sets the cleared partial AND the
   * result in one socket message (useChatSocket), and the partial effect is
   * declared BEFORE the transcript effect -- so by the time the empty final is
   * examined, a flag would already have been reset by the clear that rode in with
   * it. Keyed by turn, it survives that. It cannot be `currentPeek` either: after
   * a re-wake that is the NEW turn's text.
   *
   * Bounded like ownedTurnsRef and for the same reason: continuous dictation
   * mints one id per phrase, and nothing here is retired by a transcript.
   */
  const lastPeekByTurnRef = useRef(new Map<number | null, string>());
  /**
   * WHY each turn was closed, written by the close-turn effect from the reason
   * the reducer put on it (design 2026-10-08, section 3.1). The finished-
   * transcript effect reads THIS, by the final's own turn id, and never the
   * machine's state: the machine holds a reason only while it sits in that one
   * turn's 'stopping', and a final can land after a re-wake opened the next
   * turn, after the wait gave up, or after a dictation phrase cycled -- which is
   * exactly where it used to be unclassifiable and dropped.
   */
  const closeReasonByTurnRef = useRef(new Map<number | null, VoiceCloseReason | null>());
  /**
   * The BOUND wake word that opened each turn (absent for a general fire),
   * recorded at `open-turn` from the state the same dispatch produced -- the
   * closeReasonByTurnRef pattern, for the same reason: the final may land after
   * a re-wake opened the next turn, so live state is the wrong turn's.
   */
  const wakeBindingByTurnRef = useRef(new Map<number | null, VoiceWakeBinding>());
  /** Turns whose final wait ENDED without a final (deadline, stt_error). A final
   *  for one of these is LATE: its turn is over, so it is kept, never sent. */
  const settledTurnsRef = useRef(new Map<number | null, true>());
  /** Turns whose words were already handed to the composer, so a second signal
   *  for the same turn (a degraded final, then its stt_error) keeps them once. */
  const keptTurnsRef = useRef(new Map<number | null, true>());

  /**
   * Forget every turn: this session is over and nothing it opened is wanted any
   * more. Necessary because the state check alone cannot say so -- a cancelled
   * turn's transcript routinely lands after the user has started the NEXT one,
   * by which time the session owns a turn again and looks entitled to it. The
   * per-turn records go with it, for the same reason: a cancelled turn's
   * partials must not make the NEXT turn's silence look like a lost transcript,
   * and a cancelled turn's final wait must not keep words the user discarded.
   */
  const forgetOwnedTurns = useCallback(() => {
    ownedTurnsRef.current = [];
    lastPeekByTurnRef.current.clear();
    closeReasonByTurnRef.current.clear();
    wakeBindingByTurnRef.current.clear();
    settledTurnsRef.current.clear();
    keptTurnsRef.current.clear();
    for (const timer of finalWaitTimersRef.current.values()) clearTimeout(timer);
    finalWaitTimersRef.current.clear();
  }, []);

  // --- ONE CAPTURE PER SOCKET ------------------------------------------------
  // The connection has exactly one server-side STT stream, and two sessions ride
  // the chat socket. This session's identity in that arbitration, and the two
  // operations over it. See lib/captureClaim.ts for why it is first-wins.
  const claimOwnerRef = useRef({});
  const claimLabel = label ?? `${mode} capture`;
  const claimLabelRef = useRef(claimLabel);
  claimLabelRef.current = claimLabel;

  /** The claim object we actually took, so a release can never be aimed at a
   *  DIFFERENT one (a socket swapped under us would otherwise leak the old claim
   *  and leave the other microphone permanently denied). */
  const heldClaimRef = useRef<CaptureClaim | null>(null);

  /**
   * Take the socket's capture claim, or report WHY not. Never falls back to
   * streaming anyway: doing that is what sent one session's speech through
   * another's turn.
   */
  const claimCapture = useCallback((): { ok: true } | { ok: false; heldBy: string } => {
    const claim = socketRef.current?.captureClaim;
    if (!claim) return { ok: true };     // single-session socket: nothing to arbitrate
    if (claim.claim(claimOwnerRef.current, claimLabelRef.current)) {
      heldClaimRef.current = claim;
      return { ok: true };
    }
    const heldBy = claim.heldBy() ?? 'another microphone';
    voiceLog('capture claim DENIED', { wanted: claimLabelRef.current, heldBy });
    return { ok: false, heldBy };
  }, []);

  const releaseCapture = useCallback(() => {
    heldClaimRef.current?.release(claimOwnerRef.current);
    heldClaimRef.current = null;
  }, []);

  // --- the start config, shared by the initial start and the reconnect re-arm ---
  // The server needs a real BCP-47 language and a real model, always: an empty
  // string flows through and lands on the wrong worker.
  const configRef = useRef({ mode, language, sttModel });
  configRef.current = { mode, language, sttModel };
  const buildStartConfig = useCallback(() => {
    const c = configRef.current;
    return {
      vadMode: wireVadMode(c.mode),
      language: c.language.trim() ? c.language : 'en',
      model: c.sttModel.trim() ? c.sttModel : DEFAULT_STT_MODEL,
    };
  }, []);

  const clearEndpointTimers = useCallback(() => {
    cancelTimer(recheckTimerRef);
    cancelTimer(maxWaitTimerRef);
  }, []);

  /** Drop EVERY pending final wait (a fresh start, an unmount). The per-turn
   *  wait for one turn is cancelled by its own final, below. */
  const clearFinalWaits = useCallback(() => {
    for (const timer of finalWaitTimersRef.current.values()) clearTimeout(timer);
    finalWaitTimersRef.current.clear();
  }, []);

  /** A settled UI: nothing in progress and no leftover partial text. */
  const showIdle = useCallback(() => {
    setStatus('idle');
    setCurrentPeek('');
  }, []);

  // --- the dispatch loop ----------------------------------------------------
  // Declared first, and behind a ref, because the callbacks below (the mic's
  // error channel, the VAD's speech events) are created before the real reducer
  // wiring exists and must still be able to reach it.
  const dispatchRef = useRef<(event: VoiceEvent) => void>(() => {});
  const dispatch = useCallback((event: VoiceEvent) => {
    dispatchRef.current(event);
  }, []);

  // --- the wake lifecycle ---------------------------------------------------
  // arm -> the wake word fires -> disarm for the turn -> cooldown -> arm again.
  // The reducer drives all four; this block is the whole of the IO behind them.
  // Deliberately declared BEFORE the microphone below, because the first thing
  // handleAudioData does is decide, from wakeGateRef, whether this frame goes to
  // the detector instead of the socket.

  /** Loaded once and reused: the three ONNX models are expensive to fetch. */
  const wakeDetectorRef = useRef<WakeWordDetector | null>(null);
  /**
   * What the wake detector is currently allowed to do. One value rather than
   * separate "fed" and "may fire" flags, because those two can express a state
   * that must never exist (firing while not being fed) and there are now three
   * real modes:
   *
   *   'off'   -- not fed at all. Frames go nowhere near it.
   *   'warm'  -- fed, never fires. The quick-re-arm cooldown: the 16 x 80 ms
   *              context refills DURING the wait instead of after it, but a fire
   *              would be the tail of the app's own reply.
   *   'armed' -- fed, fires on the detector's own verdict. Normal listening.
   *   'barge' -- fed, fires only under the STRICTER gate below. Listening through
   *              the app's own voice (barge-in), or through the user's own open
   *              turn and its final wait (re-wake, 2026-10-08) -- either way the
   *              loudest thing in the room is not the wake word, which is why
   *              the bar is raised.
   *
   * Frames reach the detector in every mode but 'off'. During capture they ALSO
   * go to the server: feeding the detector there is listening, not diverting.
   */
  type WakeGate = 'off' | 'warm' | 'armed' | 'barge';
  const wakeGateRef = useRef<WakeGate>('off');

  // --- the barge-in gate ----------------------------------------------------
  // Listening for the wake word while the loudest thing in the room is the app
  // itself. Three deliberate strictnesses, each against a different false fire:
  // a raised score bar (the echo residual scores, just lower), consecutive
  // frames (a residual is a spike, a spoken word is not), and a grace window
  // over the reply's onset (where the echo canceller has converged least).
  /** Qualifying frames seen in a row. */
  const bargeStreakRef = useRef(0);
  /** False until the onset grace has elapsed. A scheduled flag rather than a
   *  clock reading, so it is driven by the same timers everything else is. */
  const bargeReadyRef = useRef(false);
  const bargeGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The load in flight, if any. Held rather than a bare boolean so a concurrent
   *  arm can WAIT for it instead of silently doing nothing -- see ensureWakeDetector. */
  const wakeLoadRef = useRef<Promise<void> | null>(null);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Wake mode: abandons a woken turn that never hears any speech. */
  const noSpeechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeThresholdRef = useRef(wakeThreshold);
  wakeThresholdRef.current = wakeThreshold;
  const wakeEngineRef = useRef(wakeEngine);
  wakeEngineRef.current = wakeEngine;
  const wakePhrasesRef = useRef(wakePhrases);
  wakePhrasesRef.current = wakePhrases;
  /** Read at FIRE time for the fired word's role, and at build time for the set. */
  const wakeWordsRef = useRef(wakeWords);
  wakeWordsRef.current = wakeWords;
  const wakeHeadsRef = useRef(wakeHeads);
  wakeHeadsRef.current = wakeHeads;
  const wakeHeadsErrorRef = useRef(wakeHeadsError);
  wakeHeadsErrorRef.current = wakeHeadsError;
  /**
   * What the CURRENT detector was BUILT with: its `wakeDetectorKey`, its
   * engine, and (openWakeWord) the heads it loaded. Each engine bakes its
   * settings in at load (openWakeWord the threshold and head set, sherpa the
   * phrases) and reset() re-reads none of them, so a cached detector built from
   * stale settings silently ignores Settings. Comparing the key here means a
   * new engine, new phrases, a new threshold or a word turned on/off take
   * effect at the next arm, with no separate teardown path. The engine is kept
   * for the trace (a fire is logged with the engine that actually heard it);
   * the heads give a fired head its phrase and name the one head of a
   * single-head detector.
   */
  const wakeBuiltRef = useRef<{ key: string; engine: WakeEngine; heads: readonly WakeHead[] } | null>(null);
  /**
   * The last head the detector REPORTED since its context was last reset. A
   * barge/rewake fire needs several qualifying frames in a row, and only the
   * first can carry `head` -- the head then sits in its own refractory -- so
   * the streak's fire takes the head from here. Cleared with every reset.
   */
  const lastWakeHeadRef = useRef<string | null>(null);

  /**
   * Make sure a detector built from the CURRENT engine, phrases and threshold
   * exists. Returns false when it could not be built (already reported).
   *
   * Two things make this a loop rather than a straight-line await:
   *
   *  - the settings can change WHILE the models download, and they are baked
   *    into the detector at build time. The value the load FINISHED with is not
   *    the value it BUILT with, and recording the former -- which the code did --
   *    made every later comparison say "already correct", so a slider moved
   *    during the load was ignored for the life of the page;
   *  - a second arm arriving during a load must WAIT for it, not bail. Bailing
   *    (the old `if (wakeLoadingRef.current) return`) dropped that arm silently,
   *    and the debounced re-arm that carries a new setting is exactly such an
   *    arm -- so the tuning slider had two independent ways to do nothing.
   *
   * Bounded, so a slider dragged continuously cannot spin here forever; each pass
   * is a real network load, and the caller's debounce settles the value.
   */
  const ensureWakeDetector = useCallback(async (): Promise<boolean> => {
    for (let attempt = 0; attempt < MAX_WAKE_LOAD_PASSES; attempt++) {
      const engine = wakeEngineRef.current;
      const phrases = wakePhrasesRef.current;
      const threshold = wakeThresholdRef.current;
      const words = wakeWordsRef.current;
      const catalog = wakeHeadsRef.current;
      const catalogError = wakeHeadsErrorRef.current;
      const key = wakeDetectorKey(engine, phrases, threshold, words, catalog);
      if (wakeDetectorRef.current && wakeBuiltRef.current?.key === key) return true;

      const inFlight = wakeLoadRef.current;
      if (inFlight) {
        await inFlight;
        continue;               // re-check: it may have built what we need, or not
      }

      // NO CATALOG YET: do not arm, and do not guess one. Not a failure -- the
      // catalog's arrival changes the key, and useWakeAgent re-arms on that.
      // A catalog that FAILED to load is a failure, reported below like a model.
      if (engine === 'openwakeword' && catalog === null && !catalogError) {
        voiceLog('wake.load waiting -- the wake word catalog has not loaded');
        return false;
      }

      // Each engine logs only what it is built from: a sherpa line carrying a
      // threshold would read as if the slider mattered to it.
      const built = engine === 'sherpa' ? { engine, phrases } : { engine, threshold };
      voiceLog('wake.load start', { ...built, rebuild: !!wakeDetectorRef.current });
      const load = (async () => {
        let heads: readonly WakeHead[] = [];
        let detector: WakeWordDetector;
        if (engine === 'sherpa') {
          detector = await loadSherpaWakeDetector({ phrases });
        } else {
          if (catalog === null) throw new Error(catalogError ?? 'the wake word catalog has not loaded');
          // Every non-off word, in catalog order; throws naming a word that is
          // configured but not installed (a deaf word must say why).
          heads = loadedWakeHeads(words, catalog);
          voiceLog('wake.load heads', { heads: heads.map((h) => h.id) });
          detector = await loadWakeWordDetector({
            mel: WAKE_WORD_MODEL_URLS.mel,
            embedding: WAKE_WORD_MODEL_URLS.embedding,
            heads: Object.fromEntries(heads.map((h) => [h.id, h.url])),
          }, {
            // ONE shared bar (wake.threshold); per-head thresholds are out of scope.
            heads: heads.map((h) => ({ id: h.id, threshold })),
            refractoryMs: WAKE_REFRACTORY_MS,
            chunkSamples: WAKE_CHUNK_SAMPLES,
          });
        }
        wakeDetectorRef.current = detector;
        lastWakeHeadRef.current = null;
        // What this detector was BUILT with, never what happens to be current now.
        wakeBuiltRef.current = { key, engine, heads };
        voiceLog('wake.load ready', built);
      })();
      wakeLoadRef.current = load;
      try {
        await load;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'wake word failed to load';
        voiceLog('wake.load FAILED', { message });
        // Release the session. Left armed, it would sit there with a live
        // microphone and no detector, and START from 'armed' is ignored -- so the
        // agent would be permanently deaf with no way back short of a reload.
        dispatch({ type: 'PAUSE' });
        if (mountedRef.current) {
          setStatus('error');
          setErrorMessage(`Wake word unavailable: ${message}`);
        }
        return false;
      } finally {
        if (wakeLoadRef.current === load) wakeLoadRef.current = null;
      }
    }
    return wakeDetectorRef.current !== null;
  }, [dispatch]);

  /**
   * Load the detector if needed, then start feeding it. Loading is lazy: three
   * ONNX models over the network. A failure is REPORTED, not swallowed -- an armed
   * wake agent that can never hear anything is worse than one that says it is
   * broken.
   */
  const armWakeDetector = useCallback(async () => {
    if (!await ensureWakeDetector()) return;
    // Only arm if the session still wants it: it may have been switched off while
    // the models were downloading.
    if (sessionState() !== 'armed') {
      voiceLog('wake.arm skipped -- no longer armed', { state: sessionState() });
      return;
    }
    // Reset ONLY if the detector is not already warm. A quick re-arm has been
    // feeding it through the cooldown precisely so its context is full of
    // post-reply audio by now; clearing it here would throw that away and
    // reinstate the ~2s refill this is meant to remove.
    if (wakeGateRef.current === 'off') {
      wakeDetectorRef.current!.reset();
      lastWakeHeadRef.current = null;
    }
    wakeGateRef.current = 'armed';
    voiceLog('wake.armed');
  }, [sessionState, ensureWakeDetector]);

  /**
   * Listen for the wake word under the STRICT gate, for one of two reasons:
   *
   *   'barge'  -- THROUGH the reply, so the user can interrupt it. Only reached
   *               when barge-in is on for this device.
   *   'rewake' -- THROUGH an open wake turn and its final wait, so the user can
   *               start over (2026-10-08). Without it the wake word reached
   *               nothing until the turn ended, and under endword a missed end
   *               phrase meant ~128 s deaf (2026-10-07 20:58:23Z, turn 7).
   *
   * The reducer decides when; this decides whether a fire is real. One gate for
   * both because the hazard is the same: the loudest thing in the room -- the
   * app's voice, or the user's own dictation -- is not the wake word.
   */
  const listenUnderStrictGate = useCallback(async (purpose: 'barge' | 'rewake') => {
    if (!await ensureWakeDetector()) return;
    const state = sessionState();
    if (purpose === 'barge' ? state !== 'speaking' : !holdsTurn(state)) {
      voiceLog(`wake.${purpose} skipped -- the session moved on`, { state });
      return;
    }
    // Always reset: the context still holds the user's own utterance (barge),
    // or the very wake word that opened this turn (rewake).
    wakeDetectorRef.current!.reset();
    lastWakeHeadRef.current = null;
    bargeStreakRef.current = 0;
    bargeReadyRef.current = false;
    armTimer(bargeGraceTimerRef, BARGE_IN_ONSET_GRACE_MS, () => { bargeReadyRef.current = true; });
    wakeGateRef.current = 'barge';
    voiceLog(`wake.${purpose} listening`, {
      bar: wakeDetectorRef.current!.kind === 'hit' ? 'hit' : bargeBar(wakeThresholdRef.current),
    });
  }, [sessionState, ensureWakeDetector]);

  /**
   * Feed the detector but ignore what it says. The cooldown after a reply: its
   * tail is still audible in the room, so a fire here would be the app waking on
   * its own voice -- but the context has to refill SOMETIME, and doing it now
   * rather than after the wait is the whole of the quick re-arm.
   */
  const warmWakeDetector = useCallback(async () => {
    if (!await ensureWakeDetector()) return;
    if (sessionState() !== 'cooldown') {
      voiceLog('wake.warm skipped -- no longer cooling down', { state: sessionState() });
      return;
    }
    wakeDetectorRef.current!.reset();
    lastWakeHeadRef.current = null;
    wakeGateRef.current = 'warm';
    voiceLog('wake.warming');
  }, [sessionState, ensureWakeDetector]);

  /**
   * Stop feeding the detector. Called on EVERY exit from a wake session, including
   * ones where it is already stopped -- that redundancy is the point: no path can
   * leave the detector listening after the user switched it off.
   *
   * The detector object is KEPT (reloading three ONNX models per turn would be
   * absurd); only the feed is switched off and its rolling state cleared.
   */
  const disarmWakeDetector = useCallback(() => {
    wakeGateRef.current = 'off';
    cancelTimer(bargeGraceTimerRef);
    wakeDetectorRef.current?.reset();
    lastWakeHeadRef.current = null;
  }, []);

  /**
   * Did this detector result count as a wake, under whatever gate is in force?
   *
   * 'armed' trusts the detector. 'warm' never fires. 'barge' depends on the
   * detector's KIND:
   *
   *  - 'score' (openWakeWord) gets the three strictnesses described above, and
   *    is gated on the raw SCORE rather than the detector's own verdict
   *    deliberately: the alternative is rebuilding the detector at a higher
   *    threshold, and loadWakeWordDetector bakes the threshold into a closure,
   *    so that would refetch three ONNX models on every reply.
   *  - 'hit' (sherpa) reports 1 or 0, so a score bar means nothing, and it
   *    reports an utterance ONCE (its own de-dupe), so asking for two frames in a
   *    row would make it unable to interrupt at all. Its own verdict qualifies,
   *    one frame is enough, and the onset grace still applies.
   */
  const wakeFiredUnderGate = useCallback((r: WakeResult, kind: WakeWordDetector['kind']): boolean => {
    switch (wakeGateRef.current) {
      case 'armed':
        return r.fired;
      case 'barge': {
        const hit = kind === 'hit';
        const qualifies = hit
          ? r.fired
          : r.score !== null && r.score >= bargeBar(wakeThresholdRef.current);
        bargeStreakRef.current = qualifies ? bargeStreakRef.current + 1 : 0;
        const minFrames = hit ? 1 : BARGE_IN_MIN_FRAMES;
        return qualifies && bargeReadyRef.current && bargeStreakRef.current >= minFrames;
      }
      default:
        return false;      // 'warm' and 'off'
    }
  }, []);

  /**
   * The WAKE_FIRED a qualifying detector result means, or null when it must be
   * ignored (already traced). sherpa: today's bare event, unchanged.
   * openWakeWord: the fired head -- the result's own, else the one this
   * barge/rewake streak reported (see lastWakeHeadRef), else the only head --
   * and its role read NOW from the current words: 'general' carries no
   * binding (today's path), a bound word carries `{ workspaceId, phrase }`
   * plus its target's display phrase for the pill, and a word turned OFF since
   * this detector was built is ignored (its rebuild waits for the next arm).
   */
  const wakeFiredEvent = useCallback((
    r: WakeResult,
    engine: WakeEngine | undefined,
    heads: readonly WakeHead[],
  ): Extract<VoiceEvent, { type: 'WAKE_FIRED' }> | null => {
    if (engine === 'sherpa') return { type: 'WAKE_FIRED' };
    const head = r.head ?? lastWakeHeadRef.current ?? (heads.length === 1 ? heads[0].id : null);
    const entry = head === null ? undefined : heads.find((h) => h.id === head);
    if (!entry) {
      voiceLog('wake.fired IGNORED -- no loaded head to attribute it to', { head, heads: heads.map((h) => h.id) });
      return null;
    }
    const role = wakeRole(wakeWordsRef.current, entry.id);
    if (role === null) {
      voiceLog('wake.fired IGNORED -- that word is off now', { head: entry.id });
      return null;
    }
    if (role === 'general') return { type: 'WAKE_FIRED', head: entry.id };
    const address = bindingTargetPhrase(routingRef.current?.agents, role.workspaceId);
    voiceLog('wake.fired BOUND', { head: entry.id, workspaceId: role.workspaceId, address });
    return {
      type: 'WAKE_FIRED',
      head: entry.id,
      binding: { workspaceId: role.workspaceId, phrase: entry.phrase },
      ...(address !== null ? { address } : {}),
    };
  }, []);

  // --- STT ack gating helpers ------------------------------------------------
  const clearAckTimer = useCallback(() => {
    if (ackTimerRef.current) clearTimeout(ackTimerRef.current);
    ackTimerRef.current = null;
  }, []);

  const resetTurnPcm = useCallback(() => {
    turnPcmRef.current = [];
    turnPcmBytesRef.current = 0;
    turnPcmOverflowLoggedRef.current = false;
  }, []);

  /** The socket acks stt_start (it exposes the field, even while still null). */
  const ackGated = useCallback((): boolean => {
    return socketRef.current?.sttAccepted !== undefined;
  }, []);

  const appendTurnPcm = useCallback((pcm: ArrayBuffer) => {
    turnPcmRef.current.push(pcm);
    turnPcmBytesRef.current += pcm.byteLength;
    while (turnPcmBytesRef.current > TURN_PCM_BUFFER_MAX_BYTES && turnPcmRef.current.length > 1) {
      const dropped = turnPcmRef.current.shift() as ArrayBuffer;
      turnPcmBytesRef.current -= dropped.byteLength;
      if (!turnPcmOverflowLoggedRef.current) {
        turnPcmOverflowLoggedRef.current = true;
        voiceLog('turn pcm buffer full -- dropping oldest frames', { capBytes: TURN_PCM_BUFFER_MAX_BYTES });
      }
    }
  }, []);

  /**
   * Mark the turn's current stream un-acked and start the NOTICE clock; called
   * on open and on each reconnect re-send.
   *
   * A missing ack is NOT a close (2026-10-08). The turn keeps capturing and
   * buffering until the ack arrives (flush and stream), the heartbeat declares
   * the link dead (the reconnect re-arm re-sends and replays), or the ceiling
   * (STT_UNREACHABLE, see ceilingEvent). The user is told ONCE per turn -- the
   * offline cue and a notice -- because silence is what a stall looks like.
   */
  const armAckWait = useCallback(() => {
    sttAcceptedRef.current = false;
    clearAckTimer();
    if (!ackGated()) return;
    const turnId = turnIdRef.current;
    ackTimerRef.current = setTimeout(() => {
      ackTimerRef.current = null;
      if (sttAcceptedRef.current || turnIdRef.current !== turnId) return;
      if (sessionState() !== 'capturing') return;
      if (ackNoticedTurnRef.current === turnId) return;
      ackNoticedTurnRef.current = turnId;
      voiceLog('stt ack SLOW -- still waiting for the server; buffering, nothing dropped', {
        turnId, noticeMs: STT_ACK_NOTICE_MS, bufferedFrames: turnPcmRef.current.length,
        socketConnected: socketRef.current?.isConnected,
      });
      offlineCue();
      onNoticeRef.current?.(ACK_PENDING_NOTICE);
    }, STT_ACK_NOTICE_MS);
  }, [ackGated, clearAckTimer, sessionState]);

  /**
   * What the ceiling means for the open turn. Ordinarily MAX_TURN, a watchdog
   * close. But a turn that reached it with no ack EVER seen, or with the link
   * still dead (the heartbeat declared it so and the reconnect has not come back
   * within the ceiling), was never heard by the server: that is the only
   * condition under which "Can't reach the server" is true, so it is the only
   * one that says it.
   */
  const ceilingEvent = useCallback((): VoiceEvent => {
    if (!ackGated() || sessionState() !== 'capturing') return { type: 'MAX_TURN' };
    const linkDead = socketRef.current?.isConnected === false;
    if (ackEverSeenRef.current && !linkDead) return { type: 'MAX_TURN' };
    voiceLog('ceiling with no ack -- the server never heard this turn', {
      turnId: turnIdRef.current, ackEverSeen: ackEverSeenRef.current, linkDead,
      bufferedFrames: turnPcmRef.current.length,
    });
    if (mountedRef.current) setErrorMessage(watchdogCloseMessage('unreachable'));
    return { type: 'STT_UNREACHABLE' };
  }, [ackGated, sessionState]);

  // --- a microphone stalled with no turn open (design 3.6) -------------------
  /** A stall is being repaired: published as micState, rebuild scheduled. */
  const micStalledRef = useRef(false);
  /** useAudioSession is re-opening a track that ENDED (onMicDropped until
   *  onMicReconnected / onError). That outage is ITS to repair: a rebuild
   *  meanwhile would destroy the session its re-open is swapping a stream into. */
  const micReacquiringRef = useRef(false);
  const rebuildTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Rebuild attempts made for the current stall. */
  const rebuildAttemptRef = useRef(0);
  /** A rebuild opened the mic and has seen neither a frame nor an error yet. */
  const rebuildInFlightRef = useRef(false);
  /** True only inside the rebuild's own pause(), which must not end the stall
   *  it is repairing. Any other pause -- the user, a lease loss -- does. */
  const rebuildingRef = useRef(false);
  /** The rebuild and its failure need pause/start, which are declared below. */
  const runRebuildRef = useRef<() => void>(() => {});
  const failMicStallRef = useRef<() => void>(() => {});

  /** The stall is over -- frames came back, the re-acquire won, or the session
   *  ended. Cancels any pending rebuild. Idempotent. */
  const endMicStall = useCallback(() => {
    cancelTimer(rebuildTimerRef);
    rebuildAttemptRef.current = 0;
    rebuildInFlightRef.current = false;
    if (!micStalledRef.current) return;
    micStalledRef.current = false;
    if (mountedRef.current) setMicState('ok');
  }, []);

  /** Publish the stall ONCE per outage and schedule the first rebuild. */
  const markMicStalled = useCallback((
    state: VoiceState, detail: Record<string, unknown>, notify: boolean,
  ) => {
    if (micStalledRef.current) return;
    micStalledRef.current = true;
    rebuildAttemptRef.current = 0;
    voiceLog(`mic.stalled while ${state}`, detail);
    if (mountedRef.current) setMicState('stalled');
    if (notify) onNoticeRef.current?.(MIC_STALLED_NOTICE);
    armTimer(rebuildTimerRef, MIC_STALL_REBUILD_BACKOFF_MS[0], () => runRebuildRef.current());
  }, []);

  // --- audio session (mic) -- referenced through a ref so the effect runner
  //     below can stay stable across renders ---
  const handleAudioData = useCallback((data: Float32Array, sampleRate?: number) => {
    framesRef.current++;
    // A frame is the only proof the microphone delivers: the old context came
    // back by itself (`mic.audio RECOVERED`) or a rebuild's fresh one runs.
    if (micStalledRef.current) {
      if (rebuildInFlightRef.current) {
        voiceLog('mic.rebuild OK', { attempt: rebuildAttemptRef.current });
      }
      endMicStall();
    }
    const s = socketRef.current;
    if (!s) return;
    let audioData = data;
    if (sampleRate && sampleRate !== TARGET_SAMPLE_RATE) {
      audioData = resampleSinc(data, sampleRate, TARGET_SAMPLE_RATE);
    }

    // The detector is fed whenever its gate is open. While ARMED (or warming)
    // the frame then goes NOWHERE ELSE -- the state check after this block is
    // the line that keeps speech on the machine until the user addresses the
    // app: the reducer only declines to open a turn, and streaming into no turn
    // would still send the audio. While CAPTURING (the re-wake listener) the
    // same frame also streams, below.
    const detector = wakeDetectorRef.current;
    // Read beside the detector: a rebuild finishing while this frame is in
    // flight must not relabel the fire with the NEW engine.
    const builtEngine = wakeBuiltRef.current?.engine;
    const builtHeads = wakeBuiltRef.current?.heads ?? [];
    if (wakeGateRef.current !== 'off' && detector) {
      void detector.feed(audioData)
        .then((r) => {
          if (r.head !== undefined) lastWakeHeadRef.current = r.head;
          const qualified = wakeFiredUnderGate(r, detector.kind);
          // WHICH word fired, and what it means NOW: resolved at fire time, so a
          // re-bind reaches the next fire without rebuilding the detector.
          const wakeEvent = qualified ? wakeFiredEvent(r, builtEngine, builtHeads) : null;
          const fired = wakeEvent !== null;
          // The SCORE, not just the fire. It is the only feedback the threshold
          // slider can be tuned against, and discarding it here (which this line
          // used to do) left the tuning readout with nothing to show. The fire is
          // reported as the app ACTED on it, so a suppressed one reads false --
          // otherwise the readout claims a wake that never happened.
          onWakeScoreRef.current?.(r.score, fired);
          if (!wakeEvent) return;
          // Which engine heard it, and which phrase: the trace is the only place
          // an A/B between the two engines can be read back from.
          voiceLog('wake.fired', {
            engine: builtEngine,
            ...(r.phrase !== undefined ? { phrase: r.phrase } : {}),
            ...(r.head !== undefined ? { head: r.head } : {}),
            score: r.score,
            gate: wakeGateRef.current,
          });
          // The wake word is not permission to take the stream. Dictation in
          // progress OWNS it -- and the user's own dictated speech is what most
          // often trips the detector -- so a denied wake fire is abandoned, with
          // the "turn abandoned" cue and a visible reason, not streamed anyway
          // into somebody else's turn.
          const claimed = claimCapture();
          if (!claimed.ok) {
            beep(SOFT_CUE_HZ, SOFT_CUE_MS);
            if (mountedRef.current) {
              setErrorMessage(`The microphone is busy: ${claimed.heldBy} is using it`);
            }
            return;
          }
          if (mountedRef.current) setErrorMessage(null);
          dispatch(wakeEvent);
          // The feed resolves asynchronously, so the session may have been
          // switched off while this frame was in the detector -- in which case the
          // reducer ignored the fire and the claim we just took would be held by
          // nobody's turn, leaving the other microphone dead.
          if (!holdsTurn(sessionState())) releaseCapture();
        })
        .catch(() => { /* a bad frame must not kill the loop */ });
    }

    if (sessionState() !== 'capturing') return;

    const pcm = float32ToPcm16(audioData);
    if (ackGated()) {
      appendTurnPcm(pcm);
      if (sttAcceptedRef.current) s.sendAudioBinary(pcm);
    } else {
      s.sendAudioBinary(pcm);
    }
    // The detector runs in PARALLEL with the raw stream: it reports the end of
    // speech and never gates the audio that produces live partials.
    if (machineConfigRef.current.mode !== 'ptt') {
      vadRef.current.feedAudio(data, sampleRate);
    }
  }, [dispatch, sessionState, claimCapture, releaseCapture, wakeFiredUnderGate, wakeFiredEvent, ackGated, appendTurnPcm, endMicStall]);

  /**
   * The microphone's failure channel, and the ONLY one: useAudioSession catches
   * its own errors and reports them here -- initSession resolves either way, so
   * a rejected promise never arrives.
   */
  const handleAudioError = useCallback((err: Error) => {
    voiceLog('mic error', { message: err.message });
    micReacquiringRef.current = false;   // a re-acquire's last failure lands here
    // A REBUILD that did not deliver (the open watchdog, a device not back yet)
    // is one failed attempt, not a failed session: the next one is scheduled
    // and the agent stays on. A revoked permission (useAudioSession names it
    // NotAllowedError) is never retried.
    if (rebuildInFlightRef.current && err.name !== 'NotAllowedError') {
      rebuildInFlightRef.current = false;
      const attempt = rebuildAttemptRef.current;
      if (attempt < MIC_STALL_REBUILD_BACKOFF_MS.length) {
        voiceLog(`mic.rebuild attempt ${attempt} failed`, { message: err.message });
        armTimer(rebuildTimerRef, MIC_STALL_REBUILD_BACKOFF_MS[attempt], () => runRebuildRef.current());
        return;
      }
      voiceLog('mic.rebuild FAILED', { attempts: attempt, message: err.message });
      failMicStallRef.current();
      return;
    }
    endMicStall();
    // Release the turn. A session that keeps "capturing" with a dead microphone
    // holds a server stream open, refuses to restart, and -- worst -- still owns
    // transcripts on a socket it shares with other surfaces. Everything
    // downstream keys off this: startMic sees the session is no longer
    // capturing and does not start the recorder, and start() sees it and does
    // not overwrite this error status with 'listening'.
    dispatch({ type: 'PAUSE' });
    if (!mountedRef.current) return;
    setStatus('error');
    setErrorMessage(err.message);
  }, [dispatch, endMicStall]);

  /**
   * The microphone went quiet MID-TURN -- the third failure shape, and the one
   * that used to have no witness at all (iOS interrupts the AudioContext, the
   * track stays alive, and the open watchdog was disarmed by the turn's first
   * frame). Measured on the owner's iPhone 2026-09-11: 27 seconds of "capturing"
   * with zero frames while he spoke a whole instruction into it.
   *
   * DELIBERATELY NOT `handleAudioError`. That path switches the hands-free agent
   * OFF, and a stall usually recovers by itself within a second or two -- taking
   * the microphone down for it would turn a lost turn into a lost session. This
   * ends the TURN and says so: AUDIO_STALL is a watchdog close, so the words
   * captured before the microphone died are PRESERVED to the composer rather
   * than delivered as half an instruction. The chip and the beep are here rather
   * than only in the finished-transcript effect because a stall that produced no
   * text at all reaches that effect with nothing to report, and silence is
   * exactly what this fault already looks like.
   *
   * OUTSIDE capturing (wake mode: armed, speaking, cooldown, stopping) there is
   * no turn to end. This used to log "turn ABANDONED" and do nothing else --
   * which is how 2026-10-07 21:04:49Z became 11.5 minutes deaf while armed.
   * Now it publishes micState 'stalled', tells the user once, and schedules the
   * rebuild (design 3.6). A stall inside capturing is marked too, silently (the
   * chip already speaks): closing the turn does not bring the frames back, and
   * the session it re-arms into would otherwise be the same deaf one.
   */
  const handleAudioStall = useCallback((detail: Record<string, unknown>) => {
    const state = sessionState();
    const wake = machineConfigRef.current.mode === 'wake';
    if (state === 'capturing') {
      voiceLog('turn ABANDONED -- the microphone stopped delivering audio', detail);
      beep(SOFT_CUE_HZ, SOFT_CUE_MS);
      dispatch({ type: 'AUDIO_STALL' });
      if (wake && !micReacquiringRef.current) markMicStalled(state, detail, false);
      if (!mountedRef.current) return;
      // The same line the finished-transcript effect will set if any text does
      // arrive, from the same function -- two copies of it could tell the user two
      // different things about one fault.
      setErrorMessage(watchdogCloseMessage('audioStall'));
      return;
    }
    if (!wake || state === 'idle' || micReacquiringRef.current) return;
    markMicStalled(state, detail, true);
  }, [dispatch, sessionState, markMicStalled]);

  /**
   * The track ENDED and useAudioSession is re-opening it (2026-10-08: Remote
   * Desktop's microphone forwarding blips, and routing that to
   * `handleAudioError` switched the wake agent off for a device that was back
   * a moment later). The open turn's audio is gone either way, so it is ended
   * EXACTLY as a stall ends it; the session is not touched. If every re-open
   * fails, `handleAudioError` runs as it always did.
   */
  const handleMicDropped = useCallback(() => {
    // FIRST, so the stall path below sees that the re-open owns this outage and
    // only closes an open turn; a pending rebuild is held for the same reason.
    micReacquiringRef.current = true;
    cancelTimer(rebuildTimerRef);
    handleAudioStall({ cause: 'track ended, re-opening' });
  }, [handleAudioStall]);

  const handleMicReconnected = useCallback(() => {
    micReacquiringRef.current = false;
    endMicStall();
    onNoticeRef.current?.('Microphone dropped and reconnected');
  }, [endMicStall]);

  const audioSession = useAudioSession({
    preRecordingBufferMs,
    noiseSuppression,
    echoCancellation,
    autoGainControl,
    onAudioData: handleAudioData,
    onError: handleAudioError,
    onAudioStall: handleAudioStall,
    onMicDropped: handleMicDropped,
    onMicReconnected: handleMicReconnected,
  });
  const audioSessionRef = useRef(audioSession);
  audioSessionRef.current = audioSession;

  const vad = useVad({
    vadMode: wireVadMode(mode),
    vadSensitivity,
    silenceAfterSpeechMs,
    // The server transcribes; only the endpoint is wanted here.
    onSpeechSegment: () => {},
    onSpeechStart: useCallback(() => dispatch({ type: 'SPEECH_START' }), [dispatch]),
    onSpeechEnd: useCallback(() => dispatch({ type: 'SPEECH_END' }), [dispatch]),
  });
  const vadRef = useRef(vad);
  vadRef.current = vad;

  const startMic = useCallback(async () => {
    const session = audioSessionRef.current;
    if (!session.isSessionActive) await session.initSession();
    // Opening the mic can take a while -- a permission prompt on first use. The
    // user may already have released the button, in which case the turn is
    // closed and starting the recorder now would leave the mic hot with nowhere
    // to send audio and no way to stop it. See startTookEffect.
    if (!startTookEffect(sessionState())) {
      voiceLog('mic open finished but the session was already ended', { state: sessionState() });
      return;
    }
    audioSessionRef.current.startRecording();
  }, [sessionState]);

  /**
   * THE REPLY-WAIT BACKSTOP. It exists for an answer nobody reports finishing, and
   * it used to fire REPLY_FINISHED unconditionally -- so an answer that genuinely
   * took longer than the window (a tool-heavy reply, then 60 s of it read aloud)
   * re-armed the wake detector INTO the app's own voice, which is precisely what
   * the gate exists to prevent.
   *
   * So it asks first, and EXTENDS while the consumer says the answer is still
   * being produced or spoken. Bounded, because "ask again forever" would restore
   * the other failure -- a wake agent that is deaf for good if that signal ever
   * latches. After the last extension it re-arms regardless, loudly.
   */
  const replyWaitExtensionsRef = useRef(0);
  const isReplyActiveRef = useRef(isReplyActive);
  isReplyActiveRef.current = isReplyActive;

  const armReplyWait = useCallback((ms: number) => {
    armTimer(replyTimerRef, ms, () => {
      const stillActive = isReplyActiveRef.current?.() ?? false;
      if (stillActive && replyWaitExtensionsRef.current < MAX_REPLY_WAIT_EXTENSIONS) {
        replyWaitExtensionsRef.current += 1;
        voiceLog('reply wait EXTENDED -- the answer is still going', {
          extension: replyWaitExtensionsRef.current, ms,
        });
        armReplyWait(ms);
        return;
      }
      voiceLog('reply wait over -- re-arming', {
        stillActive, extensions: replyWaitExtensionsRef.current,
      });
      dispatch({ type: 'REPLY_FINISHED' });
    });
  }, [dispatch]);

  /**
   * KEEP a turn's words for the composer instead of sending them -- the one
   * recovery surface every not-sent path uses (a watchdog close, a degraded or
   * late final, a final that never came): the chip, the cancelled cue, and
   * `onDiscardedTranscript`, which Layout APPENDS to the composer. At most once
   * per turn, because a degraded final is followed by an stt_error for the same
   * turn, and the composer must not get the paragraph twice.
   *
   * The cancelled cue is SPOKEN, so it is skipped while a turn is capturing --
   * after a re-wake the old turn's words land while the new one is open, and a
   * cue played then would be transcribed into it.
   */
  const preserveTurn = useCallback((
    turnId: number | null, text: string, chip: string, trace: string, detail: Record<string, unknown>,
  ) => {
    if (keptTurnsRef.current.has(turnId)) {
      voiceLog('turn already kept -- not kept twice', { turnId, ...detail });
      return;
    }
    rememberForTurn(keptTurnsRef.current, turnId, true);
    voiceLog(trace, { turnId, chars: text.length, ...detail });
    if (mountedRef.current) setErrorMessage(chip);
    if (sessionState() !== 'capturing') onCueBoundaryRef.current?.('cancelled', { reason: 'watchdog_close' });
    onDiscardedTranscriptRef.current?.(text);
  }, [sessionState]);

  /**
   * A closed turn's wait for its transcript ENDED without one: the deadline
   * passed, or the server reported an stt_error for it. Whatever the user
   * watched appear is kept for the composer -- the old silent settle is how 179
   * characters vanished at 2026-10-08 15:12:11 -- and the turn is marked
   * settled, so a final that still arrives is LATE and kept, never sent. Only
   * the turn the machine is actually stopping for settles the machine.
   */
  const endFinalWait = useCallback((
    turnId: number | null, cause: 'deadline' | 'stt_error' | 'no_channel',
  ) => {
    const timer = finalWaitTimersRef.current.get(turnId);
    if (timer) clearTimeout(timer);
    finalWaitTimersRef.current.delete(turnId);
    rememberForTurn(settledTurnsRef.current, turnId, true);
    const shown = lastPeekByTurnRef.current.get(turnId);
    const what = cause === 'deadline' ? 'final wait EXPIRED' : 'final wait ended by stt_error';
    if (cause === 'no_channel') {
      // Nothing was lost: the final goes to the server-side consumer.
      voiceLog('no final channel on this socket -- settled at once', { turnId });
    } else if (shown) {
      preserveTurn(turnId, shown,
        cause === 'deadline' ? FINAL_EXPIRED_MESSAGE : FINALIZE_FAILED_MESSAGE,
        `${what} -- last partial PRESERVED`, { waitMs: FINAL_MAX_WAIT_MS });
    } else {
      voiceLog(`${what} -- nothing was on screen to keep`, { turnId });
    }
    if (sessionState() === 'stopping' && turnIdRef.current === turnId) {
      dispatch({ type: 'FINAL_SETTLED', delivered: false });
      if (mountedRef.current) showIdle();
    }
  }, [preserveTurn, sessionState, dispatch, showIdle]);

  const runEffect = useCallback((effect: VoiceEffect) => {
    const s = socketRef.current;
    voiceLog(`effect ${effect.type}`, effect.type === 'check-turn'
      ? { id: effect.id }
      : effect.type === 'close-turn' ? { closedBy: effect.closedBy } : undefined);
    switch (effect.type) {
      case 'open-turn': {
        const id = nextVoiceTurnId();
        turnIdRef.current = id;
        // Owned from the moment it is minted, and stays owned after the NEXT one
        // opens: in continuous dictation this turn's transcript is still on the
        // wire when its successor is already streaming.
        rememberTurn(id);
        // A bound fire's binding, by THIS turn's id. machineRef already holds
        // the state the opening dispatch produced, so this is the new turn's.
        const opening = machineRef.current.wakeBinding;
        if (opening) {
          rememberForTurn(wakeBindingByTurnRef.current, id, { workspaceId: opening.workspaceId, phrase: opening.phrase });
        }
        const config = { ...buildStartConfig(), turnId: id };
        resetTurnPcm();
        ackEverSeenRef.current = false;
        // NOT dropBacklog() here: a turn the VAD itself opened (SPEECH_START)
        // has its own speech frames in the queue at this instant, and dropping
        // them plus resetting Silero's state mid-word could fake a pause. The
        // previous close already dropped the stale backlog, and the 300 ms
        // stale-frame skip bounds whatever is left.
        if (!s) {
          voiceLog('open-turn SKIPPED -- no socket');
          break;
        }
        // send() silently no-ops on a socket that is not OPEN, so the only way
        // to see a dropped stt_start is to say whether we believed it was live.
        voiceLog('open-turn -> stt_start', { ...config, socketConnected: s.isConnected });
        armAckWait();
        s.startStt(config);
        break;
      }
      case 'close-turn': {
        const closing = turnIdRef.current;
        // The reason is recorded BY TURN, so the final can be classified whenever
        // it lands (design 2026-10-08, section 3.1).
        const alreadyClosed = closeReasonByTurnRef.current.has(closing);
        rememberForTurn(closeReasonByTurnRef.current, closing, effect.closedBy);
        // A re-wake says so at once, when there were words to keep: the chirp
        // says the wake word worked, and this says the old words still exist.
        // The words themselves reach the composer when the final lands.
        if (effect.closedBy === 'rewake' && lastPeekByTurnRef.current.has(closing) && mountedRef.current) {
          setErrorMessage(watchdogCloseMessage('rewake'));
        }
        // A re-wake during the final wait closes a turn that is ALREADY closed:
        // only the reason changes. A second stt_stop would be answered with a
        // 'no_stream' final for a turn still finalizing.
        if (alreadyClosed) {
          voiceLog('close-turn on a closed turn -- reason re-stamped', { turnId: closing, closedBy: effect.closedBy });
          break;
        }
        // A turn closed before the ack: its audio was only buffered. stt_start is
        // already on the wire ahead of this, so flush in order before the stop --
        // the words are the user's even if the ack was merely slow.
        if (ackGated() && !sttAcceptedRef.current && turnPcmRef.current.length && s) {
          voiceLog('close-turn before ack -- flushing buffered frames', { frames: turnPcmRef.current.length });
          for (const f of turnPcmRef.current) s.sendAudioBinary(f);
        }
        clearAckTimer();
        resetTurnPcm();
        s?.stopStt({ turnId: closing });
        // ONE trace line of per-turn VAD frame stats, here because close-turn
        // is the one effect every closed turn emits (phrase end, stop, pause,
        // no-speech discard). It separates the four ways "SPEECH_START never
        // fired" looks identical in the trace: fed=0 with fallback>0 means the
        // frame processor was null and audio fell back to ptt buffering;
        // done<fed means frames were queued but ONNX never answered (a stall
        // the 10 s watchdog cannot see inside a 6 s turn); max below the
        // threshold means Silero scored the room as silence; misfires>0 means
        // Silero heard speech that never lasted minSpeechMs. Read-and-reset,
        // so the counters restart for the next turn. ptt mode never feeds the
        // VAD, so its all-zero line would only spend the bounded ring.
        if (machineConfigRef.current.mode !== 'ptt') {
          const fs = vadRef.current.takeFrameStats();
          voiceLog('turn vad', {
            fed: fs.framesEnqueued,
            done: fs.framesProcessed,
            skipped: fs.skipped,
            fallback: fs.fallbackChunks,
            max: Math.round(fs.maxScore * 1000) / 1000,
            runMs: fs.longestRunMs,
            misfires: fs.misfires,
          });
        }
        // Frames still queued belong to the closed turn: skip them so the next
        // turn does not start behind (AFTER takeFrameStats, which reported them).
        vadRef.current.dropBacklog();
        break;
      }
      case 'start-mic':
        micPromiseRef.current = startMic();
        break;
      case 'stop-mic':
        audioSessionRef.current.stopRecording();
        vadRef.current.reset();
        break;
      case 'check-turn':
        s?.checkTurn?.(effect.id);
        break;
      case 'schedule-recheck':
        armTimer(recheckTimerRef, effect.ms, () => dispatch({ type: 'RECHECK' }));
        break;
      case 'schedule-max-wait':
        armTimer(maxWaitTimerRef, effect.ms, () => dispatch({ type: 'MAX_WAIT' }));
        break;
      case 'schedule-max-turn':
        armTimer(maxTurnTimerRef, effect.ms, () => dispatch(ceilingEvent()));
        break;
      case 'clear-endpoint-timers':
        clearEndpointTimers();
        break;
      case 'start-wake':
        void armWakeDetector();
        break;
      case 'warm-wake':
        void warmWakeDetector();
        break;
      case 'start-wake-bargein':
        void listenUnderStrictGate('barge');
        break;
      case 'start-wake-rewake':
        void listenUnderStrictGate('rewake');
        break;
      case 'stop-speech':
        // Performed HERE, for every surface, not handed to the consumer: this
        // was an `onInterruptSpeech` prop that only the wake agent wired (and
        // aimed at the chat surface alone), so the composer mic and Live Assist
        // opened their microphone over a playing reply and recorded it
        // (owner, 2026-10-18). The speech engines answer `subscribeSpeechStop`.
        voiceLog('stop-speech', { reason: effect.reason });
        stopAllSpeech(effect.reason);
        break;
      case 'stop-wake':
        disarmWakeDetector();
        break;
      case 'wake-cue':
        beep(WAKE_CUE_HZ, WAKE_CUE_MS);
        break;
      case 'soft-cue':
        beep(SOFT_CUE_HZ, SOFT_CUE_MS);
        break;
      case 'address-cue':
        // The consumer plays the per-agent earcon (the cues phase renders the
        // motifs; until then a consumer may beep or ignore). Wired rather than
        // dropped, because an emitted effect the runner ignores is the
        // declared-brake-wired-to-nothing defect this repo keeps re-finding.
        onAddressCueRef.current?.(effect.phrase, effect.workspaceId);
        break;
      case 'await-reply':
        replyWaitExtensionsRef.current = 0;
        armReplyWait(effect.ms);
        break;
      case 'clear-reply-wait':
        cancelTimer(replyTimerRef);
        break;
      case 'schedule-no-speech':
        armTimer(noSpeechTimerRef, effect.ms, () => dispatch({ type: 'NO_SPEECH' }));
        break;
      case 'clear-no-speech':
        cancelTimer(noSpeechTimerRef);
        break;
      case 'schedule-cooldown':
        armTimer(cooldownTimerRef, effect.ms, () => dispatch({ type: 'COOLDOWN_ELAPSED' }));
        break;
      case 'await-final': {
        // For the turn just CLOSED, which is still turnIdRef: a re-wake emits
        // this before its open-turn. Ended by the final, by an stt_error for this
        // turn, or by the deadline -- never silently.
        const waiting = turnIdRef.current;
        const prior = finalWaitTimersRef.current.get(waiting);
        if (prior) clearTimeout(prior);
        // A socket with no result channel (Live Assist) will never deliver one
        // here: settle on the next tick, out of this dispatch, rather than
        // holding the button in 'listening' for the whole deadline.
        const noChannel = !!s && s.sttResult === undefined;
        finalWaitTimersRef.current.set(waiting, setTimeout(
          () => endFinalWait(waiting, noChannel ? 'no_channel' : 'deadline'),
          noChannel ? 0 : FINAL_MAX_WAIT_MS));
        break;
      }
    }
  }, [buildStartConfig, startMic, clearEndpointTimers, dispatch, armWakeDetector,
    warmWakeDetector, listenUnderStrictGate, disarmWakeDetector, armReplyWait, rememberTurn,
    ackGated, armAckWait, clearAckTimer, resetTurnPcm, ceilingEvent, endFinalWait]);

  dispatchRef.current = (event: VoiceEvent) => {
    const before = machineRef.current;
    const out = voiceReduce(before, event, machineConfigRef.current);
    machineRef.current = out.state;
    // PEEK is NOT traced: it arrives on every partial, and 200 lines is the whole
    // ring a user on a phone can hand back when a mic press goes wrong. The text
    // itself is already reported once per turn as 'first partial'.
    if (event.type !== 'PEEK') {
      voiceLog(`event ${event.type}`, {
        from: `${before.state}/${before.endpointPhase}`,
        to: `${out.state.state}/${out.state.endpointPhase}`,
        effects: out.effects.length,
      });
    }
    // Give the stream back the moment this session stops owning a turn. ONE place
    // for every exit -- a transcript, a timeout, a cancelled press, an abandoned
    // wake turn, being switched off -- because a claim left behind makes the other
    // microphone permanently dead, which is a worse bug than the one it fixes.
    if (holdsTurn(before.state) && !holdsTurn(out.state.state)) releaseCapture();
    // Back to idle -- a cancelled press, a settled final, its timeout, a dead
    // microphone -- so nothing this session opened is wanted any more. ONE place
    // for every exit, for the same reason releaseCapture has one: the path that
    // gets forgotten is the one that later delivers a transcript the user
    // cancelled, into a composer they have since started dictating into again.
    if (before.state !== 'idle' && out.state.state === 'idle') forgetOwnedTurns();
    // Published for the UI. A hands-free surface has to distinguish armed from
    // capturing from speaking, and `status` (a mic BUTTON's four values) cannot.
    if (before.state !== out.state.state && mountedRef.current) setVoiceState(out.state.state);
    // endword: the phrase is at the tail, so the next pause sends. Shown to the
    // user so a misfire can be talked past rather than discovered afterwards.
    if (before.endPhraseHeard !== out.state.endPhraseHeard && mountedRef.current) {
      setEndPhraseHeard(out.state.endPhraseHeard);
    }
    // Routing: the addressed-agent pill, published the same way. An early
    // positive only -- never what the turn routes on.
    if (before.addressHeard !== out.state.addressHeard && mountedRef.current) {
      setAddressHeard(out.state.addressHeard);
    }
    for (const effect of out.effects) runEffect(effect);
  };

  // --- public controls ------------------------------------------------------
  const start = useCallback(async () => {
    voiceLog('start() requested', {
      state: sessionState(),
      mode: machineConfigRef.current.mode,
      endpoint: machineConfigRef.current.endpoint,
      hasSocket: !!socketRef.current,
    });
    if (sessionState() === 'capturing') {
      voiceLog('start() ignored -- already capturing');
      return;
    }
    setCurrentPeek('');
    setErrorMessage(null);
    // A previous session may still be waiting for a transcript. Drop that wait:
    // its deadline would otherwise keep words into this session's composer
    // after the user had already moved on by pressing start again.
    clearFinalWaits();

    if (!socketRef.current) {
      setStatus('error');
      setErrorMessage('Voice is not available in this panel');
      return;
    }

    // Wake mode opens NO turn here -- it only arms the detector -- so it takes the
    // claim when the wake word fires, not now. Every other mode starts streaming
    // immediately, so it must hold the stream before anything is opened.
    if (machineConfigRef.current.mode !== 'wake') {
      const claimed = claimCapture();
      if (!claimed.ok) {
        // Fail LOUD. Starting anyway would replace the live server stream and
        // destroy the finalize carrying the other session's transcript.
        voiceLog('start() refused -- the capture stream is busy', { heldBy: claimed.heldBy });
        setStatus('error');
        setErrorMessage(`The microphone is busy: ${claimed.heldBy} is using it`);
        return;
      }
    }

    setStatus('loading');
    if (machineConfigRef.current.mode !== 'ptt') {
      // The detector loads lazily; a load failure must not kill dictation,
      // which still streams partials without it.
      vadRef.current.reset();
      void vadRef.current.init().catch(() => {});
    }
    dispatch({ type: 'START' });

    try {
      await awaitMicOpen(micPromiseRef.current);
      if (!mountedRef.current) return;
      if (!startTookEffect(sessionState())) {
        // Ended while the mic was opening (a released hold, or a mic error that
        // already reported itself). Never leave the status at 'loading': that is
        // a spinner the user cannot clear and a mic button they cannot retry.
        voiceLog('start() finished into an ended session', { state: sessionState() });
        setStatus((prev) => (prev === 'loading' ? 'idle' : prev));
        return;
      }
      voiceLog('start() listening');
      // Only PROMOTE from loading. Something may already have reported an error
      // while the mic was opening -- a wake detector that would not load, or the
      // microphone's own error channel -- and overwriting it with 'listening'
      // shows a live mic that cannot hear anything.
      setStatus((prev) => (prev === 'loading' ? 'listening' : prev));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start recording';
      voiceLog('start() FAILED', { message });
      // The turn is already open on the server, waiting for audio that will
      // never arrive. Close it rather than leaking a stream per failed attempt.
      dispatch({ type: 'PAUSE' });
      if (!mountedRef.current) return;
      setStatus('error');
      setErrorMessage(message);
    }
  }, [dispatch, clearFinalWaits, sessionState, claimCapture]);

  const stop = useCallback((opts?: { sink?: VoiceSink }) => {
    voiceLog('stop() requested', {
      state: sessionState(),
      sink: opts?.sink ?? '(configured)',
      via: voiceCaller(),
    });
    if (sessionState() !== 'capturing') return;
    // The override belongs to the TURN being finalized, not to this instance, so
    // starting a new session must NOT drop it -- the transcript of a released
    // hold routinely lands after the next press, and clearing it there turned a
    // spoken send into composer text. A later finalize that asks for no override
    // does clear it: by then any earlier transcript is either delivered or lost.
    pendingSinkRef.current = opts?.sink ?? null;
    dispatch({ type: 'STOP' });
  }, [dispatch, sessionState]);

  const pause = useCallback((opts?: { keepMic?: boolean }) => {
    voiceLog('pause() requested', { state: sessionState(), via: voiceCaller() });
    // A switched-off session has no stall to repair; the rebuild's own pause is
    // the one exception.
    if (!rebuildingRef.current) endMicStall();
    // Wake mode can be switched off while merely armed or cooling down, with no
    // turn open at all, so this cannot require 'capturing'.
    if (sessionState() === 'idle') return;
    pendingSinkRef.current = null;
    dispatch({ type: 'PAUSE' });
    // WAKE MODE HANDS THE DEVICE BACK. The reducer's `stop-mic` only stops
    // FORWARDING frames; the MediaStream tracks stay live, and since the wake
    // agent is mounted in Layout -- which outlives every navigation -- the only
    // caller of destroySession was an unmount that never happened. The browser
    // therefore went on showing the tab as recording after the user switched
    // Phoenix off. No audio was leaving the machine (the wake gate is 'off' and
    // the session is idle), but an indicator contradicting our own switch is not
    // a thing to explain in a tooltip.
    //
    // Only wake mode: a cancelled composer press holds the device the same way,
    // and that surface's lifetime is its panel's, so widening this is a separate
    // decision rather than a detail of this one.
    //
    // The cost is one getUserMedia (~200-500ms with permission already granted)
    // on the next arm, which is why the re-arm path opts out with keepMic.
    if (machineConfigRef.current.mode === 'wake' && !opts?.keepMic) {
      voiceLog('wake session over -- releasing the microphone');
      audioSessionRef.current.destroySession();
    }
    showIdle();
  }, [dispatch, sessionState, showIdle, endMicStall]);

  /**
   * One rebuild attempt (design 3.6): pause WITHOUT keepMic -- the device must
   * be released; a resume() on the dead context is what has not worked -- then
   * start(). It touches neither the wake lease nor `enabled`: both calls run in
   * one tick, so the wake agent's self-disable (idle AND an error) never sees an
   * idle session, and nothing here sets an error.
   *
   * Only while merely ARMED with no final owed -- the threshold re-arm's rule.
   * In 'speaking' the re-armed detector would hear the app's own reply, and in
   * 'stopping' (or with a re-woken turn's final still out) the pause would
   * forget the turn and drop its final unannounced. Those wait for armed.
   */
  runRebuildRef.current = () => {
    cancelTimer(rebuildTimerRef);
    if (!micStalledRef.current || micReacquiringRef.current || rebuildInFlightRef.current) return;
    if (sessionState() !== 'armed' || finalWaitTimersRef.current.size > 0) {
      armTimer(rebuildTimerRef, MIC_STALL_DEFER_MS, () => runRebuildRef.current());
      return;
    }
    rebuildAttemptRef.current += 1;
    voiceLog(`mic.rebuild attempt ${rebuildAttemptRef.current}`, {
      audioContextState: audioSessionRef.current.getState?.() ?? '(none)',
    });
    rebuildingRef.current = true;
    try {
      pause();
    } finally {
      rebuildingRef.current = false;
    }
    rebuildInFlightRef.current = true;
    void start();
  };

  /** Every rebuild stayed silent: the existing failed-session path, with the
   *  cause named. Idle plus an error is what makes the wake agent switch itself
   *  off (releasing its lease); pause() hands the device back first. */
  failMicStallRef.current = () => {
    pause();
    if (!mountedRef.current) return;
    setStatus('error');
    setErrorMessage(MIC_STALL_FAILED_MESSAGE);
  };

  // RDP audio endpoints come and go as DEVICES, so a device appearing while
  // stalled is when a rebuild is most likely to work: run it now rather than
  // at the next backoff. Wake mode only -- no other surface stalls into this.
  useEffect(() => {
    if (mode !== 'wake') return;
    const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (!devices?.addEventListener) return;   // capability check: jsdom, old Safari
    const onDeviceChange = () => {
      if (!micStalledRef.current) return;
      voiceLog('mic.devicechange while stalled -- rebuilding now');
      runRebuildRef.current();
    };
    devices.addEventListener('devicechange', onDeviceChange);
    return () => devices.removeEventListener('devicechange', onDeviceChange);
  }, [mode]);

  const notifyReplyFinished = useCallback(() => {
    voiceLog('reply finished (reported)', { state: sessionState(), via: voiceCaller() });
    dispatch({ type: 'REPLY_FINISHED' });
  }, [dispatch, sessionState]);

  /**
   * TURN ATTRIBUTION, shared by the transcript and the verdict because the rule is
   * the same for both: a result carrying a turn id belongs to whoever OPENED that
   * turn. Mis-delivering either is a real bug -- a transcript would be auto-sent by
   * the wrong surface, a verdict would end a turn the user is still speaking into.
   *
   * An unattributed result (a surface that opens turns without an id, like Live
   * Assist) is accepted, and the caller's state check is what scopes it.
   */
  const ownsTurn = useCallback((turnId: number | null | undefined, what: string): boolean => {
    if (typeof turnId !== 'number' || ownedTurnsRef.current.includes(turnId)) return true;
    voiceLog(`${what} ignored -- belongs to another turn`, {
      theirs: turnId, mine: ownedTurnsRef.current,
    });
    return false;
  }, []);

  // --- live partial text ----------------------------------------------------
  // Attributed like the transcript: a partial belonging to another session's turn
  // is IGNORED rather than displayed, and ignoring it must not clear ours either.
  const sawPeekRef = useRef(false);
  const peek = socket?.sttPeek;
  useEffect(() => {
    if (peek === undefined) return;
    // Same rule as the transcript: a session that owns no turn claims nothing. An
    // UNATTRIBUTED partial (turnId null) is otherwise accepted by everyone, so an
    // armed wake session could display -- or blank -- the composer's live text.
    if (!holdsTurn(sessionState())) return;
    if (!ownsTurn(peek.turnId, 'partial')) return;
    // Recorded per TURN, not as a flag: this is the evidence that the turn about
    // to finalize had a transcript (the clear that ends the captions arrives in
    // the same socket message as the final that lost it), and the LAST words it
    // showed are what is kept if its final never comes.
    if (peek.text) rememberForTurn(lastPeekByTurnRef.current, peek.turnId, peek.text);
    // WAKE MODE: an OLDER turn of ours is one the user started over on (a
    // re-wake), so its partials are recorded and NOTHING ELSE. Shown, its
    // trailing partial -- or the clear that rides with its final -- would
    // overwrite the captions of the turn now open; dispatched, it would be
    // matched for an end phrase against a turn the user never said it into.
    // Dictation is different on purpose: a cycled phrase's last word arrives
    // AFTER the cycle and is part of what the user is watching, and dropping it
    // made the captions look clipped.
    if (machineConfigRef.current.mode === 'wake'
      && peek.turnId !== null && peek.turnId !== turnIdRef.current) return;
    // First partial of a turn only -- enough to time the round trip without
    // logging every keystroke of live captions. An empty peek ends the turn's
    // captions, so the next non-empty one is a first partial again.
    if (peek.text && !sawPeekRef.current) voiceLog('first partial', { chars: peek.text.length });
    sawPeekRef.current = !!peek.text;
    setCurrentPeek(peek.text);
    // The only text that reaches the reducer, and the whole input to endword's
    // decision. Every other mode ignores it, so this is unconditional: the
    // policy lives in ONE place, and a second `if (endword)` here is how the two
    // copies start disagreeing about what counts as the end of a turn.
    dispatch({ type: 'PEEK', text: peek.text });
  }, [peek, ownsTurn, sessionState, dispatch]);

  // --- a finished transcript ------------------------------------------------
  const sttResult = socket?.sttResult;
  useEffect(() => {
    if (!sttResult) return;
    const resultTurn = sttResult.turnId;
    const typed = typeof resultTurn === 'number';
    const holding = holdsTurn(sessionState());
    // A session consumes a result ONLY while it OWNS a turn: 'capturing' means the
    // turn is open, 'stopping' means it closed and its transcript is still in
    // flight. 'armed' and 'cooldown' own no turn, and merely testing for non-idle
    // let a wake session claim an unattributed result -- which is how it came to
    // speak the composer's dictation after a reconnect dropped the attribution.
    // The one exception is a final that NAMES a turn this session opened: that
    // is a LATE final, and it is kept below rather than dropped (2026-10-08).
    if (!holding && !(typed && ownedTurnsRef.current.includes(resultTurn))) return;
    if (!ownsTurn(resultTurn, 'transcript')) return;
    // An unattributed result is scoped by the state check above to the turn
    // this session holds, so it is attributed to that turn here.
    const turnKey = typed ? resultTurn : turnIdRef.current;
    const pendingWait = finalWaitTimersRef.current.get(turnKey);
    if (pendingWait) clearTimeout(pendingWait);
    finalWaitTimersRef.current.delete(turnKey);
    const config = machineConfigRef.current;
    // HOW the turn was closed, BY ITS OWN ID (design 2026-10-08, section 3.1) --
    // never the machine's state, which by now may describe a different turn.
    // Two decisions hang off it: the affirmative-close rule below, and the
    // drifted-final reconcile inside finalize (only the reducer knows the turn
    // was closed by an end phrase heard in a PARTIAL the final may no longer
    // carry at its tail). A turn with no recorded close is still open -- the
    // buffered path's 15 s auto-flush emits while it is.
    const closedBy = closeReasonByTurnRef.current.get(turnKey) ?? null;
    // The bound word that opened THIS turn, by its id; absent = a general fire,
    // which finalizes exactly as before.
    const wakeBinding = config.mode === 'wake' ? wakeBindingByTurnRef.current.get(turnKey) : undefined;
    const finalized = finalizeRoutedTranscript(sttResult.text, {
      // WAKE TURNS ONLY (design section 8): the composer and the workspace
      // lane run this same hook, and cancelling a dictation for lacking an
      // address it was never supposed to carry would delete dictation.
      routing: config.mode === 'wake' ? routingRef.current : undefined,
      endpointMode: config.endpoint,
      endPhrases: config.endPhrases,
      closedByEndPhrase: config.endpoint === 'endword' && closedBy === 'phrase',
      // The same lead-in the reducer's address peek reads with.
      ...(config.leadInWords ? { leadInWords: config.leadInWords } : {}),
      ...(wakeBinding ? { wakeBinding } : {}),
    });
    const detail = { closedBy, chunkId: sttResult.chunkId, reason: sttResult.reason ?? null };
    // Did a sink receive the turn? FINAL_SETTLED carries it: in wake mode a turn
    // that sent nothing has no reply to wait for (design section 3.5).
    let delivered = false;

    // A LATE FINAL: its turn already settled -- the wait ended, or the session
    // moved on. 2026-10-08 15:12:11: 179 chars landed 13 s after the client
    // stopped owning the turn and were dropped with no trace line. It is kept,
    // never sent: the moment the user could have meant it has passed. An empty
    // one -- including the server's 'no_stream' answer to a stop for a turn it
    // no longer has -- is only traced: there is nothing to keep, and it is not a
    // fault the user can act on.
    if (!holding || settledTurnsRef.current.has(turnKey)) {
      if (finalized.text && sttResult.reason !== 'no_stream') {
        preserveTurn(turnKey, finalized.text, LATE_FINAL_MESSAGE, 'late final PRESERVED', detail);
      } else {
        voiceLog('late final ignored -- its turn already settled and it carries nothing', {
          turnId: turnKey, ...detail,
        });
      }
      if (typed) retireTurnsThrough(resultTurn);
      return;
    }

    if (sttResult.reason === 'finalize_failed') {
      // A DEGRADED final: the recogniser failed to finish, and this is the last
      // partial it showed, not a decode. NEVER delivered (owner decision
      // 2026-10-08, even after an affirmative close) and always kept. The
      // stt_error that follows it for the same turn finds no wait left to end.
      const kept = finalized.text || lastPeekByTurnRef.current.get(turnKey) || '';
      if (kept) {
        preserveTurn(turnKey, kept, FINALIZE_FAILED_MESSAGE, 'degraded final PRESERVED -- finalize_failed', detail);
      } else {
        voiceLog('degraded final with nothing to keep', { turnId: turnKey, ...detail });
        if (mountedRef.current) setErrorMessage(lostTranscriptMessage(sttResult.reason, false));
      }
    } else if (sttResult.text) {
      if (finalized.endStrip !== 'none' && finalized.endStrip !== 'tail') {
        // The reconcile outcomes are TRACE MATERIAL either way: 'reconciled'
        // says drift was cut, and a refusal says why a drifted delivery went
        // through unchanged -- without the line, the next case B reads as the
        // fix not existing.
        voiceLog('endword tail ' + finalized.endStrip, {
          chars: finalized.text.length, chunkId: sttResult.chunkId,
        });
      }
      const sink = pendingSinkRef.current ?? sinkRef.current;
      // THE AFFIRMATIVE-CLOSE RULE (owner decision, 2026-08-27). A WATCHDOG
      // close -- the ceiling, the no-speech deadline on a turn with words, a
      // dead microphone, an unreachable server, a re-wake -- is a close the user
      // never signalled, so it may not DELIVER: the five-minute ceiling
      // delivering is what dumped a room's private conversation into the
      // displayed agent, with no undo. The words are PRESERVED through the same
      // recovery surface the no-address refusal uses (errorMessage + the
      // cancelled cue + the composer), so a legitimate long dictation costs one
      // manual Send rather than a leak. Keyed on the shared
      // WATCHDOG_CLOSE_REASONS list, not on named events, so a watchdog close
      // added next month inherits the rule.
      // A SIGNAL ONLY, like every refusal in this effect: the turn settles
      // exactly as usual, because useWakeAgent switches Phoenix OFF on 'idle'
      // WITH an errorMessage.
      const watchdogClosed = config.mode === 'wake' && closedBy !== null
        && WATCHDOG_CLOSE_REASONS.includes(closedBy);
      if (watchdogClosed && finalized.text) {
        preserveTurn(turnKey, finalized.text, watchdogCloseMessage(closedBy),
          'turn PRESERVED -- watchdog close, nothing delivered', detail);
      } else if (finalized.cancelled === 'no_address' && finalized.text) {
        // Multi mode, no agent named: the turn is NOT delivered anywhere
        // (owner decision -- guessing an agent for a coding instruction is
        // worse than losing the turn), and the refusal is loud. A SIGNAL ONLY:
        // everything below this branch still runs, so the turn settles exactly
        // as an empty final does -- useWakeAgent switches Phoenix OFF on
        // 'idle' WITH an errorMessage, and a report that also altered the
        // settling would disarm the hands-free agent every time it fired.
        voiceLog('turn CANCELLED -- no agent addressed', {
          chars: finalized.text.length, chunkId: sttResult.chunkId,
        });
        if (mountedRef.current) {
          setErrorMessage("No agent was addressed -- the turn was not sent. Say the agent name first, e.g. 'agent work'.");
        }
        // The spoken cancelled cue: a boundary, because the turn is closed.
        onCueBoundaryRef.current?.('cancelled', { reason: 'no_address' });
        // Preserved, not destroyed (decision 7.1): the consumer seeds the
        // composer so recovery is one click.
        onDiscardedTranscriptRef.current?.(finalized.text);
      } else if (finalized.cancelled === 'dangling_binding' && finalized.text) {
        // A BOUND word whose workspace no route row names any more: the roster
        // changed under the binding. Guessing a destination is the silent
        // misroute multi mode refuses, so it is refused like no_address --
        // loud, words preserved to the composer, settling untouched.
        voiceLog('turn CANCELLED -- the wake word is bound to a target no longer in the roster', {
          chars: finalized.text.length, workspaceId: wakeBinding?.workspaceId ?? null, chunkId: sttResult.chunkId,
        });
        if (mountedRef.current) {
          setErrorMessage('That wake word is bound to an agent that is no longer in the roster -- the turn was not sent. Re-bind it in Settings.');
        }
        onCueBoundaryRef.current?.('cancelled', { reason: 'dangling_binding' });
        onDiscardedTranscriptRef.current?.(finalized.text);
      } else if (finalized.cancelled === 'uncertain_address' && finalized.text) {
        // A DAMAGED address (core's nearMissAddress): "Church, reply ..." for
        // "agent church, reply ...". Delivering it to a guess is the misroute
        // measured on 2026-10-28, so it is never delivered. With one suggested
        // route the words go UNSENT to that agent's composer (the consumer
        // switches there and says so); with none -- two agents fit -- they go
        // to the displayed composer, like no_address. Settling untouched.
        const suggestion = finalized.suggestion ?? null;
        const toSuggestion = suggestion !== null && !!onUncertainAddressRef.current;
        voiceLog('turn HELD -- the address was heard damaged, nothing sent', {
          chars: finalized.text.length, suggestion: suggestion?.phrase ?? null,
          suggestedWorkspace: suggestion?.workspaceId ?? null, chunkId: sttResult.chunkId,
        });
        if (!toSuggestion && mountedRef.current) {
          setErrorMessage(suggestion
            ? `The agent name was unclear (did you mean '${suggestion.phrase}'?) -- the turn was not sent. Your words are in the composer.`
            : 'The agent name was unclear -- it could be more than one agent, so the turn was not sent. Your words are in the composer.');
        }
        onCueBoundaryRef.current?.('cancelled', { reason: 'uncertain_address' });
        if (toSuggestion) onUncertainAddressRef.current!(finalized.text, suggestion);
        else onDiscardedTranscriptRef.current?.(finalized.text);
      } else if (finalized.cancelled === 'empty_payload') {
        // An explicit capture command with nothing to capture. Unlike the
        // abandoned press below, this one is REPORTED: the user named an action
        // and expects it to have happened, so silence here is indistinguishable
        // from a successful capture of nothing.
        voiceLog('turn CANCELLED -- the command carried no payload', {
          action: finalized.action?.type, chunkId: sttResult.chunkId,
        });
        if (mountedRef.current) {
          setErrorMessage('Nothing was captured -- say what to capture after the command.');
        }
        onCueBoundaryRef.current?.('cancelled', { reason: 'empty_payload' });
      } else if (hasDeliverableTurn(finalized)) {
        // NOT `finalized.text`. A `view` action strips to nothing in its normal
        // form ("switch to anita send it") and still has work to do, and this
        // gate sits UPSTREAM of the delivery fork's own -- so asking the shared
        // predicate is what stops the two disagreeing. They did: the fork
        // carried the view exception and this one did not, and a bare switch
        // phrase was silently dropped with every test green.
        const meta = {
          chunkId: sttResult.chunkId, timestamp: sttResult.timestamp,
          action: finalized.action,
        };
        // The gap between the close-turn that asked for this and THIS line is the
        // number that matters when a phrase takes seconds to appear.
        // A VIEW performed from a damaged head ("To Anita" for "switch to
        // anita"): it sends nothing, so it is performed -- the trace says it
        // was a guess.
        if (finalized.nearMiss) {
          voiceLog('near-miss address performed as a VIEW (sends nothing)', {
            phrase: finalized.action?.phrase ?? null, workspaceId: finalized.action?.workspaceId ?? null,
          });
        }
        voiceLog('transcript delivered', {
          sink, chars: finalized.text.length, chunkId: sttResult.chunkId,
          action: finalized.action?.type ?? null,
          routedTo: finalized.action?.workspaceId ?? null,
        });
        delivered = true;
        if (sink === 'turn') onTurnRef.current(finalized.text, meta);
        else onDictateRef.current(finalized.text, meta);
      } else {
        // Nothing but the end phrase (or the address) was said: an empty
        // instruction, not a prompt and not a refusal. Sending it would put a
        // blank turn in front of the agent; reporting it would make an
        // abandoned press look like an error.
        voiceLog('transcript stripped to nothing -- not sent', {
          chunkId: sttResult.chunkId,
        });
      }
      // Only this turn's captions: after a re-wake the open turn is a newer one.
      if (turnKey === turnIdRef.current) setCurrentPeek('');
    } else {
      // A LOST TRANSCRIPT, not silence. An empty final consumes the turn and
      // routes to no sink, so without this the turn ends with no chirp, no chat
      // row and no error -- the agent simply appears to have ignored the user,
      // which is exactly how a server-side defect cost a morning undiagnosed.
      //
      // Two independent signals, either sufficient: the user WATCHED the words
      // appear in this turn, or the server named a reason the final was empty
      // ('no_stream' is the answer to a stop re-sent after a reconnect: the
      // stream died with the old link). A turn with neither is genuine silence
      // -- pressing the mic and changing your mind -- and reporting that would
      // make the surface worthless. The words that were shown are KEPT.
      //
      // A SIGNAL ONLY. Nothing below changes: the turn settles, the capture claim
      // is handed back, and the state machine runs exactly as it did. That matters
      // beyond tidiness -- useWakeAgent switches Phoenix OFF on 'idle' WITH an
      // error, so a report that also altered the settling would silently disarm
      // the hands-free agent every time this fired.
      const shown = lastPeekByTurnRef.current.get(turnKey);
      if (shown || sttResult.reason) {
        voiceLog('EMPTY final on a turn that had a transcript', {
          turnId: turnKey, showedWords: !!shown, ...detail,
        });
        if (shown) {
          preserveTurn(turnKey, shown, lostTranscriptMessage(sttResult.reason, true),
            'EMPTY final -- last partial PRESERVED', detail);
        } else if (mountedRef.current) {
          setErrorMessage(lostTranscriptMessage(sttResult.reason, false));
        }
      }
    }
    pendingSinkRef.current = null;
    // This turn has spoken for itself, and so has everything older.
    if (typed) retireTurnsThrough(resultTurn);

    // Settle the machine only for the turn it is stopping for. An older turn's
    // final (a re-woken turn, a cycled dictation phrase) must not end the wait
    // of the one behind it.
    if (sessionState() === 'stopping' && turnKey === turnIdRef.current) {
      dispatch({ type: 'FINAL_SETTLED', delivered });
      showIdle();
    }
  }, [sttResult, dispatch, sessionState, showIdle, ownsTurn, retireTurnsThrough, preserveTurn]);

  // --- a recogniser failure for one turn --------------------------------------
  // Declared AFTER the transcript effect on purpose: the server sends a degraded
  // final and THEN this for the same turn, and when both land in one commit the
  // final must be handled first so this finds no wait left to end.
  const sttError = socket?.sttError;
  useEffect(() => {
    if (!sttError) return;
    const failed = sttError.turnId;
    if (typeof failed !== 'number' || !finalWaitTimersRef.current.has(failed)) {
      voiceLog('stt_error -- no final wait open for that turn, nothing to end', {
        turnId: failed, message: sttError.message,
      });
      return;
    }
    // The server's finalize watchdog answers a wedged worker with this and no
    // final; waiting out the rest of the deadline would only delay the re-arm.
    voiceLog('stt_error ends the final wait', { turnId: failed, message: sttError.message });
    endFinalWait(failed, 'stt_error');
  }, [sttError, endFinalWait]);

  // --- an end-of-turn verdict ----------------------------------------------
  const turnVerdict = socket?.turnVerdict;
  useEffect(() => {
    if (!turnVerdict) return;
    if (!ownsTurn(turnVerdict.turnId, 'verdict')) return;
    dispatch({ type: 'TURN_VERDICT', id: turnVerdict.id, complete: turnVerdict.complete });
  }, [turnVerdict, dispatch, ownsTurn]);

  // --- reconnect re-arm -----------------------------------------------------
  // A server restart tears down the server-side stream. Without this the client
  // keeps "listening" while nothing is armed to receive the audio.
  const prevConnectedRef = useRef<boolean | undefined>(socket?.isConnected);
  useEffect(() => {
    const was = prevConnectedRef.current;
    const now = socket?.isConnected;
    prevConnectedRef.current = now;
    if (was !== false || now !== true) return;
    // STOPPING through a drop (2026-10-08): the stop and the final both died
    // with the old link, and the server destroyed the stream on close. Waiting
    // out the deadline for a transcript that cannot come is the silent-loss
    // shape this replaced, so the stop is re-sent for the owned turn: the
    // server answers a stop it has no stream for with a 'no_stream' final for
    // that turn, and the wait ends as a classified loss with the words kept.
    if (sessionState() === 'stopping' && finalWaitTimersRef.current.has(turnIdRef.current)) {
      voiceLog('reconnect while stopping -> stt_stop re-sent', { turnId: turnIdRef.current });
      socketRef.current?.stopStt({ turnId: turnIdRef.current });
      return;
    }
    if (sessionState() === 'capturing') {
      // The turn id MUST ride the re-arm. Without it the server marks the stream
      // unattributed, every result on the connection becomes claimable by any
      // session, and the attribution this phase added silently switches off --
      // exactly when a restart has made two sessions most likely to be listening.
      voiceLog('reconnect while capturing -> stt_start re-sent', {
        turnId: turnIdRef.current, bufferedFrames: turnPcmRef.current.length,
      });
      armAckWait();
      socketRef.current?.startStt({ ...buildStartConfig(), turnId: turnIdRef.current });
    }
  }, [socket?.isConnected, buildStartConfig, sessionState, armAckWait]);

  // --- server ack of stt_start ----------------------------------------------
  // On the ack for the CURRENT turn: flush the whole buffer in order (on a
  // reconnect that is the whole turn, replayed into the fresh server stream),
  // then audio streams live from handleAudioData.
  const sttAccepted = socket?.sttAccepted;
  useEffect(() => {
    if (!sttAccepted) return;
    if (sttAccepted.turnId !== turnIdRef.current) {
      voiceLog('stt_accepted ignored -- not the current turn', {
        got: sttAccepted.turnId, current: turnIdRef.current,
      });
      return;
    }
    if (sttAcceptedRef.current || sessionState() !== 'capturing') return;
    sttAcceptedRef.current = true;
    ackEverSeenRef.current = true;
    clearAckTimer();
    const s = socketRef.current;
    const frames = turnPcmRef.current;
    voiceLog('stt_accepted -- flushing buffered turn audio', {
      turnId: sttAccepted.turnId, frames: frames.length, bytes: turnPcmBytesRef.current,
    });
    if (s) for (const f of frames) s.sendAudioBinary(f);
  }, [sttAccepted, sessionState, clearAckTimer]);

  // A timer must not outlive the hook.
  useEffect(() => () => {
    if (ackTimerRef.current) clearTimeout(ackTimerRef.current);
  }, []);

  // --- audio level ring (throttled to ~15fps, idle while the tab is hidden) --
  const { isRecording, getAudioLevel } = audioSession;
  useEffect(() => {
    if (!isRecording) {
      setAudioLevel(0);
      return;
    }
    let frames = 0;
    const tick = () => {
      if (!mountedRef.current) return;
      if (++frames % 4 === 0 && document.visibilityState !== 'hidden') {
        setAudioLevel(getAudioLevel());
      }
      audioLevelRafRef.current = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      if (audioLevelRafRef.current) {
        cancelAnimationFrame(audioLevelRafRef.current);
        audioLevelRafRef.current = null;
      }
    };
  }, [isRecording, getAudioLevel]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearEndpointTimers();
      clearFinalWaits();
      cancelTimer(cooldownTimerRef);
      cancelTimer(noSpeechTimerRef);
      cancelTimer(replyTimerRef);
      cancelTimer(maxTurnTimerRef);
      cancelTimer(rebuildTimerRef);
      wakeGateRef.current = 'off';
      cancelTimer(bargeGraceTimerRef);
      // A session that unmounts mid-turn (a navigation) must hand the stream back,
      // or the surviving microphone is denied for the life of the page.
      releaseCapture();
      if (audioLevelRafRef.current) cancelAnimationFrame(audioLevelRafRef.current);
    };
  }, [clearEndpointTimers, clearFinalWaits, releaseCapture]);

  const getDiagnostics = useCallback((): VoiceSessionDiagnostics => ({
    sampleRate: audioSessionRef.current.getSampleRate(),
    audioState: audioSessionRef.current.getState(),
    frames: framesRef.current,
    wakeModelLoaded: wakeDetectorRef.current !== null,
  }), []);

  return {
    start,
    stop,
    pause,
    notifyReplyFinished,
    isListening: isRecording,
    audioLevel,
    // Pass-through, not a wrapper: both are stable identities from
    // useAudioSession and consumers put them in effect deps.
    getWaveform: audioSession.getWaveform,
    setWaveCapture: audioSession.setWaveCapture,
    currentPeek,
    endPhraseHeard,
    addressHeard,
    leadInWords,
    status,
    voiceState,
    errorMessage,
    micState,
    getDiagnostics,
  };
}
