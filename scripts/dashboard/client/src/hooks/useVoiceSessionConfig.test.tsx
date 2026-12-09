// @vitest-environment jsdom
/**
 * useVoiceSessionConfig -- the thirteen session options that were typed out,
 * field for field, at three call sites (VoiceInput, LiveAssistPage, useWakeAgent).
 *
 * The point of the extraction is that the three surfaces can no longer be given
 * different values, so what is asserted here is that every field is resolved
 * from the SERVER config rather than from a default that happens to match: the
 * config used below differs from VOICE_DEFAULTS in every one of the thirteen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useVoiceSessionConfig } from './useVoiceSessionConfig';
import { getVoiceConfig, updateVoiceConfig } from '../lib/api/voice';
import { MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import { defaultVoiceConfig } from '../lib/voiceTestKit';

vi.mock('../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
}));

vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** A config whose every session-relevant field is DIFFERENT from the default. */
function distinctConfig() {
  const base = defaultVoiceConfig();
  return {
    ...base,
    language: 'fr-FR',
    model: 'nemotron-multilingual',
    endpoint: {
      ...base.endpoint,
      mode: 'endword' as const,
      maxWaitMs: 9500,
      phrases: ['that is all'],
      maxTurnMs: 120000,
    },
    input: {
      ...base.input,
      preRecordingBufferMs: 750,
      silenceAfterSpeechMs: 950,
      vadSensitivity: 35,
      noiseSuppression: false,
      echoCancellation: false,
      autoGainControl: false,
    },
    routing: {
      ...base.routing,
      mode: 'multi' as const,
      agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }],
    },
  };
}

beforeEach(() => {
  vi.mocked(getVoiceConfig).mockReset().mockResolvedValue(distinctConfig());
  vi.mocked(updateVoiceConfig).mockReset();
  localStorage.clear();
  // The one-time legacy-store migration lives in useVoiceConfig; mark it done so
  // it cannot fire a PUT that changes what the hook then reports.
  localStorage.setItem(MIGRATION_MARKER, '1');
});

afterEach(cleanup);

describe('useVoiceSessionConfig', () => {
  it('resolves all thirteen session options from the server config', async () => {
    const { result } = renderHook(() => useVoiceSessionConfig(), { wrapper });
    await waitFor(() => expect(result.current.language).toBe('fr-FR'));

    expect(result.current).toEqual({
      language: 'fr-FR',
      sttModel: 'nemotron-multilingual',
      endpoint: 'endword',
      maxWaitMs: 9500,
      endPhrases: ['that is all'],
      endwordMaxTurnMs: 120000,
      routing: distinctConfig().routing,
      preRecordingBufferMs: 750,
      silenceAfterSpeechMs: 950,
      vadSensitivity: 35,
      noiseSuppression: false,
      echoCancellation: false,
      autoGainControl: false,
    });
  });

  it('reports the optimistic defaults before the GET resolves, never undefined', async () => {
    // A mic pressed on the first frame still has to open a valid session, which
    // is why useVoiceConfig carries a full-shape default. Thirteen undefineds
    // here would each silently fall back to useVoiceSession's own defaults.
    const base = defaultVoiceConfig();
    const { result } = renderHook(() => useVoiceSessionConfig(), { wrapper });

    expect(result.current).toEqual({
      language: base.language,
      sttModel: base.model,
      endpoint: base.endpoint.mode,
      maxWaitMs: base.endpoint.maxWaitMs,
      endPhrases: base.endpoint.phrases,
      endwordMaxTurnMs: base.endpoint.maxTurnMs,
      routing: base.routing,
      preRecordingBufferMs: base.input.preRecordingBufferMs,
      silenceAfterSpeechMs: base.input.silenceAfterSpeechMs,
      vadSensitivity: base.input.vadSensitivity,
      noiseSuppression: base.input.noiseSuppression,
      echoCancellation: base.input.echoCancellation,
      autoGainControl: base.input.autoGainControl,
    });

    // Settle, so the pending GET does not update state after the test ends.
    await waitFor(() => expect(result.current.language).toBe('fr-FR'));
  });
});
