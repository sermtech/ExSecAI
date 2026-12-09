// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NeedsYouLine from './NeedsYouLine';

afterEach(() => cleanup());

const needs = vi.hoisted(() => ({ value: { count: 0, state: 'ready' } as { count: number; state: string } }));
vi.mock('../../home/useNeedsYou', () => ({ useNeedsYou: () => needs.value }));

const show = () => render(<MemoryRouter><NeedsYouLine /></MemoryRouter>);

describe('NeedsYouLine', () => {
  it('says how many tasks and threads need the owner and links to the bench', () => {
    needs.value = { count: 10, state: 'ready' };
    show();
    expect(screen.getByText(/10 tasks and threads need you/)).toBeTruthy();
    const link = screen.getByRole('link', { name: /Open the bench/ });
    expect(link.getAttribute('href')).toBe('/bench');
    expect(link.className).toContain('coarse:min-h-11');
  });

  it('is singular for one', () => {
    needs.value = { count: 1, state: 'ready' };
    show();
    expect(screen.getByText(/1 task or thread needs you/)).toBeTruthy();
  });

  it('is hidden at zero, and while the sources have not answered or failed (no zero it does not know)', () => {
    for (const v of [{ count: 0, state: 'ready' }, { count: 3, state: 'loading' }, { count: 3, state: 'failed' }]) {
      needs.value = v;
      const { container } = show();
      expect(container.textContent).toBe('');
      cleanup();
    }
  });
});
