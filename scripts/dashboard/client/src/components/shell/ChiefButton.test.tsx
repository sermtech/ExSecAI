// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChiefButton from './ChiefButton';
import { OPEN_CHAT_PANEL_EVENT } from '../../lib/chat-open';
import type { NavChat } from '../chat/nav/types';

afterEach(() => cleanup());

const chief = (state: NavChat['state']): NavChat => ({
  key: 'general/gm', projectId: 'general', chatId: 'gm', title: 'Fleet', harness: 'pi', state, agent: 'general-manager', updatedAt: 0,
});

describe('ChiefButton', () => {
  it('a click asks the chat panel for the Chief chat (the same intent as Hey Chief)', () => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, on);
    render(<ChiefButton chief={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Chief' }));
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, on);
    expect(seen).toEqual([{ intent: 'manager' }]);
  });

  it('shows no lamp while Chief is idle or has no chat yet', () => {
    render(<ChiefButton chief={null} />);
    expect(screen.queryByTestId('chief-lamp')).toBeNull();
    cleanup();
    render(<ChiefButton chief={chief('idle')} />);
    expect(screen.queryByTestId('chief-lamp')).toBeNull();
  });

  it.each(['running', 'unread', 'error'] as const)('shows a lamp and says "%s" in its name when Chief is in that state', (state) => {
    render(<ChiefButton chief={chief(state)} />);
    expect(screen.getByRole('button', { name: `Open Chief (${state})` })).toBeTruthy();
    expect(screen.getByTestId('chief-lamp')).toBeTruthy();
  });
});
