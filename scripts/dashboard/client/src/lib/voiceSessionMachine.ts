/**
 * The capture state machine -- pure logic, no React, no audio, no timers, no
 * socket. Given the current state and one event it returns the next state plus
 * the effects the caller must perform.
 *
 * Two layers: this pure core, and the real IO (microphone, VAD, WebSocket,
 * timers) in `hooks/useVoiceSession.ts`. The point is that the END-OF-TURN POLICY
 * -- the part that decides when you have stopped talking, and the part users
 * notice when it is wrong -- is testable without a browser, a microphone, or a
 * server. It replaced the old Phoenix machine, which is gone (Phase 4e).
 *
 * Three things it owns and nothing else does:
 *
 *  - the TURN lifecycle. A "turn" is one server-side STT stream. Continuous
 *    dictation is not one long turn; it is a rapid close/open pair per phrase,
 *    which is why every endpoint emits `close-turn` followed by `open-turn`.
 *  - the DEBOUNCE. `endpointPhase` stays non-'none' from a speech-end until real
 *    speech is heard again, so overlapping end-of-speech events (the VAD emits
 *    them) cannot finalize the same phrase twice.
 *  - the RE-ARM, in `wake` mode. Every path out of a wake turn -- a transcript, a
 *    silent false wake, the deferred-final deadline, a reply that never finishes
 *    -- routes through `cooldown` back to `armed`, which is the property that
 *    stops the agent going deaf. And the wake word itself stays live through
 *    the open turn and its final wait, so the user can always start over.
 *
 * Unknown events are ignored rather than throwing: a voice loop that crashes on
 * a late timer is worse than one that shrugs.
 */
import { endPhraseWithinBound, heardEndPhrase } from './endword';
import { matchHeadPhrase } from './voiceRouting';

export type VoiceMode =
  /** Hold the mic; the press owns the turn and the VAD never ends it. */
  | 'ptt'
  /** Press once and keep listening; each pause ends a turn and opens the next. */
  | 'direct'
  /**
   * Hands-free. The wake word gates capture, so audio does not leave the machine
   * until the user addresses the app, and EVERY terminal path returns to armed --
   * the property the app's older wake agent lacked, and why it could end up deaf
   * until a page reload.
   */
  | 'wake';

/**
 * How a turn decides it is over. ONE list rather than a bare union, because the
 * server holds the same three spellings in `ENUMS['endpoint.mode']`
 * (scripts/core/voice-config.js) and a hand-mirrored rule is how two copies start
 * disagreeing -- see `voiceSessionMachine.drift.test.ts`, which fails if they do.
 *
 *   'vad'       -- fixed trailing silence: the VAD's own end-of-speech ends the
 *                  turn. Every pause sends.
 *   'smartturn' -- ask the server whether the utterance sounds finished, so a
 *                  thinking pause does not cut you off.
 *   'endword'   -- no silence endpointing AT ALL. Nothing is sent until the user
 *                  SAYS a phrase ("over to you", "send it") and then pauses, so a
 *                  long instruction can be composed out loud with as many
 *                  thinking pauses as it takes. See lib/endword.ts.
 */
export const ENDPOINT_MODES = ['vad', 'smartturn', 'endword'] as const;

export type EndpointMode = typeof ENDPOINT_MODES[number];

export type EndpointPhase = 'none' | 'deciding' | 'pausing' | 'done';

export type VoiceState =
  | 'idle'
  /** Wake mode: mic open, listening for the wake word, NOT streaming. */
  | 'armed'
  /**
   * Wake mode: the transcript has been delivered and the agent is answering --
   * generating, and then having its answer read aloud. The microphone stays open
   * (it has to, to hear the next wake word) but the DETECTOR is off, because the
   * loudest thing in the room is now the app itself. The one exception is
   * barge-in (the config field below): there the detector listens through the
   * reply under a stricter gate, so the wake word -- and nothing else -- can cut
   * the answer off.
   */
  | 'speaking'
  /** Wake mode: reply over, waiting out the window in which its trailing audio
   *  could still re-trigger the wake word through the microphone. */
  | 'cooldown'
  /** Mic live, a turn open. */
  | 'capturing'
  /** Stopped, waiting for the transcript of the turn that was in flight. */
  | 'stopping';

export interface VoiceMachineConfig {
  mode: VoiceMode;
  endpoint: EndpointMode;
  /** How long to wait AFTER a verdict before asking again, while the silence
   *  continues. A gap between round trips, never a re-ask cadence -- see
   *  `askTurn` and the TURN_VERDICT case for why that distinction is the fix. */
  recheckMs: number;
  /** How long ONE check may stay in flight before it is written off and the
   *  question re-asked under a fresh id. Bounds the loop when the server cannot
   *  answer (butler: `ENDPOINT_TIMEOUT_S`). Defaults to DEFAULT_CHECK_TIMEOUT_MS. */
  checkTimeoutMs?: number;
  /** Hard cap: end the turn at this much silence even if every check says
   *  "not done". Without it, a wedged turn service strands an open turn. */
  maxWaitMs: number;
  /** endword only: the phrases that end a turn. Longest match wins; an empty or
   *  absent list matches nothing, so the ceiling becomes the only way out. */
  endPhrases?: readonly string[];
  /**
   * Wake mode only: the rostered call phrases the head matcher looks for in
   * live partials ("agent work ..."). RESOLVED BY THE HOOK from the routing
   * config -- the reducer never sees `routing.mode`, so there is no second copy
   * of that enum to drift (design section 5). Empty or absent means no address
   * peeking at all, i.e. today's behavior.
   */
  callPhrases?: readonly string[];
  /**
   * Wake mode only: the loaded wake words' distinctive tokens
   * (`voiceWakeSet#leadInWordsOf`), which the address peek lets lead a partial
   * because the pre-roll hands the ASR the tail of whichever word fired. The
   * SAME list the hook passes to `finalizeRoutedTranscript`, so the pill and
   * the authoritative route read one sentence alike. Absent = the core default
   * set (jarvis), i.e. today's behaviour.
   */
  leadInWords?: readonly string[];
  /** endword only: how long ONE turn may run before the ceiling ends it. Nothing
   *  else can, by design -- see ENDWORD_MAX_TURN_MS. */
  endwordMaxTurnMs?: number;
  /** Wake mode only: how long before the detector is re-armed. */
  cooldownMs?: number;
  /**
   * Wake mode only: listen again ~2s after a reply instead of ~5s.
   *
   * The old delay was three waits in series -- silence confirmation, cooldown,
   * and then the detector refilling the context `reset()` had just cleared. This
   * moves the refill INSIDE the cooldown (see the `warm-wake` effect), so the
   * only thing left is the wait itself. Per device, because how safe it is
   * depends on the room: see client hooks/useDeviceWakeSettings.ts.
   */
  quickRearm?: boolean;
  /**
   * Wake mode only: the wake word may INTERRUPT a reply being read aloud.
   *
   * 'speaking' exists because the microphone stays open while the app talks and
   * it used to wake on its own voice. This does not remove that guard, it lets
   * exactly one thing cross it. Ordinary speech still cannot -- a television in
   * the room must not be able to cut an answer off -- which is why this is the
   * wake word and not the any-speech detector in lib/bargeInDetector.ts.
   *
   * Default ON since 2026-07-26, and overridable per device: whether the detector
   * false-fires on the app's own voice depends on the speaker, the room and the
   * platform's echo canceller, and no test can settle it. It defaulted OFF until
   * a trace showed what that cost -- with it false NOTHING listens for the whole
   * reply, so a wake word spoken while the agent is still working is dropped.
   */
  bargeIn?: boolean;
  /**
   * Wake mode only: how long a woken turn may produce NO speech before it is
   * abandoned. The wake word fires on a television or a passing syllable, and
   * nothing else can end that turn -- the end-of-speech detector never reports an
   * end it never saw a start for.
   */
  noSpeechMs?: number;
  /**
   * Wake mode only: how long the detector may stay disarmed waiting for the
   * agent's answer to finish. The consumer normally says when it has (it is the
   * only thing that knows -- see the REPLY_FINISHED event); this is the backstop
   * for a signal that never arrives, because a wake agent that is deaf forever is
   * worse than one that re-arms a little early.
   */
  replyTimeoutMs?: number;
}

