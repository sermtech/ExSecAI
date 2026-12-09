/**
 * useChatSocket and useWorkspaceAgentSocket both dispatch tts_started /
 * tts_audio / tts_done as window CustomEvents so their respective playback
 * effects (ChatPanel, AgentLane) can react without prop-drilling through the
 * WS hook. Because ChatPanel is mounted globally (in Layout) and both
 * surfaces can be mounted at once, every event must be tagged with the
 * surface that produced it -- otherwise either surface's listener would act
 * on the other's event and hard-stop unrelated, in-progress TTS audio.
 */
import type { TtsBackend } from './ttsEngines';
export type TtsEventSource = 'chat' | 'workspace-agent' | 'chat-window-agent' | 'chat-window-agent-side' | 'voice-cue' | 'terminal';

export const CHAT_TTS_SOURCE: TtsEventSource = 'chat';
export const WORKSPACE_AGENT_TTS_SOURCE: TtsEventSource = 'workspace-agent';
/**
 * The chat window's agent view (`AgentChatView`), which opens its OWN
 * workspace-agent socket. It cannot share the workspace tag: the tag is
 * per SURFACE, not per socket, and ChatPanel can be open on the mission page
 * -- two live consumers filtering on one tag would each enqueue the other's
 * PCM and play every answer twice.
 */
export const CHAT_WINDOW_AGENT_TTS_SOURCE: TtsEventSource = 'chat-window-agent';
/**
 * The SECOND chat-window agent view of a split (docs/plans/2026-10-30-chat-split-view.md):
 * two AgentChatViews are mounted at once, so the second needs its own tag for
 * the reason above. ChatPanel gives each mounted view one of the two for its
 * whole life, so focus moving between panes never re-tags a socket.
 */
export const CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE: TtsEventSource = 'chat-window-agent-side';
/**
 * The spoken boundary-cue player (`useVoiceCuePlayer`). Its own source because
 * a cue's speech activity must be attributable -- publishing on the chat tag
 * would let a cue ending mark the chat surface quiet while a reply is still
 * draining.
 */
export const VOICE_CUE_TTS_SOURCE: TtsEventSource = 'voice-cue';
/**
 * Terminal read-back and the run-command echo (`useTerminalSpeech`). Its own
 * source for the voice-cue reason: this audio's activity must be attributable,
 * and publishing on the chat tag would let a read-back ending mark the chat
 * surface quiet while a reply is still draining.
 */
export const TERMINAL_TTS_SOURCE: TtsEventSource = 'terminal';

/**
 * Every source, for the universal stop ("hey jarvis, stop"): the one caller
 * that means ALL of them. Derived nowhere else -- a source added to the union
 * without a listing here would be one the stop cannot silence, which is why
 * the type annotation forces membership both ways.
 */
export const ALL_TTS_SOURCES: readonly TtsEventSource[] = [
  'chat', 'workspace-agent', 'chat-window-agent', 'chat-window-agent-side', 'voice-cue', 'terminal',
];

/**
 * True only if `detail` was tagged with `mySource` by the dispatching hook.
 * An untagged or foreign-tagged detail is rejected (defensive default: never
 * act on an event whose origin isn't provably this surface).
 */
export function isTtsEventForSource(
  mySource: TtsEventSource,
  detail: { __ttsSource?: unknown } | null | undefined,
): boolean {
  return !!detail && detail.__ttsSource === mySource;
}

/** Which engine produced a lifecycle event. Diagnostic; the listeners that care
 *  about PCM are only mounted on the kokoro backend. */
export type TtsBackendTag = TtsBackend;

/** The lifecycle events every TTS consumer reacts to, whichever backend spoke. */
export type TtsLifecycleEvent = 'tts_started' | 'tts_done' | 'tts_error' | 'tts_idle';

/**
 * Publish a lifecycle event for speech produced IN THE BROWSER
 * (`output.backend: 'browser'`), in exactly the shape the server's own tts_*
 * messages arrive in. The wake agent's reply gate re-arms the detector on these,
 * so a backend that did not publish them would leave hands-free stuck after one
 * answer -- which is why this is one shared function rather than an inline
 * dispatch, and why the wake-agent suite drives the real thing.
 */
