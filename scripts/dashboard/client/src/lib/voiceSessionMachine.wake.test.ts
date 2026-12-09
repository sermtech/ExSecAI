import { describe, it, expect } from 'vitest';
import { voiceInitialState } from './voiceSessionMachine';
import type { VoiceMachineConfig, VoiceMachineState } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

/**
 * Wake mode (Phase 4a): the hands-free path, where the wake word gates capture.
 *
 * The property that makes this reliable, and that the app's current wake agent
 * lacks, is that EVERY terminal path returns to armed -- nothing heard, no reply,
 * an error, a normal turn. Today's Phoenix can end up deaf until a page reload;
 * these tests pin the re-arm instead of trusting it.
 *
 * Kept in its own file because the dictation suite is already long and these
 * exercise a disjoint set of states.
 */

const WAKE: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000, cooldownMs: 1500,
};
const WAKE_SMART: VoiceMachineConfig = { ...WAKE, endpoint: 'smartturn' };
const DICTATE: VoiceMachineConfig = { mode: 'direct', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 };

/** Armed, woken, and captured -- the state a turn is spoken into. */
const capturing = () => run(WAKE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
/** The transcript has landed and the agent is answering: the detector is OFF. */
const speaking = () => run(WAKE, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }], capturing().state);
/** A full turn, back to listening. */
const rearmedAfterATurn = () =>
  run(WAKE, [{ type: 'REPLY_FINISHED' }, { type: 'COOLDOWN_ELAPSED' }], speaking().state);

describe('arming', () => {
  it('opens the mic and the detector but NOT a server turn', () => {
    // Raw audio must not leave the machine before the wake word fires.
    const { state, effects } = run(WAKE, [{ type: 'START' }]);
    expect(state.state).toBe('armed');
    expect(kinds(effects)).toEqual(['start-mic', 'start-wake']);
    expect(kinds(effects)).not.toContain('open-turn');
  });

  it('the wake word starts capturing, with an audible cue', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    expect(woken.state.state).toBe('capturing');
    expect(kinds(woken.effects)).toEqual(['stop-wake', 'wake-cue', 'stop-speech', 'open-turn', 'start-wake-rewake', 'schedule-no-speech', 'schedule-max-turn']);
  });

  it('re-wakes into a fresh turn when the wake word fires while capturing', () => {
    // FLIPPED 2026-10-08 (design section 3.2). Ignoring it is what held the
    // agent deaf to the 120 s ceiling whenever an end phrase was missed. The
    // full contract is in voiceSessionMachine.rewake.test.ts.
    const again = run(WAKE, [{ type: 'WAKE_FIRED' }], capturing().state);
    expect(again.state.state).toBe('capturing');
    expect(kinds(again.effects)).toContain('close-turn');
    expect(kinds(again.effects)).toContain('open-turn');
  });

  it('ignores a wake fire while the agent is answering', () => {
    // The detector is disarmed there, so this cannot happen through the real
    // detector -- but a frame already in flight when it was disarmed could, and
    // waking into the reply is exactly the self-wake this state prevents.
    const during = run(WAKE, [{ type: 'WAKE_FIRED' }], speaking().state);
    expect(during.state.state).toBe('speaking');
    expect(during.effects).toEqual([]);
  });

  it('ignores a wake fire when nothing is running', () => {
    const { state, effects } = run(WAKE, [{ type: 'WAKE_FIRED' }]);
    expect(state.state).toBe('idle');
    expect(effects).toEqual([]);
  });
});

