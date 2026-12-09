/**
 * The hands-free "Hey Phoenix" agent -- now a MODE, not a surface.
 *
 * It runs `useVoiceSession` in `wake` mode against the VISIBLE chat socket
 * (`ChatSocketProvider`), so the spoken question and the answer land in the chat
 * panel by themselves. It replaces `usePhoenix` + `usePhoenixChatBridge`, which
 * between them owned a second hidden `/ws/chat` connection, a second capture
 * pipeline competing for the STT worker's single stream, a window event to
 * re-inject the user's turn into the visible transcript, a reply-correlation
 * heuristic, and a 30 s speak timeout that truncated healthy answers.
 *
 * What this hook owns, and nothing else does:
 *
 *  - THE SWITCH, WHICH IS A LEASE (2026-08-18). `voice.json` names the ONE device
 *    that listens (`wake.listener`) and this device is armed if and only if that
 *    name is its own -- resolved by `useWakeTuning`, never read raw here.
 *    Switching on writes THIS device's id, which by definition stops being any
 *    other device's id, so the device that had it disarms itself when the change
 *    reaches it over the `voice` stream topic. It was a shared boolean until
 *    2026-08-08 (arming the desktop opened the phone's microphone) and then a
 *    per-device boolean, which still allowed TWO armed devices: on 2026-08-18 two
 *    of them opened a turn 62 ms apart, both fed real audio, and neither produced
 *    a character -- one was preempted (`not_owner`), the other heard nothing. A
 *    name cannot hold two values, so that state is no longer expressible.
 *  - THE PER-TURN VOICE FLAG. `sendPrompt(..., { phoenix: true })` is what makes
 *    the server inject the spoken write-confirmation contract
 *    (`phoenixBlockOrEmpty` in routes/realtime/chat.js, contract in
 *    core/phoenix-contract.js), so the agent PROPOSES rather than performs a
 *    state-changing action. This is a SAFETY behaviour: lose the flag and the
 *    agent silently stops asking first.
 *  - THE REPLY GATE. Wake mode keeps the microphone open, so the detector must
 *    stay disarmed until the answer has actually been spoken, or the app wakes on
 *    its own voice. Two halves: `isStreaming` off the chat socket covers
 *    GENERATING, and the chat-tagged speech-activity signal covers READING IT
 *    ALOUD -- deliberately that signal and not the `tts_*` lifecycle, which says
 *    when the server stopped SENDING rather than when the audio stopped playing
 *    (see the reply gate below). Both quiet for REPLY_QUIET_MS -> it may re-arm
 *    -- unless the turn SENT something and its answer has not STARTED yet, in
 *    which case quiet is the pre-answer gap and only the bounded
 *    UNSTARTED_REPLY_GRACE_MS accepts it (2026-08-27).
 *  - THE TUNING TELEMETRY + DIAGNOSTICS PUBLISHERS. The wake-score readout the
 *    threshold slider is tuned against, the device-audio check, and the diag
 *    beacon that writes to CONFIG/phoenix-diag.log while a failure is happening
 *    on a device with no reachable console. Same window-event contracts as
 *    before, so `useWakeTelemetry` / `usePhoenixDiagnostics` are unchanged.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  useVoiceSession, wakeDetectorKey, type VoiceSocket, type TranscriptMeta, type VoiceMicState,
} from './useVoiceSession';
import {
  deliverRoutedTurn,
  heardHeadOf,
  expectsReply,
  earlyStopInput,
  type RoutedTurnCancelReason,
  type TerminalPick,
  type ClipboardOutcome,
  type DeliveredKind,
  type VoiceSentMessage,
} from './wakeTurnDelivery';
import { newMessageId } from './useWorkspaceAgentSocket';
import { playEarcon } from '../lib/chime';
import { isReservedTarget, type VoiceRoutingTarget, type VoiceRoutedAction } from '../lib/voiceRouting';
import type { CueStage } from '../lib/voiceCues';
import { useAmbientPublisher } from './ambient/useAmbientPublisher';
import { usePhoenixSettings } from './usePhoenixSettings';
import { useWakeTuning } from './useWakeTuning';
import { useWakeLease, UNNAMED_DEVICE_REFUSAL } from './useWakeLease';
import { useVoiceSessionConfig } from './useVoiceSessionConfig';
import { useVoiceConfig } from './useVoiceConfig';
import { useWakeHeads } from './useWakeHeads';
import type { VoiceWakeRole } from '../lib/voiceRouting';
import { earlyStopAction, sourceRowFor } from '../lib/voiceRoster';
import { voiceLog, takeVoiceLog } from '../lib/voiceLog';
import {
  subscribeAnySpeechActivity, isCueActivityReason,
} from '../lib/tts-event-source';
import type { VoiceState } from '../lib/voiceSessionMachine';
import type { ImageAttachment } from './useAttachments';
import { resolveChatByNumber } from '../lib/workspace-chat';
import {
  EMPTY_WAKE_TELEMETRY,
  PHOENIX_WAKE_TELEMETRY_EVENT,
  updateRollingMax,
  wakeTelemetryEqual,
  type RollingMaxState,
  type WakeTelemetry,
} from '../lib/phoenixWakeTelemetry';
import {
  EMPTY_PHOENIX_DIAGNOSTICS,
  PHOENIX_DIAGNOSTICS_EVENT,
  phoenixDiagnosticsEqual,
  readStaticPhoenixDiagnostics,
  type PhoenixDiagnostics,
} from '../lib/phoenixDiagnostics';

/** The chat socket, seen through the two holes the wake agent needs: the voice
 *  transport (shared with every other microphone) and the conversation. */
export interface WakeAgentSocket extends VoiceSocket {
  sendPrompt: (
    text: string,
    images?: ImageAttachment[],
    options?: { phoenix?: boolean; messageId?: string },
  ) => boolean;
  /** The General chat on screen -- where an unaddressed main-chat turn goes. */
  chatId?: string | null;
  /** True while the agent is producing an answer. */
  isStreaming: boolean;
  /**
   * The answer generated so far. Read ONLY as evidence of progress for the reply
   * wait (see REPLY_WAIT_MS): every change is a delta arriving. Optional because
   * a socket that cannot report it simply contributes no deltas.
   */
  currentStreamText?: string;
}

/**
 * The seam to the rostered workspace agents, supplied by the socket host.
 *
 * It is an INJECTED dependency and not something this hook builds, because the
 * hook is mounted in Layout for the whole life of the page and building it here
 * would mean opening a workspace agent socket per rostered agent whether or not
 * anyone is talking to them. Absent means "no host mounted", which is a
 * cancellation for a routed turn, never a silent drop.
 */
