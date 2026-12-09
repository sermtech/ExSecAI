// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import TerminalCloseButton from './TerminalCloseButton';

afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('TerminalCloseButton', () => {
  it('is 44px with a square hit layer on a finger, no retired touch-compact-sm', () => {
    render(<TerminalCloseButton name="build" onClose={() => {}} />);
    const b = screen.getByRole('button', { name: 'Close terminal build' });
    expect(cls(b)).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11', 'before:-inset-px']));
    expect(cls(b)).not.toContain('touch-compact-sm');
  });

  it('is hidden at rest only for a fine pointer (always visible on touch)', () => {
    render(<TerminalCloseButton name="build" onClose={() => {}} />);
    const c = cls(screen.getByRole('button'));
    expect(c).not.toContain('opacity-0');
    expect(c).not.toContain('group-hover:opacity-100');
    expect(c).toEqual(expect.arrayContaining(['fine:opacity-0', 'fine:group-hover:opacity-100']));
  });

  it('closes without bubbling to the row', () => {
    const onClose = vi.fn();
    const onRow = vi.fn();
    render(<div onClick={onRow}><TerminalCloseButton name="build" onClose={onClose} /></div>);
    fireEvent.click(screen.getByRole('button'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRow).not.toHaveBeenCalled();
  });
});

describe('TerminalCloseButton dense (the chat navigator rows only)', () => {
  it('keeps its own size on touch with a 26px tap layer', () => {
    render(<TerminalCloseButton name="build" onClose={() => {}} dense />);
    const c = cls(screen.getByRole('button', { name: 'Close terminal build' }));
    expect(c).not.toContain('coarse:min-h-11');
    expect(c).toEqual(expect.arrayContaining(['relative', 'before:absolute', 'before:-inset-1', 'fine:opacity-0']));
  });
});
