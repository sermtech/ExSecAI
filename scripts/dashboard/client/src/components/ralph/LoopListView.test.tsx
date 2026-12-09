// @vitest-environment jsdom
/**
 * P5 phone migration (2026-10-20). The row actions (Start/Stop/Retry,
 * Duplicate, Chat) used to be an `opacity-0 group-hover:opacity-100` cluster in
 * the table's last column, which on a phone sat off-screen to the right of a
 * table wider than the viewport AND needed a hover no finger can give. Now each
 * row carries one NAMED primary action and a "..." overflow holding the rest,
 * in both the phone list and the desktop table.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { LoopListView, type UnifiedLoop } from './LoopListView';

const triggerChat = vi.fn();
vi.mock('../../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat }) }));

const loop = (over: Partial<UnifiedLoop> = {}): UnifiedLoop => ({
  id: 'l1', name: 'Alpha loop', directory: 'E:/x', agent: 'pi', model: null, maxIterations: 3,
  status: 'idle', mode: 'prd', createdAt: '2026-10-01T00:00:00.000Z', prdFile: 'prd.md',
  ...over,
} as UnifiedLoop);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); triggerChat.mockReset(); });

function renderList(loops: UnifiedLoop[], handlers = { onSelect: vi.fn(), onStart: vi.fn(), onStop: vi.fn(), onDuplicate: vi.fn() }) {
  render(<LoopListView loops={loops} sortKey="name" sortAsc onSort={vi.fn()} {...handlers} />);
  return handlers;
}

describe('LoopListView row actions', () => {
  it('names the primary action after the loop and starts it', () => {
    const h = renderList([loop()]);
    const starts = screen.getAllByRole('button', { name: 'Start Alpha loop' });
    expect(starts.length).toBeGreaterThan(0);
    fireEvent.click(starts[0]);
    expect(h.onStart).toHaveBeenCalledWith('l1');
    expect(h.onSelect).not.toHaveBeenCalled();
  });

  it('labels a failed loop Retry and a running one Stop', () => {
    const h = renderList([loop({ id: 'f', name: 'Bad', status: 'failed' }), loop({ id: 'r', name: 'Live', status: 'running' })]);
    expect(screen.getAllByRole('button', { name: 'Retry Bad' }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop Live' })[0]);
    expect(h.onStop).toHaveBeenCalledWith('r');
  });

  it('puts Duplicate and Chat behind a named overflow', () => {
    const h = renderList([loop()]);
    fireEvent.click(screen.getAllByRole('button', { name: 'More actions for Alpha loop' })[0]);
    const menu = screen.getByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Duplicate/ }));
    expect(h.onDuplicate).toHaveBeenCalled();
  });

  it('opens a loop from a real button, not only a clickable row', () => {
    const h = renderList([loop()]);
    fireEvent.click(screen.getAllByRole('button', { name: /Open Alpha loop/ })[0]);
    expect(h.onSelect).toHaveBeenCalledWith('l1');
  });
});
