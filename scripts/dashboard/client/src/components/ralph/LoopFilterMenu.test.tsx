// @vitest-environment jsdom
/**
 * BUILD-02 (calm redesign UI test, 2026-10-27): the Filter popover rendered in
 * place, inside the sticky control bar, so the sticky table header painted over
 * it (a category could not be clicked), and Escape did not close it. It is now
 * the shared DropdownMenu: portalled to <body>, Escape closes it and gives focus
 * back to the Filter button.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { LoopFilterMenu } from './LoopFilterMenu';
import type { RalphLoop } from '../../lib/types';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduced-motion'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const loops = [{ category: 'Lecture' }, { category: 'lecture' }, { category: undefined }] as unknown as RalphLoop[];
const filters = { search: '', status: 'all', mode: 'all', categories: [] as string[] };

function setup() {
  const onChange = vi.fn();
  const { container } = render(<div data-testid="host"><LoopFilterMenu filters={filters} onChange={onChange} loops={loops} /></div>);
  fireEvent.click(screen.getByRole('button', { name: /Filter/ }));
  return { onChange, container };
}

describe('LoopFilterMenu', () => {
  it('renders its panel outside the page (portalled), above any sticky header', () => {
    const { container } = setup();
    const menu = screen.getByRole('menu');
    expect(container.contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
  });

  it('toggles a category without closing, so several can be picked', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^Lecture/ }));
    expect(onChange).toHaveBeenCalledWith({ ...filters, categories: ['Lecture'] });
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('closes on Escape and returns focus to the Filter button', () => {
    setup();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Filter/ }));
  });
});
