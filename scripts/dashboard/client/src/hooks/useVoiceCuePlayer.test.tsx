// @vitest-environment jsdom
/**
 * The spoken boundary cues -- the pre-rendered audio confirmations for
 * sent / cancelled / replyFinished.
 *
 * The load-bearing rules, each of which has a silent failure mode:
 *
 *  - A cue plays through useSpeechOutput#playCueFile, NEVER chime.ts. The beep
 *    engine publishes no speech activity, so a cue played through it is audio
 *    the wake agent's reply gate cannot see -- the detector re-arms into the
 *    app's own voice and wakes itself.
 *  - The BEEP is the fallback, not the default: no rendered file, or a manifest
 *    note (TTS disabled, render failed), degrades to the existing chime rather
 *    than silence.
 *  - NOTHING plays while an STT turn is open. A spoken cue against an open turn
 *    is transcribed into the very partial the head matcher reads.
 *  - In single mode the player is inert and fetches nothing (criterion 1:
 *    absence of routing is today's behavior byte for byte).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { render, cleanup, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CueManifest } from '../lib/voiceCues';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import { useVoiceCuePlayer, type VoiceCuePlayer } from './useVoiceCuePlayer';

const playCueFile = vi.fn(async () => true);
vi.mock('./useSpeechOutput', () => ({
  useSpeechOutput: () => ({ playCueFile }),
}));

const playChime = vi.fn();
vi.mock('../lib/chime', () => ({ playChime: () => playChime() }));

vi.mock('./useTtsSettings', () => ({
  useTtsSettings: () => [
    { enabled: true, backend: 'browser', autoPlay: true, voice: 'af', speed: 1, volume: 80 },
    vi.fn(),
  ],
}));
vi.mock('./useVoiceConfig', () => ({ useVoiceConfig: () => ({ language: 'en-US' }) }));

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast }) }));

const getCueManifest = vi.fn<() => Promise<CueManifest>>();
const ensureAgentCues = vi.fn<(phrase: string) => Promise<{ manifest: CueManifest }>>();
vi.mock('../lib/api/voice', () => ({
  getCueManifest: () => getCueManifest(),
  ensureAgentCues: (phrase: string) => ensureAgentCues(phrase),
}));

const MANIFEST: CueManifest = {
  engineVersion: 'v1',
  stages: {
    sent: { 'agent work': ['sent-0-aaa.wav'], '*': ['sent-1-bbb.wav'] },
    cancelled: { '*': ['cancelled-0-ccc.wav'] },
  },
};

/** The hub, doubled at the seam every snapshot hook uses (as useVoiceConfigStream.test does). */
function makeHub() {
  const handlers = new Map<string, (snapshot: unknown) => void>();
  const client = {
    subscribe: (topic: string, handler: (snapshot: unknown) => void) => {
      handlers.set(topic, handler);
      return () => handlers.delete(topic);
    },
    isConnected: () => true,
    onStatusChange: () => () => {},
  } as unknown as StreamHubClient;
  return { client, handlers };
}

function mount(options: { enabled?: boolean; turnOpen?: boolean } = {}) {
  const hub = makeHub();
  const state = { turnOpen: options.turnOpen ?? false };
  let player!: VoiceCuePlayer;
  function Probe() {
    const value = useVoiceCuePlayer({
      enabled: options.enabled ?? true,
      isTurnOpen: () => state.turnOpen,
    });
    useEffect(() => { player = value; });
    return null;
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <StreamHubContext.Provider value={hub.client}>
        <Probe />
      </StreamHubContext.Provider>
    </QueryClientProvider>,
  );
  return {
    handlers: hub.handlers,
    client,
    play: (...args: Parameters<VoiceCuePlayer['playCue']>) => player.playCue(...args),
    state,
    /** Wait until the manifest fetch has landed in the cache AND the hook has
     *  re-rendered with it -- calling play() before that is the fallback path. */
    ready: async () => {
      await waitFor(() => {
        expect(client.getQueryData(['voice-cue-manifest'])).toBeTruthy();
      });
      await settle();
    },
  };
}

