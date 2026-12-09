import { describe, it, expect } from 'vitest';
import {
  AMBIENT_COPY,
  deriveAmbientState,
  signalIsSubject,
  stateLevel,
  type AmbientInputs,
} from './state';
import { AMBIENT_STATES } from './palette';

const base: AmbientInputs = {
  connected: true,
  errorMessage: null,
  voiceState: 'idle',
  agentPhase: 'idle',
};

describe('deriveAmbientState -- the priority order IS the design', () => {
  it('has no state for a closed surface, because a closed one is not mounted', () => {
    // `off` was unreachable: the only call site hardcoded `open: true`, and the
    // component that makes that call is rendered only while it is open.
    expect(AMBIENT_STATES).not.toContain('off');
  });

  it('reports a dead socket over everything', () => {
    // A dead socket OUTLIVES every transition. butler's surface read
    // "standing by" for the whole length of an outage because the only
    // signals were inside a collapsed drawer.
    expect(
      deriveAmbientState({
        ...base,
        connected: false,
        voiceState: 'capturing',
        agentPhase: 'streaming',
      }),
    ).toBe('error');
  });

  it('reports an error message even while connected', () => {
    expect(deriveAmbientState({ ...base, errorMessage: 'nope' })).toBe('error');
  });

  it('puts an open microphone above every agent phase', () => {
    // The room is being recorded. That must never be reported as "thinking".
    expect(
      deriveAmbientState({
        ...base,
        voiceState: 'capturing',
        agentPhase: 'streaming',
      }),
    ).toBe('listening');
  });

  it('separates answering from thinking', () => {
    expect(deriveAmbientState({ ...base, agentPhase: 'streaming' })).toBe('answering');
    expect(deriveAmbientState({ ...base, agentPhase: 'continuing' })).toBe('answering');
    expect(deriveAmbientState({ ...base, agentPhase: 'tool-running' })).toBe('thinking');
    expect(deriveAmbientState({ ...base, agentPhase: 'compacting' })).toBe('thinking');
    expect(deriveAmbientState({ ...base, agentPhase: 'retrying' })).toBe('thinking');
  });

  it('falls back to idle, and idle means the microphone is shut', () => {
    // There is no `working` any more. It was fed by a task census that this
    // surface no longer reads: ambient mode reports the ROOM, and a supervisor
    // load repainting it out from under a live conversation is the reason that
    // state ranked last even while it existed.
    expect(AMBIENT_STATES).not.toContain('working');
    expect(deriveAmbientState(base)).toBe('idle');
  });

  it('reports an ARMED microphone rather than collapsing it into idle', () => {
    // The wake detector keeps the mic OPEN between turns, so the room is being
    // heard the whole time. Reporting that as "idle" is the one difference on
    // this surface that may never be subtle -- and it is what the shipped
    // build did: with the wake word on, the band drew from the system signal
    // and sat dead while the microphone was live.
    expect(deriveAmbientState({ ...base, voiceState: 'armed' })).toBe('armed');
    expect(deriveAmbientState({ ...base, voiceState: 'cooldown' })).toBe('armed');
  });

  it('does not confuse armed with a turn in progress', () => {
    expect(deriveAmbientState({ ...base, voiceState: 'capturing' })).toBe('listening');
    expect(deriveAmbientState({ ...base, voiceState: 'stopping' })).toBe('listening');
  });

  it('still lets the agent outrank an armed microphone', () => {
    expect(
      deriveAmbientState({ ...base, voiceState: 'armed', agentPhase: 'streaming' }),
    ).toBe('answering');
  });

  it('says when the machine is TALKING, instead of "Standing by"', () => {
    // The bus has carried `speaking` since wake mode was built -- the wake
    // session enters it while a reply is read aloud -- and nothing here read
    // it, so the surface reported `idle` while the room could hear the answer.
    expect(deriveAmbientState({ ...base, voiceState: 'speaking' })).toBe('speaking');
  });

  it('puts speaking above armed and below the agent phases', () => {
    // Above armed for the same reason listening is: a sound in the room is the
    // biggest fact about this machine, whichever direction it travels. Below
    // the phases because speech follows agent_end, so the two never contend --
    // and if they somehow did, the phase is the more urgent thing to show.
    expect(
      deriveAmbientState({ ...base, voiceState: 'speaking', agentPhase: 'streaming' }),
    ).toBe('answering');
    // A live microphone still wins over the app's own voice.
    expect(
      deriveAmbientState({ ...base, voiceState: 'capturing' }),
    ).toBe('listening');
  });
});