export interface WakeAgentRoutingHost {
  deliverToAgent?: (workspaceId: string, text: string, chatId?: string) => Promise<boolean>;
  /**
   * Where an UNADDRESSED turn goes -- a one-shot snapshot of the displayed
   * chat, taken at delivery. Injected for the same reason the delivery seam is:
   * this hook must stay drivable with no transport and no view provider. Its
   * absence is a cancellation, not a guess at the main chat.
   */
  getFallbackTarget?: () => VoiceRoutingTarget;
  /**
   * The three seams the SEND-NOTHING actions need. Injected like the delivery
   * seam and for the same reason: this hook is mounted in Layout for the life
   * of the page and must stay drivable in a test with no view provider, no
   * composer and no clipboard -- jsdom has none of the three.
   */
  switchView?: (workspaceId: string, chatId?: string) => void;
  /** RoutedTurnDeps.resolveViewChat: a view's chat, created when the workspace has none. */
  resolveViewChat?: (workspaceId: string) => Promise<string>;
  /**
   * Returns whether the words are SAFE (landed, or held for the entering
   * view's composer). `void` here once silently discarded the only signal that
   * a seed was dropped -- the type must match `RoutedTurnDeps.insertAtComposer`
   * so the fork can act on a false.
   */
  insertAtComposer?: (text: string) => boolean;
  writeClipboard?: (text: string) => Promise<ClipboardOutcome>;
  /** What the clipboard did, so a refusal can be said out loud. */
  onClipboard?: (outcome: ClipboardOutcome, text: string) => void;
  /**
   * The terminal seams (docs/plans/2026-08-28-voice-terminal-control-design.md),
   * injected for the reason every other seam is. They resolve "which terminal"
   * against the SERVER-held voice target -- neither this hook nor the fork
   * ever knows a PTY id. Absence of a seam a branch needs cancels loudly.
   */
  terminalInput?: (input: { sessionId?: string; text?: string; key?: 'enter' | 'ctrl-c' }) => Promise<boolean>;
  selectTerminal?: (name: string) => Promise<TerminalPick>;
  readTerminal?: (sessionId?: string) => Promise<string | null>;
  /** Put the terminal window on screen (the view-action shape for terminals); a pick opens that one. */
  showTerminal?: (pick?: { id: string; projectId: string }) => void;
  /** The terminal the focused chat-panel tab shows: null = none, { id: null } = a terminal tab with no terminal. */
  getDisplayedTerminal?: () => { id: string | null } | null;
  /**
   * Is the chat on screen a General Manager chat? Asked before a turn to the
   * manager target is sent (wakeTurnDelivery#sendToTarget); absent = no.
   */
  isManagerOnScreen?: () => boolean;
  /**
   * Is a General chat that is NOT Chief on screen (`chatId` when named)? Asked
   * before a turn to the main chat is sent (wakeTurnDelivery#sendToTarget); absent = no.
   */
  isGeneralOnScreen?: (chatId?: string) => boolean;
  /** The universal stop: speech, running generations, the voice-target
   *  terminal -- composed at Layout, idempotent throughout. */
  stopEverything?: () => void;
  /** Read-back audio -- dynamic text, synthesized on demand (useTerminalSpeech). */
  speakText?: (text: string) => void;
  /** Say what a terminalRun just executed. The caller owns the config gate. */
  echoRunCommand?: (command: string) => void;
  /** Hands a turn that was NOT delivered back for the composer to hold. */
  onDiscardedTranscript?: (text: string) => void;
  /**
   * A routed turn reached its agent. The consumer moves the chat window there
   * (the view FOLLOWS voice; nothing anywhere lets the view steer a turn --
   * every turn names its target in its own head phrase).
   */
  onDelivered?: (target: VoiceRoutingTarget, kind: DeliveredKind, mainChatSend: VoiceSentMessage | null) => void;
  /**
   * A DAMAGED address with one suggested route (`cancelled:
   * 'uncertain_address'`, 2026-10-29): NOTHING was sent. The consumer puts
   * `text` unsent in the suggested agent's composer, shows it, and says so.
   * Absent, the words take `onDiscardedTranscript` like a no-address turn.
   */
  onUncertainAddress?: (text: string, suggestion: VoiceRoutedAction) => void;
  /**
   * Play one spoken boundary cue. Injected like the delivery seam, because the
   * cue player owns the manifest and the serializing speech session -- this
   * hook only knows WHEN a boundary happened. The player itself degrades to
   * the beep; absent means no cue system is mounted (single mode).
   */
  playCue?: (stage: CueStage, agentPhrase: string | null) => void;
  /**
   * A NON-error notice, e.g. "Microphone dropped and reconnected": a fault the
   * session recovered from by itself. Not `error` -- that chip is what switches
   * the agent off, and this agent stayed on.
   */
  onNotice?: (message: string) => void;
}

export interface UseWakeAgentReturn {
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  /** What the session is actually doing: armed / capturing / speaking / ... */
  state: VoiceState;
  /** Live interim transcript of the utterance being captured. */
  interim: string;
  /**
   * The roster phrase latched from the live partial (or seeded by a bound wake
   * word), null when nothing is addressed yet. NON-AUTHORITATIVE, exactly as in
   * useVoiceSession: it chooses where the live words are DRAWN, never where the
   * turn is delivered (lib/livePreview#wakePreviewPlacement).
   */
  addressHeard: string | null;
  /** The session's lead-in words (useVoiceSession#leadInWords). */
  leadInWords: string[] | undefined;
  error: string | null;
  /**
   * 'stalled' while the open microphone delivers no frames and the session is
   * rebuilding it (useVoiceSession, design 2026-10-08 3.6). NOT an error and
   * not `state`: the agent stays ON and keeps its lease through a rebuild, and
   * only the third failed rebuild becomes `error`.
   */
  micState: VoiceMicState;
}

/**
 * How long the conversation must be quiet -- not generating, not speaking --
 * before the detector may re-arm. It absorbs the gap between `agent_end` and the
 * `tts_started` that follows it (one WebSocket round trip; the server sends
 * tts_started before it synthesizes anything), and it covers the playback still
 * draining in the worklet after the server has sent its last segment.
 */
const REPLY_QUIET_MS = 1500;

/**
 * The same wait with quick re-arm on. Much shorter because it is pure margin:
 * `appTalking` already goes false only once the playback has DRAINED, not when
 * the server stopped sending, so the reply is genuinely over by the time this
 * starts. It was the first of three delays that together left the agent deaf for
 * about five seconds after every answer.
 */
const QUICK_REPLY_QUIET_MS = 400;

/**
 * How long the gate waits, once the room is quiet, for an answer that has NOT
 * started yet -- on a turn that SENT something and so expects one.
 *
 * The quiet windows above measure the tail of a reply; this bounds the HEAD.
 * The delivery cue opens and closes the same speech-activity signal a reply
 * uses (deliberately -- the detector must not re-arm into the app's own cue),
 * so the quiet after the cue used to read as "the reply finished" while the
 * answer had not begun: measured 2026-08-27, the cue ended at 23:21:33.137, the
 * gate released the same moment, and the answer (a workspace agent's kokoro
 * audio, invisible to the chat socket's isStreaming) started at 23:21:39.138 --
 * ~10.5 s after delivery -- into an ARMED microphone.
 *
 * 15 s covers that measured 10.5 s delivery-to-answer gap with headroom for a
 * slower generation. The cost of the value: a sent turn whose answer never
 * becomes audible (TTS off, or an agent that answers with nothing) holds
 * `speaking` 15 s instead of ~1.5 s before the ordinary re-arm (barge-in still
 * listens throughout, so the wake word works in that window); and an answer
 * that takes LONGER than 15 s to start playing still re-arms early -- the old
 * defect, now bounded to slow generations instead of every turn.
 */
