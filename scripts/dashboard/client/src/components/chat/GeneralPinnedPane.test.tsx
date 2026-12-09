// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../../contexts/ToastContext';
import type { ChatComposerProps } from './ChatComposer';
import GeneralPinnedPane from './GeneralPinnedPane';

// The composer's drop handler uploads (react-query) and reports through toasts.
const client = new QueryClient();
const wrap = (ui: ReactElement) => <QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>;
const render = (ui: ReactElement) => {
  const r = rtlRender(wrap(ui));
  return { ...r, rerender: (next: ReactElement) => r.rerender(wrap(next)) };
};

const socket = {
  messages: [],
  isStreaming: false,
  currentStreamText: '',
  liveActivity: null,
  agentPhase: 'idle',
  phaseStartedAt: 0,
  chatId: null as string | null,
  chatTitle: null as string | null,
  setWatching: vi.fn(),
  isConnected: true,
  isStopping: false,
  queuedIds: [] as string[],
  cancelQueued: vi.fn(),
  editQueued: vi.fn(),
  abort: vi.fn(),
  sendPrompt: vi.fn((..._args: unknown[]) => true),
  onRestoreDraftRef: { current: null as ((text: string) => void) | null },
};
const socketOptions: unknown[] = [];
vi.mock('../../hooks/useChatSocket', () => ({
  useChatSocket: (opts: unknown) => { socketOptions.push(opts); return socket; },
}));
vi.mock('./ChatMessageList', () => ({ default: () => <div data-testid="message-list" /> }));
const showToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast, hideToast: vi.fn(), toasts: [] }) }));
const showChatNotice = vi.fn();
vi.mock('../../lib/chat-notice', () => ({ showChatNotice: (...a: unknown[]) => showChatNotice(...a) }));
const composerProps: ChatComposerProps[] = [];
vi.mock('./ChatComposer', () => ({
  default: (props: ChatComposerProps) => {
    composerProps.push(props);
    return (
      <textarea
        data-testid="pinned-composer-input"
        value={props.input}
        onChange={(e) => props.onInputChange(e.target.value)}
        onKeyDown={props.onKeyDown}
      />
    );
  },
}));
// pdfjs-dist at module scope needs DOMMatrix and cannot load in jsdom.
vi.mock('../../hooks/useAttachments', () => ({
  useAttachments: () => ({
    attachments: [],
    addFiles: vi.fn(),
    removeAttachment: vi.fn(),
    clearAll: vi.fn(),
    getProcessedData: () => ({ images: [], textParts: [] }),
    hasAttachments: false,
  }),
}));

afterEach(cleanup);

beforeEach(() => {
  socket.chatId = null;
  socket.chatTitle = null;
  socket.setWatching.mockClear();
  socketOptions.length = 0;
  composerProps.length = 0;
  socket.sendPrompt.mockReset();
  socket.sendPrompt.mockReturnValue(true);
});

describe('GeneralPinnedPane (a second General chat in a split pane)', () => {
  it('opens a socket pinned to its chat, says whether a person watches, and names the chat', () => {
    socket.chatId = 'g2';
    render(<GeneralPinnedPane chatId="g2" title="Evening" watching onMoved={() => {}} onUseVoice={() => {}} />);
    expect(socketOptions[0]).toEqual({ pinnedChatId: 'g2' });
    expect(socket.setWatching).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('Evening')).toBeTruthy();
  });

  it('reports where the server moved its socket (the chat was continued in a new one)', () => {
    const onMoved = vi.fn();
    socket.chatId = 'g2';
    const { rerender } = render(<GeneralPinnedPane chatId="g2" watching={false} onMoved={onMoved} onUseVoice={() => {}} />);
    expect(onMoved).not.toHaveBeenCalled();
    socket.chatId = 'g9';
    rerender(<GeneralPinnedPane chatId="g2" watching={false} onMoved={onMoved} onUseVoice={() => {}} />);
    expect(onMoved).toHaveBeenCalledWith('g9');
  });

  // Owner 2026-11-01: the pane's input vanished and a press swapped the two chats,
  // so the layout jumped and text could not be selected. It now types for itself.
  it('has a REAL composer: Enter sends on its own pinned socket and clears the box', () => {
    socket.chatId = 'g2';
    render(<GeneralPinnedPane chatId="g2" watching onMoved={() => {}} onUseVoice={() => {}} />);
    const box = screen.getByTestId('pinned-composer-input');
    fireEvent.change(box, { target: { value: 'hello there' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(socket.sendPrompt).toHaveBeenCalledWith('hello there', undefined);
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('a refused send keeps the words in the box', () => {
    socket.chatId = 'g2';
    socket.sendPrompt.mockReturnValue(false);
    render(<GeneralPinnedPane chatId="g2" watching onMoved={() => {}} onUseVoice={() => {}} />);
    const box = screen.getByTestId('pinned-composer-input');
    fireEvent.change(box, { target: { value: 'keep me' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect((box as HTMLTextAreaElement).value).toBe('keep me');
  });

  // On the chat's notice line, never a toast (2026-11-09): this pane only ever
  // lives inside the chat panel, whose header a phone toast covered.
  it('a refused send says so on the chat notice line', () => {
    socket.sendPrompt.mockReturnValue(false);
    render(<GeneralPinnedPane chatId="g2" watching onMoved={() => {}} onUseVoice={() => {}} />);
    const box = screen.getByTestId('pinned-composer-input');
    fireEvent.change(box, { target: { value: 'hi' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(showChatNotice).toHaveBeenCalledWith('error', expect.stringMatching(/Not connected yet/));
    expect(showToast).not.toHaveBeenCalled();
    expect((box as HTMLTextAreaElement).value).toBe('hi');
  });

  // Reviewer, 2026-11-01: Edit on a queued message, or Stop, hands words back here.
  it('words handed back by the socket (queued Edit, Stop) land in the box', () => {
    render(<GeneralPinnedPane chatId="g2" watching onMoved={() => {}} onUseVoice={() => {}} />);
    const box = screen.getByTestId('pinned-composer-input') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'draft' } });
    act(() => socket.onRestoreDraftRef.current?.('queued words'));
    expect(box.value).toContain('draft');
    expect(box.value).toContain('queued words');
  });

  it('carries no voice: no mic, no headset target, no server STT', () => {
    render(<GeneralPinnedPane chatId="g2" watching onMoved={() => {}} onUseVoice={() => {}} />);
    const last = composerProps[composerProps.length - 1];
    expect(last.voice).toBe(false);
    expect(last.headsetTarget).toBe(false);
    expect(last.serverStt).toBeUndefined();
  });

  it('its header button hands the mic to this chat (the only thing that moves the main surface)', () => {
    const onUseVoice = vi.fn();
    render(<GeneralPinnedPane chatId="g2" watching onMoved={() => {}} onUseVoice={onUseVoice} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use mic here' }));
    expect(onUseVoice).toHaveBeenCalledTimes(1);
  });
});
