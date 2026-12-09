// @vitest-environment jsdom
/**
 * LiveAssistPage layout (calm redesign, D-048 and D-053): on a phone a running
 * session is one panel at a time behind a segmented control Transcript / Actions /
 * Card, which says plainly that three columns are better on desktop; on a desktop
 * the three columns sit side by side. The header's "..." carries the screen-share
 * page ("Show me what you are stuck on"), which opens /share and starts nothing.
 *
 * The socket, the microphone and the panels are doubled; the page's own layout is
 * what runs.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import LiveAssistPage from './LiveAssistPage';

const mobile = vi.hoisted(() => ({ value: true }));

vi.mock('../hooks/useLiveAssistSocket', () => {
  const noop = () => {};
  const empty: never[] = [];
  const stable = {
    isConnected: true, isPaused: false, chunks: empty, cards: empty, sessionId: null,
    processingChunkIds: new Set<string>(), streamingCards: new Map<string, string>(),
    activeCardId: null, setActiveCardId: noop, setChunks: noop, setCards: noop,
    startSession: noop, resumeSession: noop, sendChunk: noop, pauseSession: noop, unpauseSession: noop,
    stopSession: noop, updateConfig: noop, lastConfigUpdate: null, error: null,
    startStt: noop, stopStt: noop, sendAudioBinary: noop, sttPeek: null, checkTurn: noop,
    turnVerdict: null, suggestedTitle: null, pinnedChunkIds: new Set<string>(), togglePin: noop,
  };
  return { useLiveAssistSocket: () => stable };
});
vi.mock('../hooks/useVoiceSession', () => ({
  useVoiceSession: () => ({
    start: async () => {}, stop: () => {}, pause: () => {}, errorMessage: null,
    audioLevel: 0, isListening: false, currentPeek: '',
  }),
}));
vi.mock('../hooks/useSttSettings', () => ({ useSttSettings: () => [{ vadMode: 'direct' }] }));
vi.mock('../hooks/useVoiceSessionConfig', () => ({ useVoiceSessionConfig: () => ({}) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => async () => true }));
vi.mock('../components/live-assist/SessionSetup', () => ({
  default: ({ onStart }: { onStart: (cfg: unknown) => void }) => (
    <button type="button" onClick={() => onStart({ agentName: 'x', agentDescription: '', skills: [] })}>
      Start session
    </button>
  ),
}));
vi.mock('../components/live-assist/TranscriptPanel', () => ({ default: () => <div data-testid="panel-transcript" /> }));
vi.mock('../components/live-assist/ActionCardsPanel', () => ({ default: () => <div data-testid="panel-actions" /> }));
vi.mock('../components/live-assist/DetailPanel', () => ({ default: () => <div data-testid="panel-card" /> }));
vi.mock('../components/live-assist/StatusBar', () => ({ default: () => null }));
vi.mock('../components/live-assist/PausedConfigEditor', () => ({ default: () => null }));
vi.mock('../components/live-assist/SessionHistory', () => ({ default: () => null }));
vi.mock('../components/live-assist/ResumeDialog', () => ({ default: () => null }));
vi.mock('../components/VoiceSettingsPanel', () => ({ default: () => null }));

beforeEach(() => { mobile.value = true; });
afterEach(cleanup);

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => {};
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/live-assist']}>
        <LiveAssistPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function start() {
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
}

describe('LiveAssistPage on a phone', () => {
  it('shows one panel at a time behind Transcript / Actions / Card segments', () => {
    renderPage();
    start();
    const segments = screen.getByRole('tablist', { name: 'Session panel' });
    const names = Array.from(segments.querySelectorAll('[role="tab"]')).map((t) => t.textContent);
    expect(names).toEqual(['Transcript', 'Actions', 'Card']);
    expect(screen.getByTestId('panel-transcript')).toBeTruthy();
    expect(screen.queryByTestId('panel-actions')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Actions' }));
    expect(screen.getByRole('tab', { name: 'Actions' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('panel-actions')).toBeTruthy();
    expect(screen.queryByTestId('panel-transcript')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Card' }));
    expect(screen.getByTestId('panel-card')).toBeTruthy();
  });

  it('says plainly that three columns are better on desktop', () => {
    renderPage();
    start();
    expect(screen.getByText(/better on desktop/)).toBeTruthy();
  });
});

describe('LiveAssistPage on a desktop', () => {
  it('draws the three columns side by side and no segments', () => {
    mobile.value = false;
    renderPage();
    start();
    expect(screen.getByTestId('panel-transcript')).toBeTruthy();
    expect(screen.getByTestId('panel-actions')).toBeTruthy();
    expect(screen.getByTestId('panel-card')).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: 'Session panel' })).toBeNull();
    expect(screen.queryByText(/better on desktop/)).toBeNull();
  });
});

describe('LiveAssistPage header menu', () => {
  it('offers the screen-share page, which opens /share in a new tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Live Assist' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Show me what you are stuck on/ }));
    expect(open).toHaveBeenCalledWith('/share', '_blank', 'noopener');
    open.mockRestore();
  });
});
