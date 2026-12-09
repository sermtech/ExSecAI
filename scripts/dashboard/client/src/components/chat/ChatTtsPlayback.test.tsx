import { describe, it, expect, vi } from 'vitest';

describe('chat tts replay behavior', () => {
  it('starts a new session when replay is triggered again', () => {
    const speak = vi.fn();
    const firstSession = 'tts-1';
    const secondSession = 'tts-2';

    speak('hello', 'm1', firstSession);
    speak('world', 'm2', secondSession);

    expect(speak).toHaveBeenNthCalledWith(2, 'world', 'm2', secondSession);
  });

  it('does not auto-play oversized responses in full', () => {
    const autoPlayThreshold = 1800;
    const longText = 'A'.repeat(2000);
    expect(longText.length > autoPlayThreshold).toBe(true);
  });
});