export function dispatchBrowserTtsEvent(
  source: TtsEventSource,
  type: TtsLifecycleEvent,
  ttsSessionId: string,
  extra: Record<string, unknown> = {},
): void {
  window.dispatchEvent(new CustomEvent(type, {
    detail: { ...extra, ttsSessionId, __ttsSource: source, __ttsBackend: 'browser' as TtsBackendTag },
  }));
}

// ---------------------------------------------------------------------------
// IS THE APP TALKING RIGHT NOW?
// ---------------------------------------------------------------------------

/**
 * The one honest answer to "is this surface still speaking", published by
 * `useSpeechOutput` (the hook that owns the backend decision) and consumed by
 * anything that must not listen while the app talks -- today the wake agent's
 * reply gate.
 *
 * It exists because the lifecycle events alone are NOT that answer:
 *
 *  - `tts_done` on the kokoro path means the SERVER finished SENDING. A cached or
 *    fast-synthesized 30 s answer arrives in about a second, so tts_done fires
 *    while ~29 s of audio is still queued in the playback worklet -- and the wake
 *    detector re-armed into the app's own voice.
 *  - on Stop the server sends NOTHING at all (both its sends sit behind
 *    `if (!signal.aborted)`), so a lifecycle-only listener stays latched
 *    "speaking" for the rest of the page.
 *
 * `speaking` here is the union of "a speech session is open" and "audio is still
 * draining" (`useTtsPlayback.isPlaying` / `speechSynthesis` actually speaking),
 * which is why the publisher is the hook that can see both.
 */
export const SPEECH_ACTIVITY_EVENT = 'exsecai_speech_activity';

export interface SpeechActivityDetail {
  source: TtsEventSource;
  /** True while this surface is producing sound, or is about to and has not
   *  finished draining what it produced. */
  speaking: boolean;
  /** What moved it, for tracing a gate that opened at the wrong moment. */
  reason: string;
}

/**
 * The two reasons `useSpeechOutput#playCueFile` publishes speech activity
 * under. ONE definition site, because two things must agree through it: the
 * producer opens and closes the cue's speech session with these, and the wake
 * agent's reply gate uses them to tell a boundary cue from the ANSWER -- the
 * quiet after a cue is the gap BEFORE the reply, not the reply ending.
 * The literal values are pinned by useSpeechOutput.cue.test.ts because they are
 * trace vocabulary: `reason=cue-start` lines in CONFIG/voice-trace.log are how
 * the 2026-08-27 premature-re-arm defect was diagnosed.
 */
export const CUE_ACTIVITY_START_REASON = 'cue-start';
export const CUE_ACTIVITY_END_REASON = 'cue-end';

/** True when a speech-activity reason names the boundary-cue player's own
 *  audio rather than an answer being read aloud. */
export function isCueActivityReason(reason: string): boolean {
  return reason === CUE_ACTIVITY_START_REASON || reason === CUE_ACTIVITY_END_REASON;
}

export function publishSpeechActivity(
  source: TtsEventSource,
  speaking: boolean,
  reason: string,
): void {
  window.dispatchEvent(new CustomEvent<SpeechActivityDetail>(SPEECH_ACTIVITY_EVENT, {
    detail: { source, speaking, reason },
  }));
}

/**
 * "Stop talking", aimed at one surface.
 *
 * The mirror of the activity signal above and here for the same reason: the
 * thing that wants the speech stopped is not the thing that owns the speech
 * engine. The wake agent knows the user just interrupted the reply; only
 * useSpeechOutput can actually silence it, and it lives in a different component.
 */
export const SPEECH_STOP_EVENT = 'exsecai_speech_stop';

interface SpeechStopDetail {
  source: TtsEventSource;
  /** What asked for the silence, for tracing an answer that was cut short. */
  reason: string;
}

export function requestSpeechStop(source: TtsEventSource, reason: string): void {
  window.dispatchEvent(new CustomEvent<SpeechStopDetail>(
    SPEECH_STOP_EVENT, { detail: { source, reason } },
  ));
}

