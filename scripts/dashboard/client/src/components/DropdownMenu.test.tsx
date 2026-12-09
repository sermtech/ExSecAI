// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { DropdownMenu } from './DropdownMenu';

/*
 * jsdom has no layout, so the geometry the menu reads is stubbed here: the
 * viewport is an iPhone-sized 393x659, the trigger's rect is whatever the test
 * sets, and the panel measures PANEL_W x PANEL_H.
 */
const PANEL_W = 176;
let panelH = 200;
let triggerRect = { left: 0, top: 0, right: 0, bottom: 0 };
let coarse = false;

function stubMedia() {
  window.matchMedia = ((query: string) => ({
    // A phone: primary pointer coarse and NOT fine. A desktop: the reverse.
    // Reduced motion is always on so the open spring is instant.
    matches: query.includes('reduce') ? true
      : query.includes('coarse') ? coarse
        : query.includes('fine') ? !coarse : false,
    media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  coarse = false;
  panelH = 200;
  stubMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 393 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 659 });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'menu' ? PANEL_W : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'menu' ? panelH : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.dropdownTrigger !== undefined) {
      const r = triggerRect;
      return { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r } as DOMRect;
    }
    return { left: 0, top: 0, right: 0, bottom: 0, x: 0, y: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Menu() {
  return (
    <DropdownMenu title="Actions for row">
      {close => (
        <>
          <button type="button" onClick={close}>Archive</button>
          <button type="button" onClick={close}>Delete</button>
        </>
      )}
    </DropdownMenu>
  );
}
const open = () => fireEvent.click(screen.getByTitle('Actions for row'));
const px = (v: string) => Number(v.replace('px', ''));

describe('DropdownMenu stays inside the viewport (TASKS-03, BUILD-03, LIBB-02)', () => {
  it('a trigger near the LEFT edge no longer pushes the panel off-screen', () => {
    // Measured on a phone: the panel opened at left -88px, clipping Archive and Delete.
    triggerRect = { left: 40, top: 100, right: 88, bottom: 132 };
    render(<Menu />);
    open();
    const panel = screen.getByRole('menu', { name: 'Actions for row' });
    const left = window.innerWidth - px(panel.style.right) - PANEL_W;
    expect(left).toBeGreaterThanOrEqual(8);
  });

  it('a trigger at the right keeps its right-edge alignment', () => {
    triggerRect = { left: 340, top: 100, right: 380, bottom: 132 };
    render(<Menu />);
    open();
    expect(px(screen.getByRole('menu').style.right)).toBe(393 - 380);
  });

  it('never wider than the viewport', () => {
    triggerRect = { left: 340, top: 100, right: 380, bottom: 132 };
    render(<Menu />);
    open();
    expect(px(screen.getByRole('menu').style.maxWidth)).toBe(393 - 16);
  });

  it('when it fits neither side, it takes the LARGER side and scrolls there', () => {
    // 600px panel; 359px of room above the trigger, 259px below.
    panelH = 600;
    triggerRect = { left: 300, top: 367, right: 340, bottom: 392 };
    render(<Menu />);
    open();
    const panel = screen.getByRole('menu');
    expect(panel.style.bottom).not.toBe('');
    expect(px(panel.style.maxHeight)).toBe(367 - 4 - 8);
  });
});

describe('DropdownMenu close-on-scroll ignores a jitter (HOME-04)', () => {
  it('a 1px scroll right after opening leaves it open; a real scroll closes it', () => {
    triggerRect = { left: 300, top: 100, right: 340, bottom: 132 };
    render(<Menu />);
    open();
    triggerRect = { left: 300, top: 99, right: 340, bottom: 131 };
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(screen.queryByRole('menu')).not.toBeNull();
    triggerRect = { left: 300, top: 60, right: 340, bottom: 92 };
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('DropdownMenu on a finger is a bottom sheet', () => {
  it('renders the same menu inside a sheet dialog, full width, and selecting closes it', () => {
    coarse = true;
    triggerRect = { left: 40, top: 100, right: 88, bottom: 132 };
    render(<Menu />);
    open();
    const sheet = screen.getByRole('dialog', { name: 'Actions for row' });
    const menu = screen.getByRole('menu', { name: 'Actions for row' });
    expect(sheet.contains(menu)).toBe(true);
    expect(menu.style.right).toBe('');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a scroll does not dismiss the sheet', () => {
    coarse = true;
    render(<Menu />);
    open();
    triggerRect = { left: 0, top: -300, right: 0, bottom: -280 };
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(screen.queryByRole('menu')).not.toBeNull();
  });
});

describe('DropdownMenu keyboard (B-099, unchanged)', () => {
  it('arrows wrap, and Escape closes and returns focus to the trigger', () => {
    triggerRect = { left: 300, top: 100, right: 340, bottom: 132 };
    render(<Menu />);
    open();
    const [archive, del] = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(archive);
    fireEvent.keyDown(archive, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(del);
    fireEvent.keyDown(del, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(archive);
    fireEvent.keyDown(archive, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTitle('Actions for row'));
  });
});

// The trigger's wrapper is a flex item of whatever row holds the menu. With the
// default `min-width: auto` it could not shrink below its content, so a text
// trigger (the chat header's title, 2026-10-28) overflowed its slot and painted
// over the buttons beside it. It may shrink ONLY when its trigger is min-w-0: an
// unconditional min-w-0 collapsed the wrapper under fixed-size icon triggers,
// which then overlapped their neighbours (measured in a browser; jsdom has no
// layout, so these pin the class contract).
describe('DropdownMenu trigger wrapper shrinks only with a shrinkable trigger', () => {
  const wrapOf = () => document.querySelector('[data-dropdown-trigger]') as HTMLElement;

  it('is shrinkable and bounded when its trigger is min-w-0 (a truncating title)', () => {
    render(
      <DropdownMenu title="Open chats" trigger={<button type="button" className="min-w-0"><span className="truncate">A very long chat name</span></button>}>
        {() => <button type="button" role="menuitem">row</button>}
      </DropdownMenu>,
    );
    expect(wrapOf().className).toContain('has-[>.min-w-0]:min-w-0');
    expect(wrapOf().className).toContain('has-[>.min-w-0]:max-w-full');
  });

  it('carries no unconditional min-w-0, so an icon trigger keeps its box', () => {
    render(<DropdownMenu title="More">{() => <button type="button" role="menuitem">row</button>}</DropdownMenu>);
    expect(wrapOf().classList.contains('min-w-0')).toBe(false);
    expect(wrapOf().classList.contains('max-w-full')).toBe(false);
  });
});
