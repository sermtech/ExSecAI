// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Check } from 'lucide-react';
import { createRef } from 'react';
import { Button } from './Button';

afterEach(cleanup);

const cls = (el: HTMLElement) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('Button', () => {
  it('defaults to type=button, secondary, md', () => {
    render(<Button>Go</Button>);
    const b = screen.getByRole('button', { name: 'Go' });
    expect(b.getAttribute('type')).toBe('button');
    expect(cls(b)).toEqual(expect.arrayContaining(['bg-surface', 'text-fg', 'border-line-strong', 'h-8', 'px-3']));
  });

  it('honours an explicit type', () => {
    render(<Button type="submit">Go</Button>);
    expect(screen.getByRole('button').getAttribute('type')).toBe('submit');
  });

  it.each([
    ['primary', ['bg-accent', 'text-on-accent']],
    ['secondary', ['bg-surface', 'text-fg', 'border-line-strong']],
    ['ghost', ['text-fg-2', 'hover:text-fg', 'border-transparent']],
    ['danger', ['text-err', 'border-err/45', 'hover:bg-err/10']],
  ] as const)('variant %s carries its classes', (variant, expected) => {
    render(<Button variant={variant}>x</Button>);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([...expected]));
  });

  it('non-bordered variants carry a transparent border so heights match', () => {
    for (const v of ['primary', 'ghost'] as const) {
      render(<Button variant={v}>x</Button>);
      const c = cls(screen.getByRole('button'));
      expect(c).toContain('border');
      expect(c).toContain('border-transparent');
      cleanup();
    }
  });

  it.each([
    ['sm', 'h-7', 'px-2.5'],
    ['md', 'h-8', 'px-3'],
    ['lg', 'h-10', 'px-4'],
  ] as const)('size %s is %s %s with a mouse and 44 tall with a finger', (size, h, px) => {
    render(<Button size={size}>x</Button>);
    const c = cls(screen.getByRole('button'));
    expect(c).toEqual(expect.arrayContaining([h, px, 'coarse:min-h-11', 'text-body', 'coarse:text-note']));
  });

  it('has focus ring, press feedback and the WebKit hit layer', () => {
    render(<Button>x</Button>);
    const c = cls(screen.getByRole('button'));
    expect(c).toEqual(expect.arrayContaining([
      'focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-accent',
      'transition-press', 'active:scale-[0.97]',
      'relative', 'before:absolute', "before:content-['']", 'before:-inset-px',
    ]));
    expect(c).not.toContain('transition-transform');
  });

  it('disabled dims, blocks clicks and drops the press scale', () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>x</Button>);
    const b = screen.getByRole('button') as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(cls(b)).toEqual(expect.arrayContaining(['disabled:opacity-50', 'disabled:cursor-not-allowed', 'disabled:active:scale-100']));
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('click fires when enabled', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>x</Button>);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('loading disables, sets aria-busy, spins, and keeps the label', () => {
    const onClick = vi.fn();
    const { container } = render(<Button loading icon={Check} onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('svg.animate-spin')).not.toBeNull();
    expect(container.querySelectorAll('svg')).toHaveLength(1);
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('loading with no leading icon still shows a spinner', () => {
    const { container } = render(<Button loading>Save</Button>);
    expect(container.querySelector('svg.animate-spin')).not.toBeNull();
  });

  it('not loading has no aria-busy and no spinner', () => {
    const { container } = render(<Button icon={Check}>Save</Button>);
    expect(screen.getByRole('button').getAttribute('aria-busy')).toBeNull();
    expect(container.querySelector('.animate-spin')).toBeNull();
    expect(container.querySelectorAll('svg')).toHaveLength(1);
  });

  it('renders leading and trailing icons through auto-sized Icon', () => {
    const { container } = render(<Button icon={Check} iconEnd={Check}>x</Button>);
    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(2);
    svgs.forEach((s) => expect(s.getAttribute('class')).toContain('coarse:w-5'));
  });

  it('fullWidth adds w-full justify-center', () => {
    render(<Button fullWidth>x</Button>);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining(['w-full', 'justify-center']));
  });

  it('merges a caller className last', () => {
    render(<Button className="my-extra">x</Button>);
    const c = cls(screen.getByRole('button'));
    expect(c[c.length - 1]).toBe('my-extra');
  });

  it('has no aria-pressed unless pressed is given', () => {
    render(<Button>x</Button>);
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBeNull();
  });

  it('pressed=true sets aria-pressed and the IconButton pressed look instead of the variant', () => {
    render(<Button pressed>x</Button>);
    const b = screen.getByRole('button');
    expect(b.getAttribute('aria-pressed')).toBe('true');
    const c = cls(b);
    expect(c).toEqual(expect.arrayContaining(['bg-surface-2', 'text-fg', 'border-line-strong', 'h-8', 'coarse:min-h-11']));
    expect(c).not.toContain('bg-surface');
  });

  it('pressed=false sets aria-pressed=false and keeps the variant look', () => {
    render(<Button pressed={false} variant="ghost">x</Button>);
    const b = screen.getByRole('button');
    expect(b.getAttribute('aria-pressed')).toBe('false');
    expect(cls(b)).toEqual(expect.arrayContaining(['text-fg-2', 'border-transparent']));
    expect(cls(b)).not.toContain('bg-accent/15');
  });

  it('a caller aria-pressed without pressed is kept, not erased', () => {
    render(<Button aria-pressed={true}>x</Button>);
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true');
  });

  it('forwards ref', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>x</Button>);
    expect(ref.current).toBe(screen.getByRole('button'));
  });
});
