// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { SSEStatusDot } from './SSEStatusDot';

afterEach(cleanup);

/*
 * TASKS-16 / BUILD-35 / A-114 (2026-10-27): the stream state was a colour-only
 * dot with its meaning in a tooltip, which a finger cannot reach and colour
 * alone cannot carry (C3: icon + word). It now prints the word beside it.
 */
describe('SSEStatusDot says its state in words', () => {
  it('Live when connected and fresh', () => {
    const { container } = render(<SSEStatusDot connected lastUpdate={Date.now()} />);
    expect(container.textContent).toBe('Live');
  });

  it('Idle when connected but nothing arrived for a while', () => {
    const { container } = render(<SSEStatusDot connected lastUpdate={Date.now() - 10 * 60_000} />);
    expect(container.textContent).toBe('Idle');
  });

  it('Reconnecting when the stream dropped', () => {
    const { container } = render(<SSEStatusDot connected={false} lastUpdate={0} />);
    expect(container.textContent).toBe('Reconnecting');
  });

  it('the word is muted text, the dot is decoration and does not pulse', () => {
    const { container } = render(<SSEStatusDot connected lastUpdate={Date.now()} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain('text-fg-muted');
    const dot = root.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(dot).not.toBeNull();
    expect(dot.className).not.toMatch(/animate-/);
    expect(root.getAttribute('title')).toMatch(/^Live/);
  });
});
