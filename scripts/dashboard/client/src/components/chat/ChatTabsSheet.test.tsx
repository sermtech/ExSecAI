// @vitest-environment jsdom
/**
 * The phone's open chats (CHAT-03, calm fixes 2026-10-27). The tab strip row is
 * gone from a phone; this sheet, opened from the header's title, must carry
 * every path that row had: switch, close, all chats, files.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import ChatTabsSheet from './ChatTabsSheet';
import type { ChatTabView } from './ChatTabs';
import { installMatchMedia } from '../../test-utils/chat-surface-fixtures';

beforeEach(() => installMatchMedia(true));
afterEach(cleanup);

const tabs: ChatTabView[] = [
  { key: 'main', title: 'Plan the week', projectId: 'general', harness: 'pi', state: 'idle', closable: false },
  { key: 'agent:fw/a', title: 'Redesign', project: 'work', projectId: 'fw', harness: 'claude-code', state: 'running', closable: true },
];

function setup(over: Partial<Parameters<typeof ChatTabsSheet>[0]> = {}) {
  const props = {
    tabs, activeKey: 'main', onActivate: vi.fn(), onClose: vi.fn(), onOpenNav: vi.fn(), onOpenFiles: vi.fn(), onNewChat: vi.fn(), onOpenTerminal: vi.fn(), onDismiss: vi.fn(),
    ...over,
  };
  render(<ChatTabsSheet {...props} />);
  return props;
}

describe('ChatTabsSheet', () => {
  it('lists every open tab, the active one marked, and switching dismisses the sheet', () => {
    const p = setup();
    const list = screen.getByRole('list', { name: 'Open chats' });
    expect(within(list).getByRole('button', { name: /Plan the week/ }).getAttribute('aria-current')).toBe('true');
    fireEvent.click(within(list).getAllByRole('button', { name: /Redesign/ })
      .find((b) => !b.getAttribute('aria-label')?.startsWith('Close')) as HTMLElement);
    expect(p.onActivate).toHaveBeenCalledWith('agent:fw/a');
    expect(p.onDismiss).toHaveBeenCalled();
  });

  it('closes a closable tab and stays open for the next; the main chat has no close', () => {
    const p = setup();
    expect(screen.queryByRole('button', { name: 'Close Plan the week' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close work / Redesign' }));
    expect(p.onClose).toHaveBeenCalledWith('agent:fw/a');
    expect(p.onDismiss).not.toHaveBeenCalled();
  });

  it('All chats opens the navigator and Files the explorer', () => {
    const p = setup({ navLoudest: 'running' });
    fireEvent.click(screen.getByRole('button', { name: /All chats/ }));
    expect(p.onOpenNav).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(p.onOpenFiles).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Some chat is running')).toBeTruthy();
  });

  // Calm D11: the phone's header has no Chat | Terminal switch; the sheet has
  // New chat and Terminal instead (mock chat.html "s-tabs").
  it('New chat and Terminal, each dismissing the sheet', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    expect(p.onNewChat).toHaveBeenCalledTimes(1);
    expect(p.onOpenTerminal).toHaveBeenCalledTimes(1);
    expect(p.onDismiss).toHaveBeenCalledTimes(2);
  });
});
