import { describe, it, expect } from 'vitest';
import type { VoiceMachineConfig, VoiceEvent } from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const VAD: VoiceMachineConfig = { mode: 'direct', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 };
const SMART: VoiceMachineConfig = { mode: 'direct', endpoint: 'smartturn', recheckMs: 450, maxWaitMs: 6000 };
const PTT: VoiceMachineConfig = { mode: 'ptt', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 };

describe('starting and stopping', () => {
  it('opens the turn and the mic on START', () => {
    const { state, effects } = run(VAD, [{ type: 'START' }]);
    expect(state.state).toBe('capturing');
    expect(kinds(effects)).toEqual(['stop-speech', 'open-turn', 'start-mic', 'schedule-max-turn']);
  });

  it('silences every surface BEFORE the turn opens -- the composer mic must not record the reply', () => {
    // Tap or hold on the composer mic while the agent's answer is still playing
    // used to open the microphone on top of it, so the dictation captured the
    // app's own voice (owner, 2026-10-18). Push-to-talk too: the press is the
    // same START. The stop is a no-op when nothing is speaking.
    for (const config of [VAD, PTT]) {
      const { effects } = run(config, [{ type: 'START' }]);
      const stop = effects.find((e) => e.type === 'stop-speech');
      expect(stop).toEqual({ type: 'stop-speech', reason: 'dictation' });
      expect(kinds(effects).indexOf('stop-speech')).toBeLessThan(kinds(effects).indexOf('open-turn'));
    }
  });

  it('STOP closes the turn and waits for the transcript still in flight', () => {
    const { state, effects } = run(VAD, [{ type: 'START' }, { type: 'STOP' }]);
    expect(state.state).toBe('stopping');
    // stop-mic FIRST: no audio should reach a turn that is being finalized.
    expect(kinds(effects)).toEqual(['clear-endpoint-timers', 'stop-mic', 'close-turn', 'await-final']);
  });

  it('PAUSE discards instead of finalizing, so no transcript is delivered', () => {
    const { state, effects } = run(VAD, [{ type: 'START' }, { type: 'PAUSE' }]);
    expect(state.state).toBe('idle');
    expect(kinds(effects)).toEqual(['clear-endpoint-timers', 'stop-mic', 'close-turn']);
    expect(kinds(effects)).not.toContain('await-final');
  });

  it('returns to idle once the deferred final settles', () => {
    const { state } = run(VAD, [{ type: 'START' }, { type: 'STOP' }, { type: 'FINAL_SETTLED', delivered: true }]);
    expect(state.state).toBe('idle');
  });

  it('ignores a stray event while idle rather than throwing', () => {
    for (const event of [
      { type: 'SPEECH_END' }, { type: 'RECHECK' }, { type: 'MAX_WAIT' },
      { type: 'TURN_VERDICT', id: 1, complete: true }, { type: 'STOP' },
    ] as VoiceEvent[]) {
      const { state, effects } = run(VAD, [event]);
      expect(state.state).toBe('idle');
      expect(effects).toEqual([]);
    }
  });

  it('can be restarted while still waiting for the last transcript', () => {
    // An empty turn yields no transcript at all, so requiring 'stopping' to
    // settle first would make the mic button dead until the timeout.
    const stopped = run(VAD, [{ type: 'START' }, { type: 'STOP' }]);
    expect(stopped.state.state).toBe('stopping');
    const again = run(VAD, [{ type: 'START' }], stopped.state);
    expect(again.state.state).toBe('capturing');
    expect(kinds(again.effects)).toEqual(['stop-speech', 'open-turn', 'start-mic', 'schedule-max-turn']);
  });

  it('keeps counting check ids across sessions, so an old verdict cannot match', () => {
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const restarted = run(SMART, [{ type: 'STOP' }, { type: 'START' }], paused.state);
    expect(restarted.state.checkId).toBeGreaterThanOrEqual(paused.state.checkId);
  });

  it('ignores a second START while already capturing', () => {
    const { state, effects } = run(VAD, [{ type: 'START' }, { type: 'START' }]);
    expect(state.state).toBe('capturing');
    expect(effects).toEqual([]);
  });
});