describe('the spoken turn', () => {
  it('ends on a pause and waits for the transcript -- it does NOT re-open a turn', () => {
    // Dictation cycles close/open to keep listening. A wake turn is one utterance
    // addressed to the agent; re-opening would capture the reply itself.
    const ended = run(WAKE, [{ type: 'SPEECH_END' }], capturing().state);
    expect(ended.state.state).toBe('stopping');
    // NO stop-wake: the detector stays live through the final wait so the wake
    // word can start over (2026-10-08). The settle stops it.
    expect(kinds(ended.effects)).toEqual(['clear-no-speech', 'close-turn', 'await-final']);
    expect(kinds(ended.effects)).not.toContain('open-turn');
  });

  it('lets Smart Turn decide when the utterance is finished', () => {
    const woken = run(WAKE_SMART, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
    const paused = run(WAKE_SMART, [{ type: 'SPEECH_END' }], woken.state);
    expect(kinds(paused.effects)).toEqual(['check-turn', 'schedule-recheck', 'schedule-max-wait']);

    const done = run(WAKE_SMART,
      [{ type: 'TURN_VERDICT', id: paused.state.checkId, complete: true }], paused.state);
    expect(done.state.state).toBe('stopping');
    expect(kinds(done.effects)).toEqual([
      'clear-endpoint-timers', 'clear-no-speech', 'close-turn', 'await-final',
    ]);
  });

  it('ends on the hard cap even if no verdict ever completes it', () => {
    const paused = run(WAKE_SMART,
      [{ type: 'START' }, { type: 'WAKE_FIRED' }, { type: 'SPEECH_END' }]);
    const capped = run(WAKE_SMART, [{ type: 'MAX_WAIT' }], paused.state);
    expect(capped.state.state).toBe('stopping');
    expect(kinds(capped.effects)).toContain('close-turn');
  });
});

describe('a wake that nobody follows with speech', () => {
  it('arms a no-speech timeout when the wake word fires', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    expect(kinds(woken.effects)).toContain('schedule-no-speech');
  });

  it('re-arms instead of capturing the room forever', () => {
    // The television says it, or someone says one short syllable. The VAD never
    // reports an end of speech because it never heard a start, so the ONLY thing
    // that can end this turn is the timeout. Without it the session sat in
    // 'capturing' with an open server stream being fed room audio indefinitely.
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    const quiet = run(WAKE, [{ type: 'NO_SPEECH' }], woken.state);

    expect(kinds(quiet.effects)).toContain('close-turn');
    // Nothing was said, so there is no transcript to wait for.
    expect(kinds(quiet.effects)).not.toContain('await-final');
    // ...and no reply is coming either, so it does NOT wait for one.
    expect(kinds(quiet.effects)).not.toContain('await-reply');
    // The abandoned-turn cue, the same signal the old agent played on a
    // no-speech/cancel return to listening.
    expect(kinds(quiet.effects)).toContain('soft-cue');
    expect(quiet.state.state).toBe('cooldown');

    const rearmed = run(WAKE, [{ type: 'COOLDOWN_ELAPSED' }], quiet.state);
    expect(rearmed.state.state).toBe('armed');
    expect(kinds(rearmed.effects)).toEqual(['start-wake']);
  });

  it('does NOT discard a turn whose words already reached the screen', () => {
    // THE 2026-08-27 DEFECT, reproduced. Two detectors read the same audio and
    // only the weaker one voted on "did the user speak": Silero must clear its
    // threshold for 250 ms or it reports a misfire, which useVad drops -- while
    // the server's parakeet transcribed the very same seconds. No SPEECH_START
    // meant nothing cleared the 6 s watchdog, and NO_SPEECH then closed the turn
    // with NO await-final, on the stated assumption that "nothing was said, so
    // no transcript is coming". The transcript arrived anyway, landed in
    // 'cooldown', and was dropped by holdsTurn ABOVE the line that logs -- so the
    // owner watched their words appear on screen and reach nobody, with no error.
    // Measured in their trace: 8 turns lost this way between 08-20 and 08-27.
    //
    // A partial carrying characters is PROOF the user spoke. Concluding that
    // early from a partial is exactly what this reducer's stated rule allows:
    // a POSITIVE may be concluded from a partial, only a NEGATIVE needs the final.
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    const heard = run(WAKE, [{ type: 'PEEK', text: 'buy milk and eggs' }], woken.state);
    const timeout = run(WAKE, [{ type: 'NO_SPEECH' }], heard.state);

    // It still ENDS on the deadline -- the 6 s bound is not weakened, or a turn
    // the VAD never confirms would hold the microphone to the 2-minute ceiling.
    expect(kinds(timeout.effects)).toContain('close-turn');
    // ...but it ends as a real turn: wait for the transcript that IS coming.
    expect(kinds(timeout.effects)).toContain('await-final');
    expect(timeout.state.state).toBe('stopping');
    // And it is not reported as an abandoned turn, because it was not one.
    expect(kinds(timeout.effects)).not.toContain('soft-cue');
  });

  it('still discards a turn that produced no words at all', () => {
    // The control. 37 of the owner's 45 NO_SPEECH turns were genuine false wakes
    // with no partial, and those must keep discarding immediately -- otherwise
    // every television mention of the wake word waits out a finalize.
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    const quiet = run(WAKE, [{ type: 'NO_SPEECH' }], woken.state);
    expect(quiet.state.state).toBe('cooldown');
    expect(kinds(quiet.effects)).toContain('soft-cue');
    expect(kinds(quiet.effects)).not.toContain('await-final');
  });

  it('an EMPTY partial is not evidence of speech', () => {
    // The clearing peek that rides alongside a final is empty, and a turn whose
    // only partial was blank is silence, not speech.
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    const blank = run(WAKE, [{ type: 'PEEK', text: '   ' }], woken.state);
    const timeout = run(WAKE, [{ type: 'NO_SPEECH' }], blank.state);
    expect(timeout.state.state).toBe('cooldown');
  });

  it('the evidence does not bleed into the NEXT turn', () => {
    // PEEK carries no turn identity, so a trailing partial from turn N can land
    // during turn N+1. toState clears this alongside peek and addressHeard, for
    // the same reason those are cleared.
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    const heard = run(WAKE, [{ type: 'PEEK', text: 'buy milk' }], woken.state);
    const ended = run(WAKE, [{ type: 'NO_SPEECH' }], heard.state);
    const settled = run(WAKE, [{ type: 'FINAL_SETTLED', delivered: true }], ended.state);
    const next = run(WAKE, [{ type: 'REPLY_FINISHED' }, { type: 'COOLDOWN_ELAPSED' },
      { type: 'WAKE_FIRED' }], settled.state);
    const quiet = run(WAKE, [{ type: 'NO_SPEECH' }], next.state);
    expect(quiet.state.state).toBe('cooldown');
  });

  it('cancels the timeout as soon as real speech starts', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], run(WAKE, [{ type: 'START' }]).state);
    const speaking = run(WAKE, [{ type: 'SPEECH_START' }], woken.state);
    expect(kinds(speaking.effects)).toContain('clear-no-speech');

    // And a timeout that fires late cannot cut the utterance short.
    const late = run(WAKE, [{ type: 'NO_SPEECH' }], speaking.state);
    expect(late.effects).toEqual([]);
    expect(late.state.state).toBe('capturing');
  });

  it('is ignored outside a wake capture', () => {
    for (const [label, from] of [
      ['idle', voiceInitialState()],
      ['armed', run(WAKE, [{ type: 'START' }]).state],
    ] as Array<[string, VoiceMachineState]>) {
      const out = run(WAKE, [{ type: 'NO_SPEECH' }], from);
      expect(out.effects, label).toEqual([]);
    }
  });

  it('does not exist for dictation, where a pause is the endpoint', () => {
    const capturing = run(DICTATE, [{ type: 'START' }]);
    expect(kinds(capturing.effects)).not.toContain('schedule-no-speech');
    const out = run(DICTATE, [{ type: 'NO_SPEECH' }], capturing.state);
    expect(out.effects).toEqual([]);
  });
});

