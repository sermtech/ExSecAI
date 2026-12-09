// @vitest-environment node
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- untyped server module, imported for comparison only
import { ENDPOINT_MODES as SERVER_MODES, VOICE_DEFAULTS } from '../../../../core/voice-config.js';
import { ENDPOINT_MODES, ENDWORD_MAX_TURN_MS } from './voiceSessionMachine';
import { VOICE_ENDPOINT_DEFAULTS } from './voiceDefaults';

/**
 * `ENDPOINT_MODES` in the reducer is a HAND MIRROR of `ENUMS['endpoint.mode']`
 * in `scripts/core/voice-config.js`: the client cannot import that module at
 * build time (it sits outside the Vite root), and the reducer is where the
 * branch on the mode actually lives.
 *
 * Drift here is not cosmetic in either direction. A mode the SERVER accepts and
 * the reducer does not is a setting the user can select that silently does
 * nothing; a mode the reducer knows and the server refuses is a setting that
 * cannot be saved. This repo has had exactly that failure on the voice path
 * before, with nothing saying so.
 *
 * It IMPORTS BOTH rather than parsing the source: the earlier version of this
 * pattern read a file with a regex whose escapes were mangled on the way to disk
 * and reported drift that did not exist.
 */
describe('the endpoint modes do not drift from the server contract', () => {
  it('the reducer and voice.json name the same modes, in the same order', () => {
    expect([...ENDPOINT_MODES]).toEqual([...SERVER_MODES]);
  });

  it('the default mode is one the reducer can actually run', () => {
    expect([...ENDPOINT_MODES]).toContain(VOICE_DEFAULTS.endpoint.mode);
  });
});

/**
 * The same hazard one level down: `voiceDefaults.ts` mirrors the server's
 * VOICE_DEFAULTS so a hook can render before the GET resolves. A ceiling that
 * differs between the two would cut a long-form turn at whichever number the
 * browser happened to be holding.
 */
describe('the endword defaults do not drift from the server contract', () => {
  it('the phrases match', () => {
    expect([...VOICE_ENDPOINT_DEFAULTS.phrases]).toEqual([...VOICE_DEFAULTS.endpoint.phrases]);
  });

  it('the long-form ceiling matches, in all three places that state it', () => {
    expect(VOICE_ENDPOINT_DEFAULTS.maxTurnMs).toBe(VOICE_DEFAULTS.endpoint.maxTurnMs);
    expect(ENDWORD_MAX_TURN_MS).toBe(VOICE_DEFAULTS.endpoint.maxTurnMs);
  });

  it('the ceiling stays clear of the conversational hard cap', () => {
    expect(ENDWORD_MAX_TURN_MS).toBeGreaterThan(VOICE_DEFAULTS.endpoint.maxWaitMs * 10);
  });
});