describe('signalIsSubject -- state decides, never signal presence', () => {
  it('measures the room whenever the microphone is what the surface is about', () => {
    // Not only while capturing: an armed wake detector holds the mic open, and
    // a surface that ignored it drew a dead band while recording the room.
    expect(signalIsSubject('listening')).toBe(true);
    expect(signalIsSubject('armed')).toBe(true);
  });

  it('measures the OUTPUT while the machine is talking', () => {
    // The microphone stopped being the only possible subject on 2026-08-20.
    // `speaking` has a real tap of its own -- an AnalyserNode on the kokoro
    // playback gain -- so it is measured rather than gestured, and the rename
    // from `micIsSubject` is what that cost.
    expect(signalIsSubject('speaking')).toBe(true);
  });

  it('feeds the chain SILENCE while the agent owns the picture', () => {
    // The wake session holds the microphone open across a whole conversation,
    // so there is a real level on the tap during `answering`. Drawing it there
    // would make the band a picture of the room under a headline that says the
    // reply -- which is the mistake the deleted system signal made in reverse,
    // by measuring background TASKS and calling them the reply.
    for (const s of AMBIENT_STATES) {
      if (s === 'listening' || s === 'armed' || s === 'speaking') continue;
      expect(signalIsSubject(s), `${s} must be fed silence`).toBe(false);
    }
  });
});

describe('copy and level floors', () => {
  it('gives every state its own words', () => {
    const headlines = AMBIENT_STATES.map((s) => AMBIENT_COPY[s].headline);
    expect(new Set(headlines).size).toBe(AMBIENT_STATES.length);
  });

  it('keeps an armed surface visibly apart from a shut one', () => {
    // The one difference here that may never be subtle: an armed microphone in
    // a SILENT room still outranks plain idle.
    expect(stateLevel('idle', 0, 0, 0)).toBeGreaterThan(0);
    expect(stateLevel('armed', 0, 0, 0)).toBeGreaterThan(stateLevel('idle', 0, 0, 0));
    expect(stateLevel('error', 1, 1, 1)).toBe(0);
  });

  it('gives thinking a fixed level rather than a fabricated one', () => {
    // `thinking` has no measurement. A made-up number would be a drawing of
    // something nobody measured, so it is a declared constant instead.
    const a = stateLevel('thinking', 0, 0, 0);
    const b = stateLevel('thinking', 1, 1, 0);
    expect(a).toBe(b);
  });

  it('lets the measured level drive the states that have one', () => {
    expect(stateLevel('listening', 0.8, 0, 0)).toBeGreaterThan(
      stateLevel('listening', 0.1, 0, 0),
    );
  });

  it('never lets a state read the microphone it is denied', () => {
    // `signalIsSubject` decides what the chain is pumped with -- AmbientOverlay
    // calls `pump(dt, signalIsSubject(next))` -- so a state it returns false for
    // gets SILENCE. `answering` was grouped with `listening` here and computed
    // its level from `live` anyway: replaying the overlay's own loop for two
    // seconds of a LOUD room measured 0.0000, and the lattice collapsed for the
    // whole of every reply. Any state that is fed silence must be a DECLARED
    // level, the way `thinking` already was.
    for (const s of AMBIENT_STATES) {
      if (signalIsSubject(s)) continue;
      expect(
        stateLevel(s, 1, 1, 0.5) - stateLevel(s, 0, 0, 0.5),
        `${s} is fed silence, so it must not vary with the measured level`,
      ).toBe(0);
    }
  });

  it('draws the answer with more energy than the pause before it', () => {
    // The ramp is a temperature arc: a dim amber pivot while it thinks, a
    // vibrant green while it answers (design section 5).
    expect(stateLevel('answering', 0, 0, 0.5)).toBeGreaterThan(
      stateLevel('thinking', 0, 0, 0.5),
    );
  });
});
