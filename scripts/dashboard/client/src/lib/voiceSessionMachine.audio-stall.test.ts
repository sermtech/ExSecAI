/**
 * A TURN WHOSE MICROPHONE WENT QUIET ENDS, AND ENDS AS A WATCHDOG.
 *
 * The third microphone failure shape, and the only one with no witness before
 * this: the track is alive and the session is active, but the AudioContext stops
 * pumping. iOS does it whenever another audio session interrupts -- our own TTS,
 * a call, a screen lock -- so `track.onended` never fires, and the 3 s no-audio
 * watchdog was disarmed for good by the turn's first frame.
 *
 * Measured on the owner's iPhone, CONFIG/phoenix-diag.log 2026-09-11 17:37:39Z
 * to 17:38:06Z: phase "capturing", audioState "suspended", framesTotal frozen at
 * 78 and framesDelta 0 for 27 seconds, then the socket died and the server
 * finalized 76 characters. He heard the beep, spoke, and the app recorded
 * nothing while showing a live microphone.
 *
 * It closes as a WATCHDOG, never affirmatively. The user did not signal this
 * close, and the words that reached the server are by definition the ones from
 * BEFORE the microphone died -- half an instruction. Delivering half an
 * instruction to an agent with write powers is the hazard the affirmative-close
 * rule exists for, so this reason joins that list rather than getting a branch.
 */
import { describe, it, expect } from 'vitest';
import type { VoiceMachineConfig } from './voiceSessionMachine';
import { WATCHDOG_CLOSE_REASONS } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const PHRASES = ['over to you', 'send it'];
const WAKE: VoiceMachineConfig = {
  mode: 'wake', endpoint: 'endword', recheckMs: 450, maxWaitMs: 8000,
  endPhrases: PHRASES,
};
const DICTATION: VoiceMachineConfig = { ...WAKE, mode: 'direct' };

/** A woken turn with the user talking into it. */
function capturing(config = WAKE) {
  return run(config, config.mode === 'wake'
    ? [{ type: 'START' }, { type: 'WAKE_FIRED' }, { type: 'SPEECH_START' }]
    : [{ type: 'START' }, { type: 'SPEECH_START' }]);
}

describe('AUDIO_STALL ends the turn instead of leaving it open on a dead mic', () => {
  it('closes a capturing turn', () => {
    const stalled = run(WAKE, [{ type: 'AUDIO_STALL' }], capturing().state);

    expect(kinds(stalled.effects)).toContain('close-turn');
    expect(stalled.state.state).toBe('stopping');
  });

  it('reports itself as a watchdog close, so nothing is delivered', () => {
    const stalled = run(WAKE, [{ type: 'AUDIO_STALL' }], capturing().state);

    expect(stalled.state.closedBy).toBe('audioStall');
    expect(WATCHDOG_CLOSE_REASONS).toContain('audioStall');
  });

  it('does nothing at all when no turn is open', () => {
    // The armed wake agent forwards no frames between turns, so "no frames" is
    // its normal state. Only a CAPTURING turn can stall.
    const armed = run(WAKE, [{ type: 'START' }]);
    const stalled = run(WAKE, [{ type: 'AUDIO_STALL' }], armed.state);

    expect(kinds(stalled.effects)).toEqual([]);
    expect(stalled.state.state).toBe('armed');
  });

  it('ends a dictation turn too, and leaves no pause debounced behind it', () => {
    // Same hazard on the composer surface: the words after the stall are gone
    // whichever surface was listening. `endpointPhase` must come back to 'none'
    // for the same reason the ceiling resets it -- this close lands while the
    // user is still talking, so no SPEECH_START follows to clear a 'done'.
    const stalled = run(DICTATION, [{ type: 'AUDIO_STALL' }], capturing(DICTATION).state);

    expect(kinds(stalled.effects)).toContain('close-turn');
    expect(stalled.state.endpointPhase).toBe('none');
  });
});
