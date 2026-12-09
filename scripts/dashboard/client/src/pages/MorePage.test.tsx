// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OPEN_CHAT_PANEL_EVENT } from '../lib/chat-open';
import { OPEN_PALETTE_EVENT } from '../lib/palette-open';

const state = vi.hoisted(() => ({ hidden: [] as string[] }));
vi.mock('../hooks/useSettings', () => ({ useSettings: () => ({ data: { hidden_pages: state.hidden } }) }));
vi.mock('../hooks/useWorkspaces', () => ({ useWorkspaces: () => ({ data: [{ id: 'a' }, { id: 'b' }] }) }));
vi.mock('../hooks/useWorkflows', () => ({ useWorkflows: () => ({ data: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] }) }));

import MorePage from './MorePage';

function renderMore() {
  return render(<MemoryRouter initialEntries={['/more']}><MorePage /></MemoryRouter>);
}
const search = () => screen.getByRole('searchbox', { name: 'Search pages' });

const opened: unknown[] = [];
const palette: unknown[] = [];
const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
const onPalette = (e: Event) => palette.push((e as CustomEvent).detail);

beforeEach(() => {
  state.hidden = [];
  opened.length = 0;
  palette.length = 0;
  window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
  window.addEventListener(OPEN_PALETTE_EVENT, onPalette);
});
afterEach(() => {
  window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
  window.removeEventListener(OPEN_PALETTE_EVENT, onPalette);
  cleanup();
});

describe('MorePage', () => {
  it('Chat history opens the chat panel on its history view (SHELL-04)', () => {
    renderMore();
    fireEvent.click(screen.getByRole('button', { name: /Chat history/ }));
    expect(opened).toEqual([{ intent: 'history' }]);
  });

  it('the palette fall-through carries the typed query (SHELL-09)', () => {
    renderMore();
    fireEvent.change(search(), { target: { value: 'task' } });
    fireEvent.click(screen.getByRole('button', { name: /Search tasks, prompts, chats and commands/ }));
    expect(palette).toEqual([{ query: 'task' }]);
  });

  it('says so when no page matches (SHELL-09)', () => {
    renderMore();
    fireEvent.change(search(), { target: { value: 'zzzz' } });
    expect(screen.getByText('No matches')).toBeTruthy();
  });

  it('a search finds a page hidden in Settings, dimmed and labelled (LIBB-32)', () => {
    state.hidden = ['/memory'];
    renderMore();
    expect(screen.queryByText('Memory')).toBeNull();
    fireEvent.change(search(), { target: { value: 'mem' } });
    const row = screen.getByText('Memory').closest('a') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain('Hidden in Settings');
    expect(row.getAttribute('data-hidden')).toBe('true');
    expect(screen.queryByText('No matches')).toBeNull();
  });

  it('counts workspaces and workflows (SHELL-24)', () => {
    renderMore();
    expect(screen.getByText('Workspaces').closest('a')?.textContent).toContain('2');
    expect(screen.getByText('Workflows').closest('a')?.textContent).toContain('3');
  });
});
