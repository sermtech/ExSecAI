// @vitest-environment jsdom
/**
 * The knowledge-graph toolbar. GAP FIXED (C-324, D-066): "Show superseded" was
 * reachable only from the phone overflow menu; the desktop toolbar now carries
 * it too, as a real toggle (aria-pressed).
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const mobile = vi.hoisted(() => ({ on: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.on, useIsCompact: () => mobile.on }));

import GraphToolbar from './GraphToolbar';

beforeAll(() => {
  // jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); mobile.on = false; });

function renderToolbar(over: Partial<Parameters<typeof GraphToolbar>[0]> = {}) {
  const props = {
    searchQuery: '',
    onSearchChange: vi.fn(),
    minMentionCount: 2,
    onMinMentionCountChange: vi.fn(),
    activeTypes: new Set<string>(),
    onTypeToggle: vi.fn(),
    onResetLayout: vi.fn(),
    onReload: vi.fn(),
    onExport: vi.fn(),
    isLoading: false,
    availableTypes: new Set(['person', 'topic']),
    colorMode: 'type' as const,
    onColorModeChange: vi.fn(),
    showOrphans: false,
    onToggleOrphans: vi.fn(),
    showSuperseded: true,
    onToggleSuperseded: vi.fn(),
    onInsights: vi.fn(),
    ...over,
  };
  render(<GraphToolbar {...props} />);
  return props;
}

describe('GraphToolbar -- desktop', () => {
  it('carries a Show superseded toggle that reflects and flips the state', () => {
    const props = renderToolbar({ showSuperseded: true });
    const toggle = screen.getByRole('button', { name: 'Show superseded' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(props.onToggleSuperseded).toHaveBeenCalledTimes(1);
  });

  it('reads not pressed when superseded nodes are hidden', () => {
    renderToolbar({ showSuperseded: false });
    expect(screen.getByRole('button', { name: 'Show superseded' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps Orphans a toggle and the colour mode a radio pair', () => {
    const props = renderToolbar({ showOrphans: true });
    expect(screen.getByRole('button', { name: 'Orphans' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Community' }));
    expect(props.onColorModeChange).toHaveBeenCalledWith('community');
  });

  it('keeps layout, reload and export behind the overflow menu', () => {
    const props = renderToolbar();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for knowledge graph' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Re-run layout' }));
    expect(props.onResetLayout).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for knowledge graph' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload graph data' }));
    expect(props.onReload).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for knowledge graph' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export graph as PNG' }));
    expect(props.onExport).toHaveBeenCalled();
  });
});

describe('GraphToolbar -- phone', () => {
  it('keeps Show/Hide superseded in the actions menu', () => {
    mobile.on = true;
    const props = renderToolbar({ showSuperseded: true });
    fireEvent.click(screen.getByRole('button', { name: 'More graph actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide superseded' }));
    expect(props.onToggleSuperseded).toHaveBeenCalledTimes(1);
  });
});

describe('GraphToolbar -- phone layout (LIBB-05)', () => {
  it('puts the filters in a sheet, so the toolbar is one row', () => {
    mobile.on = true;
    const props = renderToolbar({ minMentionCount: 3 });
    // Not inline on a phone
    expect(screen.queryByRole('slider', { name: 'Minimum mention count' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    const sheet = screen.getByRole('dialog', { name: 'Graph filters' });
    expect(sheet).toBeTruthy();
    fireEvent.change(screen.getByRole('slider', { name: 'Minimum mention count' }), { target: { value: '5' } });
    expect(props.onMinMentionCountChange).toHaveBeenCalledWith(5);
    fireEvent.click(screen.getByRole('option', { name: /topic/i }));
    expect(props.onTypeToggle).toHaveBeenCalledWith('topic');
  });
});

describe('GraphToolbar -- search failure (LIBB-04)', () => {
  it('says the search failed and offers Retry instead of showing nothing', () => {
    const onRetrySearch = vi.fn();
    renderToolbar({ searchQuery: 'Explorer', searchError: 'boom (HTTP 500)', onRetrySearch });
    expect(screen.getByRole('alert').textContent).toMatch(/Search failed.*boom/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry search' }));
    expect(onRetrySearch).toHaveBeenCalled();
  });
});

describe('GraphToolbar -- Types lists every present type (LIBB-16)', () => {
  it('includes unknown and types outside the built-in palette', () => {
    renderToolbar({ availableTypes: new Set(['person', 'unknown', 'ministry']) });
    fireEvent.click(screen.getByRole('button', { name: 'Filter by entity type' }));
    for (const t of ['person', 'unknown', 'ministry']) {
      expect(screen.getByRole('option', { name: new RegExp(t, 'i') })).toBeTruthy();
    }
  });
});
