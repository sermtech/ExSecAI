// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import RevealButton from './RevealButton';

vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../lib/api/system', () => ({ revealPath: vi.fn(), revealOutputs: vi.fn() }));

afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('RevealButton default look', () => {
  it('is 44x44 on a finger with a square hit layer, not the retired touch-compact-sm', () => {
    render(<RevealButton endpoint="/files/reveal" path="" />);
    const c = cls(screen.getByRole('button'));
    expect(c).not.toContain('touch-compact-sm');
    expect(c).toEqual(expect.arrayContaining(['coarse:min-h-11', 'coarse:min-w-11', 'before:absolute', 'before:-inset-px']));
  });

  it('a caller className still replaces the default', () => {
    render(<RevealButton endpoint="/files/reveal" path="" className="mine" />);
    expect(screen.getByRole('button').getAttribute('class')).toBe('mine');
  });
});
