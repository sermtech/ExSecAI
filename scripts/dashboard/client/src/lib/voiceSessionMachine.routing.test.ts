import { describe, it, expect } from 'vitest';
import { voiceInitialState, type VoiceMachineConfig, type VoiceEvent } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

/**
 * Agent addressing in the reducer: the NON-AUTHORITATIVE `addressHeard` field
 * and its one-shot `address-cue` effect.
 *
 * THE RULE UNDER TEST, from the design (docs/plans/2026-08-25-voice-agent-
 * routing-design.md, decision 3): a POSITIVE may be concluded early from a live
 * partial; a NEGATIVE may ONLY be concluded from the final transcript. So this
 * field drives the cue and the UI pill and NOTHING else -- it never cancels a
 * turn, and the authoritative route decision runs in useVoiceSession's
 * finished-transcript effect (see useVoiceSession.routing.test.ts), because
 * PEEK carries no turn identity and the final does.
 */

const CALL_PHRASES = ['agent work', 'agent personal'];
const END_PHRASES = ['over to you', 'send it', 'go ahead', 'over'];

const WAKE_ENDWORD: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'endword', recheckMs: 450, maxWaitMs: 6000,
  endPhrases: END_PHRASES, callPhrases: CALL_PHRASES,
};
const WAKE_VAD: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000,
  callPhrases: CALL_PHRASES,
};
const DIRECT_ENDWORD: VoiceMachineConfig = { ...WAKE_ENDWORD, mode: 'direct' };

/** Open a wake turn: armed, woken, speech under way. */
const WOKEN: VoiceEvent[] = [
  { type: 'START' }, { type: 'WAKE_FIRED' }, { type: 'SPEECH_START' },
];

describe('early positive from a partial', () => {
  it('starts with no address heard', () => {
    expect(voiceInitialState().addressHeard).toBeNull();
  });

  it('latches the phrase and emits ONE address-cue when a partial shows it', () => {
    const { state, effects } = run(WAKE_ENDWORD, [
      ...WOKEN, { type: 'PEEK', text: 'jarvis agent work check the' },
    ]);
    expect(state.addressHeard).toBe('agent work');
    expect(effects).toEqual([{ type: 'address-cue', phrase: 'agent work' }]);
  });

  it('works under vad endpointing too -- routing composes with any endpoint mode', () => {
    const { state, effects } = run(WAKE_VAD, [
      ...WOKEN, { type: 'PEEK', text: 'jarvis agent personal remind me' },
    ]);
    expect(state.addressHeard).toBe('agent personal');
    expect(kinds(effects)).toContain('address-cue');
  });

  it('the cue is one-shot: later matching partials re-emit nothing', () => {
    const heard = run(WAKE_ENDWORD, [
      ...WOKEN, { type: 'PEEK', text: 'jarvis agent work check' },
    ]);
    const again = run(WAKE_ENDWORD, [
      { type: 'PEEK', text: 'jarvis agent work check the deploy' },
      { type: 'PEEK', text: 'jarvis agent work check the deploy status' },
    ], heard.state);
    expect(again.state.addressHeard).toBe('agent work');
    expect(kinds(again.effects)).not.toContain('address-cue');
  });

  it('still cues when the SAME partial also ends the turn', () => {
    // The one partial that both names the agent and carries the end phrase,
    // landing on a held pause: the close must not swallow the cue.
    const pausing = run(WAKE_ENDWORD, [...WOKEN, { type: 'SPEECH_END' }]);
    const ended = run(WAKE_ENDWORD, [
      { type: 'PEEK', text: 'jarvis agent work do the thing send it' },
    ], pausing.state);
    expect(kinds(ended.effects)).toContain('address-cue');
    expect(kinds(ended.effects)).toContain('close-turn');
  });
});

describe('a NEGATIVE is never concluded from a partial', () => {
  it('a partial without the phrase sets nothing and cues nothing', () => {
    const { state, effects } = run(WAKE_ENDWORD, [
      ...WOKEN, { type: 'PEEK', text: 'what time is it' },
    ]);
    expect(state.addressHeard).toBeNull();
    expect(kinds(effects)).not.toContain('address-cue');
  });

  it('a later partial that stops matching does NOT clear a latched phrase', () => {
    // ASR partials rewrite themselves; absence in one proves nothing. Only the
    // final transcript may conclude "not addressed", and that happens in the
    // hook, never here.
    const heard = run(WAKE_ENDWORD, [
      ...WOKEN, { type: 'PEEK', text: 'jarvis agent work check' },
    ]);
    const rewritten = run(WAKE_ENDWORD, [
      { type: 'PEEK', text: 'something the recogniser rewrote entirely' },
    ], heard.state);
    expect(rewritten.state.addressHeard).toBe('agent work');
  });

  it('never cancels anything: an unaddressed turn ends exactly as before', () => {
    const { state, effects } = run(WAKE_VAD, [
      ...WOKEN, { type: 'PEEK', text: 'what time is it' }, { type: 'SPEECH_END' },
    ]);
    // The wake turn closes and waits for its transcript -- byte for byte the
    // pre-routing shape. The cancel decision belongs to the final, in the hook.
    expect(state.state).toBe('stopping');
    expect(kinds(effects)).toEqual(['clear-no-speech', 'close-turn', 'await-final']);
  });
});

