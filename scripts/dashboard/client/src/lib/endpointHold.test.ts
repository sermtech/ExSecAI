import { describe, it, expect } from 'vitest';
import { concatFloat32Arrays, decideHoldAndAppend, msUntilNextEndpointCheck } from './endpointHold';
import { DEFAULT_ENDPOINTING_CONFIG } from './endpointing';

describe('concatFloat32Arrays', () => {
  it('concatenates two arrays in order without mutating the inputs', () => {
    const a = new Float32Array([1, 2, 3]);
    const b = new Float32Array([4, 5]);
    const result = concatFloat32Arrays(a, b);
    expect(Array.from(result)).toEqual([1, 2, 3, 4, 5]);
    expect(Array.from(a)).toEqual([1, 2, 3]);
    expect(Array.from(b)).toEqual([4, 5]);
  });

  it('handles an empty first array', () => {
    const result = concatFloat32Arrays(new Float32Array([]), new Float32Array([9]));
    expect(Array.from(result)).toEqual([9]);
  });
});

describe('decideHoldAndAppend', () => {
  const audio = new Float32Array([0.1, 0.2, 0.3]);

  it('commits (endpoint) when the score is high and completeSilenceMs has elapsed', () => {
    const result = decideHoldAndAppend(audio, 0.9, 300, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(true);
    expect(result.committedAudio).toBe(audio);
    expect(result.heldAudio).toBeNull();
  });

  it('holds when the score is high but completeSilenceMs has not yet elapsed', () => {
    const result = decideHoldAndAppend(audio, 0.9, 100, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(false);
    expect(result.committedAudio).toBeNull();
    expect(result.heldAudio).toBe(audio);
  });

  it('holds when the score is low (mid-thought pause), even past completeSilenceMs', () => {
    const result = decideHoldAndAppend(audio, 0.1, 500, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(false);
    expect(result.heldAudio).toBe(audio);
  });

  it('commits when the score is low but incompleteSilenceMs has elapsed', () => {
    const result = decideHoldAndAppend(audio, 0.1, 1500, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(true);
    expect(result.committedAudio).toBe(audio);
  });

  it('fail-open: holds under failOpenSilenceMs with a null score', () => {
    const result = decideHoldAndAppend(audio, null, 500, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(false);
  });

  it('fail-open: commits at failOpenSilenceMs with a null score', () => {
    const result = decideHoldAndAppend(audio, null, 800, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(true);
    expect(result.committedAudio).toBe(audio);
  });

  it('max-wait: commits at maxWaitMs regardless of a low score', () => {
    const result = decideHoldAndAppend(audio, 0.01, 2500, DEFAULT_ENDPOINTING_CONFIG);
    expect(result.commit).toBe(true);
  });
});

describe('msUntilNextEndpointCheck', () => {
  const cfg = DEFAULT_ENDPOINTING_CONFIG;

  it('targets failOpenSilenceMs for a null score', () => {
    expect(msUntilNextEndpointCheck(null, 0, cfg)).toBe(cfg.failOpenSilenceMs);
  });

  it('targets completeSilenceMs for a score >= completeThreshold', () => {
    expect(msUntilNextEndpointCheck(0.9, 0, cfg)).toBe(cfg.completeSilenceMs);
  });

  it('targets incompleteSilenceMs for a score < completeThreshold', () => {
    expect(msUntilNextEndpointCheck(0.1, 0, cfg)).toBe(cfg.incompleteSilenceMs);
  });

  it('subtracts elapsed silence already accumulated', () => {
    expect(msUntilNextEndpointCheck(0.1, 500, cfg)).toBe(cfg.incompleteSilenceMs - 500);
  });

  it('never returns negative -- clamps to 0 when the target is already passed', () => {
    expect(msUntilNextEndpointCheck(0.1, 5000, cfg)).toBe(0);
  });

  it('caps the target at maxWaitMs even when the per-branch target would exceed it', () => {
    // A config where completeSilenceMs=1500, incompleteSilenceMs=2000, but maxWaitMs=1800
    // (still internally valid: completeSilenceMs<=incompleteSilenceMs, incompleteSilenceMs>maxWaitMs
    // is normally rejected by decideEndpoint's validator -- so exercise the fail-open branch
    // instead, which has no such ordering constraint against maxWaitMs).
    const cfgWithLowMaxWait: typeof cfg = { ...cfg, failOpenSilenceMs: 2000, maxWaitMs: 1000 };
    expect(msUntilNextEndpointCheck(null, 0, cfgWithLowMaxWait)).toBe(1000);
  });
});
