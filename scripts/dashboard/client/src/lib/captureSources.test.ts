import { describe, it, expect } from 'vitest';
import {
  SYSTEM_AUDIO_DISPLAY_CONSTRAINTS,
  describeShareResult,
  shareKindFromDisplaySurface,
  type ShareKind,
} from './captureSources';

const KINDS: ShareKind[] = ['screen', 'tab', 'window', 'unknown'];

describe('SYSTEM_AUDIO_DISPLAY_CONSTRAINTS', () => {
  it('asks for video as well as audio, because Chrome throws on audio-only', () => {
    expect(SYSTEM_AUDIO_DISPLAY_CONSTRAINTS).toEqual({ video: true, audio: true });
  });

  it('is frozen, so a caller cannot quietly turn video off', () => {
    expect(Object.isFrozen(SYSTEM_AUDIO_DISPLAY_CONSTRAINTS)).toBe(true);
  });
});

describe('shareKindFromDisplaySurface', () => {
  it('maps the spec surfaces onto what the user thinks they picked', () => {
    expect(shareKindFromDisplaySurface('monitor')).toBe('screen');
    expect(shareKindFromDisplaySurface('browser')).toBe('tab');
    expect(shareKindFromDisplaySurface('window')).toBe('window');
  });

  it('answers unknown for a browser that reports nothing', () => {
    expect(shareKindFromDisplaySurface(undefined)).toBe('unknown');
    expect(shareKindFromDisplaySurface(null)).toBe('unknown');
    expect(shareKindFromDisplaySurface('')).toBe('unknown');
    expect(shareKindFromDisplaySurface('something-new')).toBe('unknown');
  });
});

describe('describeShareResult', () => {
  it('accepts any share that carried audio, whatever the surface', () => {
    for (const shareKind of KINDS) {
      expect(describeShareResult({ hasAudioTrack: true, shareKind }))
        .toEqual({ ok: true, stopVideoTrack: true });
    }
  });

  it('refuses a silent share, stops the whole stream, and names a fix', () => {
    for (const shareKind of KINDS) {
      const decision = describeShareResult({ hasAudioTrack: false, shareKind });
      expect(decision.ok).toBe(false);
      if (decision.ok) throw new Error('unreachable');
      expect(decision.stopStream).toBe(true);
      // Every message points at one of the two things that actually work on
      // Windows: Entire Screen with the checkbox, or the meeting's tab.
      expect(decision.message).toMatch(/Entire Screen|tab/);
      expect(decision.message.length).toBeGreaterThan(40);
    }
  });

  it('tells a window sharer the thing they most need to hear', () => {
    const decision = describeShareResult({ hasAudioTrack: false, shareKind: 'window' });
    if (decision.ok) throw new Error('unreachable');
    // A window share is not a mis-click to correct -- it cannot carry audio at
    // all, so the advice has to move them off it.
    expect(decision.message).toContain('carries no audio');
    expect(decision.message).toContain('Also share system audio');
  });

  it('tells a screen sharer about the checkbox they missed', () => {
    const decision = describeShareResult({ hasAudioTrack: false, shareKind: 'screen' });
    if (decision.ok) throw new Error('unreachable');
    expect(decision.message).toContain('Also share system audio');
  });

  it('tells a tab sharer about the tab-audio toggle', () => {
    const decision = describeShareResult({ hasAudioTrack: false, shareKind: 'tab' });
    if (decision.ok) throw new Error('unreachable');
    expect(decision.message).toContain('Also share tab audio');
  });

  it('gives every surface its own advice', () => {
    const messages = KINDS.map(
      (shareKind) => describeShareResult({ hasAudioTrack: false, shareKind }));
    const texts = messages.map((m) => (m.ok ? '' : m.message));
    expect(new Set(texts).size).toBe(KINDS.length);
  });
});
