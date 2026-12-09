/**
 * THE ENDPOINT LOOP IS SINGLE-FLIGHT, AND EVERY TURN HAS A CEILING.
 *
 * Both properties are ported from butler (`E:/PROJECTS/butler`), whose
 * `daemon/endpointing.py` runs the SAME 450 ms recheck this app does -- upstream
 * pipecat has no recheck at all -- and survives it because of three things this
 * machine was missing two of:
 *
 *   1. the next check is scheduled by the PREVIOUS ONE RETURNING, never by a
 *      wall clock. butler gets this structurally: `should_finalize` is awaited
 *      inline in the pipeline loop (`daemon/pipeline.py:327`), so a second
 *      inference cannot begin while the first is running.
 *   2. every check has a DEADLINE (butler: `ENDPOINT_TIMEOUT_S = 2.0`), after
 *      which the verdict is written off rather than waited on.
 *   3. an ABSOLUTE per-turn ceiling that applies to EVERY mode, owned by the
 *      pipeline rather than by the endpoint policy, "so a policy bug cannot hold
 *      the microphone open forever" (butler `daemon/endpointing.py` docstring;
 *      `ABSOLUTE_MAX_TURN_MS = 120_000` in `pipeline.py:78`).
 *
 * What (1) cost here, measured in E:/ExSecAI-Data/CONFIG/voice-trace.log on
 * 2026-08-23: `askTurn` armed the re-ask timer at ASK time, so the machine minted
 * a fresh checkId every 450 ms whether or not anything had answered -- 831 checks
 * for 149 pauses. Every verdict then failed the `event.id !== state.checkId` test
 * at TURN_VERDICT and was discarded as stale. Twelve consecutive verdicts of
 * `complete: true, p=0.87-0.98` were thrown away on one turn, which ran 107
 * seconds for 192 characters of speech.
 *
 * What (3) cost: `maxWaitMs` is cleared by SPEECH_START (correctly -- the user
 * resumed), so a flapping VAD removed the only bound a conversational turn had.
 * The ceiling that would have caught it was armed in endword mode only.
 */
import { describe, it, expect } from 'vitest';
import type { VoiceMachineConfig, VoiceEffect } from './voiceSessionMachine';
import {
  ABSOLUTE_MAX_TURN_MS, DEFAULT_CHECK_TIMEOUT_MS, ENDWORD_MAX_TURN_MS,
} from './voiceSessionMachine';
import { runVoiceMachine as run, effectKinds as kinds } from './voiceTestKit';

const VAD: VoiceMachineConfig = { mode: 'direct', endpoint: 'vad', recheckMs: 450, maxWaitMs: 6000 };
const SMART: VoiceMachineConfig = { mode: 'direct', endpoint: 'smartturn', recheckMs: 450, maxWaitMs: 6000 };
const ENDWORD: VoiceMachineConfig = {
  mode: 'direct', endpoint: 'endword', recheckMs: 450, maxWaitMs: 6000,
  endPhrases: ['send it'],
};

/** The one `schedule-recheck` a result asked for, or undefined. */
function recheck(effects: VoiceEffect[]) {
  return effects.find((e) => e.type === 'schedule-recheck');
}
function ceiling(effects: VoiceEffect[]) {
  return effects.find((e) => e.type === 'schedule-max-turn');
}