/** Let the react-query fetch and any queued cue promise settle. */
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  vi.clearAllMocks();
  playCueFile.mockResolvedValue(true);
  getCueManifest.mockResolvedValue(MANIFEST);
  ensureAgentCues.mockResolvedValue({ manifest: MANIFEST });
});
afterEach(cleanup);

describe('useVoiceCuePlayer: lazy agent cues', () => {
  // Since 2026-10-08 the server renders `{agent}` lines per agent ON DEMAND,
  // not for all 48 roster rows on every save (258 files per render, measured).
  // The first play for an agent with nothing rendered falls back exactly as a
  // missing cue always did, and asks the server -- never waiting on it.

  it('plays the fallback NOW and asks the server to render that agent, once per phrase', async () => {
    let resolveEnsure!: (v: { manifest: CueManifest }) => void;
    ensureAgentCues.mockImplementation(() => new Promise((r) => { resolveEnsure = r; }));
    const { play, ready } = mount();
    await ready();

    act(() => play('sent', 'agent new'));
    await settle();
    // Unchanged fallback: the agentless line, not a wait for the render.
    expect(playCueFile).toHaveBeenLastCalledWith('/api/voice/cues/sent-1-bbb.wav');
    expect(ensureAgentCues).toHaveBeenCalledTimes(1);
    expect(ensureAgentCues).toHaveBeenCalledWith('agent new');

    // A second play while the render is in flight does not ask again.
    act(() => play('sent', 'agent new'));
    await settle();
    expect(ensureAgentCues).toHaveBeenCalledTimes(1);

    // The render lands: the NEXT play speaks the agent line.
    await act(async () => {
      resolveEnsure({
        manifest: {
          ...MANIFEST,
          stages: { ...MANIFEST.stages, sent: { ...MANIFEST.stages.sent, 'agent new': ['sent-0-new.wav'] } },
        },
      });
    });
    // react-query notifies observers on a setTimeout(0) tick, not a microtask.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    act(() => play('sent', 'agent new'));
    await settle();
    expect(playCueFile).toHaveBeenLastCalledWith('/api/voice/cues/sent-0-new.wav');
    expect(ensureAgentCues).toHaveBeenCalledTimes(1);
  });

  it('beeps when there is no agentless line either, and still asks', async () => {
    const { play, ready } = mount();
    await ready();
    act(() => play('replyFinished', 'agent new'));
    await settle();
    expect(playChime).toHaveBeenCalledTimes(1);
    expect(ensureAgentCues).toHaveBeenCalledWith('agent new');
  });

  it('does not ask for an agent that already has lines, for no agent, or under a manifest note', async () => {
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent work'));
    act(() => play('cancelled', null));
    await settle();
    expect(ensureAgentCues).not.toHaveBeenCalled();
  });

  it('does not ask while the manifest carries a note (TTS off)', async () => {
    getCueManifest.mockResolvedValue({ ...MANIFEST, note: 'TTS output is disabled' });
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent new'));
    await settle();
    expect(ensureAgentCues).not.toHaveBeenCalled();
  });

  it('a failed render request is logged, never toasted, never thrown', async () => {
    ensureAgentCues.mockRejectedValue(new Error('400 unknown phrase'));
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent new'));
    await settle();
    await settle();
    expect(showToast).not.toHaveBeenCalled();
    expect(playCueFile).toHaveBeenCalledWith('/api/voice/cues/sent-1-bbb.wav');
  });
});

