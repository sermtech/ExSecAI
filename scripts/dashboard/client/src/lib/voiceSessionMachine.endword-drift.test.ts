/**
 * INSIDE A PAUSE, THE CLOSE TOLERATES A BOUNDED AMOUNT OF DECODER DRIFT.
 *
 * `voiceSessionMachine.endword-race.test.ts` fixed the case where the transcript
 * arrives AFTER the pause. This file fixes what happens when the transcript that
 * arrives has kept going PAST the phrase.
 *
 * parakeet does not stop at the speaker: it keeps decoding, so the partial that
 * lands during a pause is routinely "...run the tests, send it up just in shop"
 * when what was said was "...run the tests, send it". The end-anchored matcher
 * correctly answers no to that string, nothing else ends an endword turn, and
 * the turn runs to its ceiling -- where a watchdog close delivers NOTHING. That
 * is the owner's "hey jarvis works, speak works, send it does not send": on
 * 2026-09-11 his live trace shows 14 wake turns opened, 8 delivered, 2 closed on
 * the 120 s ceiling delivering nothing, and 4 abandoned by a page reload after
 * 78-90 s of talking.
 *
 * THE GATE IS THE PAUSE, NOT THE TEXT, and that is the whole of why this is
 * safe. 'pausing' means the VAD has reported that the user STOPPED, so anything
 * the decoder adds from that moment was decoded from SILENCE and cannot be more
 * of their sentence. Text alone cannot make this call -- "send it| up just in
 * shop" (drift, 16 chars) and "send it| to staging" (still talking, 11 chars)
 * are the same shape and the drift is the LONGER one. Outside a pause the strict
 * anchor still rules, which is what keeps the second case working.
 *
 * NOT FIXED HERE, and named so nobody reads this as covering it: when the VAD
 * MISFIRES it emits SPEECH_START on room noise, which clears 'pausing', and a
 * phrase landing in that window is still lost. Measured the same day: 9 misfires
 * across 11 turns, against 1 on each of the two days that delivered 73-92%.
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
/** The reducer RECORDS `closedBy` only where a close lands in 'stopping' -- a
 *  dictation phrase cycles and stays capturing, so its reason rides the
 *  close-turn effect alone (the hook keys it by turn). */
const ENDWORD_WAKE: VoiceMachineConfig = { ...ENDWORD, mode: 'wake' };

/** Capturing, the user has spoken and then stopped: the pause is recorded and
 *  the transcript has not caught up. This is the state every real endword turn
 *  passes through, and the one the decoder drifts inside. */
function pausing(config = ENDWORD) {
  return run(config, [
    ...(config.mode === 'wake'
      ? [{ type: 'START' as const }, { type: 'WAKE_FIRED' as const }]
      : [{ type: 'START' as const }]),
    { type: 'SPEECH_START' },
    { type: 'PEEK', text: 'run the tests' },
    { type: 'SPEECH_END' },
  ]);
}

describe('endword: a partial that drifted past the phrase still closes the turn', () => {
  it('THE FIX: the decoder kept going after the phrase', () => {
    const start = pausing();
    expect(start.state.endpointPhase).toBe('pausing');

    const landed = run(ENDWORD, [
      { type: 'PEEK', text: 'run the tests, send it up just in shop' },
    ], start.state);

    expect(kinds(landed.effects)).toContain('close-turn');
  });

  it('reports it as a PHRASE close, so the server reconciles the final', () => {
    // closedBy: 'phrase' is double-duty -- it admits the turn to delivery under
    // the affirmative-close rule AND arms finalizeRoutedTranscript's bounded
    // drifted-final reconcile, which is what takes the junk back off the text.
    const landed = run(ENDWORD_WAKE, [
      { type: 'PEEK', text: 'ship the branch send it up' },
    ], pausing(ENDWORD_WAKE).state);

    expect(kinds(landed.effects)).toContain('close-turn');
    expect(landed.state.closedBy).toBe('phrase');
  });

  it('still closes on the ordinary undrifted partial', () => {
    const landed = run(ENDWORD, [
      { type: 'PEEK', text: 'run the tests, send it' },
    ], pausing().state);

    expect(kinds(landed.effects)).toContain('close-turn');
  });

  it('refuses a phrase that is far from the tail even inside a pause', () => {
    // Enough text follows that this is a transcript of a sentence, not a phrase
    // with a decoder tail on it -- the mode's original refusal, unchanged.
    const landed = run(ENDWORD, [
      { type: 'PEEK', text: 'send it back to the previous version of the file' },
    ], pausing().state);

    expect(kinds(landed.effects)).toEqual([]);
    expect(landed.state.state).toBe('capturing');
  });
});

describe('endword: outside a pause the anchor is still strict', () => {
  it('a phrase the user talks straight past does not arm the close', () => {
    // No SPEECH_END here: the VAD still reports speech, so every character is
    // theirs. "to staging" is only 11 characters -- SHORTER than the drift the
    // test above accepts -- which is exactly why the pause, and not the length,
    // has to be the gate.
    const spoke = run(ENDWORD, [
      { type: 'PEEK', text: 'run the tests send it' },
      { type: 'PEEK', text: 'run the tests send it to staging' },
    ], run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_START' }]).state);

    expect(kinds(spoke.effects)).toEqual([]);
    expect(spoke.state.endPhraseHeard).toBe(false);

    // ...and the pause that follows must not end the turn either.
    const paused = run(ENDWORD, [{ type: 'SPEECH_END' }], spoke.state);
    expect(kinds(paused.effects)).toEqual([]);
    expect(paused.state.state).toBe('capturing');
  });

  it('a pause with no phrase behind it is still ignored, however long', () => {
    const landed = run(ENDWORD, [
      { type: 'PEEK', text: 'i am still thinking about this' },
    ], pausing().state);

    expect(kinds(landed.effects)).toEqual([]);
    expect(landed.state.state).toBe('capturing');
  });

  it('the published endPhraseHeard flag stays instantaneous', () => {
    // It drives a UI indicator whose contract with the user is "one more word
    // puts it back down". The bounded test above must never reach it.
    const heard = run(ENDWORD, [
      { type: 'PEEK', text: 'run the tests send it' },
    ], run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_START' }]).state);
    expect(heard.state.endPhraseHeard).toBe(true);

    const past = run(ENDWORD, [{ type: 'PEEK', text: 'run the tests send it up' }], heard.state);
    expect(past.state.endPhraseHeard).toBe(false);
  });
});
