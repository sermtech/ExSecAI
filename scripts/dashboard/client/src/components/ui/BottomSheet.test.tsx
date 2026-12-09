// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import BottomSheet from './BottomSheet';

afterEach(cleanup);

// jsdom has no matchMedia; the entrance spring asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const cls = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

/*
 * LIBA-01 / SHELL-01 (P0, 2026-10-27): a sheet taller than the screen ran off
 * the TOP and did not scroll. Prompts Filters measured 1,697px in a 659px
 * viewport with its title and Done off-screen; the status sheet hid Now and the
 * Scheduler switch at 393 and 375. jsdom has no layout, so these pin the
 * classes that make it fit; the real-browser check is in the fix report.
 */
describe('BottomSheet fits the screen', () => {
  const tall = <div style={{ height: 3000 }}><button type="button">First</button></div>;

  it('caps the sheet at the dynamic viewport minus the top safe area, as a column', () => {
    render(<BottomSheet label="Filters" onClose={() => {}}>{tall}</BottomSheet>);
    const sheet = screen.getByRole('dialog', { name: 'Filters' });
    expect(cls(sheet)).toEqual(expect.arrayContaining([
      'max-h-[calc(100dvh-env(safe-area-inset-top)-1rem)]', 'flex', 'flex-col',
    ]));
  });

  it('scrolls the body, not the page, and keeps the grab strip outside the scroller', () => {
    render(<BottomSheet label="Filters" onClose={() => {}}>{tall}</BottomSheet>);
    const body = screen.getByTestId('bottom-sheet-body');
    expect(cls(body)).toEqual(expect.arrayContaining(['flex-1', 'min-h-0', 'overflow-y-auto', 'overscroll-contain']));
    expect(body.contains(screen.getByText('First'))).toBe(true);
    const grab = screen.getByRole('dialog').firstElementChild;
    expect(grab).not.toBe(body);
    expect(body.contains(grab)).toBe(false);
  });

  it('pins an optional header above the scroller, so Done never scrolls away', () => {
    render(
      <BottomSheet label="Filters" onClose={() => {}} header={<button type="button">Done</button>}>
        {tall}
      </BottomSheet>,
    );
    const done = screen.getByRole('button', { name: 'Done' });
    expect(screen.getByTestId('bottom-sheet-body').contains(done)).toBe(false);
    expect(screen.getByRole('dialog').contains(done)).toBe(true);
  });

  it('paints an opaque surface (bg-surface), never a translucent token alone', () => {
    render(<BottomSheet label="Filters" onClose={() => {}}>{tall}</BottomSheet>);
    expect(cls(screen.getByRole('dialog'))).toContain('bg-surface');
  });
});

describe('BottomSheet is a real modal', () => {
  it('renders through a portal on document.body, so no ancestor can clip or contain it (LIBA-07)', () => {
    const { container } = render(
      <div style={{ transform: 'translateZ(0)' }}>
        <BottomSheet label="Sheet" onClose={() => {}}><p>x</p></BottomSheet>
      </div>,
    );
    const sheet = screen.getByRole('dialog', { name: 'Sheet' });
    expect(container.contains(sheet)).toBe(false);
    expect(sheet.parentElement).toBe(document.body);
  });

  // jsdom has no layout (offsetParent is always null), so the trap lands on the
  // sheet itself here rather than its first button; either way focus is INSIDE.
  it('traps focus: focus moves into the sheet on open', () => {
    render(<BottomSheet label="Sheet" onClose={() => {}}><button type="button">Inside</button></BottomSheet>);
    expect(screen.getByRole('dialog', { name: 'Sheet' }).contains(document.activeElement)).toBe(true);
  });
});

/*
 * THE SHEET IS ON THE MODAL LAYER, NOT ABOVE EVERY LAYER (2026-10-27).
 *
 * It sat at z-[9998]/z-[9999], above z-toast and z-max, so a dialog opened
 * FROM a sheet (FileActionDialog at z-toast, the useConfirm dialog) rendered
 * underneath it. A sheet is a modal (aria-modal, focus trap), so it takes the
 * modal tier (DESIGN-SYSTEM.md section 6, z-modal 70): above the header (40),
 * the desktop sidebar (50), the docked chat panel (40) and the tab bar (30);
 * a later-opened modal at the same tier paints above it by portal order, and
 * z-toast / z-max surfaces paint above it outright.
 */
describe('BottomSheet sits on the named modal layer', () => {
  it('puts the scrim and the panel on z-modal, with no raw z-index', () => {
    render(<BottomSheet label="Sheet" onClose={() => {}}><p>x</p></BottomSheet>);
    const sheet = screen.getByRole('dialog', { name: 'Sheet' });
    const scrim = sheet.previousElementSibling;
    expect(scrim).not.toBeNull();
    expect(cls(scrim)).toContain('bg-scrim');
    for (const el of [scrim, sheet]) {
      expect(cls(el)).toContain('z-modal');
      expect(cls(el).filter((c) => /^z-\[/.test(c))).toEqual([]);
    }
  });
});