export interface VoiceMachineState {
  state: VoiceState;
  /**
   * Where this phrase is in the end-of-turn decision:
   *   'none'     -- speaking, or nothing pending
   *   'deciding' -- paused, asking the SERVER whether the turn is over (smartturn)
   *   'pausing'  -- endword: paused, and the transcript has not yet caught up.
   *                 butler's `silence_ms >= pause_ms` half of the predicate, held
   *                 as state because the other half arrives later. DELIBERATELY
   *                 NOT 'deciding': that value gates TURN_VERDICT / RECHECK /
   *                 MAX_WAIT through isDeciding(), and SPEECH_START bumps
   *                 checkId, so sharing it would let a stray verdict with a
   *                 colliding id submit an endword turn.
   *   'done'     -- this phrase already ended a turn; ignore further pauses
   *                 until real speech resumes
   * Two distinct non-'none' values are needed: 'done' must debounce duplicate
   * end-of-speech events WITHOUT letting a late re-check or cap fire at the
   * turn that was just opened.
   */
  endpointPhase: EndpointPhase;
  /**
   * Wake mode: has real speech been heard in THIS turn? A woken turn that never
   * hears any is abandoned on the no-speech timeout; once speech has started, a
   * timeout that fires late must not cut the utterance short.
   */
  heardSpeech: boolean;
  /**
   * Wake mode: did THIS turn put transcribed characters on screen?
   *
   * DELIBERATELY NOT `heardSpeech`, which means "the VAD confirmed an onset" and
   * is what stops a late timeout truncating a live utterance. This is a second,
   * independent witness to the same question, and the two really do disagree:
   * Silero must clear its threshold for 250 ms or it reports a misfire that
   * useVad drops, while the server's ASR transcribes the very same seconds. When
   * only the VAD got a vote, 8 of the owner's turns were discarded with their
   * words already on screen.
   *
   * Set from a PARTIAL, which this reducer's standing rule permits: a POSITIVE
   * may be concluded early from a partial; only a NEGATIVE needs the final.
   */
  sawWords: boolean;
  /** Id of the check_turn in flight; 0 when none. A verdict for any other id is
   *  stale and must not end the current turn. */
  checkId: number;
  /**
   * endword: the latest partial transcript of THIS turn, which is the text the
   * end phrase is looked for at the tail of. Cleared whenever a turn ends -- a
   * stale tail would end the next turn on the first pause, before its own first
   * partial has arrived.
   *
   * Always '' in the other two modes: they never read text, and PEEK is ignored.
   */
  peek: string;
  /**
   * endword: the end phrase has been heard in THIS turn's partials and has not
   * been talked past, so the next pause will end the turn. Published so the user
   * can see it was heard and keep talking if it misfired -- saying a few more
   * words pushes the phrase out of the drift window and puts this back to false.
   *
   * IT IS A LATCH, NOT AN INSTANTANEOUS READING (2026-09-11), and the difference
   * is the whole of the owner's "send it did not send". Partials rewrite
   * themselves and parakeet keeps decoding after the speaker stops, so the
   * sequence is routinely "...send" / "...send it" / "...send it up just in
   * shop" -- and `SPEECH_END` used to re-ask the question against the LAST of
   * those, throwing away the middle one that had already answered it. The turn
   * then had nothing left that could end it and ran to its ceiling, where a
   * watchdog close delivers nothing at all.
   *
   * The latch is SET by the strict end-anchored matcher and KEPT while the
   * phrase stays within `CLOSE_DRIFT_BOUND_CHARS` of the tail, so decoder drift
   * preserves it and a speaker who carries on ("send it back to the old
   * version") clears it. Deliberately NOT cleared by SPEECH_START: the measured
   * failure is a VAD that flaps at 600-1350 ms in a noisy room, and letting the
   * component that is misbehaving veto the answer is how the race was lost in
   * the first place. The text is the guard.
   *
   * The address matcher in the same PEEK branch has always latched, for the same
   * reason ("a POSITIVE is allowed early from a partial; a NEGATIVE never is").
   * This makes the two consistent.
   */
  endPhraseHeard: boolean;
  /**
   * Wake mode: the call phrase heard at the HEAD of this turn's live partial,
   * or null. NON-AUTHORITATIVE by design rule (decision 3): a POSITIVE may be
   * concluded early from a partial, a NEGATIVE only from the final transcript
   * -- partials rewrite themselves, so absence in one proves nothing, which is
   * why a non-matching partial never clears a latched phrase. It drives the
   * address cue and the UI pill ONLY; it must never cancel anything and the
   * prompt never routes on it, because PEEK carries no turn identity and a
   * trailing partial from turn N can land during turn N+1. The authoritative
   * decision runs in useVoiceSession's finished-transcript effect. Cleared by
   * toState exactly as `peek` is: it belongs to the turn being left.
   */
  addressHeard: string | null;
  /**
   * Wake mode: the BOUND wake word that opened this turn (spec
   * docs/plans/2026-10-25-rebindable-wake-words.md), or null for a general
   * fire. `workspaceId` + `phrase` (the FIRED word's phrase) are what
   * `finalizeRoutedTranscript` takes as `wakeBinding`; `address` is the
   * target's display phrase that seeded `addressHeard` at wake (null when the
   * hook resolved none -- a dangling binding the final will cancel). The hook
   * does NOT read this at final time: it keys the binding by turn at
   * `open-turn`, for the reason `closedBy` is keyed by turn. Cleared by
   * `toState` with the rest of the per-turn fields.
   */
  wakeBinding: VoiceWakeTurnBinding | null;
  /**
   * HOW the turn now settling was closed: the reducer's RECORD of the reason the
   * `close-turn` effect carried for it. The hook does not read this field -- it
   * keys the reason by TURN from the effect (design 2026-10-08, section 3.1),
   * because a final can land after the machine has left this turn's 'stopping'
   * (a re-wake, a reconnect, a slow finalize), and a drift test pins the two
   * copies to agree. It exists for the AFFIRMATIVE-CLOSE RULE (owner decision,
   * 2026-08-27): only a close the user signalled -- an end phrase ('phrase'),
   * a pause in a mode where the pause is the signal ('pause'), a turn verdict
   * ('verdict'), the verdict deadline the user's own pause started ('maxwait'),
   * an explicit stop ('stop') -- may DELIVER. The watchdog closes ('ceiling',
   * 'noSpeechWords') preserve to the composer and send NOTHING, because the
   * five-minute ceiling delivering is what dumped a room's private conversation
   * into an agent with write powers. A DISCRIMINATOR rather than a MAX_TURN
   * special case, so a watchdog added next month inherits the rule instead of
   * reintroducing the leak.
   *
   * 'phrase' is double-duty: it is also what gates the drifted-final tail
   * reconcile (`finalizeRoutedTranscript`'s `closedByEndPhrase`) -- the
   * reducer is the only thing that knows the turn was closed by a phrase heard
   * in a PARTIAL, which the server's final may no longer carry at its tail.
   *
   * Set on every close that lands in 'stopping', in every mode; a dictation
   * CYCLE stays 'capturing' and so records nothing here -- its reason rides the
   * effect alone. Cleared by `toState` with the rest of the per-turn fields.
   */
  closedBy: VoiceCloseReason | null;
}

