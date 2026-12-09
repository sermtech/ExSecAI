// @vitest-environment jsdom
/**
 * CODE-03: the thread's own conversation was shown nowhere. The review pane
 * now has a Conversation view beside Changes, read from the thread record
 * (GET /threads/:id carries events.jsonl).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ThreadReviewPane from './ThreadReviewPane';
import { ToastContext } from '../../../contexts/toast-context-value';
import type { Thread } from '../../../lib/types/thread';

const getThread = vi.fn();
const getThreadDiff = vi.fn();
vi.mock('../../../lib/api/threads', () => ({
  getThread: (...a: unknown[]) => getThread(...a),
  getThreadDiff: (...a: unknown[]) => getThreadDiff(...a),
  openInEditor: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => {
  getThread.mockReset();
  getThreadDiff.mockReset();
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

function makeThread(over: Partial<Thread> = {}): Thread {
  return {
    id: 'th-1', title: 'Create hello.txt', prompt: 'Create a file hello.txt containing hi', mode: 'worktree',
    status: 'needs_review', planFirst: false, source: 'user', model: null, agent: 'pi', worktree: 'E:/wt',
    branch: 'b', baseBranch: 'master', plan: null, parentId: null, planStyle: 'text', planTasks: null,
    attemptGroup: null, createdAt: '2026-10-27T10:00:00Z', startedAt: null, endedAt: null,
    readAt: null, result: null, mergedDiff: null, cost: null, ...over,
  } as Thread;
}

const mut = () => ({ mutate: vi.fn(), isPending: false });
const commands = { comment: mut(), markDone: mut(), merge: mut(), requestChanges: mut(), stop: mut() };

function mount(thread = makeThread()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ToastContext.Provider value={{ toasts: [], showToast: vi.fn(), hideToast: vi.fn() }}>
        <ThreadReviewPane wsId="ws-1" thread={thread} commands={commands as never} compact={false} onClose={vi.fn()} />
      </ToastContext.Provider>
    </QueryClientProvider>,
  );
}

describe('ThreadReviewPane conversation (CODE-03)', () => {
  it('shows the prompt and the agent replies under Conversation', async () => {
    getThreadDiff.mockResolvedValue({ base: 'master', files: [] });
    getThread.mockResolvedValue({
      ...makeThread(),
      events: [
        { ts: '2026-10-27T10:00:01Z', type: 'assistant_message', text: 'Created hello.txt with hi.' },
        { ts: '2026-10-27T10:00:02Z', type: 'steer', text: '[Inline diff comment on hello.txt:1]\nsay hello' },
        { ts: '2026-10-27T10:00:03Z', type: 'assistant_message', text: 'OK' },
      ],
    });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Conversation' }));
    expect(await screen.findByText('Created hello.txt with hi.')).toBeTruthy();
    expect(screen.getByText('Create a file hello.txt containing hi')).toBeTruthy();
    expect(screen.getByText('OK')).toBeTruthy();
    expect(getThread).toHaveBeenCalledWith('ws-1', 'th-1');
  });

  it('opens on Changes, and the two views are neutral toggles', () => {
    getThreadDiff.mockResolvedValue({ base: 'master', files: [] });
    getThread.mockResolvedValue({ ...makeThread(), events: [] });
    mount();
    const changes = screen.getByRole('button', { name: 'Changes' });
    expect(changes.getAttribute('aria-pressed')).toBe('true');
    expect(changes.className).not.toMatch(/(^|\s)bg-accent(\s|$)/);
  });
});
