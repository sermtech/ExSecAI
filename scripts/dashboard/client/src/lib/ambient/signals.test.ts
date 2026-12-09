import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeVoiceSignal } from './signals';
import type { WaveformFrame } from './voice-bus';
import {
  __resetVoiceBus,
  getVoiceSnapshot,
  publishVoice,
  readWaveform,
  registerWaveSource,
  requestWaveform,
  retractVoice,
  subscribeVoice,
} from './voice-bus';

function run(sig: { pump(dt: number, armed: boolean): void }, ms: number, armed = true) {
  for (let t = 0; t < ms; t += 16.7) sig.pump(16.7, armed);
}

describe('makeVoiceSignal', () => {
  it('reports an ENVELOPE before any samples arrive', () => {
    // The worklet gives a smoothed RMS level, not samples. Saying `signed:
    // true` here would draw an invented waveform through a scalar.
    expect(makeVoiceSignal(() => 0).signed).toBe(false);
  });

  it('follows the published level', () => {
    let lvl = 0;
    const s = makeVoiceSignal(() => lvl);
    run(s, 3000);
    const quiet = s.level();
    lvl = 0.8;
    run(s, 3000);
    expect(s.level()).toBeGreaterThan(quiet);
  });

  it('ignores the microphone while it is not the active source', () => {
    const s = makeVoiceSignal(() => 0.9);
    run(s, 5000, false);
    expect(s.level()).toBeLessThan(0.05);
  });
});

describe('makeVoiceSignal -- the oscilloscope', () => {
  /** A 118 Hz sine at 16 kHz, the pitch the design is tuned around. */
  function sineFrame(seq: number, amp = 0.3, phase = 0): WaveformFrame {
    const data = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
      data[i] = Math.sin((2 * Math.PI * 118 * (i / 16000)) + phase) * amp;
    }
    return { data, seq };
  }

  it('reports an envelope until real samples arrive, then a wave', () => {
    // `signed` is a CLAIM about what is being drawn. Saying `true` before a
    // frame exists would draw an invented waveform through a scalar.
    let frame: WaveformFrame = { data: new Float32Array(512), seq: 0 };
    const s = makeVoiceSignal(() => 0.4, () => frame);
    run(s, 500);
    expect(s.signed).toBe(false);

    frame = sineFrame(1);
    run(s, 500);
    expect(s.signed).toBe(true);
  });

  it('drops back to the envelope when the microphone is not the source', () => {
    const frame = sineFrame(1);
    const s = makeVoiceSignal(() => 0.4, () => frame);
    run(s, 500);
    expect(s.signed).toBe(true);
    run(s, 500, false);
    expect(s.signed).toBe(false);
  });

  it('CROSSES ZERO -- it is a wave, not an envelope', () => {
    let seq = 0;
    const s = makeVoiceSignal(() => 0.4, () => sineFrame(++seq));
    run(s, 3000);
    const vals: number[] = [];
    for (let i = 0; i <= 64; i++) vals.push(s.waveAt(i / 64));
    expect(Math.min(...vals)).toBeLessThan(-0.05);
    expect(Math.max(...vals)).toBeGreaterThan(0.05);
  });

  it('TRIGGERS on a rising zero crossing, so the trace does not slide', () => {
    // Every animation frame lands at an arbitrary phase. Without a trigger the
    // same steady tone draws a different picture every frame and reads as
    // noise however clean the audio is.
    let seq = 0;
    let phase = 0;
    const s = makeVoiceSignal(() => 0.4, () => sineFrame(++seq, 0.3, phase));
    run(s, 3000);
    const a = s.waveAt(0.25);

    // shift the input by a third of a period and re-read the same position
    phase = 2.1;
    run(s, 200);
    const b = s.waveAt(0.25);
    expect(Math.abs(a - b)).toBeLessThan(0.25);

    // and the trace starts at a rising crossing: near zero, heading up
    expect(Math.abs(s.waveAt(0))).toBeLessThan(0.35);
    expect(s.waveAt(0.02)).toBeGreaterThan(s.waveAt(0));
  });

  it('AUTO-RANGES: a quiet room still fills the band', () => {
    // Raw samples off a far-field microphone are hundredths of full scale, so
    // a trace drawn at their literal height is a flat line whatever the room
    // does.
    let seq = 0;
    const quiet = makeVoiceSignal(() => 0.2, () => sineFrame(++seq, 0.02));
    run(quiet, 6000);
    let peak = 0;
    for (let i = 0; i <= 64; i++) peak = Math.max(peak, Math.abs(quiet.waveAt(i / 64)));
    expect(peak).toBeGreaterThan(0.3);
  });

  it('ignores a repeated frame rather than re-triggering on it', () => {
    const frame = sineFrame(7);
    const s = makeVoiceSignal(() => 0.4, () => frame);
    run(s, 2000);
    const before = s.waveAt(0.4);
    run(s, 2000);
    expect(s.waveAt(0.4)).toBeCloseTo(before, 5);
  });

  it('drops the claim when the microphone STOPS offering frames', () => {
    // The pull equivalent of a publisher unmounting mid-turn. Keeping the last
    // frame would leave a dead microphone's trace on screen looking live, and
    // `signed` would go on asserting it is a waveform.
    let frame: WaveformFrame | null = sineFrame(1);
    const s = makeVoiceSignal(() => 0.4, () => frame);
    run(s, 500);
    expect(s.signed).toBe(true);
    frame = null;
    run(s, 100);
    expect(s.signed).toBe(false);
  });
});

