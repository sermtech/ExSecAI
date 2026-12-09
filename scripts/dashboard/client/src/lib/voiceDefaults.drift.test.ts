// @vitest-environment node
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- untyped server module, imported for comparison only
import { VOICE_DEFAULTS } from '../../../../core/voice-config.js';
// @ts-expect-error -- untyped server module, imported for comparison only
import { VOICE_SECTIONS } from '../../../../core/voice-config.js';
import {
  VOICE_INPUT_DEFAULTS, VOICE_WAKE_DEFAULTS,
  VOICE_ENDPOINT_DEFAULTS, VOICE_OUTPUT_DEFAULTS, VOICE_CAPTURE_DEFAULTS,
  VOICE_ROUTING_DEFAULTS, VOICE_TERMINAL_DEFAULTS, VOICE_DESK_DEFAULTS, ROUTING_MODES,
  VOICE_LANGUAGE_DEFAULT, VOICE_DEFAULT_STT_MODEL, CAPTURE_MODELS,
} from './voiceDefaults';

/**
 * voiceDefaults.ts is a HAND MIRROR of the server's VOICE_DEFAULTS: the client
 * cannot import the server module at build time (node deps, and it sits outside
 * the Vite root), but it needs the same values for the optimistic config shown
 * before GET /api/voice resolves.
 *
 * This test is what makes that mirror safe. It imports BOTH and fails the moment
 * they drift -- which matters because a silently stale default is exactly the
 * class of bug this whole phase exists to remove.
 */
describe('client voiceDefaults mirrors the server VOICE_DEFAULTS', () => {
  const mirrors: Record<string, unknown> = {
    input: VOICE_INPUT_DEFAULTS,
    wake: VOICE_WAKE_DEFAULTS,
    endpoint: VOICE_ENDPOINT_DEFAULTS,
    output: VOICE_OUTPUT_DEFAULTS,
    capture: VOICE_CAPTURE_DEFAULTS,
    routing: VOICE_ROUTING_DEFAULTS,
    terminal: VOICE_TERMINAL_DEFAULTS,
    desk: VOICE_DESK_DEFAULTS,
  };

  it('matches every section exactly', () => {
    for (const section of VOICE_SECTIONS as string[]) {
      expect(mirrors[section]).toEqual(VOICE_DEFAULTS[section]);
    }
  });

  /**
   * The check above used to name each section by hand, so adding a section
   * server-side left the client with NO mirror and the drift test still green --
   * silently reintroducing the stale-default bug this file exists to prevent.
   * Driving off VOICE_SECTIONS makes a new section fail here until it is
   * mirrored.
   */
  it('has a mirror for every section the server defines', () => {
    expect(Object.keys(mirrors).sort()).toEqual([...(VOICE_SECTIONS as string[])].sort());
  });

  /**
   * The capture transcription models, which the picker in VoiceSettingsPanel
   * renders and the server ALLOWLISTS on PUT /api/voice. Two ways this hurts if
   * the lists drift: a model the server has dropped is still offered and the
   * save is rejected, or a model it has gained is unreachable -- which is the
   * state this picker was built to end. ORDER matters too: the first entry is
   * the shipped default and the list is read top-down as accuracy-to-speed.
   */
  it('offers exactly the capture models the server accepts, in the same order', async () => {
    // @ts-expect-error -- untyped server module
    const { CAPTURE_MODELS: serverModels } = await import('../../../../core/voice-config.js');
    expect([...CAPTURE_MODELS]).toEqual([...(serverModels as string[])]);
  });

  /**
   * The routing modes the panel offers. Same contract as the capture models:
   * the server allowlists `routing.mode` on PUT, so a mode this list gained
   * alone would be offered and refused, and one it lost alone would be
   * unreachable. Order is pinned because the first entry is the shipped
   * default and the one that means "today's behavior".
   */
  it('offers exactly the routing modes the server accepts, in the same order', async () => {
    // @ts-expect-error -- untyped server module
    const { ROUTING_MODES: serverModes } = await import('../../../../core/voice-config.js');
    expect([...ROUTING_MODES]).toEqual([...(serverModes as string[])]);
  });

  it('wake.engine default is an engine the server accepts, and the phrases default is mirrored', async () => {
    // @ts-expect-error -- untyped server module
    const { WAKE_ENGINES } = await import('../../../../core/voice-config.js');
    expect(WAKE_ENGINES).toContain(VOICE_WAKE_DEFAULTS.engine);
    expect(VOICE_WAKE_DEFAULTS.engine).toBe('sherpa');
    expect([...VOICE_WAKE_DEFAULTS.phrases]).toEqual(['hey jarvis']);
  });

  it('matches the default language, and the model derived from it', async () => {
    expect(VOICE_LANGUAGE_DEFAULT).toEqual(VOICE_DEFAULTS.language);
    // @ts-expect-error -- untyped server module
    const { resolveSttModel } = await import('../../../../core/voice-config.js');
    expect(VOICE_DEFAULT_STT_MODEL).toEqual(resolveSttModel(VOICE_LANGUAGE_DEFAULT));
  });
});
