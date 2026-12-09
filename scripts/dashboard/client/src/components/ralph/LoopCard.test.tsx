// @vitest-environment jsdom
/**
 * BUILD-37 (calm redesign UI test, 2026-10-27): each card drew TWO progress
 * bars, a full-width track plus a short one beside the "1/4" count. One bar,
 * named, with the count as words beside it.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { LoopCard } from './LoopCard';
import type { RalphLoop } from '../../lib/types';

vi.mock('../../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat: vi.fn() }) }));
afterEach(cleanup);

const loop = { id: 'l1', name: 'Alpha', directory: 'E:/x', agent: 'pi', status: 'idle', mode: 'prd', storiesDone: 1, storiesTotal: 4, lastRunAt: null } as unknown as RalphLoop;

describe('LoopCard', () => {
  it('draws exactly one progress bar, with its value', () => {
    const { container } = render(<LoopCard loop={loop} onSelect={() => {}} onStart={() => {}} onStop={() => {}} />);
    const bars = screen.getAllByRole('progressbar');
    expect(bars.length).toBe(1);
    expect(bars[0].getAttribute('aria-valuenow')).toBe('25');
    expect(container.textContent).toContain('1/4');
  });
});