describe('voice-bus', () => {
  beforeEach(() => __resetVoiceBus());

  it('starts idle', () => {
    expect(getVoiceSnapshot()).toEqual({ level: 0, state: 'idle' });
  });

  it('prefers the publisher that is actually capturing', () => {
    // Several VoiceInputs can be mounted at once. A single last-writer-wins
    // slot would let an idle one blank the one that is recording.
    publishVoice('composer', { level: 0.7, state: 'capturing' });
    publishVoice('terminal', { level: 0, state: 'idle' });
    expect(getVoiceSnapshot().state).toBe('capturing');
    expect(getVoiceSnapshot().level).toBeCloseTo(0.7);
  });

  it('falls back when the capturing publisher goes away', () => {
    publishVoice('composer', { level: 0.7, state: 'capturing' });
    publishVoice('dock', { level: 0.1, state: 'armed' });
    retractVoice('composer');
    expect(getVoiceSnapshot().state).toBe('armed');
  });

  it('notifies subscribers only when the value really changes', () => {
    let calls = 0;
    const off = subscribeVoice(() => calls++);
    publishVoice('a', { level: 0.5, state: 'capturing' });
    const afterFirst = calls;
    expect(afterFirst).toBeGreaterThan(0);
    publishVoice('a', { level: 0.5, state: 'capturing' });
    expect(calls).toBe(afterFirst);
    off();
  });

  it('returns a stable reference while nothing changes', () => {
    publishVoice('a', { level: 0.5, state: 'capturing' });
    const first = getVoiceSnapshot();
    publishVoice('a', { level: 0.5, state: 'capturing' });
    expect(getVoiceSnapshot()).toBe(first);
  });
});

describe('voice-bus / the waveform is PULLED', () => {
  beforeEach(() => __resetVoiceBus());

  /** A microphone: a frame to hand over, and a spy on its worklet switch. */
  function mic(seq = 1) {
    const setCapture = vi.fn();
    const frame: WaveformFrame = { data: new Float32Array([0.5, -0.5]), seq };
    return { setCapture, frame, src: { read: () => frame, setCapture } };
  }

  it('does not ask the worklet for frames until a reader exists', () => {
    // Frames cost a postMessage out of the audio thread every ~32ms. With the
    // surface closed the microphone must behave exactly as it did before.
    const m = mic();
    registerWaveSource('composer', m.src);
    expect(m.setCapture).toHaveBeenCalledWith(false);
    expect(readWaveform()).toBeNull();
  });

  it('asks a microphone that registers while the surface is ALREADY open', () => {
    const release = requestWaveform();
    const m = mic();
    registerWaveSource('composer', m.src);
    expect(m.setCapture).toHaveBeenLastCalledWith(true);
    release();
  });

  it('asks a microphone that was already registered when the surface OPENS', () => {
    // This is the hole the push version needed a demand-version subscription to
    // close: opening the surface mid-turn changes no voice state, so nothing
    // re-asked and the band stayed an envelope for the rest of that turn. Here
    // the demand travels down to the source and there is nothing to forget.
    const m = mic();
    registerWaveSource('composer', m.src);
    const release = requestWaveform();
    expect(m.setCapture).toHaveBeenLastCalledWith(true);
    release();
    expect(m.setCapture).toHaveBeenLastCalledWith(false);
  });

  it('is REF-COUNTED, so two readers cannot switch each other off', () => {
    const m = mic();
    registerWaveSource('composer', m.src);
    const a = requestWaveform();
    const b = requestWaveform();
    a();
    expect(m.setCapture).toHaveBeenLastCalledWith(true);
    b();
    expect(m.setCapture).toHaveBeenLastCalledWith(false);
  });

  it('ignores a double release', () => {
    const m = mic();
    registerWaveSource('composer', m.src);
    const a = requestWaveform();
    requestWaveform();
    a();
    a();
    expect(m.setCapture).toHaveBeenLastCalledWith(true);
  });

  it('reads the frame of the microphone the LEVEL came from', () => {
    // Both halves of the picture come from one room. A band whose height came
    // from the composer and whose shape came from the wake session would be a
    // composite of two, and nothing on screen would say so.
    const release = requestWaveform();
    const composer = mic(7);
    const wake = mic(9);
    registerWaveSource('composer', composer.src);
    registerWaveSource('wake', wake.src);

    publishVoice('composer', { level: 0.1, state: 'idle' });
    publishVoice('wake', { level: 0.6, state: 'armed' });
    expect(readWaveform()?.seq).toBe(9);

    publishVoice('composer', { level: 0.8, state: 'capturing' });
    expect(readWaveform()?.seq).toBe(7);
    release();
  });

  it('stops offering frames when the microphone withdraws mid-turn', () => {
    const release = requestWaveform();
    const m = mic();
    const unregister = registerWaveSource('wake', m.src);
    publishVoice('wake', { level: 0.5, state: 'capturing' });
    expect(readWaveform()).not.toBeNull();

    unregister();
    // Null rather than a stale frame: a dead microphone must not leave its last
    // trace on screen looking live.
    expect(readWaveform()).toBeNull();
    expect(m.setCapture).toHaveBeenLastCalledWith(false);
    retractVoice('wake');
    release();
  });
});
