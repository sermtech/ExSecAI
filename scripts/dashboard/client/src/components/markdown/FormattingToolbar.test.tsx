// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { FormattingToolbar, ROW_ONLY_CLASS } from './FormattingToolbar';
import type { ActiveFormat, FormatCommand } from '../../lib/markdown-commands';

beforeAll(() => {
  // jsdom has no matchMedia; DropdownMenu asks for reduced motion and pointer type.
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduce'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

function setup(over: Partial<React.ComponentProps<typeof FormattingToolbar>> = {}) {
  const onCommand = vi.fn<(c: FormatCommand) => void>();
  const utils = render(
    <FormattingToolbar active={new Set<ActiveFormat>()} onCommand={onCommand} {...over} />,
  );
  return { onCommand, ...utils };
}
const names = () => within(screen.getByRole('toolbar', { name: 'Formatting' }))
  .getAllByRole('button').map(b => b.getAttribute('aria-label'));
const openMenu = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const menuItems = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map(b => b.textContent);

describe('FormattingToolbar', () => {
  it('renders the desktop set in order', () => {
    setup();
    expect(names()).toEqual([
      'Bold (Ctrl+B)', 'Italic (Ctrl+I)', 'Heading', 'Bulleted list', 'Task', 'Link',
      'Highlight (Ctrl+Shift+H)', 'More formatting',
    ]);
  });

  /*
   * The row decides what fits with a CONTAINER query on its own width (Rule A3:
   * the docked chat and the sidebar make the viewport lie), so jsdom cannot
   * shrink it. These tests check the classes, then simulate the narrow row by
   * hiding the row-only buttons the way the CSS would.
   */
  it('marks exactly the desktop-only buttons as row-only', () => {
    const { container } = setup({ trailing: <span data-row-only className={ROW_ONLY_CLASS}>modes</span> });
    const rowOnly = [...container.querySelectorAll('[data-row-only]')];
    for (const el of rowOnly) expect(el.className).toContain(ROW_ONLY_CLASS);
    const labels = rowOnly.flatMap(el => [...el.querySelectorAll('button')].map(b => b.getAttribute('aria-label')));
    expect(labels).toEqual(['Bulleted list', 'Link']);
  });

  it('when the row is narrow, More takes the hidden buttons and the extras', () => {
    const extra = vi.fn();
    const { container } = setup({ moreExtras: [{ label: 'Edit as source', onSelect: extra }] });
    for (const el of container.querySelectorAll<HTMLElement>('[data-row-only]')) el.style.display = 'none';
    openMenu('More formatting');
    const items = menuItems();
    expect(items.slice(0, 3)).toEqual(['Bulleted list', 'Link', expect.stringContaining('Strikethrough')]);
    expect(items[items.length - 1]).toBe('Edit as source');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit as source' }));
    expect(extra).toHaveBeenCalledTimes(1);
  });

  it('desktop More holds the rest, then the callouts', () => {
    setup();
    openMenu('More formatting');
    expect(menuItems()).toEqual([
      expect.stringContaining('Strikethrough'), 'Numbered list', 'Quote', 'Inline code', 'Code block',
      'Horizontal rule', 'Callout: Note', 'Callout: Tip', 'Callout: Important', 'Callout: Warning', 'Callout: Caution',
    ]);
    expect(screen.getByRole('menuitem', { name: /Strikethrough \(Ctrl\+Shift\+X\)/ })).toBeTruthy();
  });

  it('buttons call onCommand with the right command', () => {
    const { onCommand } = setup();
    const click = (n: string) => fireEvent.click(screen.getByRole('button', { name: n }));
    click('Bold (Ctrl+B)');
    click('Italic (Ctrl+I)');
    click('Bulleted list');
    click('Task');
    click('Link');
    click('Highlight (Ctrl+Shift+H)');
    expect(onCommand.mock.calls.map(c => c[0])).toEqual([
      { kind: 'inline', mark: 'bold' }, { kind: 'inline', mark: 'italic' },
      { kind: 'line', line: 'bullet' }, { kind: 'line', line: 'task' },
      { kind: 'link' }, { kind: 'inline', mark: 'highlight' },
    ]);
  });

  it('Heading menu items map to heading levels', () => {
    const { onCommand } = setup();
    const expected: [string, 0 | 1 | 2 | 3][] = [
      ['Heading 1', 1], ['Heading 2', 2], ['Heading 3', 3], ['Normal text', 0],
    ];
    for (const [label, level] of expected) {
      openMenu('Heading');
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      expect(onCommand).toHaveBeenLastCalledWith({ kind: 'heading', level });
      expect(screen.queryByRole('menu')).toBeNull();
    }
  });

  it('More menu items map to commands', () => {
    const { onCommand } = setup();
    const rows: [RegExp | string, FormatCommand][] = [
      [/^Strikethrough/, { kind: 'inline', mark: 'strike' }],
      ['Numbered list', { kind: 'line', line: 'number' }],
      ['Quote', { kind: 'line', line: 'quote' }],
      ['Inline code', { kind: 'inline', mark: 'code' }],
      ['Code block', { kind: 'codeBlock' }],
      ['Horizontal rule', { kind: 'rule' }],
      ['Callout: Note', { kind: 'callout', type: 'NOTE' }],
      ['Callout: Tip', { kind: 'callout', type: 'TIP' }],
      ['Callout: Important', { kind: 'callout', type: 'IMPORTANT' }],
      ['Callout: Warning', { kind: 'callout', type: 'WARNING' }],
      ['Callout: Caution', { kind: 'callout', type: 'CAUTION' }],
    ];
    for (const [label, cmd] of rows) {
      openMenu('More formatting');
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      expect(onCommand).toHaveBeenLastCalledWith(cmd);
    }
  });

  it('a wide row keeps the extras out of More', () => {
    setup({ moreExtras: [{ label: 'Edit as source', onSelect: vi.fn() }] });
    openMenu('More formatting');
    expect(menuItems()).not.toContain('Edit as source');
    expect(menuItems()).not.toContain('Bulleted list');
  });

  it('narrow More runs Bulleted list and Link', () => {
    const { onCommand, container } = setup();
    for (const el of container.querySelectorAll<HTMLElement>('[data-row-only]')) el.style.display = 'none';
    openMenu('More formatting');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bulleted list' }));
    expect(onCommand).toHaveBeenLastCalledWith({ kind: 'line', line: 'bullet' });
    openMenu('More formatting');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Link' }));
    expect(onCommand).toHaveBeenLastCalledWith({ kind: 'link' });
  });

  it('pressed reflects active', () => {
    setup({ active: new Set<ActiveFormat>(['bold', 'task', 'h2']) });
    const pressed = (n: string) => screen.getByRole('button', { name: n }).getAttribute('aria-pressed');
    expect(pressed('Bold (Ctrl+B)')).toBe('true');
    expect(pressed('Task')).toBe('true');
    expect(pressed('Heading')).toBe('true');
    expect(pressed('Italic (Ctrl+I)')).toBe('false');
    expect(pressed('Bulleted list')).toBe('false');
    expect(pressed('Highlight (Ctrl+Shift+H)')).toBe('false');
  });

  it('keeps the editor focused: mousedown on a button is default-prevented', () => {
    setup();
    for (const b of within(screen.getByRole('toolbar')).getAllByRole('button')) {
      expect(fireEvent.mouseDown(b)).toBe(false);
      expect(fireEvent.pointerDown(b)).toBe(false);
    }
  });

  it('renders trailing at the right end', () => {
    setup({ trailing: <button type="button">Save</button> });
    const bar = screen.getByRole('toolbar', { name: 'Formatting' });
    expect(bar.lastElementChild?.textContent).toBe('Save');
  });
});
