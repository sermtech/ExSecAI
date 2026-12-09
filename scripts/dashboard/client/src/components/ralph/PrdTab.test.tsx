// @vitest-environment jsdom
/**
 * BUILD-19 (calm redesign UI test, 2026-10-27): a one-story PRD read "1 stories".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

const { prd } = vi.hoisted(() => ({ prd: { content: '', stories: [] as unknown[] } }));
vi.mock('../../hooks/useRalphLoops', () => ({
  useRalphLoopPrd: () => ({ data: prd }),
  useUpdateRalphLoopPrd: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../markdown/MarkdownEditor', () => ({ default: () => <div /> }));

import { PrdTab } from './PrdTab';

afterEach(cleanup);

const story = (id: string, complete: boolean) => ({ id, title: id, priority: 1, complete, checkboxes: [] });

describe('PrdTab story count', () => {
  it('says "1 story" for one', () => {
    prd.stories = [story('US-001', false)];
    const { container } = render(<PrdTab loopId="l1" />);
    expect(container.textContent).toContain('1 story - 0 complete');
  });

  it('says "2 stories" for two', () => {
    prd.stories = [story('US-001', true), story('US-002', false)];
    const { container } = render(<PrdTab loopId="l1" />);
    expect(container.textContent).toContain('2 stories - 1 complete');
  });
});
