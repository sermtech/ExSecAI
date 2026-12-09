import { describe, it, expect } from 'vitest';
import {
  ABSOLUTE_MAX_TURN_MS, ENDPOINT_MODES, ENDWORD_MAX_TURN_MS, voiceInitialState,
  type VoiceMachineConfig,
} from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const PHRASES = ['over to you', 'send it', 'go ahead', 'over'];

const VAD: VoiceMachineConfig = { mode: 'direct', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 };
const SMART: VoiceMachineConfig = { mode: 'direct', endpoint: 'smartturn', recheckMs: 450, maxWaitMs: 6000 };
const ENDWORD: VoiceMachineConfig = {
  mode: 'direct', endpoint: 'endword', recheckMs: 450, maxWaitMs: 6000, endPhrases: PHRASES,
};
const ENDWORD_WAKE: VoiceMachineConfig = { ...ENDWORD, mode: 'wake' };

/**
 * WRITTEN FIRST, and the test that protects every existing user: adding a third
 * endpoint mode must not change what the other two do by a single effect. A PEEK
 * is now dispatched on every partial transcript, so the modes that do not read
 * text have to demonstrate that they ignore it.
 */
describe('the other endpoint modes are untouched', () => {
  for (const [name, config] of [['vad', VAD], ['smartturn', SMART]] as const) {
    it(`${name}: a PEEK changes nothing at all`, () => {
      const started = run(config, [{ type: 'START' }]);
      const peeked = run(config, [{ type: 'PEEK', text: 'ship the branch over to you' }], started.state);
      expect(peeked.effects).toEqual([]);
      expect(peeked.state).toEqual(started.state);
    });

    // REVERSED 2026-08-23. These two asserted that the ceiling was endword's
    // alone, which is what left a conversational turn with NO bound once a
    // flapping voice detector had cleared `maxWaitMs` (turns of 107 s and 557 s
    // in the trace). Every mode now arms one; what stays endword-only is the
    // much LONGER rope. See voiceSessionMachine.endpoint.test.ts.
    it(`${name}: arms the conversational ceiling, never the long-form one`, () => {
      const { effects } = run(config, [{ type: 'START' }]);
      expect(effects.find((e) => e.type === 'schedule-max-turn'))
        .toMatchObject({ ms: ABSOLUTE_MAX_TURN_MS });
      expect(ABSOLUTE_MAX_TURN_MS).toBeLessThan(ENDWORD_MAX_TURN_MS);
    });

    it(`${name}: MAX_TURN ends the turn rather than being ignored`, () => {
      const started = run(config, [{ type: 'START' }]);
      const late = run(config, [{ type: 'MAX_TURN' }], started.state);
      expect(kinds(late.effects)).toContain('close-turn');
    });
  }

  it('vad still ends the turn on any pause, with no text needed', () => {
    const { effects } = run(VAD, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(kinds(effects)).toEqual(['close-turn', 'open-turn', 'schedule-max-turn']);
  });

  it('smartturn still asks the server at the pause', () => {
    const { effects } = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(kinds(effects)).toEqual(['check-turn', 'schedule-recheck', 'schedule-max-wait']);
  });

  it('the new state fields start empty, so nothing can end a turn before a word is said', () => {
    expect(voiceInitialState().peek).toBe('');
    expect(voiceInitialState().endPhraseHeard).toBe(false);
  });
});

describe('endword: silence alone never ends a turn', () => {
  it('ignores a pause when nothing has been said', () => {
    const { state, effects } = run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(effects).toEqual([]);
    expect(state.state).toBe('capturing');
  });

  it('ignores a pause after a long thought that has no end phrase in it', () => {
    const { state, effects } = run(ENDWORD, [
      { type: 'START' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'i am still thinking about how to phrase this' },
      { type: 'SPEECH_END' },
    ]);
    expect(effects).toEqual([]);
    expect(state.state).toBe('capturing');
    // The OBSERVABLE contract is unchanged and is the two lines above: nothing
    // happens and the turn stays open. The phase is 'pausing' rather than 'none'
    // as of 2026-08-24 -- the silence half of the endword predicate is now HELD,
    // so a transcript arriving later can complete the decision instead of being
    // discarded. This line read 'none' and was pinning an internal
    // representation rather than a behaviour.
    // See voiceSessionMachine.endword-race.test.ts.
    expect(state.endpointPhase).toBe('pausing');
  });

  it('ignores any number of pauses, so the user can stop, think and resume', () => {
    let s = run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'first clause' }, { type: 'SPEECH_END' }]);
    for (let i = 0; i < 5; i++) {
      s = run(ENDWORD, [{ type: 'SPEECH_START' }, { type: 'PEEK', text: `clause ${i}` },
        { type: 'SPEECH_END' }], s.state);
      expect(s.effects).toEqual([]);
    }
    expect(s.state.state).toBe('capturing');
  });

  it('never asks the server for a verdict', () => {
    const { effects } = run(ENDWORD, [
      { type: 'START' }, { type: 'PEEK', text: 'anything' }, { type: 'SPEECH_END' },
    ]);
    expect(kinds(effects)).not.toContain('check-turn');
  });
});

