/**
 * ENDWORD IS LEVEL-TRIGGERED, AS BUTLER IS.
 *
 * Design: docs/plans/2026-08-24-endword-level-trigger.md
 *
 * The decision is `phrase at the tail` AND `we are in a qualifying pause`, and it
 * is re-evaluated whenever EITHER input lands. It used to be asked once, at the
 * `SPEECH_END` edge, against a transcript that structurally cannot have caught up
 * yet: the ASR runs (L,C,R) = (5600, 560, 560), so a word cannot appear in a
 * partial for 1120 ms, while the VAD calls the pause at ~900 ms. The question was
 * therefore asked ~400 ms too early, every time, and the answer thrown away --
 * `PEEK` returned `effects: []` and could not recover it.
 *
 * Measured in E:/ExSecAI-Data/CONFIG/voice-trace.log before this change, endword
 * turns only: SPEECH_END per closed turn [3, 2, 3, 4, 2, 3, 3, 3], median 3.0;
 * 17 discarded pauses; one turn in nine never closed; median 18.7 s of wasted
 * wall-clock per turn. Worse tail: three turns ended on the 300 s MAX_TURN
 * ceiling after 30, 6 and 12 ignored pauses.
 *
 * butler runs the SAME ASR with the SAME lag (asr_transcribecpp.py:314) and does
 * not have this bug, because `should_finalize` is re-evaluated every 50 ms
 * (pipeline.py:294) against (transcript, silence_ms). We re-evaluate on event
 * arrival instead, which fires sooner and needs no ticker.
 */
import { describe, it, expect } from 'vitest';
import type { VoiceMachineConfig } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

/** The owner's live CONFIG/voice.json endpoint block. */
const PHRASES = ['over to you', 'okay send it', 'send it', 'go ahead', 'over'];
const ENDWORD: VoiceMachineConfig = {
  mode: 'direct', endpoint: 'endword', recheckMs: 450, maxWaitMs: 8000,
  endPhrases: PHRASES,
};
const ENDWORD_WAKE: VoiceMachineConfig = { ...ENDWORD, mode: 'wake' };

/** Capturing, mid-utterance, with a partial that has not caught up yet. */
function midUtterance(config = ENDWORD) {
  return run(config, [
    { type: 'START' },
    { type: 'SPEECH_START' },
    { type: 'PEEK', text: 'ship the branch' },
  ]);
}

describe('endword: the decision survives a late transcript', () => {
  it('THE FIX: a partial carrying the phrase AFTER SPEECH_END closes the turn', () => {
    const spoke = midUtterance();

    const paused = run(ENDWORD, [{ type: 'SPEECH_END' }], spoke.state);
    expect(kinds(paused.effects)).toEqual([]);          // nothing to do yet
    expect(paused.state.state).toBe('capturing');       // and the turn stays open

    const landed = run(ENDWORD, [
      { type: 'PEEK', text: 'ship the branch send it' },
    ], paused.state);

    expect(kinds(landed.effects)).toContain('close-turn');
  });

  it('the lucky ordering still fires immediately, as it always did', () => {
    const { effects, state } = run(ENDWORD, [
      { type: 'START' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'ship the branch send it' },
      { type: 'SPEECH_END' },
    ]);
    expect(kinds(effects)).toContain('close-turn');
    expect(state.endpointPhase).toBe('done');
  });

  it('RESUMED SPEECH CANCELS THE PAUSE -- they are still talking', () => {
    // butler's `_silence_ms = 0` on any voiced frame. Without this the fix would
    // submit mid-sentence the moment the recogniser caught up.
    //
    // PAIRED WITH A CONTROL ON PURPOSE. The first draft of this test asserted
    // only that the resumed case emits nothing -- which the PRE-CHANGE code also
    // satisfied, because PEEK never emitted anything at all. It was the safety
    // assertion of the whole design and it constrained nothing; mutation M2
    // (remove the close from PEEK) left it green. The control is what makes the
    // negative meaningful.
    const upToThePause = [
      { type: 'START' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'ship the branch' },
      { type: 'SPEECH_END' },
    ] as const;

    // CONTROL: with no resumed speech, this very partial DOES close the turn.
    const control = run(ENDWORD, [
      ...upToThePause,
      { type: 'PEEK', text: 'ship the branch send it' },
    ]);
    expect(kinds(control.effects)).toContain('close-turn');

    // THE PROPERTY: one SPEECH_START in between, and the same partial must not.
    const resumed = run(ENDWORD, [
      ...upToThePause,
      { type: 'SPEECH_START' },                          // they carried on
      { type: 'PEEK', text: 'ship the branch send it' },
    ]);
    expect(kinds(resumed.effects)).toEqual([]);
    expect(resumed.state.state).toBe('capturing');
  });

  it('a partial WITHOUT the phrase leaves a pending pause pending', () => {
    const paused = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'ship the branch' }, { type: 'SPEECH_END' },
    ]);
    const more = run(ENDWORD, [{ type: 'PEEK', text: 'ship the branch and' }], paused.state);
    expect(kinds(more.effects)).toEqual([]);
    // still pending, so the NEXT partial can still close it
    const landed = run(ENDWORD, [{ type: 'PEEK', text: 'ship the branch and send it' }], more.state);
    expect(kinds(landed.effects)).toContain('close-turn');
  });

  it('a pending pause cannot be ended by a stray verdict', () => {
    // Why the pause gets its OWN phase instead of reusing 'deciding': that value
    // gates TURN_VERDICT / RECHECK / MAX_WAIT, and SPEECH_START bumps checkId, so
    // a colliding id could otherwise submit an endword turn.
    const paused = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'ship the branch' }, { type: 'SPEECH_END' },
    ]);
    for (const id of [0, 1, 2, paused.state.checkId]) {
      const stray = run(ENDWORD, [{ type: 'TURN_VERDICT', id, complete: true }], paused.state);
      expect(kinds(stray.effects)).toEqual([]);
      expect(stray.state.state).toBe('capturing');
    }
    // and neither can a re-check or the smartturn cap
    for (const event of [{ type: 'RECHECK' }, { type: 'MAX_WAIT' }] as const) {
      const stray = run(ENDWORD, [event], paused.state);
      expect(kinds(stray.effects)).toEqual([]);
    }
  });

  it('wake mode closes the turn the same way', () => {
    const paused = run(ENDWORD_WAKE, [
      { type: 'START' }, { type: 'WAKE_FIRED' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'ship the branch' }, { type: 'SPEECH_END' },
    ]);
    const landed = run(ENDWORD_WAKE, [
      { type: 'PEEK', text: 'ship the branch send it' },
    ], paused.state);

    expect(landed.state.state).toBe('stopping');
    expect(kinds(landed.effects)).toContain('close-turn');
    expect(kinds(landed.effects)).toContain('await-final');
  });

  it('the other two modes are untouched by any of this', () => {
    for (const endpoint of ['vad', 'smartturn'] as const) {
      const config: VoiceMachineConfig = { ...ENDWORD, endpoint };
      const started = run(config, [{ type: 'START' }, { type: 'SPEECH_START' }]);
      const peeked = run(config, [{ type: 'PEEK', text: 'ship the branch send it' }], started.state);
      expect(peeked.effects).toEqual([]);
      expect(peeked.state).toEqual(started.state);   // PEEK is inert outside endword
    }
  });
});
