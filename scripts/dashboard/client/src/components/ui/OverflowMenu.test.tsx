// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MoreHorizontal, RotateCw, Trash2 } from 'lucide-react';
import { OverflowMenu } from './OverflowMenu';

afterEach(cleanup);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
const open = (name = 'svc') => fireEvent.click(screen.getByRole('button', { name: `More actions for ${name}` }));

describe('OverflowMenu', () => {
  it('names the trigger and the menu after the item', () => {
    render(<OverflowMenu label="svc" actions={[{ label: 'Restart', onSelect: () => {} }]} />);
    open();
    expect(screen.getByRole('menu', { name: 'Actions for svc' })).toBeTruthy();
  });

  it('renders nothing when there are no actions', () => {
    const { container } = render(<OverflowMenu label="svc" actions={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('trigger is an IconButton: md by default, sm on request, 44px on a finger', () => {
    render(<OverflowMenu label="a" actions={[{ label: 'X', onSelect: () => {} }]} />);
    render(<OverflowMenu label="b" size="sm" actions={[{ label: 'X', onSelect: () => {} }]} />);
    expect(cls(screen.getByRole('button', { name: 'More actions for a' }))).toEqual(expect.arrayContaining(['w-8', 'h-8', 'coarse:min-w-11', 'coarse:min-h-11']));
    expect(cls(screen.getByRole('button', { name: 'More actions for b' }))).toEqual(expect.arrayContaining(['w-7', 'h-7', 'coarse:min-w-11', 'coarse:min-h-11']));
  });

  it('dense trigger keeps desktop size on a finger (DENSE_HIT) and still opens the menu', () => {
    render(<OverflowMenu label="svc" dense actions={[{ label: 'Restart', onSelect: () => {} }]} />);
    const c = cls(screen.getByRole('button', { name: 'More actions for svc' }));
    expect(c).toEqual(expect.arrayContaining(['before:-inset-1', 'w-6', 'h-6']));
    expect(c).not.toContain('coarse:min-h-11');
    open();
    expect(screen.getByRole('menu', { name: 'Actions for svc' })).toBeTruthy();
  });

  it('lists actions in order, fires onSelect once, and closes', () => {
    const onSelect = vi.fn();
    render(<OverflowMenu label="svc" actions={[{ label: 'Restart', icon: RotateCw, onSelect }, { label: 'Logs', onSelect: () => {} }]} />);
    expect(screen.queryByRole('menu')).toBeNull();
    open();
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(i => i.textContent?.trim())).toEqual(['Restart', 'Logs']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restart' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('menu rows are 32px with a mouse and 44px on a finger', () => {
    render(<OverflowMenu label="svc" actions={[{ label: 'Restart', onSelect: () => {} }]} />);
    open();
    expect(cls(screen.getByRole('menuitem', { name: 'Restart' }))).toEqual(expect.arrayContaining(['min-h-8', 'coarse:min-h-11']));
  });

  it('marks a danger action text-err and the rest text-fg', () => {
    render(<OverflowMenu label="svc" actions={[{ label: 'Edit', onSelect: () => {} }, { label: 'Delete', icon: Trash2, onSelect: () => {}, danger: true }]} />);
    open();
    expect(cls(screen.getByRole('menuitem', { name: 'Delete' }))).toContain('text-err');
    expect(cls(screen.getByRole('menuitem', { name: 'Edit' }))).toContain('text-fg');
  });

  it('does not fire a disabled action', () => {
    const onSelect = vi.fn();
    render(<OverflowMenu label="svc" actions={[{ label: 'Edit', onSelect, disabled: true }]} />);
    open();
    const item = screen.getByText('Edit').closest('button') as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('passes panelClassName to the panel and accepts another glyph', () => {
    const { container } = render(<OverflowMenu label="svc" icon={MoreHorizontal} panelClassName="w-52" actions={[{ label: 'X', onSelect: () => {} }]} />);
    expect(container.querySelector('svg.lucide-ellipsis, svg.lucide-more-horizontal')).not.toBeNull();
    open();
    expect(cls(screen.getByRole('menu'))).toContain('w-52');
  });
});