describe('endword: the phrase plus a pause ends the turn', () => {
  it('ends and re-opens the turn when the phrase is at the tail and speech stops', () => {
    const { state, effects } = run(ENDWORD, [
      { type: 'START' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'add a retry to the fetch helper send it' },
      { type: 'SPEECH_END' },
    ]);
    expect(kinds(effects)).toEqual(['close-turn', 'open-turn', 'schedule-max-turn']);
    expect(state.state).toBe('capturing');
  });

  it('does NOT end on the phrase alone -- the pause is required', () => {
    // The regex fires the instant "send it" is transcribed, before the rest of
    // the sentence arrives. Without the pause, "send it back to the old
    // version" would submit on its first two words.
    const { state, effects } = run(ENDWORD, [
      { type: 'START' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'send it' },
    ]);
    expect(effects).toEqual([]);
    expect(state.state).toBe('capturing');
    expect(state.endpointPhase).toBe('none');
  });

  it('keeps listening when the phrase turned out to be mid-sentence', () => {
    const { state, effects } = run(ENDWORD, [
      { type: 'START' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'send it' },
      { type: 'PEEK', text: 'send it back to the previous version' },
      { type: 'SPEECH_END' },
    ]);
    expect(effects).toEqual([]);
    expect(state.state).toBe('capturing');
  });

  it('forgets the peek when the turn ends, so the next pause does not re-fire it', () => {
    // The stale tail is the obvious way to end two turns on one phrase: the new
    // turn's first partial has not arrived yet when its first pause lands.
    const ended = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'run the tests send it' }, { type: 'SPEECH_END' },
    ]);
    expect(ended.state.peek).toBe('');
    const next = run(ENDWORD, [{ type: 'SPEECH_START' }, { type: 'SPEECH_END' }], ended.state);
    expect(next.effects).toEqual([]);
  });

  it('wake mode: the phrase ends the turn and waits for the transcript', () => {
    const { state, effects } = run(ENDWORD_WAKE, [
      { type: 'START' },
      { type: 'WAKE_FIRED' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'what is on my calendar over to you' },
      { type: 'SPEECH_END' },
    ]);
    expect(state.state).toBe('stopping');
    expect(kinds(effects)).toEqual(['clear-no-speech', 'close-turn', 'await-final']);
  });

  it('push-to-talk still owns its own turn, phrase or not', () => {
    const PTT: VoiceMachineConfig = { ...ENDWORD, mode: 'ptt' };
    const { effects } = run(PTT, [
      { type: 'START' }, { type: 'PEEK', text: 'do the thing send it' }, { type: 'SPEECH_END' },
    ]);
    expect(effects).toEqual([]);
  });
});

describe('endword: the feedback flag', () => {
  it('is raised as soon as the phrase is at the tail, before the pause', () => {
    const { state } = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' }, { type: 'PEEK', text: 'run the tests send it' },
    ]);
    expect(state.endPhraseHeard).toBe(true);
  });

  it('drops again when the user keeps talking, so a misfire can be talked past', () => {
    const heard = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' }, { type: 'PEEK', text: 'send it' },
    ]);
    expect(heard.state.endPhraseHeard).toBe(true);
    const kept = run(ENDWORD, [{ type: 'PEEK', text: 'send it back to the old version' }], heard.state);
    expect(kept.state.endPhraseHeard).toBe(false);
  });

  it('is down again once the turn has ended', () => {
    const { state } = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'run the tests send it' }, { type: 'SPEECH_END' },
    ]);
    expect(state.endPhraseHeard).toBe(false);
  });
});

/**
 * THE CEILING. butler shipped this exact value with NOTHING reading it, so
 * long-form turns were cut at the conversational ceiling and the mode quietly
 * failed at the one thing it exists for. These fail if it is never applied.
 */
