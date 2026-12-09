/**
 * FINAL_SETTLED carries whether the turn DELIVERED anything (design section 3.5,
 * first bullet), and the close reason travels with the close-turn effect
 * (section 3.1) -- the two halves of "a turn's lifetime has one owner".
 *
 * Why `delivered`: every wake turn used to enter 'speaking' on settle, even one
 * that sent nothing, and 'speaking' leaves on a reply signal that a turn with no
 * reply never produces. Measured 2026-10-08 15:01:24Z: an unreachable turn that
 * delivered NOTHING sat in 'speaking' through four reply-wait extensions until
 * 15:08:01 -- six minutes forty seconds deaf.
 */
import { describe, it, expect } from 'vitest';
import { voiceInitialState, voiceReduce } from './voiceSessionMachine';
import type {
  VoiceEffect, VoiceEvent, VoiceMachineConfig, VoiceMachineState,
} from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const WAKE: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000, cooldownMs: 1500,
};
const stopping = (config: VoiceMachineConfig = WAKE) =>
  run(config, [{ type: 'START' }, { type: 'WAKE_FIRED' }, { type: 'SPEECH_END' }]);

describe('FINAL_SETTLED { delivered }', () => {
  it('a delivered wake turn waits out the reply in speaking, detector off', () => {
    const out = run(WAKE, [{ type: 'FINAL_SETTLED', delivered: true }], stopping().state);
    expect(out.state.state).toBe('speaking');
    expect(kinds(out.effects)).toEqual(['stop-wake', 'await-reply']);
  });

  it('with barge-in the detector listens through the reply instead', () => {
    const BARGE = { ...WAKE, bargeIn: true };
    const out = run(BARGE, [{ type: 'FINAL_SETTLED', delivered: true }], stopping(BARGE).state);
    expect(kinds(out.effects)).toEqual(['stop-wake', 'await-reply', 'start-wake-bargein']);
  });

  it('a wake turn that delivered NOTHING goes straight to cooldown, never speaking', () => {
    const out = run(WAKE, [{ type: 'FINAL_SETTLED', delivered: false }], stopping().state);
    expect(out.state.state).toBe('cooldown');
    expect(kinds(out.effects)).toEqual(['stop-wake', 'schedule-cooldown']);
    expect(kinds(out.effects)).not.toContain('await-reply');
  });

  it('and warms the detector through that cooldown under quick re-arm', () => {
    const QUICK = { ...WAKE, cooldownMs: undefined, quickRearm: true };
    const out = run(QUICK, [{ type: 'FINAL_SETTLED', delivered: false }], stopping(QUICK).state);
    expect(kinds(out.effects)).toEqual(['stop-wake', 'warm-wake', 'schedule-cooldown']);
  });

  it('dictation finishes either way', () => {
    const DICTATE: VoiceMachineConfig = { mode: 'direct', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 };
    for (const delivered of [true, false]) {
      const out = run(DICTATE, [{ type: 'START' }, { type: 'STOP' }, { type: 'FINAL_SETTLED', delivered }]);
      expect(out.state.state).toBe('idle');
    }
  });
});

/**
 * THE DRIFT PIN (section 3.1). The hook classifies a final by the reason the
 * close-turn EFFECT carried for that turn; the reducer keeps its own record on
 * the 'stopping' state. Two copies of one fact, so this walks every short event
 * sequence in every mode and fails the moment they disagree for the turn being
 * closed.
 */
describe('the close reason on the effect agrees with the reducer record', () => {
  const ALPHABET: VoiceEvent[] = [
    { type: 'WAKE_FIRED' }, { type: 'SPEECH_START' }, { type: 'SPEECH_END' },
    { type: 'PEEK', text: 'check the deploy send it' }, { type: 'PEEK', text: 'words' },
    { type: 'MAX_TURN' }, { type: 'AUDIO_STALL' }, { type: 'STT_UNREACHABLE' },
    { type: 'NO_SPEECH' }, { type: 'STOP' }, { type: 'PAUSE' }, { type: 'MAX_WAIT' },
    { type: 'TURN_VERDICT', id: 1, complete: true }, { type: 'FINAL_SETTLED', delivered: true },
    { type: 'FINAL_SETTLED', delivered: false },
  ];
  const CONFIGS: VoiceMachineConfig[] = [
    WAKE,
    { ...WAKE, endpoint: 'endword', endPhrases: ['send it'] },
    { ...WAKE, endpoint: 'smartturn' },
    { mode: 'direct', endpoint: 'endword', recheckMs: 450, maxWaitMs: 6000, endPhrases: ['send it'] },
    { mode: 'direct', endpoint: 'smartturn', recheckMs: 450, maxWaitMs: 6000 },
    { mode: 'ptt', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 },
  ];

  it('for every close that lands in stopping, in every mode', () => {
    let checked = 0;
    for (const config of CONFIGS) {
      const start = voiceReduce(voiceInitialState(), { type: 'START' }, config).state;
      const walk = (state: VoiceMachineState, depth: number) => {
        if (depth === 0) return;
        for (const event of ALPHABET) {
          const out = voiceReduce(state, event, config);
          const close = out.effects.find(
            (e): e is Extract<VoiceEffect, { type: 'close-turn' }> => e.type === 'close-turn');
          const opened = out.effects.some((e) => e.type === 'open-turn');
          if (close && out.state.state === 'stopping' && !opened) {
            expect(close.closedBy, `${config.mode}/${config.endpoint} ${event.type}`)
              .toBe(out.state.closedBy);
            checked++;
          }
          walk(out.state, depth - 1);
        }
      };
      walk(start, 4);
    }
    // The walk must actually reach closes, or it proves nothing.
    expect(checked).toBeGreaterThan(50);
  });
});