/** How a turn was closed. The first five are affirmative; the rest are
 *  watchdogs and must never deliver. */
export type VoiceCloseReason =
  | 'phrase' | 'pause' | 'verdict' | 'maxwait' | 'stop'
  | 'ceiling' | 'noSpeechWords' | 'audioStall' | 'unreachable' | 'rewake';

/** The watchdog subset -- the closes the user never signalled. ONE definition,
 *  so the hook's "may this deliver" test cannot drift from the vocabulary.
 *  'audioStall' joined it on 2026-09-11 rather than getting its own branch,
 *  which is the point of the list existing: the microphone died PART WAY
 *  through, so whatever reached the server is half an instruction. */
// 'rewake' (2026-10-08): the user said the wake word INTO an open turn. That is
// "start over", never "send", so the words already spoken are kept for the
// composer -- even when an end phrase was latched (owner decision).
export const WATCHDOG_CLOSE_REASONS: readonly VoiceCloseReason[] = [
  'ceiling', 'noSpeechWords', 'audioStall', 'unreachable', 'rewake',
];

/** A bound wake fire, as the reducer records it for one turn. */
export interface VoiceWakeTurnBinding {
  workspaceId: string;
  /** The FIRED word's phrase ("hey phoenix"), stripped from the payload's head. */
  phrase: string;
  /** The target's display phrase, seeded into addressHeard at wake; null = none. */
  address: string | null;
}

export type VoiceEvent =
  | { type: 'START' }
  /** Finalize: the transcript of the open turn is still wanted. */
  | { type: 'STOP' }
  /** Discard: end without wanting the transcript (a cancelled press). */
  | { type: 'PAUSE' }
  | { type: 'SPEECH_START' }
  | { type: 'SPEECH_END' }
  | { type: 'TURN_VERDICT'; id: number; complete: boolean }
  /**
   * endword: the latest partial transcript. The event union is otherwise
   * AUDIO-only, but the decision this mode makes is about WORDS, and it has to
   * be made here beside the other two rather than in a second place. Ignored in
   * every other mode.
   */
  | { type: 'PEEK'; text: string }
  | { type: 'RECHECK' }
  | { type: 'MAX_WAIT' }
  /** endword: the long-form ceiling elapsed. Nothing else can end that turn. */
  | { type: 'MAX_TURN' }
  /**
   * The microphone stopped delivering frames while the turn was open. AUDIO-only
   * like the VAD events, and reported by the audio leaf rather than inferred
   * here, because only it can see frames arriving -- the reducer's whole view of
   * a dead microphone is silence, which is also what a quiet room looks like.
   */
  | { type: 'AUDIO_STALL' }
  /**
   * The server is unreachable for this turn: the ceiling arrived with no ack
   * ever seen, or with the link still dead. NOT a fixed ack timeout any more --
   * see STT_ACK_NOTICE_MS in the hook for why a clock alone cannot say this.
   */
  | { type: 'STT_UNREACHABLE' }
  /** Wake mode: the wake word fired -- armed, during a reply (barge-in), or INTO
   *  an open turn or its final wait (a re-wake). */
  | {
    type: 'WAKE_FIRED';
    /** Which head fired (openWakeWord). Trace only: the hook resolves the binding. */
    head?: string;
    /** Present only when the fired word is BOUND; a general fire omits it. */
    binding?: { workspaceId: string; phrase: string };
    /** The bound target's display phrase (first route row naming it, or 'main chat'). */
    address?: string;
  }
  | { type: 'COOLDOWN_ELAPSED' }
  /** Wake mode: the woken turn produced no speech at all. */
  | { type: 'NO_SPEECH' }
  /**
   * Wake mode: the agent has finished answering -- generated AND spoken. Only the
   * consumer knows this (it owns the conversation), so it is an input here, and
   * the reply-wait timeout raises the same event when nothing ever says so.
   */
  | { type: 'REPLY_FINISHED' }
  /**
   * The deferred final arrived, or its wait ended without one. `delivered` says
   * whether a sink received the turn -- the hook knows at the finished-transcript
   * effect; an expired wait, an empty, degraded or preserved final is `false`.
   * REQUIRED, so no caller can leave the decision to a default: in wake mode it
   * is the difference between waiting out a reply and re-arming at once.
   */
  | { type: 'FINAL_SETTLED'; delivered: boolean };

export type VoiceEffect =
  | { type: 'open-turn' }
  /**
   * End the turn the hook has open. `closedBy` is WHY, for that turn only: the
   * hook keys it by turn id, so the final can be classified whenever it lands.
   * On a turn that is already closed (a re-wake during its final wait) it only
   * re-stamps the reason -- the stop is not sent twice.
   */
  | { type: 'close-turn'; closedBy: VoiceCloseReason | null }
  | { type: 'start-mic' }
  | { type: 'stop-mic' }
  | { type: 'check-turn'; id: number }
  | { type: 'schedule-recheck'; ms: number }
  | { type: 'schedule-max-wait'; ms: number }
  /** endword: arm the long-form ceiling for the turn just opened. */
  | { type: 'schedule-max-turn'; ms: number }
  | { type: 'clear-endpoint-timers' }
  /** Arm the wait for a transcript that is still coming. */
  | { type: 'await-final' }
  | { type: 'start-wake' }
  /**
   * Feed the detector WITHOUT letting it fire. Quick re-arm only. It exists so
   * the context refill happens during the cooldown rather than after it: the
   * detector's history is 16 x 80 ms, and clearing it at arm time is what made
   * the app deaf for a further two seconds once the cooldown was already over.
   */
  | { type: 'warm-wake' }
  /**
   * Listen for the wake word THROUGH the reply, under a stricter gate than
   * normal arming (see the hook: a raised score bar, consecutive frames, and an
   * onset grace). Only emitted when barge-in is on.
   */
  | { type: 'start-wake-bargein' }
  /**
   * Listen for the wake word THROUGH an open wake turn and its final wait,
   * under the same strict gate as barge-in -- the user's own speech is now the
   * loudest thing in the room. Emitted with every wake `open-turn`; a fire here
   * is a re-wake.
   */
  | { type: 'start-wake-rewake' }
  | { type: 'stop-wake' }
  /**
   * Silence EVERY speaking surface before a microphone starts capturing: on
   * every wake fire (from armed, from a reply, a re-wake) and on a non-wake
   * START (the composer mic, push-to-talk, Live Assist). `reason` is trace
   * vocabulary ('wake word' / 'dictation'). Until 2026-10-18 it was emitted
   * only for a barge-in from `speaking`, and the measured case was a wake word
   * fired from `armed` over a reply still draining -- the new turn captured it.
   */
  | { type: 'stop-speech'; reason: string }
  /** The chirp that tells the user the wake word was heard. */
  | { type: 'wake-cue' }
  /** The softer chirp that says a turn was abandoned and it is listening again. */
  | { type: 'soft-cue' }
  /**
   * Wake mode: a call phrase was heard at the head of the live partial, the
   * first time this turn. ONE-SHOT -- emitted only on the null-to-phrase
   * transition, or the per-agent earcon it drives would replay on every
   * partial. Non-authoritative, like the addressHeard field it accompanies.
   * `workspaceId` rides ONLY the cue a BOUND wake fire seeds: the consumer shows
   * that chat at once, so the word alone is enough to look at an agent.
   */
  | { type: 'address-cue'; phrase: string; workspaceId?: string }
  | { type: 'schedule-cooldown'; ms: number }
  | { type: 'schedule-no-speech'; ms: number }
  | { type: 'clear-no-speech' }
  /** Arm the backstop for an answer that never reports finishing. */
  | { type: 'await-reply'; ms: number }
  | { type: 'clear-reply-wait' };