describe('useVoiceCuePlayer: manifest pushed by the server', () => {
  // A voice or speed change re-renders the cue files and deletes the old ones.
  // The manifest is cached forever, so without the push a page keeps naming
  // deleted files (beep + warning toast) and, because the ask is deduped once
  // per phrase, never asks for the agent whose lines were deleted.

  it('subscribes to the voice-cues topic only while enabled', async () => {
    const on = mount();
    await on.ready();
    expect(on.handlers.has('voice-cues')).toBe(true);
    cleanup();
    const off = mount({ enabled: false });
    await settle();
    expect(off.handlers.has('voice-cues')).toBe(false);
  });

  it('replaces the cached manifest with the pushed one', async () => {
    const { play, ready, handlers } = mount();
    await ready();
    const next: CueManifest = { engineVersion: 'v1', stages: { sent: { 'agent work': ['sent-0-new.wav'] } } };
    await act(async () => { handlers.get('voice-cues')!(next); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    act(() => play('sent', 'agent work'));
    await settle();
    expect(playCueFile).toHaveBeenLastCalledWith('/api/voice/cues/sent-0-new.wav');
  });

  it('asks again for a phrase already asked about once a new manifest arrives', async () => {
    const { play, ready, handlers } = mount();
    await ready();
    act(() => play('sent', 'agent new'));
    await settle();
    expect(ensureAgentCues).toHaveBeenCalledTimes(1);

    // The files were re-rendered: the new manifest has no lines for that agent.
    await act(async () => { handlers.get('voice-cues')!({ ...MANIFEST, engineVersion: 'v2' }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    act(() => play('sent', 'agent new'));
    await settle();
    expect(ensureAgentCues).toHaveBeenCalledTimes(2);
  });
});

describe('useVoiceCuePlayer: playback path', () => {
  it('plays the rendered file through playCueFile, and does NOT beep', async () => {
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent work'));
    await settle();

    expect(playCueFile).toHaveBeenCalledWith('/api/voice/cues/sent-0-aaa.wav');
    expect(playChime).not.toHaveBeenCalled();
  });

  it('falls back to the agentless line when the agent has none', async () => {
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent unknown'));
    await settle();

    expect(playCueFile).toHaveBeenCalledWith('/api/voice/cues/sent-1-bbb.wav');
  });
});

describe('useVoiceCuePlayer: the beep fallback', () => {
  it('beeps when the stage has nothing rendered -- cues are optional', async () => {
    const { play, ready } = mount();
    await ready();
    act(() => play('replyFinished', 'agent work'));
    await settle();

    expect(playChime).toHaveBeenCalledTimes(1);
    expect(playCueFile).not.toHaveBeenCalled();
    // Nothing rendered is a NORMAL state (empty cue lists are legal), so no
    // warning -- a toast per play would nag a user who configured no cues.
    expect(showToast).not.toHaveBeenCalled();
  });

  it('beeps when the manifest carries a note (TTS off, render failed)', async () => {
    getCueManifest.mockResolvedValue({ ...MANIFEST, note: 'TTS output is disabled' });
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent work'));
    await settle();

    expect(playChime).toHaveBeenCalledTimes(1);
    expect(playCueFile).not.toHaveBeenCalled();
  });

  it('beeps AND warns when a named file fails to play -- that one is a defect', async () => {
    playCueFile.mockResolvedValue(false);
    const { play, ready } = mount();
    await ready();
    act(() => play('sent', 'agent work'));
    await settle();

    expect(playChime).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(String(showToast.mock.calls[0][1])).toContain('sent');
  });
});

describe('useVoiceCuePlayer: the open-turn guard', () => {
  it('plays NOTHING while an STT turn is open -- not even the beep', async () => {
    const { play, state, ready } = mount();
    await ready();
    state.turnOpen = true;
    act(() => play('replyFinished', 'agent work'));
    await settle();

    expect(playCueFile).not.toHaveBeenCalled();
    expect(playChime).not.toHaveBeenCalled();
  });
});

describe('useVoiceCuePlayer: single mode', () => {
  it('is inert and never fetches the manifest', async () => {
    const { play } = mount({ enabled: false });
    await settle();
    act(() => play('sent', 'agent work'));
    await settle();

    expect(getCueManifest).not.toHaveBeenCalled();
    expect(playCueFile).not.toHaveBeenCalled();
    expect(playChime).not.toHaveBeenCalled();
  });
});