describe('while the agent is answering', () => {
  // THE SELF-WAKE FIX. The cooldown used to start when the TRANSCRIPT landed,
  // which is BEFORE the answer is spoken -- and wake mode keeps the microphone
  // open by design. So the detector was re-armed while the app was talking and
  // could wake on its own voice, opening a turn that captured the reply.
  // The 'speaking' state holds it disarmed until the reply is finished.

  it('holds the detector disarmed when the transcript lands', () => {
    const ended = run(WAKE, [{ type: 'SPEECH_END' }], capturing().state);
    const settled = run(WAKE, [{ type: 'FINAL_SETTLED', delivered: true }], ended.state);

    expect(settled.state.state).toBe('speaking');
    // It waits for the reply -- it does NOT schedule the cooldown yet, and above
    // all it does not start the detector: it STOPS the one that listened
    // through the final wait.
    expect(kinds(settled.effects)).toEqual(['stop-wake', 'await-reply']);
    expect(kinds(settled.effects)).not.toContain('start-wake');
    expect(kinds(settled.effects)).not.toContain('schedule-cooldown');
  });

  it('waits for a bounded time, so a wedged reply cannot leave it deaf', () => {
    const settled = run({ ...WAKE, replyTimeoutMs: 4000 },
      [{ type: 'FINAL_SETTLED', delivered: true }],
      run(WAKE, [{ type: 'SPEECH_END' }], capturing().state).state);
    expect(settled.effects.find((e) => e.type === 'await-reply')).toMatchObject({ ms: 4000 });
  });

  it('re-arms through the cooldown once the reply has finished', () => {
    const done = run(WAKE, [{ type: 'REPLY_FINISHED' }], speaking().state);
    expect(done.state.state).toBe('cooldown');
    expect(kinds(done.effects)).toEqual(['clear-reply-wait', 'schedule-cooldown']);
    expect(done.effects[1]).toMatchObject({ ms: 1500 });

    const rearmed = run(WAKE, [{ type: 'COOLDOWN_ELAPSED' }], done.state);
    expect(rearmed.state.state).toBe('armed');
    expect(kinds(rearmed.effects)).toEqual(['start-wake']);
  });

  it('ignores a reply-finished signal outside the wait', () => {
    const states: Array<[string, VoiceMachineState]> = [
      ['idle', voiceInitialState()],
      ['armed', run(WAKE, [{ type: 'START' }]).state],
      ['capturing', capturing().state],
      ['stopping', run(WAKE, [{ type: 'SPEECH_END' }], capturing().state).state],
      ['cooldown', run(WAKE, [{ type: 'REPLY_FINISHED' }], speaking().state).state],
    ];
    for (const [label, from] of states) {
      const out = run(WAKE, [{ type: 'REPLY_FINISHED' }], from);
      expect(out.effects, label).toEqual([]);
      expect(out.state.state, label).toBe(from.state);
    }
  });

  it('cannot be restarted out of the wait by a stray START', () => {
    // START from 'stopping' is deliberately allowed (an empty turn produces no
    // transcript, and insisting on settling left the mic dead). From 'speaking'
    // it must NOT re-arm the detector -- that is the self-wake, by another route.
    const again = run(WAKE, [{ type: 'START' }], speaking().state);
    expect(again.state.state).toBe('speaking');
    expect(again.effects).toEqual([]);
  });

  it('switching off during the reply really switches off', () => {
    const off = run(WAKE, [{ type: 'PAUSE' }], speaking().state);
    expect(off.state.state).toBe('idle');
    expect(kinds(off.effects)).toContain('clear-reply-wait');
    expect(kinds(off.effects)).toContain('stop-wake');
    expect(kinds(off.effects)).toContain('stop-mic');

    // And nothing may bring it back: not the reply finishing, not a cooldown.
    const later = run(WAKE, [{ type: 'REPLY_FINISHED' }, { type: 'COOLDOWN_ELAPSED' }], off.state);
    expect(later.state.state).toBe('idle');
    expect(later.effects).toEqual([]);
  });

  it('does not exist for dictation, which just finishes', () => {
    const ended = run(DICTATE, [{ type: 'STOP' }], run(DICTATE, [{ type: 'START' }]).state);
    expect(ended.state.state).toBe('stopping');
    const settled = run(DICTATE, [{ type: 'FINAL_SETTLED', delivered: true }], ended.state);
    expect(settled.state.state).toBe('idle');
    expect(settled.effects).toEqual([]);
  });
});