/**
 * "Everybody stop talking" -- the stop above aimed at EVERY source.
 *
 * ONE definition site because three different things open a microphone on
 * top of a reply and each must silence the whole room first: the wake word
 * (whatever state it fires from), the composer mic (tap or hold), and a desk
 * dictation key held in some other app. Until 2026-10-18 the wake word stopped
 * the chat surface only and the two microphones stopped nothing, so the
 * dictation recorded the app's own voice. Layout's universal stop ("hey jarvis,
 * stop") is this same loop. A stop to a quiet surface is a no-op, so no caller
 * needs to know who is speaking.
 */
export function stopAllSpeech(reason: string): void {
  for (const source of ALL_TTS_SOURCES) requestSpeechStop(source, reason);
}

/**
 * Subscribe to one of the two contracts above, delivering ONLY the events aimed
 * at `source`. One helper for both, because that aim is the whole point of them:
 * the chat panel and the workspace lane both speak and both listen, and a
 * subscriber acting on the other surface's event stops the wrong answer. An
 * untagged or foreign-tagged detail is dropped.
 */
function subscribeAimedAt<T extends { source: TtsEventSource }>(
  eventName: string,
  source: TtsEventSource,
  onDetail: (detail: T) => void,
): () => void {
  const listener = (e: Event) => {
    const detail = (e as CustomEvent<T>).detail;
    if (!detail || detail.source !== source) return;
    onDetail(detail);
  };
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}

/** Answer stop requests aimed at ONE surface. Returns the unsubscribe. */
export function subscribeSpeechStop(
  source: TtsEventSource,
  onStop: (reason: string) => void,
): () => void {
  return subscribeAimedAt<SpeechStopDetail>(
    SPEECH_STOP_EVENT, source, (detail) => onStop(detail.reason),
  );
}

/** Listen for ONE surface's speech activity. Returns the unsubscribe. */
export function subscribeSpeechActivity(
  source: TtsEventSource,
  onChange: (speaking: boolean, reason: string) => void,
): () => void {
  return subscribeAimedAt<SpeechActivityDetail>(
    SPEECH_ACTIVITY_EVENT, source, (detail) => onChange(detail.speaking, detail.reason),
  );
}

/**
 * Listen for whether ANY surface is speaking. Returns the unsubscribe.
 *
 * This is the wake agent's reply gate, and it is deliberately NOT aimed at a
 * source. The gate exists so the wake detector stays disarmed while the app is
 * talking; with only one possible speaker, "is the chat surface speaking" and
 * "is the app speaking" were the same question, and the gate asked the first.
 * Agent routing makes them different: a routed turn is answered by a WORKSPACE
 * AGENT on its own tagged source, so a chat-only gate is deaf to that audio and
 * re-arms the detector into the middle of the app's own reply -- it wakes
 * itself. Two agents can also speak at once, and the room is not quiet until
 * BOTH have stopped, which is why this tracks per-source state rather than
 * taking the last event's flag.
 *
 * Per subscriber, not module-global: a listener that mounts mid-answer starts
 * from "nobody is speaking" and learns the truth on the next change, which is
 * the same position every other window-event consumer here is in. An untagged
 * detail is dropped rather than counted, exactly as the aimed subscriber drops
 * it -- an unattributed speaker could never be marked silent again.
 */
export function subscribeAnySpeechActivity(
  onChange: (speaking: boolean, reason: string) => void,
): () => void {
  const speakingBySource = new Map<TtsEventSource, boolean>();
  let lastReported = false;

  const listener = (e: Event) => {
    const detail = (e as CustomEvent<SpeechActivityDetail>).detail;
    if (!detail || !detail.source) return;
    speakingBySource.set(detail.source, detail.speaking);
    const anySpeaking = [...speakingBySource.values()].some(Boolean);
    // Emit on CHANGE only. The gate rebuilds timers when it moves, and an idle
    // page that republishes "still quiet" would churn them forever.
    if (anySpeaking === lastReported) return;
    lastReported = anySpeaking;
    onChange(anySpeaking, detail.reason);
  };
  window.addEventListener(SPEECH_ACTIVITY_EVENT, listener);
  return () => window.removeEventListener(SPEECH_ACTIVITY_EVENT, listener);
}