export interface VoiceMachineResult {
  state: VoiceMachineState;
  effects: VoiceEffect[];
}

export function voiceInitialState(): VoiceMachineState {
  return {
    state: 'idle', endpointPhase: 'none', checkId: 0, heardSpeech: false, sawWords: false,
    peek: '', endPhraseHeard: false, addressHeard: null, closedBy: null, wakeBinding: null,
  };
}

/**
 * How long ONE endword turn may run before the ceiling ends it.
 *
 * The mode exists precisely so someone can stop, think and resume, so it needs
 * its own rope and a much longer one than a conversational turn: `maxWaitMs`
 * tops out at 30 s and is measured against SILENCE, which endword ignores
 * entirely. butler defined this exact value and had NOTHING read it, which cut
 * long-form turns at the conversational ceiling and made the mode quietly fail
 * at the one job it has -- so `schedule-max-turn` is emitted with every turn
 * endword opens, and the suite fails if it is not.
 */
export const ENDWORD_MAX_TURN_MS = 300000;

/**
 * How long ANY conversational turn may run before the ceiling ends it.
 *
 * Distinct from `maxWaitMs`, and the distinction is the whole point: the cap is
 * measured against the SILENCE in one pause and is correctly cleared when the
 * user resumes speaking, so a flapping voice detector removes it entirely. On
 * 2026-08-23 that left turns of 107 s and 557 s with no bound at all -- the
 * ceiling below is what a policy bug, a wedged turn service or a detector that
 * will not settle all fail into.
 *
 * butler owns this at the pipeline rather than in the endpoint policy for
 * exactly that reason ("the policies do NOT own the safety nets ... so a policy
 * bug cannot hold the microphone open forever" -- `daemon/endpointing.py`), and
 * ships this same 120 s (`daemon/pipeline.py:78`).
 */
export const ABSOLUTE_MAX_TURN_MS = 120000;

/**
 * Arm the ceiling for the turn being opened. Emitted alongside EVERY
 * `open-turn`, because the ceiling belongs to a turn and a turn that opened
 * without one would run until the page was closed.
 *
 * endword keeps its own, far longer rope -- that mode exists so someone can
 * stop, think and resume, and holding it to a conversational ceiling makes it
 * fail at the one job it has. Its configured value stays authoritative
 * (butler instead takes `max(absolute, policy)`; here a number the owner typed
 * into the settings panel is not silently raised).
 *
 * EXCEPT IN WAKE MODE (2026-08-28). The long rope assumes a user AT THE SCREEN
 * who can press stop when the phrase is missed. Hands-free there was no such
 * control until 2026-10-08 -- the detector was disarmed for the whole open turn,
 * so saying "hey Phoenix" again reached nothing until the turn ended (it now
 * re-wakes, and this ceiling is the backstop under it). Under endword nothing
 * else ends it, so
 * a missed phrase bought 300 seconds of a deaf agent and then a WATCHDOG close,
 * which by the affirmative-close rule delivers nothing at all. Measured on the
 * owner's voice trace: 20 wake turns at exactly 300.0 s, each logging `turn
 * PRESERVED -- watchdog close, nothing delivered`, the last on 2026-08-28.
 *
 * So a woken turn takes the conversational ceiling whatever the endpoint mode
 * says, and an explicitly configured `endwordMaxTurnMs` cannot raise it -- that
 * number is the dictation rope, and honouring it here is the same defect with a
 * slider in front of it.
 */
function maxTurn(config: VoiceMachineConfig): VoiceEffect[] {
  const ms = config.endpoint === 'endword' && config.mode !== 'wake'
    ? config.endwordMaxTurnMs ?? ENDWORD_MAX_TURN_MS
    : ABSOLUTE_MAX_TURN_MS;
  return [{ type: 'schedule-max-turn', ms }];
}

/** Wake mode: default re-arm delay, long enough for the reply's onset not to
 *  re-trigger the detector through the microphone. */
const DEFAULT_COOLDOWN_MS = 1500;

/**
 * The quick-re-arm cooldown. NOT an arbitrary "a bit shorter": it is bounded
 * BELOW by the wake detector's own context window (WAKE_CONTEXT 16 embeddings x
 * 80 ms = 1280 ms in lib/wakeWord.ts). While the session cools down the detector
 * is being fed, so at the moment it is allowed to fire its history must already
 * be entirely post-reply audio. Go under 1280 and it arms with the app's own
 * voice still inside that history -- the self-wake this state exists to prevent.
 * If wakeWord.ts changes shape, this number moves with it.
 */
const QUICK_COOLDOWN_MS = 1300;

/** The cooldown actually used: an explicit value wins, then the quick default. */
function cooldownFor(config: VoiceMachineConfig): number {
  if (config.cooldownMs !== undefined) return config.cooldownMs;
  return config.quickRearm ? QUICK_COOLDOWN_MS : DEFAULT_COOLDOWN_MS;
}

/** Going to cooldown: schedule it, and warm the detector through it when quick
 *  re-arm is on. One helper because BOTH paths back to listening -- a finished
 *  reply and an abandoned turn -- must behave the same, and only one of them did
 *  when this was written inline. */
function toCooldown(config: VoiceMachineConfig): VoiceEffect[] {
  const effects: VoiceEffect[] = [{ type: 'schedule-cooldown', ms: cooldownFor(config) }];
  if (config.quickRearm) effects.unshift({ type: 'warm-wake' });
  return effects;
}

/** Woke, heard nothing: the spike used the same 6 s before returning to listening. */
const DEFAULT_NO_SPEECH_MS = 6000;

/**
 * How long the detector stays disarmed waiting to be told the answer is over.
 * Generous on purpose: a tool-heavy answer read aloud in full takes far longer
 * than the 30 s the old agent allowed, and that timeout truncating a HEALTHY
 * stream is one of the bugs this rewrite removes. Nothing is cut short here --
 * the only consequence of the cap is that the wake word starts working again.
 */