describe('addressHeard clears on state transition, exactly as peek does', () => {
  it('is null once the turn has closed', () => {
    const { state } = run(WAKE_ENDWORD, [
      ...WOKEN,
      { type: 'PEEK', text: 'jarvis agent work run the tests send it' },
      { type: 'SPEECH_END' },
    ]);
    expect(state.state).toBe('stopping');
    expect(state.addressHeard).toBeNull();
    expect(state.peek).toBe('');
  });

  it('is null on the fresh turn a new wake opens', () => {
    const settled = run(WAKE_ENDWORD, [
      ...WOKEN,
      { type: 'PEEK', text: 'jarvis agent work run the tests send it' },
      { type: 'SPEECH_END' },
      { type: 'FINAL_SETTLED', delivered: true },
      { type: 'REPLY_FINISHED' },
      { type: 'COOLDOWN_ELAPSED' },
      { type: 'WAKE_FIRED' },
    ]);
    expect(settled.state.state).toBe('capturing');
    expect(settled.state.addressHeard).toBeNull();
  });
});

/**
 * SCENARIO (b) FROM THE SPEC, verbatim: turn N's late partial must not route
 * turn N+1. `PEEK` carries no turn identity (recorded in hooks/AGENTS.md), so
 * nothing latched from it may be authoritative -- the reducer's part of that
 * contract is that the address is CLEARED with the turn it belonged to and a
 * trailing partial between turns changes nothing at all.
 */
describe('scenario (b): turn N trailing partial vs turn N+1', () => {
  it('a trailing partial from turn N cannot set the address for turn N+1', () => {
    // Turn N: addressed to "agent work", ends.
    const turnN = run(WAKE_ENDWORD, [
      ...WOKEN,
      { type: 'PEEK', text: 'jarvis agent work refactor the parser send it' },
      { type: 'SPEECH_END' },
    ]);
    expect(turnN.state.state).toBe('stopping');
    expect(turnN.state.addressHeard).toBeNull();

    // Turn N's trailing partial arrives while no turn is capturing: ignored.
    const trailing = run(WAKE_ENDWORD, [
      { type: 'PEEK', text: 'jarvis agent work refactor the parser send it' },
    ], turnN.state);
    expect(trailing.state).toEqual(turnN.state);
    expect(trailing.effects).toEqual([]);

    // Turn N settles, the reply plays out, turn N+1 opens.
    const turnN1 = run(WAKE_ENDWORD, [
      { type: 'FINAL_SETTLED', delivered: true },
      { type: 'REPLY_FINISHED' },
      { type: 'COOLDOWN_ELAPSED' },
      { type: 'WAKE_FIRED' },
      { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'what time is it send it' },   // no call phrase
    ], trailing.state);

    // Turn N+1 carries NO address from turn N: the pill is dark and no cue
    // fired. Whether N+1 is cancelled is the hook's decision at the final.
    expect(turnN1.state.addressHeard).toBeNull();
    expect(kinds(turnN1.effects)).not.toContain('address-cue');
  });
});

describe('guards: where addressing must not run at all', () => {
  it('non-wake modes ignore callPhrases entirely', () => {
    // The composer and the workspace lane run the same reducer in 'direct'
    // mode; an address pill there would be a control wired to nothing.
    const { state, effects } = run(DIRECT_ENDWORD, [
      { type: 'START' }, { type: 'SPEECH_START' },
      { type: 'PEEK', text: 'agent work do the thing' },
    ]);
    expect(state.addressHeard).toBeNull();
    expect(kinds(effects)).not.toContain('address-cue');
  });

  it('no callPhrases configured means PEEK behaves byte for byte as before', () => {
    const config: VoiceMachineConfig = {
      mode: 'wake', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000,
    };
    const opened = run(config, WOKEN);
    const peeked = run(config, [{ type: 'PEEK', text: 'agent work do the thing' }], opened.state);
    // ADDRESSING is what must not run, and this now says so rather than
    // asserting whole-state equality. That assertion was a convenient stand-in
    // for "nothing happened", and it went red the moment a PEEK started
    // recording something that has nothing to do with addressing -- the same
    // shape as the ChatViewSwitcher import guard that meant "must not READ the
    // view" and was written as "must not MENTION it".
    expect(peeked.state.addressHeard).toBeNull();
    expect(peeked.state.peek).toBe(opened.state.peek);
    expect(peeked.effects).toEqual([]);
    // What a PEEK legitimately DOES record, roster or no roster: the words were
    // transcribed, so the no-speech watchdog may not discard this turn. The bug
    // it guards against is independent of whether any call phrase is configured.
    expect(peeked.state.sawWords).toBe(true);
  });

  it('endword machinery is untouched by the address latch', () => {
    // The end-phrase flag and the address flag are independent reads of the
    // same partial; neither may perturb the other.
    const { state } = run(WAKE_ENDWORD, [
      ...WOKEN, { type: 'PEEK', text: 'jarvis agent work run the tests send it' },
    ]);
    expect(state.addressHeard).toBe('agent work');
    expect(state.endPhraseHeard).toBe(true);
  });
});
