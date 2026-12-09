// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import WorkspaceCard from './WorkspaceCard';
import type { Workspace } from '../../lib/types/workspace';

afterEach(cleanup);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const ws = {
  id: 'ws1', name: 'ORG Company Anniversary 25 Years', directory: 'E:/PROJECTS/x', color: '#ef4444',
  lastOpenedAt: '2026-10-19T00:00:00Z',
} as Workspace;

function renderCard(onDelete = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/workspaces']}>
      <Routes>
        <Route path="/workspaces" element={<WorkspaceCard workspace={ws} onDelete={onDelete} />} />
        <Route path="/workspaces/:id" element={<div>opened workspace</div>} />
      </Routes>
    </MemoryRouter>,
  );
  return onDelete;
}

describe('WorkspaceCard', () => {
  it('opens the workspace from a real button that keeps the full name on a title', () => {
    renderCard();
    expect(screen.getByText(ws.name).getAttribute('title')).toBe(ws.name);
    fireEvent.click(screen.getByRole('button', { name: `Open ${ws.name}` }));
    expect(screen.getByText('opened workspace')).toBeTruthy();
  });

  it('puts Remove in a named overflow menu instead of a hover-only icon, without opening the card', () => {
    const onDelete = renderCard();
    expect(screen.queryByRole('button', { name: 'Remove workspace' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${ws.name}` }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from list' }));
    expect(onDelete).toHaveBeenCalledOnce();
    expect(screen.queryByText('opened workspace')).toBeNull();
  });

  it('is a calm row: the colour is a small dot, never a coloured strip, and the date is shown', () => {
    renderCard();
    const dot = screen.getByTestId('workspace-color-dot');
    expect(dot.style.backgroundColor).toBe('rgb(239, 68, 68)');
    expect(dot.className).toContain('w-2');
    const row = dot.parentElement as HTMLElement;
    expect(row.className).not.toMatch(/rounded-t-xl|border-accent/);
    expect(screen.getByTitle(/^Last opened /)).toBeTruthy();
  });

  it('shows a short relative date, keeping the full one in the title (CODE-32)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T00:00:00Z'));
    renderCard();
    const date = screen.getByTitle(/^Last opened /);
    expect(date.textContent).toContain('2d ago');
    expect(date.textContent).not.toMatch(/2026/);
    vi.useRealTimers();
  });
});