describe('every terminal path re-arms', () => {
  it('re-arms after a normal turn, once its reply is done', () => {
    const rearmed = rearmedAfterATurn();
    expect(rearmed.state.state).toBe('armed');
    expect(kinds(rearmed.effects)).toEqual(['start-wake']);
  });

  it('re-arms after a turn that produced no transcript at all', () => {
    // A false wake with nothing said: only the deferred-final deadline fires,
    // and it must come back to armed rather than leaving the agent deaf -- via
    // the COOLDOWN, never 'speaking' (2026-10-08): there is no reply to wait for.
    const ended = run(WAKE, [{ type: 'SPEECH_END' }], capturing().state);
    const settled = run(WAKE, [{ type: 'FINAL_SETTLED', delivered: false }], ended.state);
    expect(settled.state.state).toBe('cooldown');
    const rearmed = run(WAKE, [{ type: 'COOLDOWN_ELAPSED' }], settled.state);
    expect(rearmed.state.state).toBe('armed');
  });

  it('a second turn works exactly like the first', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED' }], rearmedAfterATurn().state);
    expect(woken.state.state).toBe('capturing');
    expect(kinds(woken.effects)).toEqual(['stop-wake', 'wake-cue', 'stop-speech', 'open-turn', 'start-wake-rewake', 'schedule-no-speech', 'schedule-max-turn']);
  });
});

