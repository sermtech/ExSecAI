// @vitest-environment jsdom
/**
 * /memory header: Search | Files | Graph tabs (calm redesign, 2026-10-27). They are
 * 44px tall on a finger (design Rule H2), keep their tab semantics and remember
 * the choice; a Search hit opens where it lives.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../components/graph/MemoryFilesView', () => ({ default: () => <div>files view</div> }));
vi.mock('../components/graph/MemoryGraphView', () => ({
  default: ({ initialSelectedId }: { initialSelectedId?: string | null }) => <div>graph view {initialSelectedId ?? 'none'}</div>,
}));
vi.mock('../components/graph/MemorySearchView', () => ({
  default: ({ onOpenEntity, onOpenFile }: { onOpenEntity: (id: string) => void; onOpenFile: (k: string) => void }) => (
    <div>
      search view
      <button onClick={() => onOpenEntity('e2')}>open entity</button>
      <button onClick={() => onOpenFile('SOUL.md')}>open file</button>
    </div>
  ),
}));
vi.mock('../components/MemorySyncControl', () => ({ MemorySyncBadge: () => null }));

import MemoryPage from './MemoryPage';

afterEach(() => { cleanup(); localStorage.clear(); });
const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('MemoryPage view tabs', () => {
  it('are 44px tall on touch', () => {
    render(<MemoryPage />);
    for (const name of ['Search', 'Files', 'Graph']) {
      expect(cls(screen.getByRole('tab', { name }))).toEqual(expect.arrayContaining(['coarse:min-h-11']));
    }
  });

  it('default to Files, switch the panel and remember the choice', async () => {
    render(<MemoryPage />);
    expect(screen.getByRole('tab', { name: 'Files' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Graph' }));
    expect(await screen.findByText('graph view none')).toBeTruthy();
    expect(localStorage.getItem('memory.viewMode')).toBe('graph');
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    expect(screen.getByText('search view')).toBeTruthy();
    expect(localStorage.getItem('memory.viewMode')).toBe('search');
  });

  it('a Search hit on an entity opens it in the Graph', async () => {
    localStorage.setItem('memory.viewMode', 'search');
    render(<MemoryPage />);
    fireEvent.click(screen.getByRole('button', { name: 'open entity' }));
    expect(await screen.findByText('graph view e2')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Graph' }).getAttribute('aria-selected')).toBe('true');
  });

  it('a Search hit on a file opens it in Files', () => {
    localStorage.setItem('memory.viewMode', 'search');
    render(<MemoryPage />);
    fireEvent.click(screen.getByRole('button', { name: 'open file' }));
    expect(screen.getByText('files view')).toBeTruthy();
    expect(localStorage.getItem('memory.activeTab')).toBe('SOUL.md');
  });
});