const UNSTARTED_REPLY_GRACE_MS = 15_000;

/**
 * The capture session's reply-wait window (`replyTimeoutMs`), passed to it
 * explicitly so the window the backstop waits and the recency the extension
 * demands are ONE value (it was the session's own default, also 90 s).
 *
 * At each boundary the backstop asks `isReplyActive()` whether to extend. That
 * used to be `isStreaming || appTalking` alone. Measured 2026-10-08
 * 15:01:24Z-15:08:01Z: 6 min 40 s in `speaking`, `reply wait EXTENDED` x4, after
 * a turn that delivered NOTHING. Now it is
 *
 *   appTalking || (isStreaming && progress inside the last window)
 *
 * and the asymmetry is deliberate. isStreaming can LATCH for good (it is not
 * reset on a socket drop, and a reconnect replays the server's stale flag), so
 * it counts only with PROGRESS behind it: a speech-activity event, an
 * isStreaming edge or a stream delta. appTalking needs no recency check because
 * it is already bounded -- useSpeechOutput's SPEECH_WATCHDOG_MS (120 s, reset by
 * every PCM chunk) force-closes a latched one -- and it MUST NOT have one:
 * playback emits one event when it starts and none while it plays, so a long
 * answer read aloud would otherwise re-arm mid-playback and wake on the app's
 * own voice. The measured case can therefore only have been a latched
 * isStreaming, which this catches at the first boundary.
 * MAX_REPLY_WAIT_EXTENSIONS in the session stays the hard cap either way.
 */
const REPLY_WAIT_MS = 90_000;

/** Publish the score readout at most this often. The detector produces one per
 *  ~80 ms audio chunk; a React render per chunk is not a readout, it is a leak. */
const TELEMETRY_PUBLISH_MS = 500;

/** How often the diagnostic beacon POSTs a snapshot while the agent is enabled. */
const BEACON_INTERVAL_MS = 2000;

/**
 * Most trace lines in one POST. The ring holds 200, so this only bites when a
 * drain was already going to report drops -- and the drain folds the truncation
 * into that same count, so the cap cannot hide anything. It exists so a burst
 * (or a page that ran for an hour before the first successful POST) cannot put
 * an unbounded body on the wire from a phone.
 */
const MAX_TRACE_LINES_PER_POST = 200;

/** A threshold change cannot take effect until the detector is rebuilt, and it is
 *  only rebuilt on an arm -- so re-arm, once, after the slider settles. */
const WAKE_REARM_DEBOUNCE_MS = 400;

/** How long a session must stay failed-and-idle before the agent switches itself
 *  off. Long enough for a start() that is already under way to report a state, so
 *  a restart is never mistaken for a failure; short enough to be invisible. */
const FAILURE_SETTLE_MS = 250;

