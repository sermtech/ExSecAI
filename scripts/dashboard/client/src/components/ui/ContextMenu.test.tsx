// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import { Trash2 } from 'lucide-react';

import { ContextMenu, type ContextMenuItem } from './ContextMenu';

afterEach(cleanup);

function setup(build?: (mk: (key: string, extra?: Partial<ContextMenuItem>) => ContextMenuItem) => ContextMenuItem[], point = { x: 10, y: 10 }) {
  const opener = document.createElement('button');
  document.body.appendChild(opener);
  const calls: string[] = [];
  const onClose = vi.fn((returnFocus: boolean) => { calls.push(`close:${returnFocus}`); });
  const mk = (key: string, extra: Partial<ContextMenuItem> = {}): ContextMenuItem => ({
    key, label: key, onSelect: () => { calls.push(`select:${key}`); }, ...extra,
  });
  const items = build ? build(mk) : [mk('one'), mk('two'), mk('three')];
  render(<ContextMenu label="Things" heading="Things" anchor={{ opener, point }} items={items} onClose={onClose} />);
  return { calls, onClose, rows: () => screen.getAllByRole('menuitem'), menu: () => screen.getByRole('menu') };
}

describe('ContextMenu', () => {
  it('renders a labelled menu with its items and focuses the first', () => {
    const { rows, menu } = setup();
    expect(menu().getAttribute('aria-label')).toBe('Things');
    expect(rows().map((r) => r.textContent)).toEqual(['one', 'two', 'three']);
    expect(document.activeElement).toBe(rows()[0]);
  });

  it('moves focus with the arrows (wrapping), Home and End', () => {
    const { rows, menu } = setup();
    fireEvent.keyDown(menu(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.keyDown(menu(), { key: 'ArrowUp' });
    fireEvent.keyDown(menu(), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows()[2]);
    fireEvent.keyDown(menu(), { key: 'Home' });
    expect(document.activeElement).toBe(rows()[0]);
    fireEvent.keyDown(menu(), { key: 'End' });
    expect(document.activeElement).toBe(rows()[2]);
  });

  it('closes with returnFocus on Escape (default prevented) and on Tab', () => {
    const { onClose, menu } = setup();
    expect(fireEvent.keyDown(menu(), { key: 'Escape' })).toBe(false);
    fireEvent.keyDown(menu(), { key: 'Tab' });
    expect(onClose.mock.calls).toEqual([[true], [true]]);
  });

  it('closes without returning focus on a pointerdown outside, not inside', () => {
    const { onClose, menu } = setup();
    fireEvent.pointerDown(menu());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it('closes on a window resize', () => {
    const { onClose } = setup();
    fireEvent(window, new Event('resize'));
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it('closes, THEN selects, when an item is clicked', () => {
    const { calls, rows } = setup();
    fireEvent.click(rows()[1]);
    expect(calls).toEqual(['close:false', 'select:two']);
  });

  it('keeps a disabled item focusable, shows why, and never selects it', () => {
    const { calls, rows } = setup((mk) => [mk('a'), mk('b', { disabledWhy: 'Not now' })]);
    const b = rows()[1];
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.textContent).toContain('Not now');
    b.focus();
    expect(document.activeElement).toBe(b);
    fireEvent.click(b);
    expect(calls).toEqual([]);
  });

  it('draws a separator before an item and a danger item in the error colour', () => {
    const { menu, rows } = setup((mk) => [mk('a'), mk('del', { icon: Trash2, danger: true, separatorBefore: true })]);
    expect(menu().querySelectorAll('[role="separator"]').length).toBe(1);
    expect(rows()[1].className).toContain('text-err');
  });

  it('clamps a point past the window corner back inside it', () => {
    const { menu } = setup(undefined, { x: window.innerWidth + 500, y: window.innerHeight + 500 });
    // jsdom has no layout (offsetWidth/Height are 0), so the clamp is window size minus the 8px edge.
    expect(menu().style.left).toBe(`${window.innerWidth - 8}px`);
    expect(menu().style.top).toBe(`${window.innerHeight - 8}px`);
  });

  it('clamps a negative point to the 8px edge', () => {
    const { menu } = setup(undefined, { x: -50, y: -50 });
    expect(menu().style.left).toBe('8px');
    expect(menu().style.top).toBe('8px');
  });
});