const DEFAULT_REPLY_TIMEOUT_MS = 90000;

/** End the current turn and immediately open the next one: the pair that makes
 *  dictation continuous rather than one-shot. */
function cycleTurn(closedBy: VoiceCloseReason | null): VoiceEffect[] {
  return [{ type: 'close-turn', closedBy }, { type: 'open-turn' }];
}

/**
 * Open a woken turn: the turn itself, the detector listening THROUGH it under
 * the strict gate (so the wake word can always start over -- before 2026-10-08
 * it was disarmed for the turn's whole life, and a missed end phrase meant
 * ~128 s deaf), the no-speech deadline and the ceiling. ONE list for the three
 * ways a wake turn opens -- armed, barge-in, re-wake -- so none can forget a
 * part.
 */
function openWakeTurn(config: VoiceMachineConfig): VoiceEffect[] {
  return [
    { type: 'open-turn' },
    { type: 'start-wake-rewake' },
    { type: 'schedule-no-speech', ms: config.noSpeechMs ?? DEFAULT_NO_SPEECH_MS },
    ...maxTurn(config),
  ];
}

function unchanged(state: VoiceMachineState): VoiceMachineResult {
  return { state, effects: [] };
}

/**
 * Move to `next` with no endpoint decision pending, CARRYING `checkId` FORWARD.
 * Carrying it is the point: it keeps counting across turns and sessions rather
 * than restarting, so a verdict for an abandoned check can never collide with a
 * live one. (`voiceInitialState()` is the deliberate exception -- a full stop.)
 */
function toState(state: VoiceMachineState, next: VoiceState): VoiceMachineState {
  return {
    state: next, endpointPhase: 'none', checkId: state.checkId, heardSpeech: false,
    // Cleared with the turn, exactly like peek and addressHeard below and for the
    // same reason: PEEK carries no turn identity, so a trailing partial from turn
    // N must not vouch for turn N+1.
    sawWords: false,
    // The peek belongs to the turn being left. Carrying it forward would end the
    // NEXT turn on its first pause, on words the user never said into it.
    // addressHeard goes with it for the same reason: an address latched in turn
    // N lighting the pill through turn N+1 is the cross-turn bleed scenario (b).
    // closedBy belongs to the turn that was closed; the settle clears it.
    // wakeBinding belongs to the turn a bound word opened, for the same reason.
    peek: '', endPhraseHeard: false, addressHeard: null, closedBy: null, wakeBinding: null,
  };
}

/**
 * A wake fire's per-turn seed: the binding (bound words only) and, when the
 * target has a display phrase, `addressHeard` plus its ONE address cue -- the
 * pill and earcon at wake rather than at the first partial, because a bound
 * word has already said where the turn goes. A general fire returns the fresh
 * turn untouched and no effect, so today's path is unchanged.
 */
function seedWakeTurn(
  opened: VoiceMachineState,
  event: Extract<VoiceEvent, { type: 'WAKE_FIRED' }>,
): VoiceMachineResult {
  if (!event.binding) return { state: opened, effects: [] };
  const address = event.address ?? null;
  return {
    state: {
      ...opened,
      wakeBinding: { workspaceId: event.binding.workspaceId, phrase: event.binding.phrase, address },
      addressHeard: address,
    },
    effects: address === null ? [] : [{ type: 'address-cue', phrase: address, workspaceId: event.binding.workspaceId }],
  };
}

/** True while an endpoint decision for the current phrase is in flight. Only
 *  then can a verdict, a re-check or the cap mean anything. */
function isDeciding(state: VoiceMachineState): boolean {
  return state.state === 'capturing' && state.endpointPhase === 'deciding';
}

/**
 * The phrase is over, however that was decided (a fixed pause, a "yes" from the
 * server, or the cap): mark it 'done' so further pauses are debounced, and cycle
 * the turn. A decision that was pending has timers to cancel first.
 */
function phraseEnded(
  state: VoiceMachineState,
  config: VoiceMachineConfig,
  { clearTimers = false, closedBy = null as VoiceCloseReason | null } = {},
): VoiceMachineResult {
  const timers: VoiceEffect[] = clearTimers ? [{ type: 'clear-endpoint-timers' }] : [];

  // Wake mode: the utterance was addressed to the agent, so the turn ENDS and we
  // wait for its transcript. Re-opening a turn here -- which is exactly right for
  // dictation -- would leave the microphone capturing the agent's own reply.
  //
  // The CLOSE REASON rides the close-turn effect, which the hook keys by turn:
  // it decides whether this close may DELIVER at all, and whether the
  // drifted-final reconcile may run. 'stopping' keeps a copy as the reducer's
  // record (see the field).
  //
  // NO stop-wake: the detector stays live through the final wait (it was
  // started under the strict gate when the turn opened), so a wake word said
  // while the transcript is still coming starts over instead of reaching
  // nothing. The settle stops it.
  if (config.mode === 'wake') {
    return {
      state: { ...toState(state, 'stopping'), closedBy },
      effects: [
        ...timers,
        { type: 'clear-no-speech' },
        { type: 'close-turn', closedBy },
        { type: 'await-final' },
      ],
    };
  }

  return {
    // Same reason as toState: this phrase is finished, so the text it was
    // matched against must not survive into the turn opening right now.
    state: { ...state, endpointPhase: 'done', peek: '', endPhraseHeard: false },
    effects: [...timers, ...cycleTurn(closedBy), ...maxTurn(config)],
  };
}

/**
 * How long one check may stay in flight before it is written off.
 *
 * butler's `ENDPOINT_TIMEOUT_S`, and for the same reason: the scorer is a child
 * process doing numpy and ONNX work, which makes it the likeliest thing in the
 * loop to wedge. Waiting on it forever holds the microphone open; re-asking
 * under a fresh id costs one superseded round trip.
 */
export const DEFAULT_CHECK_TIMEOUT_MS = 2000;

/**
 * Ask the server whether the utterance is finished, under a FRESH id so any
 * verdict already in flight is discarded as stale. The hard cap is armed once
 * per pause -- by the pause itself, not by each re-ask.
 *
 * SINGLE FLIGHT. The timer armed here is this check's DEADLINE, not a re-ask
 * cadence: the next question is asked when this one is ANSWERED (see the
 * TURN_VERDICT case), and the deadline exists only so an answer that never
 * comes cannot stall the decision. Arming `recheckMs` here instead is what made
 * the loop fire-and-forget -- it minted a checkId every 450 ms regardless of
 * what had come back, so every verdict failed the id test below and was
 * discarded, and turns ended on a cap minutes later. Measured 2026-08-23:
 * 831 checks for 149 pauses, and twelve consecutive "turn is over" verdicts
 * thrown away on one 107-second turn.
 */
function askTurn(
  state: VoiceMachineState,
  config: VoiceMachineConfig,
  { armCap = false } = {},
): VoiceMachineResult {
  const checkId = state.checkId + 1;
  const effects: VoiceEffect[] = [
    { type: 'check-turn', id: checkId },
    { type: 'schedule-recheck', ms: config.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS },
  ];
  if (armCap) effects.push({ type: 'schedule-max-wait', ms: config.maxWaitMs });
  return { state: { ...state, endpointPhase: 'deciding', checkId }, effects };
}

