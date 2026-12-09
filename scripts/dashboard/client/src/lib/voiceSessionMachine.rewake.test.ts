/**
 * THE WAKE WORD IS A LIVE CONTROL IN EVERY STATE (design
 * docs/plans/2026-10-08-voice-turn-limbo-design.md, section 3.2).
 *
 * Until this, a wake turn disarmed the detector for its whole life and, in
 * endword mode, had no audio exit at all -- so "Hey Jarvis" said into a turn
 * that missed its end phrase reached NOTHING for ~128 s (120 s ceiling + final
 * wait + cue + cooldown). Measured 2026-10-07 20:58:23Z (turn 7, 800 frames,
 * 120 s, preserved) and twice more since; the owner's reaction each time was a
 * page refresh.
 *
 * Now the detector listens through capturing and stopping under the barge gate,
 * and a fire there closes the open turn as 'rewake' -- a WATCHDOG reason, so the
 * old words are PRESERVED and never sent (owner decision 2026-10-08: even with
 * an end phrase latched) -- and opens a fresh turn in the SAME dispatch.
 */
import { describe, it, expect } from 'vitest';
import { WATCHDOG_CLOSE_REASONS } from './voiceSessionMachine';
import type { VoiceEffect, VoiceMachineConfig } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const WAKE: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'endword', recheckMs: 450, maxWaitMs: 8000, cooldownMs: 1500,
  endPhrases: ['send it', 'over to you'],
};
const DICTATE: VoiceMachineConfig = { ...WAKE, mode: 'direct' };

const capturing = () => run(WAKE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
const closeOf = (effects: VoiceEffect[]) =>
  effects.find((e): e is Extract<VoiceEffect, { type: 'close-turn' }> => e.type === 'close-turn');

describe('a wake fire while CAPTURING re-wakes into a fresh turn', () => {
  it('closes the open turn as rewake and opens the next one in the same dispatch', () => {
    const talked = run(WAKE, [{ type: 'SPEECH_START' }, { type: 'PEEK', text: 'buy milk and' }], capturing().state);
    const again = run(WAKE, [{ type: 'WAKE_FIRED' }], talked.state);

    expect(again.state.state).toBe('capturing');
    expect(kinds(again.effects)).toEqual([
      'clear-endpoint-timers', 'clear-no-speech', 'stop-wake', 'close-turn', 'await-final',
      'wake-cue', 'stop-speech', 'open-turn', 'start-wake-rewake', 'schedule-no-speech', 'schedule-max-turn',
    ]);
    expect(closeOf(again.effects)?.closedBy).toBe('rewake');
  });

  it('rewake is a WATCHDOG reason, so the old words are preserved, never delivered', () => {
    expect(WATCHDOG_CLOSE_REASONS).toContain('rewake');
  });

  it('starts over even with the end phrase LATCHED -- owner decision, the text is kept', () => {
    const latched = run(WAKE, [{ type: 'PEEK', text: 'check the deploy send it' }], capturing().state);
    expect(latched.state.endPhraseHeard).toBe(true);
    const again = run(WAKE, [{ type: 'WAKE_FIRED' }], latched.state);
    expect(closeOf(again.effects)?.closedBy).toBe('rewake');
    expect(again.state.state).toBe('capturing');
  });

  it('the fresh turn carries nothing of the old one', () => {
    const talked = run(WAKE, [
      { type: 'SPEECH_START' }, { type: 'PEEK', text: 'check the deploy send it' },
    ], capturing().state);
    expect(talked.state).toMatchObject({ heardSpeech: true, sawWords: true, endPhraseHeard: true });
    const fresh = run(WAKE, [{ type: 'WAKE_FIRED' }], talked.state);
    expect(fresh.state).toMatchObject({
      endpointPhase: 'none', heardSpeech: false, sawWords: false, peek: '',
      endPhraseHeard: false, addressHeard: null, closedBy: null,
    });
  });
});

describe('a wake fire while STOPPING re-wakes too', () => {
  it('re-stamps the closed turn as rewake and opens a fresh one -- no second final wait', () => {
    const latched = run(WAKE, [{ type: 'PEEK', text: 'check the deploy send it' }], capturing().state);
    const stopping = run(WAKE, [{ type: 'SPEECH_END' }], latched.state);
    expect(stopping.state.state).toBe('stopping');

    const again = run(WAKE, [{ type: 'WAKE_FIRED' }], stopping.state);
    expect(again.state.state).toBe('capturing');
    expect(kinds(again.effects)).toEqual([
      'stop-wake', 'close-turn', 'wake-cue', 'stop-speech', 'open-turn', 'start-wake-rewake',
      'schedule-no-speech', 'schedule-max-turn',
    ]);
    expect(closeOf(again.effects)?.closedBy).toBe('rewake');
  });
});

describe('the detector is fed through every wake turn', () => {
  it('every wake open-turn arms the rewake listener: from armed, from a barge, from a rewake', () => {
    const fromArmed = capturing();
    expect(kinds(fromArmed.effects)).toContain('start-wake-rewake');

    const BARGE = { ...WAKE, endpoint: 'vad' as const, bargeIn: true };
    const spoken = run(BARGE, [
      { type: 'START' }, { type: 'WAKE_FIRED' }, { type: 'SPEECH_END' },
      { type: 'FINAL_SETTLED', delivered: true },
    ]);
    expect(spoken.state.state).toBe('speaking');
    const barged = run(BARGE, [{ type: 'WAKE_FIRED' }], spoken.state);
    expect(kinds(barged.effects)).toContain('start-wake-rewake');
    // After open-turn, so the listener is armed for the turn that exists.
    expect(kinds(barged.effects).indexOf('start-wake-rewake'))
      .toBeGreaterThan(kinds(barged.effects).indexOf('open-turn'));
  });

  it('closing a wake turn does NOT stop the detector -- stopping stays live', () => {
    const latched = run(WAKE, [{ type: 'PEEK', text: 'check the deploy send it' }], capturing().state);
    const stopping = run(WAKE, [{ type: 'SPEECH_END' }], latched.state);
    expect(kinds(stopping.effects)).not.toContain('stop-wake');
  });
});

describe('where a wake fire is still ignored', () => {
  it('dictation has no detector, so a stray fire changes nothing', () => {
    const dictating = run(DICTATE, [{ type: 'START' }]);
    const out = run(DICTATE, [{ type: 'WAKE_FIRED' }], dictating.state);
    expect(out.effects).toEqual([]);
    expect(out.state).toEqual(dictating.state);
  });

  it('the cooldown never fires: its detector is warm, not armed', () => {
    const spoken = run(WAKE, [
      { type: 'PEEK', text: 'hi send it' }, { type: 'SPEECH_END' },
      { type: 'FINAL_SETTLED', delivered: false },
    ], capturing().state);
    expect(spoken.state.state).toBe('cooldown');
    const out = run(WAKE, [{ type: 'WAKE_FIRED' }], spoken.state);
    expect(out.effects).toEqual([]);
  });
});