describe('switching the wake agent off', () => {
  it('stops the detector as well as the mic, from any state it can be in', () => {
    const states: Array<[string, VoiceMachineState]> = [
      ['armed', run(WAKE, [{ type: 'START' }]).state],
      ['capturing', capturing().state],
      ['speaking', speaking().state],
      ['cooldown', run(WAKE, [{ type: 'REPLY_FINISHED' }], speaking().state).state],
    ];
    for (const [label, from] of states) {
      const off = run(WAKE, [{ type: 'PAUSE' }], from);
      expect(off.state.state, label).toBe('idle');
      expect(kinds(off.effects), label).toContain('stop-wake');
      expect(kinds(off.effects), label).toContain('stop-mic');
    }
  });

  it('switching off DURING the transcript wait really switches off', () => {
    // The window between a pause and the transcript landing is seconds long, and
    // the microphone is still running through it. Switching off there used to do
    // nothing at all: the transcript still arrived and was still sent to the
    // agent, and the session then re-armed itself. The UI said idle.
    const waiting = run(WAKE, [{ type: 'SPEECH_END' }], capturing().state);
    expect(waiting.state.state).toBe('stopping');

    const off = run(WAKE, [{ type: 'PAUSE' }], waiting.state);
    expect(off.state.state).toBe('idle');
    expect(kinds(off.effects)).toContain('stop-mic');
    expect(kinds(off.effects)).toContain('stop-wake');

    // And nothing may bring it back: not the transcript settling, not a cooldown.
    const later = run(WAKE, [{ type: 'FINAL_SETTLED', delivered: true }, { type: 'COOLDOWN_ELAPSED' }], off.state);
    expect(later.state.state).toBe('idle');
    expect(later.effects).toEqual([]);
  });

  it('a cooldown timer that fires after switching off does not revive it', () => {
    const settled = run(WAKE, [{ type: 'REPLY_FINISHED' }], speaking().state);
    const off = run(WAKE, [{ type: 'PAUSE' }], settled.state);
    const late = run(WAKE, [{ type: 'COOLDOWN_ELAPSED' }], off.state);
    expect(late.state.state).toBe('idle');
    expect(late.effects).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Quick re-arm
//
// After a reply, the agent was deaf for about five seconds: 1500 ms waiting for
// silence, 1500 ms of cooldown, and then about 2000 ms while the detector refills
// the 16-embedding context that reset() just cleared. Two of those three are
// avoidable. This half moves the refill INSIDE the cooldown: the detector is
// reset and fed while the session cools down, with firing still suppressed, so
// the context is warm and made only of post-reply audio the moment it arms.
//
// The cooldown must therefore stay at least as long as that context window
// (16 x 80 ms = 1280 ms), or arming would happen with the app's own voice still
// inside it -- which is the self-wake the whole state exists to prevent.
// ---------------------------------------------------------------------------

const QUICK: VoiceMachineConfig = { ...WAKE, cooldownMs: undefined, quickRearm: true };
const SLOW: VoiceMachineConfig = { ...WAKE, cooldownMs: undefined, quickRearm: false };
const quickSpeaking = () =>
  run(QUICK, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }],
    run(QUICK, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);

describe('quick re-arm', () => {
  it('warms the detector during the cooldown', () => {
    const out = run(QUICK, [{ type: 'REPLY_FINISHED' }], quickSpeaking().state);

    expect(out.state.state).toBe('cooldown');
    expect(kinds(out.effects)).toContain('warm-wake');
  });

  it('does not warm it when the setting is off', () => {
    const speakingSlow = run(SLOW, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }],
      run(SLOW, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);
    const out = run(SLOW, [{ type: 'REPLY_FINISHED' }], speakingSlow.state);

    expect(kinds(out.effects)).not.toContain('warm-wake');
    expect(kinds(out.effects)).toEqual(['clear-reply-wait', 'schedule-cooldown']);
  });

  it('cools down for at least the detector context window', () => {
    const out = run(QUICK, [{ type: 'REPLY_FINISHED' }], quickSpeaking().state);
    const cooldown = out.effects.find((e) => e.type === 'schedule-cooldown');

    // Shorter than the context window and the detector would arm with the app's
    // own voice still inside its 1280 ms of history.
    expect(cooldown && 'ms' in cooldown ? cooldown.ms : 0).toBeGreaterThanOrEqual(1280);
    expect(cooldown && 'ms' in cooldown ? cooldown.ms : 0).toBeLessThan(1500);
  });

  it('leaves the slow cooldown alone when the setting is off', () => {
    const speakingSlow = run(SLOW, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }],
      run(SLOW, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);
    const out = run(SLOW, [{ type: 'REPLY_FINISHED' }], speakingSlow.state);
    const cooldown = out.effects.find((e) => e.type === 'schedule-cooldown');

    expect(cooldown && 'ms' in cooldown ? cooldown.ms : 0).toBe(1500);
  });

  it('an explicit cooldown still wins over both', () => {
    const explicit: VoiceMachineConfig = { ...WAKE, cooldownMs: 400, quickRearm: true };
    const spoken = run(explicit, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }],
      run(explicit, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);
    const out = run(explicit, [{ type: 'REPLY_FINISHED' }], spoken.state);
    const cooldown = out.effects.find((e) => e.type === 'schedule-cooldown');

    expect(cooldown && 'ms' in cooldown ? cooldown.ms : 0).toBe(400);
  });

  it('warms it after an abandoned turn too', () => {
    // Woken by a television, nothing said: no reply is coming, so the wait back
    // to listening is pure cooldown and there is nothing to warm AGAINST.
    const woken = run(QUICK, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
    const out = run(QUICK, [{ type: 'NO_SPEECH' }], woken.state);

    expect(out.state.state).toBe('cooldown');
    expect(kinds(out.effects)).toContain('warm-wake');
  });

  it('still arms for real at the end of the cooldown', () => {
    const cooled = run(QUICK, [{ type: 'REPLY_FINISHED' }], quickSpeaking().state);
    const armed = run(QUICK, [{ type: 'COOLDOWN_ELAPSED' }], cooled.state);

    expect(armed.state.state).toBe('armed');
    expect(kinds(armed.effects)).toEqual(['start-wake']);
  });
});

describe('dictation is untouched', () => {
  it('never arms a wake detector', () => {
    const { effects } = run(DICTATE, [{ type: 'START' }]);
    expect(kinds(effects)).toEqual(['stop-speech', 'open-turn', 'start-mic', 'schedule-max-turn']);
  });

  it('still cycles turns on a pause instead of ending the session', () => {
    const cycled = run(DICTATE, [{ type: 'SPEECH_END' }], run(DICTATE, [{ type: 'START' }]).state);
    expect(cycled.state.state).toBe('capturing');
    expect(kinds(cycled.effects)).toEqual(['close-turn', 'open-turn', 'schedule-max-turn']);
  });
});

// ---------------------------------------------------------------------------
// Barge-in: the wake word may interrupt a reply
//
// 'speaking' exists because the microphone stays open while the app talks, and
// the app used to wake on its own voice. Barge-in does not remove that guard --
// it makes ONE thing able to cross it, the wake word, and only when the user has
// switched it on for this device. Ordinary speech still cannot: a television in
// the room must not be able to cut an answer off.
// ---------------------------------------------------------------------------

const BARGE: VoiceMachineConfig = { ...WAKE, bargeIn: true };
const bargeSpeaking = () =>
  run(BARGE, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }],
    run(BARGE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);

