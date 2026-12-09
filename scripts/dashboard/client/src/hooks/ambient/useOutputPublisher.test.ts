// @vitest-environment jsdom
/**
 * The output publisher -- the third thing on the ambient bus, and the only one
 * that is not a microphone.
 *
 * The rule worth pinning is the one that is easy to get wrong and silent when
 * you do: WHEN THE VOICE STOPS, THE SLOT MUST GO IDLE. The bus ranks publishers
 * (`speaking` = 3, `armed` = 1) and the winner supplies both the level and the
 * waveform, so a publisher that left its last loud value behind would outrank a
 * live microphone forever -- the surface would sit violet and "Speaking" over a
 * room it was actually recording.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useOutputPublisher } from './useOutputPublisher';
import {
  __resetVoiceBus,
  getVoiceSnapshot,
  publishVoice,
  readWaveform,
  requestWaveform,
} from '../../lib/ambient/voice-bus';

const frame = { data: new Float32Array([0.1, -0.1]), seq: 7 };

function source(isPlaying: boolean, level = 0.5) {
  return {
    isPlaying,
    readOutputFrame: () => frame,
    readOutputLevel: () => level,
  };
}

beforeEach(() => {
  __resetVoiceBus();
  // The publisher drives its level from an animation frame, so the test has to
  // supply one -- jsdom does not. BOUNDED: the loop re-requests a frame from
  // inside its own callback, so a stub that always runs synchronously recurses
  // until the stack dies. Two ticks is enough to publish.
  let frames = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    if (frames++ < 2) cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('useOutputPublisher', () => {
  it('claims the bus as `speaking` while the reply is audible', () => {
    renderHook(() => useOutputPublisher(source(true, 0.42)));
    expect(getVoiceSnapshot().state).toBe('speaking');
    expect(getVoiceSnapshot().level).toBeGreaterThan(0);
  });

  it('GOES IDLE when it stops, instead of outranking a live microphone forever', () => {
    const { rerender } = renderHook(
      ({ playing }) => useOutputPublisher(source(playing)),
      { initialProps: { playing: true } },
    );
    expect(getVoiceSnapshot().state).toBe('speaking');

    rerender({ playing: false });

    // An armed microphone must now win: speaking(3) is gone, armed(1) is not.
    publishVoice('a-microphone', { level: 0.3, state: 'armed' });
    expect(getVoiceSnapshot().state).toBe('armed');
  });

  it('a live microphone still outranks the app talking', () => {
    renderHook(() => useOutputPublisher(source(true)));
    publishVoice('a-microphone', { level: 0.9, state: 'capturing' });
    expect(getVoiceSnapshot().state).toBe('capturing');
  });

  it('offers its frames, so the band draws the voice rather than an envelope', () => {
    renderHook(() => useOutputPublisher(source(true)));
    requestWaveform();
    expect(readWaveform()).toEqual(frame);
  });

  it('retracts its slot on unmount, so a dead surface cannot keep talking', () => {
    const { unmount } = renderHook(() => useOutputPublisher(source(true)));
    expect(getVoiceSnapshot().state).toBe('speaking');
    unmount();
    expect(getVoiceSnapshot().state).toBe('idle');
  });
});