describe('the endpoint loop is single-flight', () => {
  it('arms the in-flight DEADLINE when it asks, not the re-ask gap', () => {
    // The distinction is the whole fix. Arming `recheckMs` here is what made the
    // loop fire-and-forget: it re-asked on a timer that knew nothing about
    // whether the last question had been answered.
    const { effects } = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    expect(kinds(effects)).toContain('check-turn');
    expect(recheck(effects)).toMatchObject({ ms: DEFAULT_CHECK_TIMEOUT_MS });
    expect(recheck(effects)).not.toMatchObject({ ms: SMART.recheckMs });
  });

  it('honours a configured deadline over the default', () => {
    const { effects } = run({ ...SMART, checkTimeoutMs: 1200 }, [
      { type: 'START' }, { type: 'SPEECH_END' },
    ]);
    expect(recheck(effects)).toMatchObject({ ms: 1200 });
  });

  it('schedules the NEXT check only when a verdict says "not done"', () => {
    const asked = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const answered = run(
      SMART,
      [{ type: 'TURN_VERDICT', id: asked.state.checkId, complete: false }],
      asked.state,
    );
    expect(kinds(answered.effects)).toEqual(['schedule-recheck']);
    expect(recheck(answered.effects)).toMatchObject({ ms: SMART.recheckMs });
    // Still deciding: the pause has not been resolved, it has been re-queued.
    expect(answered.state.endpointPhase).toBe('deciding');
  });

  it('waits the gap before re-asking rather than asking on arrival', () => {
    // butler's `_last_check` throttle: a verdict does not immediately trigger the
    // next inference, it releases the timer that will.
    const asked = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const answered = run(
      SMART,
      [{ type: 'TURN_VERDICT', id: asked.state.checkId, complete: false }],
      asked.state,
    );
    expect(kinds(answered.effects)).not.toContain('check-turn');
    expect(answered.state.checkId).toBe(asked.state.checkId);
  });

  it('a verdict for a SUPERSEDED check schedules nothing', () => {
    // The 1459 discarded verdicts in the trace all landed here. A stale one must
    // not re-arm the loop, or a late flood keeps a dead decision alive.
    const asked = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const stale = run(
      SMART,
      [{ type: 'TURN_VERDICT', id: asked.state.checkId - 1, complete: false }],
      asked.state,
    );
    expect(stale.effects).toEqual([]);
    expect(stale.state).toEqual(asked.state);
  });

  it('never has two checks outstanding across repeated round trips', () => {
    // The property the 831-checks-for-149-pauses trace violated. One ask per
    // round trip, each under a fresh id, and the verdict is what advances it.
    const asks: number[] = [];
    const record = (effects: VoiceEffect[]) => {
      for (const e of effects) if (e.type === 'check-turn') asks.push(e.id);
    };

    let cur = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    record(cur.effects);
    for (let i = 0; i < 3; i++) {
      const answered = run(
        SMART,
        [{ type: 'TURN_VERDICT', id: cur.state.checkId, complete: false }],
        cur.state,
      );
      record(answered.effects);          // a verdict must never ask
      cur = run(SMART, [{ type: 'RECHECK' }], answered.state);
      record(cur.effects);               // the timer asks, exactly once
    }
    expect(asks).toHaveLength(4);
    expect(new Set(asks).size).toBe(4);  // every ask carries a fresh id
  });

  it('still ends the turn the moment a matching verdict says "done"', () => {
    const asked = run(SMART, [{ type: 'START' }, { type: 'SPEECH_END' }]);
    const done = run(
      SMART,
      [{ type: 'TURN_VERDICT', id: asked.state.checkId, complete: true }],
      asked.state,
    );
    expect(kinds(done.effects)).toContain('clear-endpoint-timers');
    expect(kinds(done.effects)).toContain('close-turn');
  });
});

describe('every turn has an absolute ceiling, in every mode', () => {
  for (const [name, config] of [['vad', VAD], ['smartturn', SMART]] as const) {
    it(`${name}: arms the ceiling with the turn it opens`, () => {
      const { effects } = run(config, [{ type: 'START' }]);
      expect(ceiling(effects)).toMatchObject({ ms: ABSOLUTE_MAX_TURN_MS });
    });

    it(`${name}: the ceiling ends the turn when it fires`, () => {
      // This is the one end that lands while the user is STILL TALKING, so no
      // SPEECH_START follows to reset the phase -- leaving it 'done' would
      // swallow their next real pause.
      const started = run(config, [{ type: 'START' }, { type: 'SPEECH_START' }]);
      const capped = run(config, [{ type: 'MAX_TURN' }], started.state);
      expect(kinds(capped.effects)).toContain('close-turn');
      expect(capped.state.endpointPhase).toBe('none');
    });

    it(`${name}: re-arms the ceiling on the turn that follows a pause`, () => {
      // The two modes end a phrase at different moments -- vad on the pause
      // itself, smartturn on the verdict that answers it -- so the ceiling is
      // asserted on whichever event actually cycles the turn.
      const paused = run(config, [
        { type: 'START' }, { type: 'SPEECH_START' }, { type: 'SPEECH_END' },
      ]);
      const cycled = config.endpoint === 'smartturn'
        ? run(config, [{ type: 'TURN_VERDICT', id: paused.state.checkId, complete: true }], paused.state)
        : paused;
      expect(kinds(cycled.effects)).toContain('schedule-max-turn');
    });
  }

  it('endword keeps its own, much longer ceiling', () => {
    const { effects } = run(ENDWORD, [{ type: 'START' }]);
    expect(ceiling(effects)).toMatchObject({ ms: ENDWORD_MAX_TURN_MS });
    expect(ENDWORD_MAX_TURN_MS).toBeGreaterThan(ABSOLUTE_MAX_TURN_MS);
  });

  it('the conversational ceiling is far above the per-pause cap it is not', () => {
    // maxWaitMs tops out at 30 s and is measured against SILENCE within one
    // pause; the ceiling is measured against the whole turn. If these ever
    // converge, the ceiling starts cutting people off mid-sentence.
    expect(ABSOLUTE_MAX_TURN_MS).toBeGreaterThan(30000 * 2);
  });
});
