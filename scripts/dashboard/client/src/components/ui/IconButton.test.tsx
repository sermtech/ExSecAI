// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Settings } from 'lucide-react';
import { createRef } from 'react';
import { IconButton } from './IconButton';

afterEach(cleanup);

const cls = (el: HTMLElement) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('IconButton', () => {
  it('takes its accessible name and title from label', () => {
    render(<IconButton icon={Settings} label="Open settings" />);
    const b = screen.getByRole('button', { name: 'Open settings' });
    expect(b.getAttribute('title')).toBe('Open settings');
    expect(b.getAttribute('type')).toBe('button');
  });

  it('defaults to ghost md: 32 with a mouse, 44x44 with a finger', () => {
    render(<IconButton icon={Settings} label="x" />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([
      'w-8', 'h-8', 'coarse:min-w-11', 'coarse:min-h-11', 'text-fg-2', 'hover:text-fg',
    ]));
  });

  it('sm is 28 with a mouse and still 44x44 with a finger', () => {
    render(<IconButton icon={Settings} label="x" size="sm" />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining(['w-7', 'h-7', 'coarse:min-w-11', 'coarse:min-h-11']));
  });

  it.each([
    ['primary', ['bg-accent', 'text-on-accent']],
    ['secondary', ['bg-surface', 'text-fg', 'border-line-strong']],
    ['ghost', ['text-fg-2', 'border-transparent']],
  ] as const)('variant %s', (variant, expected) => {
    render(<IconButton icon={Settings} label="x" variant={variant} />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([...expected]));
  });

  it('renders an auto-sized hidden icon', () => {
    const { container } = render(<IconButton icon={Settings} label="x" />);
    const s = container.querySelector('svg');
    expect(s?.getAttribute('aria-hidden')).toBe('true');
    expect(s?.getAttribute('class')).toContain('coarse:w-5');
  });

  it('has no aria-pressed unless pressed is given', () => {
    render(<IconButton icon={Settings} label="x" />);
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBeNull();
  });

  it('pressed=true sets aria-pressed and the pressed look', () => {
    render(<IconButton icon={Settings} label="x" pressed />);
    const b = screen.getByRole('button');
    expect(b.getAttribute('aria-pressed')).toBe('true');
    expect(cls(b)).toEqual(expect.arrayContaining(['bg-surface-2', 'text-fg', 'border-line-strong']));
  });

  it('pressed=false sets aria-pressed=false without the pressed look', () => {
    render(<IconButton icon={Settings} label="x" pressed={false} />);
    const b = screen.getByRole('button');
    expect(b.getAttribute('aria-pressed')).toBe('false');
    expect(cls(b)).not.toContain('bg-surface-2');
  });

  it('a caller aria-pressed without pressed is kept, not erased', () => {
    render(<IconButton icon={Settings} label="x" aria-pressed={true} />);
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true');
  });

  it('badge adds an aria-hidden accent dot top-right', () => {
    const { container } = render(<IconButton icon={Settings} label="x" badge />);
    const dot = container.querySelector('span[aria-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(cls(dot as HTMLElement)).toEqual(expect.arrayContaining(['absolute', 'top-1', 'right-1', 'bg-accent', 'w-1.5', 'h-1.5', 'rounded-full']));
  });

  it('no badge, no dot', () => {
    const { container } = render(<IconButton icon={Settings} label="x" />);
    expect(container.querySelector('span[aria-hidden="true"]')).toBeNull();
  });

  it('shares focus, press, disabled and hit-layer classes with Button', () => {
    render(<IconButton icon={Settings} label="x" />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([
      'focus-visible:outline-2', 'focus-visible:outline-accent', 'transition-press', 'active:scale-[0.97]',
      'disabled:opacity-50', 'disabled:cursor-not-allowed', 'relative', 'before:absolute', 'before:-inset-px',
    ]));
  });

  it('click fires, and does not when disabled; merges className last; forwards ref', () => {
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    const { rerender } = render(<IconButton ref={ref} icon={Settings} label="x" onClick={onClick} className="zz" />);
    const b = screen.getByRole('button');
    expect(ref.current).toBe(b);
    expect(cls(b)[cls(b).length - 1]).toBe('zz');
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<IconButton icon={Settings} label="x" onClick={onClick} disabled />);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
