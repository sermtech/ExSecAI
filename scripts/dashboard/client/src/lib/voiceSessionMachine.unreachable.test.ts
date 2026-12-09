/**
 * STT_UNREACHABLE: the server never acknowledged stt_start. Closes the turn as a
 * WATCHDOG (nothing delivered), exactly like AUDIO_STALL.
 */
import { describe, it, expect } from 'vitest';
import type { VoiceMachineConfig } from './voiceSessionMachine';
import { WATCHDOG_CLOSE_REASONS } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const WAKE: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'endword', recheckMs: 450, maxWaitMs: 8000,
  endPhrases: ['over to you', 'send it'],
};

describe('STT_UNREACHABLE', () => {
  it('closes a capturing turn as a watchdog close', () => {
    const open = run(WAKE, [{ type: 'START' }, { type: 'WAKE_FIRED' }]);
    const out = run(WAKE, [{ type: 'STT_UNREACHABLE' }], open.state);
    expect(kinds(out.effects)).toContain('close-turn');
    expect(out.state.state).toBe('stopping');
    expect(out.state.closedBy).toBe('unreachable');
    expect(out.state.endpointPhase).toBe('none');
    expect(WATCHDOG_CLOSE_REASONS).toContain('unreachable');
  });

  it('does nothing when no turn is open', () => {
    const armed = run(WAKE, [{ type: 'START' }]);
    const out = run(WAKE, [{ type: 'STT_UNREACHABLE' }], armed.state);
    expect(kinds(out.effects)).toEqual([]);
    expect(out.state.state).toBe('armed');
  });
});