describe('endword: the long-form ceiling', () => {
  it('arms its own ceiling with every turn it opens', () => {
    const started = run(ENDWORD, [{ type: 'START' }]);
    expect(kinds(started.effects)).toEqual(['stop-speech', 'open-turn', 'start-mic', 'schedule-max-turn']);
    expect(started.effects.find((e) => e.type === 'schedule-max-turn'))
      .toMatchObject({ ms: ENDWORD_MAX_TURN_MS });
  });

  it('re-arms it on the turn that opens after a phrase ended one', () => {
    const { effects } = run(ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'do the thing send it' }, { type: 'SPEECH_END' },
    ]);
    expect(kinds(effects)).toContain('schedule-max-turn');
  });

  /**
   * A WAKE TURN NEVER TAKES THE LONG ROPE (2026-08-28). The 5-minute ceiling is
   * for DICTATION, where the user is at the screen and can press stop. Hands-free
   * there was no such control: until 2026-10-08 `WAKE_FIRED` disarmed the
   * detector for the whole open turn, so the wake word -- the only input the room
   * has -- did nothing until the turn ended (it re-wakes now; the ceiling stays as
   * the backstop, owner decision). Under endword nothing else ends it,
   * so one missed phrase bought 300 seconds of a deaf agent and then a watchdog
   * close that delivered nothing. Measured on the owner's trace: 20 wake turns at
   * exactly 300.0 s, the last of them 18:23:27 on 2026-08-28, each logging
   * `turn PRESERVED -- watchdog close, nothing delivered`.
   *
   * This test asserts the VALUE. It asserted only that a ceiling was armed, which
   * is why the 300 s one went unnoticed here for a month.
   */
  it('a WOKEN turn takes the conversational ceiling, never the long-form rope', () => {
    const { effects } = run(ENDWORD_WAKE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
    expect(kinds(effects)).toContain('schedule-max-turn');
    expect(effects.find((e) => e.type === 'schedule-max-turn'))
      .toMatchObject({ ms: ABSOLUTE_MAX_TURN_MS });
  });

  /** The other half of the same rule: an explicitly configured long rope is still
   *  refused in wake mode, or the setting would reintroduce the deaf window. */
  it('ignores a configured long-form ceiling in wake mode', () => {
    const { effects } = run(
      { ...ENDWORD_WAKE, endwordMaxTurnMs: 900000 },
      [{ type: 'START' }, { type: 'WAKE_FIRED' }],
    );
    expect(effects.find((e) => e.type === 'schedule-max-turn'))
      .toMatchObject({ ms: ABSOLUTE_MAX_TURN_MS });
  });

  it('ends the turn when the ceiling fires', () => {
    const started = run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_START' }]);
    const capped = run(ENDWORD, [{ type: 'MAX_TURN' }], started.state);
    expect(kinds(capped.effects)).toEqual(['close-turn', 'open-turn', 'schedule-max-turn']);
  });

  it('uses the configured ceiling when one is given', () => {
    const { effects } = run({ ...ENDWORD, endwordMaxTurnMs: 90000 }, [{ type: 'START' }]);
    expect(effects.find((e) => e.type === 'schedule-max-turn')).toMatchObject({ ms: 90000 });
  });

  it('is FAR longer than the conversational hard cap it must not be confused with', () => {
    // 5 minutes against a cap whose whole range tops out at 30 seconds. If these
    // ever converge, the mode is back to being cut off mid-thought.
    expect(ENDWORD_MAX_TURN_MS).toBe(300000);
    expect(ENDWORD_MAX_TURN_MS).toBeGreaterThan(30000);
  });

  it('a ceiling that fires after the session ended is ignored', () => {
    const stopped = run(ENDWORD, [{ type: 'START' }, { type: 'STOP' }]);
    const late = run(ENDWORD, [{ type: 'MAX_TURN' }], stopped.state);
    expect(late.effects).toEqual([]);
  });
});

describe('the endpoint modes are one list', () => {
  it('names exactly the three the reducer branches on', () => {
    expect([...ENDPOINT_MODES]).toEqual(['vad', 'smartturn', 'endword']);
  });
});

describe('the ceiling fires mid-speech', () => {
  // MAX_TURN is unlike every other end: it lands while the user is STILL
  // talking, so no SPEECH_START follows to reset the debounce phase. Leaving
  // endpointPhase 'done' swallowed the next real SPEECH_END and the user had to
  // speak twice before a pause could end the new turn.
  it('re-opens the next turn with a live endpoint phase', () => {
    const s = run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_START' }, { type: 'MAX_TURN' }]);
    expect(s.state.state).toBe('capturing');
    expect(s.state.endpointPhase).toBe('none');
  });

  it('lets the very next pause end the turn it re-opened', () => {
    const capped = run(ENDWORD, [{ type: 'START' }, { type: 'SPEECH_START' }, { type: 'MAX_TURN' }]);
    const ended = run(ENDWORD, [
      { type: 'PEEK', text: 'do the thing send it' },
      { type: 'SPEECH_END' },
    ], capped.state);
    expect(ended.effects.length).toBeGreaterThan(0);
  });
});