export function voiceReduce(
  state: VoiceMachineState,
  event: VoiceEvent,
  config: VoiceMachineConfig,
): VoiceMachineResult {
  switch (event.type) {
    case 'START': {
      // 'stopping' is startable too. An EMPTY turn produces no transcript at
      // all -- the server only emits one when there is text -- so a session that
      // insisted on settling first would leave the microphone dead for the whole
      // deferred-final wait. The pending transcript stays welcome: this
      // session still owns the turn either way.
      // 'speaking' is NOT startable: re-arming the detector there is the
      // self-wake this state exists to prevent, and the reply-wait backstop
      // guarantees the session leaves it anyway.
      if (state.state === 'capturing' || state.state === 'armed' || state.state === 'speaking') {
        return unchanged(state);
      }
      if (config.mode === 'wake') {
        // No open-turn: nothing is streamed until the wake word fires.
        return {
          state: toState(state, 'armed'),
          effects: [{ type: 'start-mic' }, { type: 'start-wake' }],
        };
      }
      return {
        state: toState(state, 'capturing'),
        // Silence the room FIRST: a tap or a hold on the composer mic while the
        // answer is still playing used to record the app's own voice (owner,
        // 2026-10-18). Then open the turn BEFORE the mic, so no frame is
        // captured with no stream on the server to receive it.
        effects: [
          { type: 'stop-speech', reason: 'dictation' },
          { type: 'open-turn' }, { type: 'start-mic' }, ...maxTurn(config),
        ],
      };
    }

    case 'STOP':
    case 'PAUSE': {
      if (state.state === 'idle') return unchanged(state);
      // Wake mode can be switched off in any of its states, and only one of them
      // has a turn open. 'stopping' matters most and was the one omitted: the
      // window between a pause and the transcript landing is seconds long, the
      // microphone is still running through it, and switching off there used to
      // do NOTHING -- the transcript still arrived and was still sent to the
      // agent, then the session re-armed itself while the UI said idle.
      if (state.state !== 'capturing') {
        return {
          state: voiceInitialState(),
          effects: [
            { type: 'clear-endpoint-timers' },
            // 'speaking' has a reply-wait armed; left running, it would fire
            // REPLY_FINISHED into a session the user has switched off.
            { type: 'clear-reply-wait' },
            { type: 'stop-wake' },
            { type: 'stop-mic' },
          ],
        };
      }
      const discarding = event.type === 'PAUSE';
      const effects: VoiceEffect[] = [{ type: 'clear-endpoint-timers' }];
      // NOT redundant while capturing: the detector listens through a wake turn
      // for a re-wake. stop-wake fires on EVERY exit from a wake session, so no
      // path can leave the detector listening.
      if (config.mode === 'wake') {
        effects.push({ type: 'stop-wake' }, { type: 'clear-no-speech' });
      }
      // An explicit stop is a USER-AFFIRMATIVE close: the person pressed the
      // control. A discard has no reason -- it wants no transcript at all.
      const closedBy: VoiceCloseReason | null = discarding ? null : 'stop';
      // Mic off BEFORE the turn closes: audio must not reach a stream that is
      // being finalized.
      effects.push({ type: 'stop-mic' }, { type: 'close-turn', closedBy });
      // PAUSE wants no transcript, so it does not wait for one.
      if (!discarding) effects.push({ type: 'await-final' });
      const next = toState(state, discarding ? 'idle' : 'stopping');
      return { state: discarding ? next : { ...next, closedBy }, effects };
    }

    case 'FINAL_SETTLED': {
      if (state.state !== 'stopping') return unchanged(state);
      // Dictation is finished when the transcript lands. Wake mode is never
      // finished: it goes back to listening -- but not yet. The transcript
      // landing is the moment the AGENT starts working, and its answer is then
      // read aloud through the same room the microphone is in. Re-arming the
      // detector here (which is what this did until Phase 4d) let the app wake
      // itself on its own voice, and the woken turn then captured the reply.
      // So: wait out the answer first, then the cooldown, then listen again.
      //
      // BUT ONLY WHEN THERE IS AN ANSWER (2026-10-08). A turn that delivered
      // nothing -- a watchdog close, an unreachable server, a re-wake, an empty
      // or degraded final, a final that never came -- has no reply to wait
      // for, and 'speaking' leaves on reply signals. Entering it anyway is how
      // an unreachable turn sat deaf from 15:01:24 to 15:08:01 on 2026-10-08
      // through four reply-wait extensions. Straight to the cooldown instead.
      //
      // stop-wake FIRST on both branches: the detector listened through the
      // final wait under the strict gate, and neither 'speaking' (the app's own
      // voice) nor the cooldown (its tail) may keep that gate.
      if (config.mode === 'wake') {
        if (!event.delivered) {
          return {
            state: toState(state, 'cooldown'),
            effects: [{ type: 'stop-wake' }, ...toCooldown(config)],
          };
        }
        const effects: VoiceEffect[] = [
          { type: 'stop-wake' },
          { type: 'await-reply', ms: config.replyTimeoutMs ?? DEFAULT_REPLY_TIMEOUT_MS },
        ];
        // With barge-in on, the detector listens THROUGH the answer so the user
        // can stop it. Without it, nothing is listening for the whole reply --
        // which is the behaviour every version before this one had.
        if (config.bargeIn) effects.push({ type: 'start-wake-bargein' });
        return { state: toState(state, 'speaking'), effects };
      }
      return { state: voiceInitialState(), effects: [] };
    }

    case 'REPLY_FINISHED': {
      // Only meaningful while waiting for one. A late signal for an answer the
      // session has already moved past must not re-schedule anything.
      if (state.state !== 'speaking') return unchanged(state);
      return {
        state: toState(state, 'cooldown'),
        effects: [{ type: 'clear-reply-wait' }, ...toCooldown(config)],
      };
    }

    case 'WAKE_FIRED': {
      // EVERY branch below silences the room BEFORE the turn opens -- otherwise
      // the first thing the new turn captures is the tail of the answer. Not
      // only the interruption branch: measured 2026-10-18 (voice-trace.log
      // 18:19-18:49), ~10 of 15 replies kept playing 2-15 s after this session
      // had reported them finished and re-armed, so the wake word fired from
      // `armed` and the old armed branch stopped nothing. The stop is a no-op
      // when the room is quiet, so no state is worth exempting.
      const stopSpeech: VoiceEffect = { type: 'stop-speech', reason: 'wake word' };
      // INTERRUPTING a reply. Same destination as a normal wake, with one extra
      // job: drop the wait for an answer that is being abandoned.
      if (state.state === 'speaking' && config.bargeIn) {
        const seed = seedWakeTurn(toState(state, 'capturing'), event);
        return {
          state: seed.state,
          effects: [
            { type: 'clear-reply-wait' },
            { type: 'stop-wake' },
            { type: 'wake-cue' },
            stopSpeech,
            ...seed.effects,
            ...openWakeTurn(config),
          ],
        };
      }
      // RE-WAKE (2026-10-08): the wake word said INTO an open turn, or into the
      // wait for its transcript, means "start over". Before this it reached
      // nothing at all: a turn that missed its end phrase held the agent deaf to
      // its 120 s ceiling (2026-10-07 20:58:23Z, turn 7, and twice since), and
      // the owner refreshed the page. Now the open turn closes as 'rewake' -- a
      // WATCHDOG reason, so its words are PRESERVED to the composer and never
      // sent, even with an end phrase latched (owner decision) -- and a fresh
      // turn opens in the SAME dispatch.
      //
      // From 'capturing' the old turn needs its stop and its final wait; from
      // 'stopping' it already has both, and close-turn only re-stamps its
      // reason. The old final lands turns later and the hook classifies it by
      // turn id. stop-wake comes first so a frame already in the detector cannot
      // fire again before the listener re-arms with a cleared context.
      if (config.mode === 'wake' && (state.state === 'capturing' || state.state === 'stopping')) {
        const closing: VoiceEffect[] = state.state === 'capturing'
          ? [
            { type: 'clear-endpoint-timers' },
            { type: 'clear-no-speech' },
            { type: 'stop-wake' },
            { type: 'close-turn', closedBy: 'rewake' },
            { type: 'await-final' },
          ]
          : [{ type: 'stop-wake' }, { type: 'close-turn', closedBy: 'rewake' }];
        const seed = seedWakeTurn(toState(state, 'capturing'), event);
        return {
          state: seed.state,
          effects: [...closing, { type: 'wake-cue' }, stopSpeech, ...seed.effects, ...openWakeTurn(config)],
        };
      }
      if (state.state !== 'armed') return unchanged(state);
      const seed = seedWakeTurn(toState(state, 'capturing'), event);
      return {
        state: seed.state,
        // stop-wake resets the detector, whose context still holds the wake word
        // that just fired; openWakeTurn re-arms it under the strict gate.
        effects: [
          { type: 'stop-wake' },
          { type: 'wake-cue' },
          stopSpeech,
          ...seed.effects,
          ...openWakeTurn(config),
        ],
      };
    }

    case 'NO_SPEECH': {
      // Only a wake turn ever has one armed, and only while capturing. And once
      // speech HAS been heard, a timeout that fires late must be ignored rather
      // than truncating what the user is saying.
      if (state.state !== 'capturing' || config.mode !== 'wake') return unchanged(state);
      if (state.heardSpeech) return unchanged(state);
      // WORDS ON SCREEN OUTRANK THE VAD. The deadline still fires and the turn
      // still ends here -- weakening the 6 s bound would leave a turn the VAD
      // never confirms holding the microphone open to the 2-minute ceiling, since
      // SPEECH_END needs the very onset that failed. What changes is what the
      // deadline DOES: end the turn properly and wait for the transcript that is
      // demonstrably coming, instead of abandoning it and dropping the words.
      if (state.sawWords) {
        return phraseEnded(state, config, { clearTimers: true, closedBy: 'noSpeechWords' });
      }
      return {
        state: toState(state, 'cooldown'),
        // No await-final: nothing was said, so no transcript is coming -- and no
        // reply either, so no await-reply. Straight to the cooldown and back to
        // listening, with the soft cue that says the turn was abandoned.
        // stop-wake: the turn's rewake listener must not outlive it into the
        // cooldown, where only a warm (never-firing) detector belongs.
        effects: [
          { type: 'clear-endpoint-timers' },
          { type: 'stop-wake' },
          { type: 'close-turn', closedBy: null },
          { type: 'soft-cue' },
          ...toCooldown(config),
        ],
      };
    }

    case 'COOLDOWN_ELAPSED': {
      if (state.state !== 'cooldown') return unchanged(state);
      return {
        state: toState(state, 'armed'),
        effects: [{ type: 'start-wake' }],
      };
    }

    case 'SPEECH_START': {
      if (state.state !== 'capturing') return unchanged(state);
      // Real speech began, so the woken turn was not a false alarm. This has to
      // run even with no endpoint decision pending, which is the usual case at
      // the start of a wake turn.
      const speechStarted: VoiceEffect[] =
        config.mode === 'wake' ? [{ type: 'clear-no-speech' }] : [];
      const heard = { ...state, heardSpeech: true };
      if (state.endpointPhase === 'none') {
        return { state: heard, effects: speechStarted };
      }
      // The user resumed: abandon any endpoint decision, and bump checkId so a
      // verdict already in flight cannot land on this turn.
      return {
        state: { ...heard, endpointPhase: 'none', checkId: state.checkId + 1 },
        effects: [...speechStarted, { type: 'clear-endpoint-timers' }],
      };
    }

    case 'SPEECH_END': {
      if (state.state !== 'capturing') return unchanged(state);
      // Push-to-talk: the press owns the turn. A pause is just a pause.
      if (config.mode === 'ptt') return unchanged(state);
      // Duplicate end-of-speech before any new speech: already handled.
      if (state.endpointPhase !== 'none') return unchanged(state);

      if (config.endpoint === 'vad') return phraseEnded(state, config, { closedBy: 'pause' });

      // ENDWORD: the pause is only the SECOND half of the test. The turn ends
      // when the user has just SAID the phrase and then stopped -- so the regex
      // alone cannot fire on "send it back to the old version" (it is no longer
      // at the tail by the time that sentence pauses), and a pause with no
      // phrase behind it is simply ignored, however long it is. That is the mode.
      if (config.endpoint === 'endword') {
        // Read the flag PEEK already computed rather than re-running the matcher
        // over `state.peek`: identical answer (PEEK is the only writer and the
        // flag is instantaneous), one evaluation site instead of two.
        //
        // STRICT here, deliberately, unlike the bounded test PEEK uses once we
        // are already pausing. This edge fires the moment the VAD reports the
        // stop, so `peek` holds text decoded while the user was still SPEAKING,
        // and "send it to staging" is exactly the shape that lands in it.
        if (state.endPhraseHeard) {
          return phraseEnded(state, config, { closedBy: 'phrase' });
        }
        // The phrase is not in the transcript YET, which is the NORMAL case
        // rather than the exception: the ASR runs (L,C,R) = (5600,560,560), so a
        // word cannot appear in a partial for 1120 ms, while this pause was
        // called at ~900 ms. Returning `unchanged` here DISCARDED the pause, and
        // PEEK could not recover it -- measured at a median of 3 SPEECH_ENDs per
        // closed turn, 18.7 s of wasted wall-clock, and turns that ran out the
        // 300 s ceiling. Record the qualifying silence instead and let PEEK
        // finish the decision when the words land.
        return { state: { ...state, endpointPhase: 'pausing' }, effects: [] };
      }

      return askTurn(state, config, { armCap: true });
    }

    case 'PEEK': {
      if (state.state !== 'capturing') return unchanged(state);

      // WAKE-MODE ADDRESS PEEK -- non-authoritative, the cue and the pill only.
      // A POSITIVE is allowed early from a partial; a NEGATIVE never is, so a
      // partial that stops matching leaves a latched phrase alone. Delivery
      // never reads this: PEEK carries no turn identity, and a trailing partial
      // from turn N landing during turn N+1 may light the pill at worst, never
      // route the turn (design scenario b -- the authoritative match runs at
      // the final, in the hook). No timers anywhere in this decision.
      let addressHeard = state.addressHeard;
      const addressEffects: VoiceEffect[] = [];
      if (config.mode === 'wake' && config.callPhrases?.length) {
        const phrase = matchHeadPhrase(
          event.text, config.callPhrases,
          config.leadInWords ? { leadInWords: config.leadInWords } : undefined,
        );
        if (phrase) {
          // One-shot: only the null-to-phrase transition cues, or the earcon
          // would replay on every partial of the turn. The one exception is a
          // BOUND turn whose seeded address the speaker overrides by naming
          // another agent ("hey phoenix, agent church ..."): the final routes
          // there, so the earcon says so -- once, because the latch then holds
          // the spoken phrase rather than the seed.
          const seeded = state.wakeBinding?.address ?? null;
          if (addressHeard === null || (seeded !== null && addressHeard === seeded && phrase !== seeded)) {
            addressEffects.push({ type: 'address-cue', phrase });
          }
          addressHeard = phrase;
        }
      }

      // CHARACTERS ON SCREEN ARE EVIDENCE THE USER SPOKE, and this is recorded
      // ABOVE the endpoint branch below on purpose: only endword keeps the text,
      // so in vad/smartturn mode the reducer otherwise retains no trace at all
      // that anything was transcribed -- which is the mode the loss was reported
      // in. Whitespace is not evidence: the CLEARING peek that rides alongside a
      // final is empty, and a blank partial is silence.
      const sawWords = state.sawWords
        || (config.mode === 'wake' && event.text.trim() !== '');

      // Only endword reads the text for END-of-turn purposes; for the other two
      // modes the partial must change nothing beyond the address latch above.
      if (config.endpoint !== 'endword') {
        if (addressHeard === state.addressHeard && sawWords === state.sawWords) {
          return unchanged(state);
        }
        return { state: { ...state, addressHeard, sawWords }, effects: addressEffects };
      }
      if (event.text === state.peek && addressHeard === state.addressHeard
        && sawWords === state.sawWords) {
        return unchanged(state);
      }
      const phrases = config.endPhrases ?? [];
      const next = {
        ...state,
        addressHeard,
        sawWords,
        peek: event.text,
        // STRICTLY END-ANCHORED, and instantaneous. This is the field the UI
        // publishes, and "talking past a misfire puts it back down" is the
        // contract it has with the user: one more word must clear it.
        endPhraseHeard: heardEndPhrase(event.text, phrases),
      };
      // The other half of butler's predicate. SPEECH_END recorded the silence;
      // this is the words arriving. Whichever lands second closes the turn, so a
      // transcript that trails the microphone costs latency rather than the turn.
      // Gated on 'pausing' because a phrase heard while the user is still talking
      // is not an instruction to send -- SPEECH_START clears it, which is
      // butler's `_silence_ms = 0` on a voiced frame.
      //
      // INSIDE A PAUSE the close accepts a BOUNDED amount of drift past the
      // phrase (2026-09-11), which the published field above must not. The two
      // differ because 'pausing' means the VAD has reported the user STOPPED, so
      // text the decoder adds from here is decoded from SILENCE -- it cannot be
      // more of their sentence. That is the only signal that separates
      // "send it| up just in shop" (parakeet trailing off) from
      // "send it| to staging" (the user still talking), and it is not in the
      // text: both are a few short words. Outside a pause the strict anchor
      // still rules, so the second case is untouched.
      if (state.endpointPhase === 'pausing' && endPhraseWithinBound(event.text, phrases)) {
        const ended = phraseEnded(next, config, { closedBy: 'phrase' });
        // The same partial can name the agent AND end the turn; the close must
        // not swallow the cue.
        return { state: ended.state, effects: [...addressEffects, ...ended.effects] };
      }
      return { state: next, effects: addressEffects };
    }

    case 'MAX_TURN': {
      // The safety net under EVERY mode, not endpointing: minutes, against a cap
      // measured in seconds. In endword it is the only thing that can end a turn
      // the user never closed; everywhere else it is what catches a turn whose
      // per-pause cap keeps being cleared by a voice detector that will not
      // settle. It was armed in endword alone until 2026-08-23, which is why a
      // flapping detector could hold a conversational turn open for 557 seconds.
      if (state.state !== 'capturing') return unchanged(state);
      const capped = phraseEnded(state, config, { closedBy: 'ceiling' });
      // `phraseEnded` leaves endpointPhase 'done' to debounce a SECOND
      // SPEECH_END for the phrase that just ended -- correct everywhere else,
      // because SPEECH_START always resets it before the next pause. The ceiling
      // is the one end that lands while the user is STILL TALKING, so no
      // SPEECH_START follows, and 'done' would swallow their next real pause and
      // make them speak twice to close the turn it just re-opened.
      return { ...capped, state: { ...capped.state, endpointPhase: 'none' } };
    }

    case 'AUDIO_STALL': {
      // The same shape as the ceiling, and for the same two reasons: it is a
      // safety net rather than an endpoint decision, and it lands while the user
      // is STILL TALKING -- so no SPEECH_START follows to clear a debounced
      // 'done', and leaving one would make them speak twice to close the next
      // turn. It is not gated on endpoint mode: a microphone that stopped
      // delivering frames is dead in all three.
      if (state.state !== 'capturing') return unchanged(state);
      const cut = phraseEnded(state, config, { closedBy: 'audioStall' });
      return { ...cut, state: { ...cut.state, endpointPhase: 'none' } };
    }

    case 'STT_UNREACHABLE': {
      // Same shape as AUDIO_STALL: a safety net that lands while the user may
      // still be talking, so a debounced 'done' must not survive it. Nothing was
      // heard by the server, so there is nothing to deliver either way.
      if (state.state !== 'capturing') return unchanged(state);
      const cut = phraseEnded(state, config, { closedBy: 'unreachable' });
      return { ...cut, state: { ...cut.state, endpointPhase: 'none' } };
    }

    case 'TURN_VERDICT': {
      if (!isDeciding(state)) return unchanged(state);
      if (event.id !== state.checkId) return unchanged(state);   // superseded check
      // "Not done": release the gap before the NEXT question. This is what makes
      // the loop single-flight -- the previous check RETURNING is the only thing
      // that schedules another, so there can never be more than one outstanding.
      // Re-arming the same timer also cancels this check's deadline, which has
      // now been met. A stale verdict (above) deliberately schedules nothing:
      // it belongs to a decision that is already over.
      if (!event.complete) {
        return { state, effects: [{ type: 'schedule-recheck', ms: config.recheckMs }] };
      }
      return phraseEnded(state, config, { clearTimers: true, closedBy: 'verdict' });
    }

    case 'RECHECK': {
      if (!isDeciding(state)) return unchanged(state);
      // The cap is already armed from the pause that started this decision.
      return askTurn(state, config);
    }

    case 'MAX_WAIT': {
      if (!isDeciding(state)) return unchanged(state);
      // AFFIRMATIVE, deliberately: the user's own pause started this decision,
      // and the cap bounds the ANSWER's latency, not their intent. Classing it
      // a watchdog would dump ordinary conversation to the composer whenever
      // the turn service is slow or wedged -- a regression of the healthy path.
      return phraseEnded(state, config, { clearTimers: true, closedBy: 'maxwait' });
    }

    default:
      return unchanged(state);
  }
}
