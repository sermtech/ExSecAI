// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import VoiceTargetChip, { type VoiceTargetChipProps } from './VoiceTargetChip';
import { CHAT_PROJECTS_QUERY_KEY } from '../../hooks/useChatProjects';
import { MAIN_CHAT_WORKSPACE_ID } from '../../lib/voiceRouting';
import type { ChatProject, ChatProjectChat } from '../../lib/api/chat-projects';

const openChatPanel = vi.hoisted(() => vi.fn());
vi.mock('../../lib/chat-open', () => ({ openChatPanel }));

afterEach(() => { cleanup(); openChatPanel.mockClear(); });

const chat = (id: string, title: string | null): ChatProjectChat => ({
  id, title, backend: 'pi', updatedAt: '2026-10-29T00:00:00Z', pinned: false, archived: false,
  preview: null, parentChatId: null, model: null, agent: null, messageCount: 1, costUsd: null,
});
const project = (id: string, name: string, chats: ChatProjectChat[]): ChatProject => ({
  id, name, directory: 'x', kind: id === 'general' ? 'general' : 'workspace', chats, terminals: [],
});

function setup(over: Partial<VoiceTargetChipProps> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(CHAT_PROJECTS_QUERY_KEY, {
    projects: [
      project('general', 'General', []),
      project('anita', 'Anita', [chat('c1', 'Budget review'), chat('c2', 'A very long chat title that keeps going and going')]),
    ],
  });
  const props: VoiceTargetChipProps = {
    mode: 'multi', listening: true, workspaceId: 'anita', chatId: 'c1',
    mainChatTitle: 'Morning plan', compact: false, ...over,
  };
  render(<QueryClientProvider client={qc}><VoiceTargetChip {...props} /></QueryClientProvider>);
}

describe('VoiceTargetChip', () => {
  it('is hidden in single mode', () => {
    setup({ mode: 'single' });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is hidden when wake is not listening on this device', () => {
    setup({ listening: false });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names the workspace and its chat title', () => {
    setup();
    const b = screen.getByRole('button');
    expect(b.textContent).toContain('Voice -> Anita - Budget review');
    expect(b.getAttribute('aria-label')).toBe(
      "Unaddressed voice goes to Anita - Budget review. Say 'agent <name>' first to send elsewhere.");
  });

  it('names General and the main chat title for the main chat', () => {
    setup({ workspaceId: MAIN_CHAT_WORKSPACE_ID, chatId: null });
    expect(screen.getByRole('button').textContent).toContain('Voice -> General - Morning plan');
  });

  it('truncates a long title visibly and keeps it whole in the tooltip', () => {
    setup({ chatId: 'c2' });
    const b = screen.getByRole('button');
    expect(b.textContent).not.toContain('going and going');
    expect(b.textContent).toContain('...');
    expect(b.getAttribute('title')).toContain('A very long chat title that keeps going and going');
  });

  it('opens the chat panel on click', () => {
    setup();
    fireEvent.click(screen.getByRole('button'));
    expect(openChatPanel).toHaveBeenCalledTimes(1);
  });

  it('compact: icon only, tap shows the full text, a second control opens the panel', () => {
    setup({ compact: true, chatId: 'c2' });
    const b = screen.getByRole('button', { name: /Unaddressed voice goes to Anita/ });
    expect(b.textContent).not.toContain('Voice ->');
    fireEvent.click(b);
    expect(openChatPanel).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('A very long chat title that keeps going and going');
    fireEvent.click(screen.getByRole('button', { name: 'Open this chat' }));
    expect(openChatPanel).toHaveBeenCalledTimes(1);
  });

  it('compact: Escape and a press outside close the popover, focus returns to the icon', () => {
    setup({ compact: true, chatId: 'c2' });
    const b = screen.getByRole('button', { name: /Unaddressed voice goes to Anita/ });
    fireEvent.click(b);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.activeElement).toBe(b);
    fireEvent.click(b);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