describe('barge-in', () => {
  it('listens for the wake word while the app is speaking', () => {
    const out = bargeSpeaking();

    expect(out.state.state).toBe('speaking');
    expect(kinds(out.effects)).toContain('start-wake-bargein');
  });

  it('does not listen at all while speaking when it is off', () => {
    // Today's behaviour: the detector is dead for the whole reply.
    const out = speaking();

    expect(kinds(out.effects)).toEqual(['stop-wake', 'await-reply']);
  });

  it('the wake word stops the reply and starts a new turn', () => {
    const out = run(BARGE, [{ type: 'WAKE_FIRED' }], bargeSpeaking().state);

    expect(out.state.state).toBe('capturing');
    expect(kinds(out.effects)).toEqual([
      'clear-reply-wait', 'stop-wake', 'wake-cue', 'stop-speech', 'open-turn', 'start-wake-rewake',
      'schedule-no-speech',
      'schedule-max-turn',
    ]);
  });

  it('silences the speaker BEFORE the microphone starts streaming', () => {
    // Otherwise the first thing the new turn captures is the tail of the answer
    // it just interrupted.
    const kindList = kinds(run(BARGE, [{ type: 'WAKE_FIRED' }], bargeSpeaking().state).effects);

    expect(kindList.indexOf('stop-speech')).toBeLessThan(kindList.indexOf('open-turn'));
  });

  it('ignores the wake word while speaking when it is off', () => {
    const before = speaking().state;
    const out = run(WAKE, [{ type: 'WAKE_FIRED' }], before);

    expect(out.state.state).toBe('speaking');
    expect(out.effects).toEqual([]);
  });

  it('silences the room on an ORDINARY wake too -- a reply the session thinks is over may still be draining', () => {
    // This case used to assert the opposite ("nothing is being spoken from
    // armed, so a stop would be noise"). Measured 2026-10-18 (voice-trace.log
    // 18:19-18:49): ~10 of 15 replies kept PLAYING 2-15 s after the session
    // reported them finished and re-armed, so every wake word said over that
    // tail fired from `armed` -- and this branch emitted no stop, so the new
    // turn recorded the app's own voice. The stop is a no-op when quiet; what
    // it costs is nothing, what it buys is that no state is exempt.
    const out = run(BARGE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
    const kindList = kinds(out.effects);

    expect(out.effects).toContainEqual({ type: 'stop-speech', reason: 'wake word' });
    expect(kindList.indexOf('stop-speech')).toBeLessThan(kindList.indexOf('open-turn'));
  });

  it('does not silence anything merely for being ARMED', () => {
    // Switching the hands-free agent on while an answer plays opens the
    // microphone for the detector only; nothing is captured until the wake
    // word, so there is nothing to protect yet.
    const out = run(BARGE, [{ type: 'START' }]);

    expect(kinds(out.effects)).not.toContain('stop-speech');
  });

  it('an interrupted turn still ends like any other', () => {
    // The whole point of the state machine: whatever route in, the same route
    // out -- transcript, cooldown, listening again.
    const interrupted = run(BARGE, [{ type: 'WAKE_FIRED' }], bargeSpeaking().state);
    const ended = run(BARGE, [{ type: 'SPEECH_START' }, { type: 'SPEECH_END' }], interrupted.state);

    expect(ended.state.state).toBe('stopping');
    expect(kinds(ended.effects)).toContain('await-final');
  });
});


describe('HOW a wake turn was closed travels with it (the affirmative-close rule)', () => {
  // The 2026-08-27 room leak: a wake turn ran its full five-minute ceiling and
  // the ceiling DELIVERED -- the displayed agent received five minutes of a
  // private conversation, with no undo. The owner's decision: only a
  // USER-AFFIRMATIVE close (an end phrase, a pause in a mode where the pause is
  // the signal, a turn verdict, an explicit stop) may deliver; every WATCHDOG
  // close preserves to the composer and sends nothing. The reducer is the only
  // thing that knows which happened, so the close reason is state the hook can
  // read when the transcript lands -- a discriminator, not a MAX_TURN special
  // case, so a watchdog added next month inherits the rule instead of
  // reintroducing the leak.
  const WAKE_ENDWORD: VoiceMachineConfig = {
    ...WAKE, endpoint: 'endword', endPhrases: ['send it'],
  };
  const capturingEndword = () => run(WAKE_ENDWORD, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);

  it('marks the CEILING close as a watchdog', () => {
    const capped = run(WAKE_ENDWORD, [{ type: 'MAX_TURN' }], capturingEndword().state);
    expect(capped.state.state).toBe('stopping');
    expect(capped.state.closedBy).toBe('ceiling');
  });

  it('marks the NO_SPEECH-with-words close as a watchdog', () => {
    const heard = run(WAKE, [{ type: 'PEEK', text: 'buy milk and eggs' }], capturing().state);
    const timeout = run(WAKE, [{ type: 'NO_SPEECH' }], heard.state);
    expect(timeout.state.state).toBe('stopping');
    expect(timeout.state.closedBy).toBe('noSpeechWords');
  });

  it('marks an endword PHRASE close as affirmative', () => {
    // The level-trigger order: the pause lands first, the words arrive second.
    const paused = run(WAKE_ENDWORD, [{ type: 'SPEECH_START' }, { type: 'SPEECH_END' }], capturingEndword().state);
    const closed = run(WAKE_ENDWORD, [{ type: 'PEEK', text: 'check the deploy send it' }], paused.state);
    expect(closed.state.state).toBe('stopping');
    expect(closed.state.closedBy).toBe('phrase');
  });

  it("marks a vad PAUSE close as affirmative -- the pause IS that mode's signal", () => {
    const ended = run(WAKE, [{ type: 'SPEECH_END' }], capturing().state);
    expect(ended.state.closedBy).toBe('pause');
  });

  it('marks a smartturn VERDICT close as affirmative', () => {
    const paused = run(WAKE_SMART, [{ type: 'SPEECH_END' }], run(WAKE_SMART, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);
    const closed = run(WAKE_SMART, [{ type: 'TURN_VERDICT', id: paused.state.checkId, complete: true }], paused.state);
    expect(closed.state.state).toBe('stopping');
    expect(closed.state.closedBy).toBe('verdict');
  });

  it("marks the MAX_WAIT close as affirmative -- the USER'S pause started that decision", () => {
    // Reclassifying this as a watchdog would make every slow or wedged turn
    // service dump ordinary conversation to the composer instead of sending it
    // -- a regression of the healthy smartturn path. The cap bounds the ANSWER
    // latency, not the user's intent.
    const paused = run(WAKE_SMART, [{ type: 'SPEECH_END' }], run(WAKE_SMART, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);
    const capped = run(WAKE_SMART, [{ type: 'MAX_WAIT' }], paused.state);
    expect(capped.state.state).toBe('stopping');
    expect(capped.state.closedBy).toBe('maxwait');
  });

  it('marks an explicit STOP as affirmative', () => {
    const stopped = run(WAKE, [{ type: 'STOP' }], capturing().state);
    expect(stopped.state.state).toBe('stopping');
    expect(stopped.state.closedBy).toBe('stop');
  });

  it('clears when the turn settles -- the reason belongs to ONE turn', () => {
    const capped = run(WAKE_ENDWORD, [{ type: 'MAX_TURN' }], capturingEndword().state);
    const settled = run(WAKE_ENDWORD, [{ type: 'FINAL_SETTLED', delivered: true }], capped.state);
    expect(settled.state.closedBy).toBeNull();
  });
});
