import { describe, it, expect } from 'vitest';
import type { VoiceMachineConfig } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

/**
 * A BOUND wake word (docs/plans/2026-10-25-rebindable-wake-words.md): the fire
 * itself says where the turn goes, so the reducer records the binding for the
 * turn and lights the address pill and earcon AT WAKE, before a word is said.
 * A general fire carries no binding and must run exactly today's path.
 */

const WAKE: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000, cooldownMs: 1500,
  callPhrases: ['agent work', 'agent church'],
  leadInWords: ['jarvis', 'phoenix'],
};
const BINDING = { workspaceId: 'ws-work', phrase: 'hey phoenix' };
const armed = () => run(WAKE, [{ type: 'START' }]).state;

describe('a general fire is today\'s path', () => {
  it('carries no binding, latches no address and emits no address cue', () => {
    const plain = run(WAKE, [{ type: 'WAKE_FIRED' }], armed());
    const general = run(WAKE, [{ type: 'WAKE_FIRED', head: 'hey_jarvis' }], armed());
    expect(general).toEqual(plain);
    expect(general.state.wakeBinding).toBeNull();
    expect(general.state.addressHeard).toBeNull();
    expect(kinds(general.effects)).not.toContain('address-cue');
  });
});

describe('a bound fire', () => {
  it('stores the binding for the turn and seeds the address with its cue at wake', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED', head: 'hey_phoenix', binding: BINDING, address: 'agent work' }], armed());
    expect(woken.state.state).toBe('capturing');
    expect(woken.state.wakeBinding).toEqual({ ...BINDING, address: 'agent work' });
    expect(woken.state.addressHeard).toBe('agent work');
    expect(woken.effects).toContainEqual({ type: 'address-cue', phrase: 'agent work', workspaceId: 'ws-work' });
    expect(kinds(woken.effects).filter((k) => k === 'address-cue')).toHaveLength(1);
  });

  it('a target with no display phrase (a dangling binding) keeps the binding but seeds nothing', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED', head: 'hey_phoenix', binding: { workspaceId: 'gone', phrase: 'hey phoenix' } }], armed());
    expect(woken.state.wakeBinding).toEqual({ workspaceId: 'gone', phrase: 'hey phoenix', address: null });
    expect(woken.state.addressHeard).toBeNull();
    expect(kinds(woken.effects)).not.toContain('address-cue');
  });

  it('a partial naming the SAME target does not cue twice', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED', binding: BINDING, address: 'agent work' }], armed());
    const peek = run(WAKE, [{ type: 'PEEK', text: 'agent work fix the build' }], woken.state);
    expect(kinds(peek.effects)).not.toContain('address-cue');
    expect(peek.state.addressHeard).toBe('agent work');
  });

  it('a partial naming ANOTHER agent overrides the seeded address and cues it, once', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED', binding: BINDING, address: 'agent work' }], armed());
    const peek = run(WAKE, [{ type: 'PEEK', text: 'phoenix agent church open the bulletin' }], woken.state);
    expect(peek.state.addressHeard).toBe('agent church');
    expect(peek.effects).toContainEqual({ type: 'address-cue', phrase: 'agent church' });
    const again = run(WAKE, [{ type: 'PEEK', text: 'phoenix agent church open the bulletin now' }], peek.state);
    expect(kinds(again.effects)).not.toContain('address-cue');
  });

  it('the binding is cleared with the turn, like addressHeard', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED', binding: BINDING, address: 'agent work' }], armed());
    const settled = run(WAKE, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }], woken.state);
    expect(settled.state.wakeBinding).toBeNull();
    expect(settled.state.addressHeard).toBeNull();
  });

  it('a GENERAL re-wake into a bound turn clears the binding', () => {
    const woken = run(WAKE, [{ type: 'WAKE_FIRED', binding: BINDING, address: 'agent work' }], armed());
    const rewoken = run(WAKE, [{ type: 'WAKE_FIRED', head: 'hey_jarvis' }], woken.state);
    expect(rewoken.state.wakeBinding).toBeNull();
    expect(rewoken.state.addressHeard).toBeNull();
  });

  it('a bound re-wake and a bound barge-in carry the same payload', () => {
    const general = run(WAKE, [{ type: 'WAKE_FIRED' }], armed());
    const rewoken = run(WAKE, [{ type: 'WAKE_FIRED', binding: BINDING, address: 'agent work' }], general.state);
    expect(rewoken.state.wakeBinding).toEqual({ ...BINDING, address: 'agent work' });
    expect(rewoken.effects).toContainEqual({ type: 'address-cue', phrase: 'agent work', workspaceId: 'ws-work' });

    const BARGE: VoiceMachineConfig = { ...WAKE, bargeIn: true };
    const speaking = run(BARGE, [{ type: 'SPEECH_END' }, { type: 'FINAL_SETTLED', delivered: true }],
      run(BARGE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]).state);
    expect(speaking.state.state).toBe('speaking');
    const barged = run(BARGE, [{ type: 'WAKE_FIRED', binding: BINDING, address: 'agent work' }], speaking.state);
    expect(barged.state.state).toBe('capturing');
    expect(barged.state.wakeBinding).toEqual({ ...BINDING, address: 'agent work' });
    expect(barged.state.addressHeard).toBe('agent work');
    expect(barged.effects).toContainEqual({ type: 'address-cue', phrase: 'agent work', workspaceId: 'ws-work' });
  });

  it('the address peek honours the configured lead-in words', () => {
    // "phoenix" leaks in from the pre-roll only when it is a loaded word.
    const withPhoenix: VoiceMachineConfig = { ...WAKE, leadInWords: ['phoenix'] };
    const woken = run(withPhoenix, [{ type: 'WAKE_FIRED' }], run(withPhoenix, [{ type: 'START' }]).state);
    expect(run(withPhoenix, [{ type: 'PEEK', text: 'Phoenix, agent work go' }], woken.state).state.addressHeard)
      .toBe('agent work');
    const JARVIS: VoiceMachineConfig = { ...WAKE, leadInWords: ['jarvis'] };
    const jarvisOnly = run(JARVIS, [{ type: 'WAKE_FIRED' }], run(JARVIS, [{ type: 'START' }]).state);
    expect(run(JARVIS, [{ type: 'PEEK', text: 'Phoenix, agent work go' }], jarvisOnly.state).state.addressHeard)
      .toBeNull();
  });
});
