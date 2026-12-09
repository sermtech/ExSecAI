import { describe, it, expect } from 'vitest';
import { decideEndpoint, DEFAULT_ENDPOINTING_CONFIG, type EndpointingConfig } from './endpointing';

describe('decideEndpoint - complete score (sounds done)', () => {
  it('waits before completeSilenceMs is reached', () => {
    const result = decideEndpoint(
      { turnScore: 0.9, silenceMs: 299 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('wait');
  });

  it('endpoints exactly at completeSilenceMs (boundary >=)', () => {
    const result = decideEndpoint(
      { turnScore: 0.9, silenceMs: 300 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result).toEqual({ action: 'endpoint', reason: 'complete' });
  });

  it('endpoints past completeSilenceMs', () => {
    const result = decideEndpoint(
      { turnScore: 0.75, silenceMs: 450 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('endpoint');
    expect(result.reason).toBe('complete');
  });

  it('treats turnScore exactly at completeThreshold as complete', () => {
    const result = decideEndpoint(
      { turnScore: DEFAULT_ENDPOINTING_CONFIG.completeThreshold, silenceMs: 300 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result).toEqual({ action: 'endpoint', reason: 'complete' });
  });
});

describe('decideEndpoint - incomplete score (sounds not done)', () => {
  it('waits past completeSilenceMs (does not cut off a thinker)', () => {
    const result = decideEndpoint(
      { turnScore: 0.2, silenceMs: 400 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('wait');
  });

  it('still waits just before incompleteSilenceMs', () => {
    const result = decideEndpoint(
      { turnScore: 0.2, silenceMs: 1499 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('wait');
  });

  it('endpoints exactly at incompleteSilenceMs (boundary >=)', () => {
    const result = decideEndpoint(
      { turnScore: 0.2, silenceMs: 1500 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result).toEqual({ action: 'endpoint', reason: 'incomplete' });
  });

  it('endpoints past incompleteSilenceMs', () => {
    const result = decideEndpoint(
      { turnScore: 0.05, silenceMs: 1600 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('endpoint');
    expect(result.reason).toBe('incomplete');
  });
});

describe('decideEndpoint - max-wait hard cap', () => {
  it('endpoints at maxWaitMs even with a low (incomplete) score', () => {
    const result = decideEndpoint(
      { turnScore: 0.01, silenceMs: 2500 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result).toEqual({ action: 'endpoint', reason: 'max-wait' });
  });

  it('endpoints at maxWaitMs even with a null score', () => {
    const result = decideEndpoint(
      { turnScore: null, silenceMs: 2500 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result).toEqual({ action: 'endpoint', reason: 'max-wait' });
  });

  it('endpoints past maxWaitMs regardless of score', () => {
    const result = decideEndpoint(
      { turnScore: 0.99, silenceMs: 999999 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('endpoint');
    expect(result.reason).toBe('max-wait');
  });

  it('max-wait takes priority over complete/incomplete reasons at the boundary', () => {
    // silenceMs equals BOTH incompleteSilenceMs-adjacent and maxWaitMs region --
    // verify the cap wins once maxWaitMs is reached even for a complete score.
    const result = decideEndpoint(
      { turnScore: 0.95, silenceMs: DEFAULT_ENDPOINTING_CONFIG.maxWaitMs },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.reason).toBe('max-wait');
  });
});

describe('decideEndpoint - null score (fail-open, detector unavailable)', () => {
  it('waits before failOpenSilenceMs', () => {
    const result = decideEndpoint(
      { turnScore: null, silenceMs: 799 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('wait');
    expect(result.reason).toMatch(/^fail-open/);
  });

  it('endpoints exactly at failOpenSilenceMs (boundary >=)', () => {
    const result = decideEndpoint(
      { turnScore: null, silenceMs: 800 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('endpoint');
    expect(result.reason).toMatch(/^fail-open/);
  });

  it('endpoints past failOpenSilenceMs', () => {
    const result = decideEndpoint(
      { turnScore: null, silenceMs: 1000 },
      DEFAULT_ENDPOINTING_CONFIG,
    );
    expect(result.action).toBe('endpoint');
    expect(result.reason).toMatch(/^fail-open/);
  });
});

describe('decideEndpoint - config validation (fail-fast, no silent clamping)', () => {
  const base = DEFAULT_ENDPOINTING_CONFIG;

  it('throws on a negative silence duration in config', () => {
    const bad: EndpointingConfig = { ...base, completeSilenceMs: -1 };
    expect(() => decideEndpoint({ turnScore: 0.5, silenceMs: 0 }, bad)).toThrow();
  });

  it('throws when completeThreshold is outside [0, 1]', () => {
    expect(() =>
      decideEndpoint({ turnScore: 0.5, silenceMs: 0 }, { ...base, completeThreshold: 1.5 }),
    ).toThrow();
    expect(() =>
      decideEndpoint({ turnScore: 0.5, silenceMs: 0 }, { ...base, completeThreshold: -0.1 }),
    ).toThrow();
  });

  it('throws when completeSilenceMs > incompleteSilenceMs (ordering violated)', () => {
    expect(() =>
      decideEndpoint(
        { turnScore: 0.5, silenceMs: 0 },
        { ...base, completeSilenceMs: 2000, incompleteSilenceMs: 1500 },
      ),
    ).toThrow();
  });

  it('throws when incompleteSilenceMs > maxWaitMs (ordering violated)', () => {
    expect(() =>
      decideEndpoint(
        { turnScore: 0.5, silenceMs: 0 },
        { ...base, incompleteSilenceMs: 3000, maxWaitMs: 2500 },
      ),
    ).toThrow();
  });

  it('throws on a negative maxWaitMs', () => {
    expect(() =>
      decideEndpoint({ turnScore: 0.5, silenceMs: 0 }, { ...base, maxWaitMs: -100 }),
    ).toThrow();
  });

  it('throws on a negative failOpenSilenceMs', () => {
    expect(() =>
      decideEndpoint({ turnScore: null, silenceMs: 0 }, { ...base, failOpenSilenceMs: -1 }),
    ).toThrow();
  });

  it('does not throw for the exported defaults', () => {
    expect(() => decideEndpoint({ turnScore: 0.5, silenceMs: 0 }, DEFAULT_ENDPOINTING_CONFIG)).not.toThrow();
  });
});
