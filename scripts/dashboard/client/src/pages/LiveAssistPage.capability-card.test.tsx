// @vitest-environment jsdom
/**
 * LiveAssistPage opened from a chat capability card
 * (`/live-assist?agent=<name>&card=<cardId>`, docs/plans/2026-09-28-chat-capabilities.md
 * 6.7): the agent is handed to the setup form, nothing starts by itself, and the
 * FIRST session id the page learns is reported to the card exactly once.
 *
 * The socket, the microphone and the panels are doubled; the page's own wiring
 * and the real `/api/capabilities/cards/:id/started` request (at a faked fetch)
 * are what run.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import LiveAssistPage from './LiveAssistPage';

const socketCtl = vi.hoisted(() => ({
  setSessionId: null as null | ((id: string | null) => void),
  startSession: null as null | ((cfg: unknown) => void),
}));

vi.mock('../hooks/useLiveAssistSocket', async () => {
  const React = await import('react');
  const noop = () => {};
  const startSession = vi.fn();
  socketCtl.startSession = startSession;
  const empty: never[] = [];
  const stable = {
    isConnected: true, isPaused: false, chunks: empty, cards: empty,
    processingChunkIds: new Set<string>(), streamingCards: new Map<string, string>(),
    activeCardId: null, setActiveCardId: noop, setChunks: noop, setCards: noop,
    startSession, resumeSession: noop, sendChunk: noop, pauseSession: noop, unpauseSession: noop,
    stopSession: noop, updateConfig: noop, lastConfigUpdate: null, error: null,
    startStt: noop, stopStt: noop, sendAudioBinary: noop, sttPeek: null, checkTurn: noop,
    turnVerdict: null, suggestedTitle: null, pinnedChunkIds: new Set<string>(), togglePin: noop,
  };
  return {
    useLiveAssistSocket: () => {
      const [sessionId, setSessionId] = React.useState<string | null>(null);
      socketCtl.setSessionId = setSessionId;
      return { ...stable, sessionId };
    },
  };
});
vi.mock('../hooks/useVoiceSession', () => ({
  useVoiceSession: () => ({
    start: async () => {}, stop: () => {}, pause: () => {}, errorMessage: null,
    audioLevel: 0, isListening: false, currentPeek: '',
  }),
}));
vi.mock('../hooks/useSttSettings', () => ({ useSttSettings: () => [{ vadMode: 'direct' }] }));
vi.mock('../hooks/useVoiceSessionConfig', () => ({ useVoiceSessionConfig: () => ({}) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => async () => true }));
vi.mock('../components/live-assist/SessionSetup', () => ({
  default: ({ onStart, initialAgent }: { onStart: (cfg: unknown) => void; initialAgent?: string }) => (
    <div>
      <span data-testid="setup-agent">{initialAgent ?? '(none)'}</span>
      <button type="button" onClick={() => onStart({ agentName: initialAgent ?? 'x', agentDescription: '', skills: [] })}>
        Start session
      </button>
    </div>
  ),
}));
vi.mock('../components/live-assist/TranscriptPanel', () => ({ default: () => null }));
vi.mock('../components/live-assist/ActionCardsPanel', () => ({ default: () => null }));
vi.mock('../components/live-assist/DetailPanel', () => ({ default: () => null }));
vi.mock('../components/live-assist/StatusBar', () => ({ default: () => null }));
vi.mock('../components/live-assist/PausedConfigEditor', () => ({ default: () => null }));
vi.mock('../components/live-assist/SessionHistory', () => ({ default: () => null }));
vi.mock('../components/live-assist/ResumeDialog', () => ({ default: () => null }));
vi.mock('../components/VoiceSettingsPanel', () => ({ default: () => null }));

let posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="location">{loc.pathname + loc.search}</span>;
}

function renderPage(entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/live-assist" element={<><LiveAssistPage /><LocationProbe /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const startedPosts = () => posts.filter((p) => p.url.endsWith('/started'));

describe('LiveAssistPage opened from a chat card', () => {
  it('hands the requested agent to setup and starts nothing by itself', () => {
    renderPage('/live-assist?agent=researcher&card=card-l');
    expect(screen.getByTestId('setup-agent').textContent).toBe('researcher');
    expect(socketCtl.startSession).not.toHaveBeenCalled();
    expect(startedPosts()).toEqual([]);
  });

  it('reports the first session id to the card exactly once, then drops the card param', async () => {
    renderPage('/live-assist?agent=researcher&card=card-l');
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    act(() => { socketCtl.setSessionId!('la-1'); });
    await waitFor(() => expect(startedPosts()).toHaveLength(1));
    expect(startedPosts()[0]).toEqual({ url: '/api/capabilities/cards/card-l/started', body: { jobId: 'la-1' } });
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/live-assist?agent=researcher'));

    // A later session on the same page (stop, start again) is not that card's job.
    act(() => { socketCtl.setSessionId!(null); });
    act(() => { socketCtl.setSessionId!('la-2'); });
    await new Promise((r) => setTimeout(r, 20));
    expect(startedPosts()).toHaveLength(1);
  });

  it('without a card param it reports nothing', async () => {
    renderPage('/live-assist');
    expect(screen.getByTestId('setup-agent').textContent).toBe('(none)');
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    act(() => { socketCtl.setSessionId!('la-1'); });
    await new Promise((r) => setTimeout(r, 20));
    expect(startedPosts()).toEqual([]);
  });
});
