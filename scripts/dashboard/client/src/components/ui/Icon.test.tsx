// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { Check } from 'lucide-react';
import { Icon } from './Icon';

afterEach(cleanup);

function svg(container: HTMLElement): SVGElement {
  const el = container.querySelector('svg');
  if (!el) throw new Error('no svg rendered');
  return el;
}

describe('Icon', () => {
  it('is hidden from assistive technology without a label', () => {
    const { container } = render(<Icon icon={Check} />);
    expect(svg(container).getAttribute('aria-hidden')).toBe('true');
    expect(svg(container).getAttribute('role')).toBeNull();
  });

  it('is an image with an accessible name when labelled', () => {
    render(<Icon icon={Check} label="Saved" />);
    const img = screen.getByRole('img', { name: 'Saved' });
    expect(img.getAttribute('aria-hidden')).toBeNull();
  });

  it.each([
    ['xs', 'w-3', 'h-3'],
    ['sm', 'w-4', 'h-4'],
    ['md', 'w-5', 'h-5'],
    ['lg', 'w-6', 'h-6'],
  ] as const)('size %s maps to %s %s and never has coarse classes', (size, w, h) => {
    const { container } = render(<Icon icon={Check} size={size} />);
    const cls = svg(container).getAttribute('class') ?? '';
    expect(cls).toContain(w);
    expect(cls).toContain(h);
    expect(cls).not.toContain('coarse:');
  });

  it('auto is 16 with a mouse and 20 with a finger', () => {
    const { container } = render(<Icon icon={Check} />);
    const cls = svg(container).getAttribute('class') ?? '';
    for (const c of ['w-4', 'h-4', 'coarse:w-5', 'coarse:h-5']) expect(cls).toContain(c);
  });

  it('uses stroke 2, except lg which uses 1.75', () => {
    const a = render(<Icon icon={Check} size="md" />);
    expect(svg(a.container).getAttribute('stroke-width')).toBe('2');
    cleanup();
    const b = render(<Icon icon={Check} size="lg" />);
    expect(svg(b.container).getAttribute('stroke-width')).toBe('1.75');
  });

  it('always shrink-0 and appends a caller className', () => {
    const { container } = render(<Icon icon={Check} className="text-accent" />);
    const cls = svg(container).getAttribute('class') ?? '';
    expect(cls).toContain('shrink-0');
    expect(cls.endsWith('text-accent')).toBe(true);
  });
});