describe('continuous dictation with fixed-silence endpointing (endpoint: vad)', () => {
  it('finalizes and immediately re-opens on speech end, so listening continues', () => {
    const { state, effects } = run(VAD, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(state.state).toBe('capturing');
    expect(kinds(effects)).toEqual(['close-turn', 'open-turn', 'schedule-max-turn']);
  });

  it('swallows a duplicate speech end until new speech is heard', () => {
    const first = run(VAD, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const second = run(VAD, [{ type: 'SPEECH_END' }], first.state);
    expect(second.effects).toEqual([]);

    const resumed = run(VAD, [{ type: 'SPEECH_START' }, { type: 'SPEECH_END' }], second.state);
    expect(kinds(resumed.effects)).toEqual(['close-turn', 'open-turn', 'schedule-max-turn']);
  });

  it('never asks the server for a verdict', () => {
    const { effects } = run(VAD, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(kinds(effects)).not.toContain('check-turn');
  });
});

describe('push-to-talk: the press owns the turn', () => {
  it('does not endpoint on speech end', () => {
    const { state, effects } = run(PTT, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(state.state).toBe('capturing');
    expect(effects).toEqual([]);
  });

  it('still finalizes on release (STOP)', () => {
    const { effects } = run(PTT, [{ type: 'START' }, { type: 'SPEECH_END' }, { type: 'STOP' }]);
    expect(kinds(effects)).toContain('close-turn');
    expect(kinds(effects)).toContain('await-final');
  });
});

describe('Smart Turn endpointing (endpoint: smartturn)', () => {
  it('asks the server at the pause instead of cutting the turn immediately', () => {
    const { state, effects } = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(state.state).toBe('capturing');
    expect(kinds(effects)).toEqual(['check-turn', 'schedule-recheck', 'schedule-max-wait']);
    expect(effects.find((e) => e.type === 'check-turn')).toMatchObject({ id: state.checkId });
    expect(effects.find((e) => e.type === 'schedule-max-wait')).toMatchObject({ ms: 6000 });
  });

  it('ends the turn when the server says the utterance is finished', () => {
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const done = run(SMART, [{ type: 'TURN_VERDICT', id: paused.state.checkId, complete: true }], paused.state);
    expect(kinds(done.effects)).toEqual(['clear-endpoint-timers', 'close-turn', 'open-turn', 'schedule-max-turn']);
  });

  it('keeps listening when the server says the thought is unfinished', () => {
    // This is the whole point: a thinking pause must not cut you off.
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const waiting = run(SMART, [{ type: 'TURN_VERDICT', id: paused.state.checkId, complete: false }], paused.state);
    // "Not done" RELEASES the gap before the next question rather than doing
    // nothing: since 2026-08-23 the previous check returning is the only thing
    // that schedules another, so a verdict that scheduled nothing would end the
    // loop. See voiceSessionMachine.endpoint.test.ts.
    expect(kinds(waiting.effects)).toEqual(['schedule-recheck']);
    expect(waiting.effects[0]).toMatchObject({ ms: SMART.recheckMs });
    expect(waiting.state.state).toBe('capturing');
  });

  it('re-asks while the silence continues, with a fresh id each time', () => {
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const again = run(SMART, [{ type: 'RECHECK' }], paused.state);
    expect(kinds(again.effects)).toEqual(['check-turn', 'schedule-recheck']);
    expect(again.state.checkId).not.toBe(paused.state.checkId);
  });

  it('discards a verdict for a check it has already superseded', () => {
    // A slow verdict for an earlier pause must not end the turn the user is
    // still speaking into.
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const stale = paused.state.checkId;
    const again = run(SMART, [{ type: 'RECHECK' }], paused.state);
    const late = run(SMART, [{ type: 'TURN_VERDICT', id: stale, complete: true }], again.state);
    expect(late.effects).toEqual([]);
  });

  it('abandons the endpoint check when the user starts speaking again', () => {
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const resumed = run(SMART, [{ type: 'SPEECH_START' }], paused.state);
    expect(kinds(resumed.effects)).toEqual(['clear-endpoint-timers']);
    expect(resumed.state.endpointPhase).toBe('none');

    // A verdict that arrives after the user resumed must not end the turn.
    const late = run(SMART, [{ type: 'TURN_VERDICT', id: paused.state.checkId, complete: true }], resumed.state);
    expect(late.effects).toEqual([]);
  });

  it('ends the turn on the hard cap even if every check said "not done"', () => {
    // Fail-open: a wedged or erroring turn service must never strand the user
    // in an open turn that produces no transcript.
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const capped = run(SMART, [{ type: 'MAX_WAIT' }], paused.state);
    expect(kinds(capped.effects)).toEqual(['clear-endpoint-timers', 'close-turn', 'open-turn', 'schedule-max-turn']);
  });

  it('ignores a cap or re-check that fires after the turn already ended', () => {
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const capped = run(SMART, [{ type: 'MAX_WAIT' }], paused.state);
    const late = run(SMART, [{ type: 'MAX_WAIT' }, { type: 'RECHECK' }], capped.state);
    expect(late.effects).toEqual([]);
  });

  it('clears the endpoint timers when the session stops mid-check', () => {
    const paused = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const stopped = run(SMART, [{ type: 'STOP' }], paused.state);
    expect(kinds(stopped.effects)[0]).toBe('clear-endpoint-timers');
    expect(stopped.state.endpointPhase).toBe('none');
  });
});