export function useWakeAgent(
  socket: WakeAgentSocket | null,
  routingHost?: WakeAgentRoutingHost,
): UseWakeAgentReturn {
  const deliverToAgent = routingHost?.deliverToAgent;
  const getFallbackTarget = routingHost?.getFallbackTarget;
  const switchView = routingHost?.switchView;
  const resolveViewChat = routingHost?.resolveViewChat;
  const insertAtComposer = routingHost?.insertAtComposer;
  const writeClipboard = routingHost?.writeClipboard;
  const onClipboard = routingHost?.onClipboard;
  const terminalInput = routingHost?.terminalInput;
  const selectTerminal = routingHost?.selectTerminal;
  const readTerminal = routingHost?.readTerminal;
  const showTerminal = routingHost?.showTerminal;
  const getDisplayedTerminal = routingHost?.getDisplayedTerminal;
  const isManagerOnScreen = routingHost?.isManagerOnScreen;
  const isGeneralOnScreen = routingHost?.isGeneralOnScreen;
  const stopEverything = routingHost?.stopEverything;
  const speakText = routingHost?.speakText;
  const echoRunCommand = routingHost?.echoRunCommand;
  const onDiscardedTranscript = routingHost?.onDiscardedTranscript;
  const onNotice = routingHost?.onNotice;
  const onDelivered = routingHost?.onDelivered;
  const onUncertainAddress = routingHost?.onUncertainAddress;
  const playCue = routingHost?.playCue;

  /**
   * A routed turn that could not be delivered.
   *
   * Its own state rather than the session's `errorMessage`, because that one is
   * owned by `useVoiceSession` and is REPLACED on the next turn -- and because
   * the failed-session watchdog below switches the agent OFF on
   * `voiceState === 'idle'` WITH an errorMessage. A delivery failure must not
   * disarm the hands-free agent; the user should be able to say it again.
   */
  const [routingError, setRoutingError] = useState<string | null>(null);
  const reportUndeliverable = useCallback((phrase: string, reason: RoutedTurnCancelReason, detail?: string) => {
    // A refused `bind` carries its own reason (unknown word or target, or the
    // config save's 400); the phrase there is the bind row's, not a target.
    if (reason === 'bind_refused') {
      setRoutingError(detail ?? 'The wake word was not changed.');
      return;
    }
    // A refused terminal number carries the server's own line ("There is no
    // terminal 5. ..."), which is also spoken.
    if (reason === 'unknown_terminal') {
      setRoutingError(detail ?? 'That terminal was not found.');
      return;
    }
    if (reason === 'manager_not_on_screen') {
      setRoutingError('The Chief chat was not on screen, so nothing was sent. Your words are in the composer.');
      return;
    }
    if (reason === 'general_not_on_screen') {
      setRoutingError('No General chat came on screen, so nothing was sent. Your words are in the composer.');
      return;
    }
    setRoutingError(reason === 'no_host'
      ? `"${phrase}" is not connected right now -- the turn was not sent.`
      : `"${phrase}" could not take the turn -- it was not sent.`);
  }, []);
  // Only the THRESHOLD is read from here now; it is a property of the wake head,
  // not of the room, so it stays shared. `settingsLoaded` still gates everything
  // below, and more than ever: the lease itself comes from the server, and the
  // optimistic value before the GET lands is "nobody is listening" -- acting on
  // that would tear the microphone down on every page load.
  const [settings, , , settingsLoaded] = usePhoenixSettings();
  // The dozen session settings shared with the composer microphone and Live
  // Assist. Only the wake-specific ones below are resolved here.
  const sessionConfig = useVoiceSessionConfig();
  // Read live from the shared ['voice'] cache so a toggle applies to the next
  // turn rather than the next load: the early-stop gate (terminal.earlyStop),
  // and the wake agent's OWN end-of-turn mode.
  const voiceConfig = useVoiceConfig();
  const terminalEarlyStop = voiceConfig.terminal.earlyStop;
  /** How a WOKEN turn ends -- this surface's own mode, split from the composer's
   *  `endpoint.mode` on 2026-08-28 because a woken turn disarms the wake word for
   *  its whole length and so cannot afford `endword`. The full account is at
   *  VOICE_DEFAULTS.wake.endpoint (scripts/core/voice-config.js) and in
   *  hooks/AGENTS.md, which owns this rule for this subtree. */
  const wakeEndpoint = voiceConfig.wake.endpoint;
  /**
   * The installed wake-word heads (GET /api/voice/wake-heads). Under
   * openWakeWord the detector loads every non-off word FROM this catalog, so
   * until it lands nothing arms -- never a guessed catalog -- and a failed
   * fetch reaches the session as `Wake word unavailable: <error>`, the same
   * surface (and the same self-switch-off) as a model that will not load.
   */
  const wakeHeads = useWakeHeads();
  const wakeReady = settingsLoaded
    && (settings.wakeEngine !== 'openwakeword' || wakeHeads.heads !== null || wakeHeads.error !== null);
  /**
   * Re-point one wake word through the SAME save Settings uses; rejects with
   * the server's own refusal text (e.g. the last general word), which the bind
   * delivery speaks a fixed line for and shows verbatim.
   */
  const saveVoiceConfig = voiceConfig.save;
  const rebindWakeWord = useCallback(async (head: string, role: VoiceWakeRole) => {
    voiceLog('wake word re-bind by voice', { head, role });
    await saveVoiceConfig({ wake: { words: { [head]: role } } });
  }, [saveVoiceConfig]);
  // Whether THIS device listens (the lease) and how safe interrupting is here
  // (a property of the room). Same hook the settings panel displays, so the panel
  // cannot show one value while the agent obeys another.
  const wakeTuning = useWakeTuning();
  const enabled = wakeTuning.enabled;
  // The ONE place that turns "on/off" into a listener patch. Shared with the
  // settings panel and the header pill so the rule about what gets written has a
  // single home.
  const lease = useWakeLease();

  /**
   * Why the switch refused, when it did. Only one thing can refuse: a browser
   * that has never declared a capture device has no name for the lease to hold,
   * so it cannot be the listener. Kept beside the session's own error rather
   * than thrown, because the press comes from a header pill on a phone -- an off
   * switch that silently stays off is what sent the owner through three devices
   * looking for the one that was listening.
   */
  const [claimError, setClaimError] = useState<string | null>(null);

  // --- wake-score telemetry (written per detector frame, published on a timer) --
  const lastScoreRef = useRef<number | null>(null);
  const recentMaxRef = useRef<RollingMaxState | null>(null);
  const lastFireRef = useRef<{ score: number; at: number } | null>(null);
  const publishedTelemetryRef = useRef<WakeTelemetry>(EMPTY_WAKE_TELEMETRY);

  const handleWakeScore = useCallback((score: number | null, fired: boolean) => {
    if (score !== null) {
      lastScoreRef.current = score;
      recentMaxRef.current = updateRollingMax(recentMaxRef.current, score, performance.now());
      if (fired) lastFireRef.current = { score, at: Date.now() };
    }
  }, []);

  /** The accumulated scores as a snapshot. Read by BOTH publishers below -- the
   *  panel readout and the diag beacon -- so they cannot disagree about what
   *  "recent max" means. */
  const readWakeTelemetry = useCallback((): WakeTelemetry => ({
    lastScore: lastScoreRef.current,
    recentMaxScore: recentMaxRef.current?.max ?? null,
    lastFireScore: lastFireRef.current?.score ?? null,
    lastFireAt: lastFireRef.current?.at ?? null,
  }), []);

  /**
   * "Is the answer still happening?" -- declared up here because the capture
   * session below is given it as a callback, and the state that feeds it is
   * assembled further down (see "the reply gate"). The session's reply-wait
   * backstop asks it before re-arming, so an answer that outlives the window
   * extends the wait instead of re-arming into the app's own voice.
   */
  const replyActiveRef = useRef(false);
  /** The appTalking half of replyActive, mirrored on its own because only the
   *  OTHER half (isStreaming) is held to the progress requirement. */
  const appTalkingRef = useRef(false);
  /** When the answer last visibly MOVED (see REPLY_WAIT_MS). 0 = never, which is
   *  older than any window, so no progress ever recorded means no extension. */
  const lastReplyProgressAtRef = useRef(0);
  const isReplyActive = useCallback(() => {
    if (!replyActiveRef.current) return false;
    // Playback is bounded by its own watchdog; never cut it off here.
    if (appTalkingRef.current) return true;
    const sinceProgressMs = Date.now() - lastReplyProgressAtRef.current;
    if (sinceProgressMs < REPLY_WAIT_MS) return true;
    // Only isStreaming can be left here. Loud: the session's own "reply wait
    // over" line will say stillActive=false, which alone would hide that the
    // flag was still claiming an answer.
    voiceLog('reply STALLED -- isStreaming still true, no progress for a full window; not extending', {
      sinceProgressMs, windowMs: REPLY_WAIT_MS,
    });
    return false;
  }, []);

  /**
   * The two per-turn facts the reply gate's quiet timer branches on (see the
   * reply gate below). Refs, not state: they are read when a timer is armed,
   * never rendered, and every path that can change their answer already causes
   * the timer effect to re-run (a speech-activity event moves `appTalking`, a
   * generation moves `isStreaming`).
   *
   *   expectsReply -- THIS turn sent something, so an answer is coming.
   *                   Written where the turn's action is known (handleTurn),
   *                   cleared when a delivery fails and when a new turn opens.
   *   answerHeard  -- a NON-CUE speech source has been heard, or isStreaming
   *                   has gone true. Reset when the machine enters `speaking`,
   *                   so one turn's answer cannot satisfy the next turn's gate.
   */
  const expectsReplyRef = useRef(false);
  const answerHeardRef = useRef(false);

  // Silencing the reply the wake word interrupts is no longer this hook's job:
  // `useVoiceSession` runs the reducer's `stop-speech` against EVERY surface
  // (owner, 2026-10-18 -- a workspace agent's answer must stop too, and the old
  // chat-only stop here was the one place a surface could be left talking).

  /**
   * The phrase a spoken cue is asked for. Cues are rendered and keyed per
   * CONFIGURED row phrase (voice-cue-render.js), but an alias- or "switch to"-
   * addressed turn carries the phrase that was SPOKEN, which has no cue file --
   * the player would fall back to the beep and the cue POST would 400. Mapped to
   * the source row through the same lookup the address earcon uses. A phrase no
   * row produced (the fallback target's) is already a row phrase and passes
   * through unchanged.
   */
  const cuePhraseOf = useCallback(
    (phrase: string) => sourceRowFor(sessionConfig.routing?.agents, phrase)?.row.phrase ?? phrase,
    [sessionConfig.routing],
  );

  // --- the spoken turn -------------------------------------------------------
  // Depends on `socket` rather than mirroring it into a ref: useVoiceSession
  // already keeps the LATEST onTurn behind a ref of its own, so an unstable
  // callback costs nothing and cannot go stale.
  const handleTurn = useCallback((text: string, meta?: TranscriptMeta) => {
    if (!socket) {
      voiceLog('wake turn DROPPED -- no socket');
      return;
    }
    const action = meta?.action ?? null;
    // Whether an ANSWER is coming, decided by the action type exactly as the
    // delivery forks on it: unrouted, routed and fallback turns SEND and will
    // be answered (a fallback with a terminal on screen is typed there, so it
    // is not); view, dictate and every terminal action send nothing to an
    // agent, so quiet after their cue really is the end and the gate must not
    // sit out the unstarted-reply grace for a reply that was never going to
    // exist. terminalRead is DELIBERATELY in the expects-nothing set even
    // though it produces audio: its read-back plays through the cue-tagged
    // activity path, so an expectant gate would wait the full grace for a
    // non-cue answer that never comes -- the mic being armed during read-back
    // is the standing cue posture, and only the wake phrase can fire it. The
    // positive list is deliberate: a new action type defaults to "expects
    // nothing", which can only make the gate release early, never hold the
    // microphone hostage.
    expectsReplyRef.current = expectsReply(action, getDisplayedTerminal?.());
    voiceLog('wake turn -> prompt', {
      chars: text.length, phoenix: true,
      action: action?.type ?? null, target: action?.workspaceId ?? null,
      mainChatOnScreen: socket.chatId ?? null,
      // A fallback matched no address: its first words show whether one was
      // misheard (the Jarvis misfires were invisible with chars= alone).
      ...(action?.type === 'fallback' ? { heard: heardHeadOf(text) } : {}),
    });
    // The main-chat message this turn became, for the Undo offer. The id is
    // minted HERE so it is known without asking the socket afterwards; the
    // server persists the prompt under it, which is what a rewind looks up.
    let mainChatSend: VoiceSentMessage | null = null;
    void deliverRoutedTurn(text, action, {
      // The `phoenix` flag is the SAFETY behaviour: without it the server does
      // not inject the write-confirmation contract and the agent stops asking
      // before it changes anything. It is per-turn, so it has to ride every
      // wake prompt -- on BOTH branches, since a rostered agent has a working
      // directory and more to lose than the chat lane does.
      sendToChat: (t) => {
        const messageId = newMessageId();
        const sent = socket.sendPrompt(t, undefined, { phoenix: true, messageId });
        mainChatSend = sent && socket.chatId ? { chatId: socket.chatId, messageId } : null;
        return sent;
      },
      deliverToAgent,
      // "chat N" reads the live chat list (core/voice-chat-number.js numbering).
      resolveChatNumber: resolveChatByNumber,
      isManagerOnScreen,
      isGeneralOnScreen,
      getFallbackTarget,
      switchView,
      resolveViewChat,
      insertAtComposer,
      writeClipboard,
      onClipboard,
      terminalInput,
      selectTerminal,
      readTerminal,
      showTerminal,
      getDisplayedTerminal,
      stopEverything,
      speakText,
      echoRunCommand,
      rebindWakeWord,
      // Snapshotted at delivery: what a spoken "bind" is read against.
      wakeBind: {
        catalog: wakeHeads.heads,
        words: settings.wakeWords,
        agents: sessionConfig.routing?.agents ?? [],
      },
      onDelivered: (deliveredTarget, kind) => {
        voiceLog('wake turn delivered', {
          workspaceId: deliveredTarget?.workspaceId ?? null, kind,
        });
        // The spoken cue and the view switch both hang off the same delivery
        // fact, so they cannot disagree about whether it landed. The KIND is
        // the cue stage: a fallback says where it went in different words, so
        // a misroute never sounds like an addressed send.
        //
        // A NULL target is a `dictate` turn -- it reached no chat, so the view
        // must not follow it anywhere. The cue still plays, because a turn
        // whose success is "nothing was sent" is otherwise silent.
        playCue?.(kind, deliveredTarget ? cuePhraseOf(deliveredTarget.phrase) : null);
        if (deliveredTarget) {
          onDelivered?.(deliveredTarget, kind,
            isReservedTarget(deliveredTarget.workspaceId) ? mainChatSend : null);
        }
      },
      onCancelled: (t, reason, cancelledTarget, detail) => {
        // A cancelled turn reached nobody: no answer is coming, so the gate
        // must not wait out the grace for one.
        expectsReplyRef.current = false;
        voiceLog('wake turn CANCELLED', { reason, target: cancelledTarget.workspaceId, detail: detail ?? null });
        // Loud, and never a fall back to chat. The text is preserved so the
        // turn is recoverable in one click rather than destroyed.
        // The ERROR names what the user SAID (an alias reads as their own words);
        // the CUE is keyed on the configured row, so it asks for that phrase.
        // An unknown "chat N" is a small slip, not a fault: a toast with the
        // chat count (also spoken by the delivery), not the sticky error strip.
        if (reason === 'unknown_chat') onNotice?.(detail ?? 'There is no chat by that number.');
        else reportUndeliverable(cancelledTarget.phrase, reason, detail);
        playCue?.('cancelled', cuePhraseOf(cancelledTarget.phrase));
        onDiscardedTranscript?.(t);
      },
    });
  }, [socket, deliverToAgent, isManagerOnScreen, isGeneralOnScreen, getFallbackTarget, switchView, resolveViewChat, insertAtComposer,
    writeClipboard, onClipboard, terminalInput, selectTerminal, readTerminal,
    showTerminal, getDisplayedTerminal, stopEverything, speakText, echoRunCommand, reportUndeliverable,
    onDiscardedTranscript, onDelivered, playCue, cuePhraseOf, rebindWakeWord, onNotice,
    wakeHeads.heads, settings.wakeWords, sessionConfig.routing]);

  /**
   * The addressed agent, announced the moment the head phrase lands in a partial.
   *
   * A MOTIF, not speech, and the constraint is hard: this fires while the STT
   * turn is still OPEN, so a spoken cue would be transcribed into the live
   * partial -- exactly where the address matcher reads -- corrupting the prompt
   * and possibly breaking the match that triggered it. The motif still answers
   * the question that matters mid-sentence, which is "did it hear the right
   * agent", and it answers it early enough to stop and start over. The SPOKEN
   * cues play at boundaries, where no turn is open.
   *
   * The roster position is the motif's identity, so it stays stable as long as
   * the roster order does.
   */
  const handleAddressCue = useCallback((phrase: string, workspaceId?: string) => {
    // A BOUND wake word shows its chat the moment it fires, BEFORE the motif
    // lookup below (a main-chat binding has no roster row and returns there).
    // Saying the word alone is how the owner looks at an agent; a command that
    // follows still routes at the final, to the chat now on screen.
    if (workspaceId && switchView) {
      voiceLog('wake bound fire -- showing target', { workspaceId });
      switchView(workspaceId);
    }
    // An alias or a derived "switch to" phrase plays its SOURCE row's motif.
    const index = sourceRowFor(sessionConfig.routing?.agents, phrase)?.index ?? -1;
    if (index < 0) return;
    voiceLog('wake address cue', { phrase, index });
    playEarcon(index);
    // THE EARLY STOP -- the one sanctioned bend of positive-early/negative-late
    // (docs/plans/2026-08-28-voice-terminal-control-design.md, phase 6). A
    // terminalStop phrase heard in a LIVE PARTIAL fires Ctrl+C now, cutting the
    // voice stop from ~3-5 s to ~1-2 s; the authoritative match at the final
    // fires it again, which is harmless -- Ctrl+C at an idle prompt is a no-op.
    // Config-gated, and one-shot per turn by construction: the reducer's
    // address-cue effect fires once per addressHeard latch. A spurious fire
    // (partial matched, final did not) is legible in the trace as this line
    // with no matching "wake turn -> prompt" for a stop action after it.
    const early = terminalEarlyStop ? earlyStopAction(sessionConfig.routing?.agents ?? [], phrase) : null;
    if (early === 'terminalStop' && terminalInput) {
      voiceLog('wake EARLY terminal stop -- ctrl-c from live partial', { phrase });
      void terminalInput(earlyStopInput(getDisplayedTerminal?.())).then((ok) => {
        if (!ok) voiceLog('wake early terminal stop REFUSED (no target or dead session)');
      });
    } else if (early === 'stopAll' && stopEverything) {
      // The universal stop, early: this is the phrase whose whole meaning is
      // "make it quiet NOW", so waiting for the end phrase would be the bug.
      // Idempotent throughout; the authoritative final delivers it again.
      voiceLog('wake EARLY stop-everything from live partial', { phrase });
      stopEverything();
    }
  }, [sessionConfig.routing, terminalEarlyStop, terminalInput, getDisplayedTerminal, stopEverything, switchView]);

  /** Wake mode never dictates. Present because the hook takes both sinks. */
  const handleDictate = useCallback((text: string) => {
    voiceLog('wake dictate IGNORED -- wake mode always sends', { chars: text.length });
  }, []);

  /**
   * The session's no-address cancellation. The session already decided (the
   * authoritative finalize refused the turn and set errorMessage); this hook
   * only relays the boundary to the cue player. A boundary by construction:
   * the turn is closed when the session fires it, so the spoken cue cannot be
   * transcribed into a partial the head matcher reads.
   */
  const handleCueBoundary = useCallback((stage: 'cancelled') => {
    playCue?.(stage, null);
  }, [playCue]);

  const session = useVoiceSession({
    socket,
    mode: 'wake',
    sink: 'turn',
    ...sessionConfig,
    // AFTER the spread, deliberately: `sessionConfig` carries the composer's
    // `endpoint.mode`, and this surface answers that question for itself.
    endpoint: wakeEndpoint,
    wakeThreshold: settings.wakeThreshold,
    wakeEngine: settings.wakeEngine,
    wakePhrases: settings.wakePhrases,
    // openWakeWord: every non-off word loads from the catalog; a word's role is
    // read at fire time, so a re-bind reaches the next fire with no rebuild.
    wakeWords: settings.wakeWords,
    wakeHeads: wakeHeads.heads,
    wakeHeadsError: wakeHeads.error,
    // Warms the detector through the cooldown, so it is not still refilling its
    // context once the wait is already over.
    quickRearm: wakeTuning.quickRearm,
    // The wake word may interrupt a reply. On by default; a device whose room
    // false-fires on the app's own voice can turn it off for itself.
    bargeIn: wakeTuning.bargeIn,
    // How this session names itself to the composer microphone, which shares the
    // socket's ONE capture stream with it.
    label: 'the hands-free agent',
    replyTimeoutMs: REPLY_WAIT_MS,
    isReplyActive,
    onWakeScore: handleWakeScore,
    onDictate: handleDictate,
    onTurn: handleTurn,
    onAddressCue: handleAddressCue,
    onCueBoundary: handleCueBoundary,
    // A no-address turn's words are preserved into the composer (owner
    // decision 7.1) exactly as an undeliverable turn's are -- one recovery
    // surface for both refusals.
    onDiscardedTranscript,
    onUncertainAddress,
    onNotice,
  });

  const { start, pause, notifyReplyFinished, voiceState, currentPeek, errorMessage, getDiagnostics } = session;

  /**
   * Publish this session to the ambient bus -- the LEVEL and the WAVEFORM both.
   *
   * THE WAKE SESSION IS A SECOND MICROPHONE and ambient mode is its face. It
   * published the level here and nothing else, so the surface knew the room was
   * loud but could not draw its shape: `signed` stayed false for the whole
   * session and the band was a mirrored envelope in the one mode the surface is
   * for. Both halves now leave through `useAmbientPublisher`, so a microphone
   * cannot be half-connected again.
   *
   * Reading only, exactly like the composer's: nothing here opens a capture,
   * and the bus keeps one slot per publisher so an idle composer cannot blank
   * a live wake session or the reverse.
   */
  useAmbientPublisher(session);

  /**
   * Latest-value mirrors for the three timer-driven readers below (the debounced
   * re-arm, the telemetry publisher, the beacon). Written in an effect rather than
   * during render because every reader runs long after the commit, so there is no
   * ordering question -- and a ref written during render is exactly what
   * react-hooks/refs objects to.
   */
  const voiceStateRef = useRef<VoiceState>(voiceState);
  const errorRef = useRef<string | null>(errorMessage);
  const enabledRef = useRef(enabled);
  // The lease writer is mirrored for the same reason: it closes over a fresh
  // react-query mutation every render, while `setEnabled` must stay
  // referentially stable for the header's Phoenix key, and the
  // self-disable timeout below fires long after its own commit.
  const setListeningRef = useRef(lease.setListening);
  useEffect(() => {
    voiceStateRef.current = voiceState;
    errorRef.current = errorMessage;
    enabledRef.current = enabled;
    setListeningRef.current = lease.setListening;
  });

  // --- enabled <-> the session ----------------------------------------------
  // Only after the server config has landed: until then `settings` holds
  // optimistic defaults, and treating the default-to-stored transition as a user
  // action is what used to tear the microphone down on every page load.
  // A REMOTE change travels this same path: `enabled` goes false when another
  // device claims the lease, so `pause()` runs and -- in wake mode -- destroys
  // the mic session. That is why the disarm is not `pause({ keepMic: true })`:
  // the opt-out exists for the threshold re-arm, which starts again in the same
  // tick, while this is a genuine stop that has to release the device.
  // And, under openWakeWord, only once the head catalog has answered (loaded or
  // failed): arming before it would build no detector, and the catalog's
  // arrival would then cost a pause/start cycle.
  const prevEnabledRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!wakeReady) return;
    if (prevEnabledRef.current === enabled) return;
    const first = prevEnabledRef.current === null;
    prevEnabledRef.current = enabled;
    if (enabled) {
      voiceLog('wake agent enabled', { first });
      void start();
    } else if (!first) {
      voiceLog('wake agent disabled');
      pause();
    }
  }, [enabled, wakeReady, start, pause]);

  /**
   * A FAILED session must not leave the UI claiming to listen.
   *
   * Both failure paths in the capture hook -- a microphone that will not open and
   * a wake detector that will not load -- release the session to 'idle' and report
   * an error. The stored `enabled` stayed true, and the effect above only acts on a
   * CHANGE of it, so the header showed "Phoenix ON" with a live-looking dot, the
   * error chip stuck, and nothing running.
   *
   * So the agent switches ITSELF off, keeping the error visible: an honest "OFF,
   * because <reason>" beats a lie, and the toggle then works normally (turning it
   * back on is a real change again, which retries).
   *
   * IT RELEASES THE LEASE AND DOES NOTHING ELSE -- `listener: null`, never
   * another device's id. That is the point rather than a detail, in both
   * directions: this used to write the shared boolean `false`, so a desktop with
   * no working microphone switched Phoenix off on the phone that was listening
   * fine; and handing the lease ON would be the same bug reflected -- one broken
   * machine opening a microphone in a room nobody is standing in.
   *
   * It can only ever release its OWN lease, by construction: the effect returns
   * early unless `enabled`, and `enabled` means the lease already names this
   * device. A device that is not the listener has nothing to release and writes
   * nothing.
   */
  // ONCE per failure. This is a PUT with a round trip, and the effect re-runs on
  // every render the response causes -- re-entering here would be a write storm
  // rather than a fix.
  const selfDisabledRef = useRef(false);
  useEffect(() => {
    if (!settingsLoaded) return;
    const failed = voiceState === 'idle' && !!errorMessage;
    if (!enabled || !failed) {
      selfDisabledRef.current = false;
      return;
    }
    if (selfDisabledRef.current) return;
    // CONFIRMED after letting things settle, against the latest values rather than
    // this snapshot. The enable effect above runs in the same commit and may have
    // just called start(), whose cleared error and new state are not visible here
    // yet -- acting on the snapshot switched the agent off again the instant the
    // user switched it back on.
    const id = setTimeout(() => {
      if (!enabledRef.current || voiceStateRef.current !== 'idle' || !errorRef.current) return;
      selfDisabledRef.current = true;
      voiceLog('wake agent turning ITSELF off -- the session failed', { error: errorRef.current });
      setListeningRef.current(false);
    }, FAILURE_SETTLE_MS);
    return () => clearTimeout(id);
  }, [settingsLoaded, enabled, voiceState, errorMessage]);

  // A change to what the detector is BUILT from -- the engine, the sherpa
  // phrases, or openWakeWord's threshold -- only reaches it when it is rebuilt,
  // which happens on an arm. Re-arm once the value settles -- and only while
  // merely armed: doing it mid-turn would drop the utterance, the answer or its
  // audio. Keyed on `wakeDetectorKey`, the same definition the session's rebuild
  // check uses, so a threshold move under sherpa re-arms nothing.
  // The key carries the LOADED head set (ids + URLs), so binding a word on or
  // off rebuilds at this re-arm, while re-pointing a word's role does not.
  const detectorKey = wakeDetectorKey(
    settings.wakeEngine, settings.wakePhrases, settings.wakeThreshold, settings.wakeWords, wakeHeads.heads,
  );
  const prevDetectorKeyRef = useRef<string | null>(null);
  const rearmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!wakeReady) return;
    if (prevDetectorKeyRef.current === null) {
      prevDetectorKeyRef.current = detectorKey;   // initialisation, not a change
      return;
    }
    if (prevDetectorKeyRef.current === detectorKey) return;
    prevDetectorKeyRef.current = detectorKey;
    if (rearmTimerRef.current) clearTimeout(rearmTimerRef.current);
    rearmTimerRef.current = setTimeout(() => {
      rearmTimerRef.current = null;
      if (!enabled) return;
      if (voiceStateRef.current !== 'armed') return;       // a turn started meanwhile
      voiceLog('wake re-arm for new detector settings', { detector: detectorKey });
      // keepMic: this is a rebuild of the DETECTOR, not the user switching the
      // agent off, and it starts again in the same tick. Releasing the device
      // here would buy a second getUserMedia outside any user gesture -- which is
      // where iOS starts an AudioContext suspended and the no-audio watchdog
      // then fires -- to close a microphone for a few milliseconds.
      pause({ keepMic: true });
      void start();
    }, WAKE_REARM_DEBOUNCE_MS);
    return () => {
      if (rearmTimerRef.current) {
        clearTimeout(rearmTimerRef.current);
        rearmTimerRef.current = null;
      }
    };
  }, [detectorKey, enabled, wakeReady, start, pause]);

  // --- the reply gate --------------------------------------------------------
  // Reading the answer aloud is the app's own voice coming back through the
  // microphone, so "the reply is over" needs BOTH halves: the agent has stopped
  // generating, and the app has stopped TALKING.
  //
  // The second half is PLAYBACK, not delivery. The tts_* lifecycle alone is not
  // it: on the kokoro path `tts_done` means the SERVER finished SENDING, and a
  // cached or fast-synthesized 30 s answer arrives in about a second -- so a gate
  // that released on tts_done re-armed the detector with most of the answer still
  // queued in the playback worklet. `useSpeechOutput` is the one place that can see
  // both an open speech session and audio still draining, on either backend, and
  // publishes exactly that (see subscribeAnySpeechActivity).
  //
  // IT IS THE AGGREGATE ACROSS EVERY SPEAKER, not the chat surface's own signal.
  // While the chat panel was the only thing that could talk, "is chat speaking"
  // and "is the app speaking" were one question. A voice-routed turn is answered
  // by a WORKSPACE AGENT on its own tagged tts source, so a chat-only gate is
  // deaf to that audio and re-arms the detector into the middle of the app's own
  // reply -- it wakes itself. Two rostered agents can also finish at once, and
  // the room is not quiet until both have stopped.
  //
  // QUIET BEFORE THE ANSWER HAS BEGUN IS NOT THE ANSWER ENDING (2026-08-27).
  // The delivery cue opens and closes this same signal -- deliberately, so the
  // detector cannot re-arm into the app's own cue -- which leaves a quiet gap
  // between the cue ending and the answer's first audio. The gate therefore
  // tracks whether THIS turn's answer has STARTED: a non-cue speech source
  // heard (`isCueActivityReason` is the one definition of which reasons are
  // cues), or isStreaming gone true. While a turn that SENT something has no
  // started answer, quiet is the pre-answer gap and only the bounded
  // UNSTARTED_REPLY_GRACE_MS accepts it as finished; once an answer has been
  // heard -- or the turn sent nothing and no answer is coming -- the short
  // quiet windows behave exactly as they always have.
  const [appTalking, setAppTalking] = useState(false);
  useEffect(() => subscribeAnySpeechActivity((speaking, reason) => {
    voiceLog('app speech activity', { speaking, reason });
    // The aggregate emits on CHANGE only, so an answer that starts while a cue
    // is still audible is not seen here. That misses only in the safe
    // direction: the gate waits the grace instead of the short quiet.
    if (speaking && !isCueActivityReason(reason)) answerHeardRef.current = true;
    // Every event is progress, cues included: something in the room changed.
    lastReplyProgressAtRef.current = Date.now();
    setAppTalking(speaking);
  }), []);

  // Progress stamps for the reply wait: an isStreaming EDGE and a stream DELTA.
  // Edges only, via a previous-value ref, so the mount run (no change) is not
  // mistaken for an answer moving.
  const isStreaming = socket?.isStreaming ?? false;
  const prevIsStreamingRef = useRef(isStreaming);
  useEffect(() => {
    if (isStreaming) answerHeardRef.current = true;
    if (prevIsStreamingRef.current !== isStreaming) {
      prevIsStreamingRef.current = isStreaming;
      lastReplyProgressAtRef.current = Date.now();
    }
  }, [isStreaming]);
  const currentStreamText = socket?.currentStreamText ?? '';
  const prevStreamTextRef = useRef(currentStreamText);
  useEffect(() => {
    if (prevStreamTextRef.current === currentStreamText) return;
    prevStreamTextRef.current = currentStreamText;
    lastReplyProgressAtRef.current = Date.now();
  }, [currentStreamText]);

  // The per-turn reset, on ENTERING `speaking` -- the latest point before the
  // quiet timer can run, so audio still draining from an interrupted previous
  // reply cannot pre-satisfy this turn's latch. Seeded from isStreaming rather
  // than false: a generation that began before the machine settled here is
  // this turn's answer already under way. `expectsReply` is instead cleared
  // when a new turn OPENS, because handleTurn writes it while the machine is
  // still `stopping` and a reset on entry would discard it.
  const prevVoiceStateRef = useRef<VoiceState | null>(null);
  useEffect(() => {
    const previous = prevVoiceStateRef.current;
    prevVoiceStateRef.current = voiceState;
    if (voiceState === previous) return;
    if (voiceState === 'capturing') expectsReplyRef.current = false;
    if (voiceState === 'speaking') answerHeardRef.current = isStreaming;
  }, [voiceState, isStreaming]);

  const replyActive = isStreaming || appTalking;
  useEffect(() => {
    replyActiveRef.current = replyActive;
    appTalkingRef.current = appTalking;
  });

  useEffect(() => {
    if (voiceState !== 'speaking') return;
    if (replyActive) return;
    // Reading the refs here is sound: anything that changes their answer also
    // moves `replyActive` or `voiceState`, so this effect re-runs and re-reads.
    const awaitingAnswer = expectsReplyRef.current && !answerHeardRef.current;
    const id = setTimeout(
      () => notifyReplyFinished(),
      awaitingAnswer
        ? UNSTARTED_REPLY_GRACE_MS
        : (wakeTuning.quickRearm ? QUICK_REPLY_QUIET_MS : REPLY_QUIET_MS),
    );
    return () => clearTimeout(id);
  }, [voiceState, replyActive, notifyReplyFinished, wakeTuning.quickRearm]);

  // --- telemetry + diagnostics publishers -----------------------------------
  // One interval for both, and only a changed snapshot is published: the wake
  // detector feeds ~12 times a second and neither readout is worth a render each.
  // Page-lifetime constants (secure context, mediaDevices, crossOriginIsolated):
  // read exactly once, and held as a VALUE so the publishers below can close over
  // it without reading a ref during render.
  const [staticDiagnostics] = useState(readStaticPhoenixDiagnostics);
  const publishedDiagnosticsRef = useRef<PhoenixDiagnostics>({
    ...EMPTY_PHOENIX_DIAGNOSTICS,
    ...staticDiagnostics,
  });
  useEffect(() => {
    const id = setInterval(() => {
      const telemetry = readWakeTelemetry();
      if (!wakeTelemetryEqual(publishedTelemetryRef.current, telemetry)) {
        publishedTelemetryRef.current = telemetry;
        window.dispatchEvent(
          new CustomEvent<WakeTelemetry>(PHOENIX_WAKE_TELEMETRY_EVENT, { detail: telemetry }),
        );
      }

      const audio = getDiagnostics();
      const diagnostics: PhoenixDiagnostics = {
        ...staticDiagnostics,
        audioSampleRate: audio.sampleRate,
        audioState: audio.audioState,
        error: errorRef.current,
      };
      if (!phoenixDiagnosticsEqual(publishedDiagnosticsRef.current, diagnostics)) {
        publishedDiagnosticsRef.current = diagnostics;
        window.dispatchEvent(
          new CustomEvent<PhoenixDiagnostics>(PHOENIX_DIAGNOSTICS_EVENT, { detail: diagnostics }),
        );
      }
    }, TELEMETRY_PUBLISH_MS);
    return () => clearInterval(id);
  }, [getDiagnostics, staticDiagnostics, readWakeTelemetry]);

  // --- the diagnostic beacon (owner decision 2026-07-25: KEEP) --------------
  // An on-screen readout does not replace a record written WHILE a failure is
  // happening on a device whose console cannot be opened. Best-effort by design.
  const beaconFramesRef = useRef(0);
  const traceInFlightRef = useRef(false);
  useEffect(() => {
    const id = setInterval(() => {
      // --- the client voice trace ------------------------------------------
      // Same cadence as the beacon below, DELIBERATELY NOT behind the same
      // `enabled` gate. A turn that failed and then disarmed the agent is the
      // exact case worth reading, and the lines describing it would otherwise
      // sit in an unreachable ring on a phone until the page closed. Nothing is
      // sent when nothing was written, so an idle page is silent.
      // Two-phase: lines are consumed only when the POST came back ok, so a phone
      // with the network down keeps the trace and retries next interval. One POST
      // in flight at a time, or a slow link would send the same lines twice.
      if (typeof fetch !== 'undefined' && !traceInFlightRef.current) {
        const taken = takeVoiceLog(MAX_TRACE_LINES_PER_POST);
        if (taken.lines.length > 0) {
          traceInFlightRef.current = true;
          try {
            fetch('/api/voice-trace', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ lines: taken.lines }),
              keepalive: true,
            })
              .then((res) => { if (res.ok) taken.commit(); })
              .catch(() => {})
              .finally(() => { traceInFlightRef.current = false; });
          } catch {
            /* best-effort: the trace must never break the voice path */
            traceInFlightRef.current = false;
          }
        }
      }

      if (!enabledRef.current || typeof fetch === 'undefined') return;
      const audio = getDiagnostics();
      const framesDelta = audio.frames - beaconFramesRef.current;
      beaconFramesRef.current = audio.frames;
      const scores = readWakeTelemetry();
      const snapshot = {
        ua: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        ...staticDiagnostics,
        phase: voiceStateRef.current,
        audioState: audio.audioState,
        audioRate: audio.sampleRate,
        framesTotal: audio.frames,
        framesDelta,
        wakeModelLoaded: audio.wakeModelLoaded,
        recentMaxScore: scores.recentMaxScore,
        lastScore: scores.lastScore,
        lastFireScore: scores.lastFireScore,
        error: errorRef.current,
      };
      try {
        fetch('/api/phoenix-diag', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(snapshot),
          keepalive: true,
        }).catch(() => {});
      } catch { /* best-effort */ }
    }, BEACON_INTERVAL_MS);
    return () => clearInterval(id);
  }, [getDiagnostics, staticDiagnostics, readWakeTelemetry]);

  /**
   * Move the lease, which is the only way to arm or disarm anything.
   *
   * ON: this device's name, so whichever device held it stops matching and
   * disarms itself when the change reaches it. OFF: null, never a name -- the
   * lease is not handed on, because the next device would open a microphone in a
   * room nobody chose. Nothing auto-claims it either: if the holder sleeps, it
   * keeps the lease and nobody listens until a person says otherwise.
   */
  const setEnabled = useCallback((value: boolean) => {
    // FAIL LOUD on a refusal. The lease names a DECLARED capture device, so a
    // browser that has never been named cannot hold it -- and a switch that
    // silently stays off is what sent the owner hunting across three devices.
    setClaimError(setListeningRef.current(value) ? null : UNNAMED_DEVICE_REFUSAL);
  }, []);

  return {
    enabled,
    setEnabled,
    state: voiceState,
    interim: currentPeek,
    addressHeard: session.addressHeard,
    leadInWords: session.leadInWords,
    // The session's own failure first: it is the more specific one, and a claim
    // that was refused is superseded the moment a session actually runs.
    // A routing failure is LAST because it is the least specific -- a dead
    // session explains an undelivered turn, but not the other way round.
    error: errorMessage ?? claimError ?? routingError,
    micState: session.micState,
  };
}
