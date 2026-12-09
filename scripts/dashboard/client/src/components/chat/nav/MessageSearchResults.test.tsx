// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import MessageSearchResults from './MessageSearchResults';
import type { NavChat, NavProject } from './types';
import type { ChatSearchResult } from '../../../lib/api/chat-search';

const api = vi.hoisted(() => ({ fetchChatSearch: vi.fn() }));
vi.mock('../../../lib/api/chat-search', async (orig) => ({
  ...(await orig<typeof import('../../../lib/api/chat-search')>()),
  fetchChatSearch: api.fetchChatSearch,
}));

const chat = (key: string, projectId: string, chatId: string, title: string): NavChat =>
  ({ key, projectId, chatId, title, harness: 'pi', state: 'idle' });
const projects: NavProject[] = [
  { id: 'general', name: 'General', kind: 'general', chats: [chat('general/chat-1', 'general', 'chat-1', 'Invoices')] },
  { id: 'ws-a', name: 'Alpha', kind: 'workspace', chats: [chat('ws-a/ac-1', 'ws-a', 'ac-1', 'Deploy notes')] },
];
const hit = (over: Partial<ChatSearchResult>): ChatSearchResult => ({
  chatKey: 'general/chat-1', projectId: 'general', projectName: 'General', chatId: 'chat-1', title: 'Invoices',
  harness: 'pi', snippet: 'please reconcile the Quarterly Invoice batch', matchedAt: '2026-10-01T10:00:00.000Z', archived: false, ...over,
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(260); });

beforeEach(() => { vi.useFakeTimers(); api.fetchChatSearch.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('MessageSearchResults', () => {
  it('renders nothing and sends no request for a query under 3 characters', async () => {
    const { container } = render(<MessageSearchResults query="in" projects={projects} onSelectChat={vi.fn()} />);
    await flush();
    expect(container.textContent).toBe('');
    expect(api.fetchChatSearch).not.toHaveBeenCalled();
  });

  it('debounces: one request, only after the typing pauses', async () => {
    api.fetchChatSearch.mockResolvedValue([]);
    const { rerender } = render(<MessageSearchResults query="quar" projects={projects} onSelectChat={vi.fn()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    rerender(<MessageSearchResults query="quart" projects={projects} onSelectChat={vi.fn()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(api.fetchChatSearch).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(api.fetchChatSearch).toHaveBeenCalledTimes(1);
    expect(api.fetchChatSearch.mock.calls[0][0]).toBe('quart');
  });

  it('shows a visible loading state, then snippet rows with the query words in <mark>', async () => {
    let resolve!: (r: ChatSearchResult[]) => void;
    api.fetchChatSearch.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<MessageSearchResults query="quarterly invoice" projects={projects} onSelectChat={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'In messages' })).toBeTruthy();
    expect(screen.getByText(/Searching messages/)).toBeTruthy();
    await flush();
    await act(async () => { resolve([hit({})]); });
    expect(screen.queryByText(/Searching messages/)).toBeNull();
    const marks = [...document.querySelectorAll('mark')].map((m) => m.textContent);
    expect(marks).toEqual(['Quarterly', 'Invoice']);
    const row = screen.getByRole('button', { name: /Invoices/ });
    expect(row.textContent).toContain('General');
    expect(row.textContent).toContain('please reconcile the Quarterly Invoice batch');
    expect(row.getAttribute('data-chat-key')).toBe('general/chat-1');
    expect(row.className).toContain('coarse:min-h-11');
  });

  it('click selects the NavChat the navigator already has for that chatKey', async () => {
    api.fetchChatSearch.mockResolvedValue([hit({ chatKey: 'ws-a/ac-1', projectId: 'ws-a', projectName: 'Alpha', chatId: 'ac-1', title: 'Deploy notes' })]);
    const onSelectChat = vi.fn();
    render(<MessageSearchResults query="deploy" projects={projects} onSelectChat={onSelectChat} />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /Deploy notes/ }));
    expect(onSelectChat).toHaveBeenCalledWith(projects[1].chats[0]);
  });

  it('a hit whose chat is not in the list is shown disabled, saying so', async () => {
    api.fetchChatSearch.mockResolvedValue([hit({ chatKey: 'ws-zz/ac-9', projectId: 'ws-zz', chatId: 'ac-9', title: 'Ghost' })]);
    const onSelectChat = vi.fn();
    render(<MessageSearchResults query="ghost" projects={projects} onSelectChat={onSelectChat} />);
    await flush();
    const row = screen.getByRole('button', { name: /Ghost/ });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.textContent).toContain('not in the list');
    fireEvent.click(row);
    expect(onSelectChat).not.toHaveBeenCalled();
  });

  it('an untitled chat reads as the chat NavChat title, and an archived hit is tagged', async () => {
    api.fetchChatSearch.mockResolvedValue([hit({ title: null, archived: true })]);
    render(<MessageSearchResults query="reconcile" projects={projects} onSelectChat={vi.fn()} />);
    await flush();
    const row = screen.getByRole('button', { name: /Invoices/ });
    expect(row.textContent).toContain('archived');
  });

  it('an empty answer says so; a failed request is an alert, not "no messages"', async () => {
    api.fetchChatSearch.mockResolvedValueOnce([]);
    const { rerender } = render(<MessageSearchResults query="nothing here" projects={projects} onSelectChat={vi.fn()} />);
    await flush();
    expect(screen.getByText(/No messages match/)).toBeTruthy();

    api.fetchChatSearch.mockRejectedValueOnce(new Error('500: Failed to search chats'));
    rerender(<MessageSearchResults query="broken query" projects={projects} onSelectChat={vi.fn()} />);
    await flush();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Failed to search chats');
    expect(screen.queryByText(/No messages match/)).toBeNull();
  });
});

describe('MessageSearchResults: the empty-chat name (chat UX F)', () => {
  it('an untitled hit the list does not hold reads "New chat"', async () => {
    api.fetchChatSearch.mockResolvedValue([hit({ chatKey: 'general/chat-9', chatId: 'chat-9', title: null })]);
    render(<MessageSearchResults query="quarterly" projects={projects} onSelectChat={vi.fn()} />);
    await flush();
    expect(screen.getByText('New chat')).toBeTruthy();
    expect(screen.queryByText('Untitled chat')).toBeNull();
  });
});
