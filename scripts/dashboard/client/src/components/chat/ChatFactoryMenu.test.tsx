// @vitest-environment jsdom
/**
 * CHAT-06 (calm fixes, 2026-10-27): the factory menu was a hand-rolled popover
 * that only an outside click closed -- Escape left it open (aria-expanded stayed
 * true after two presses). It now rides the shared DropdownMenu.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatFactoryMenu from './ChatFactoryMenu';
// jsdom has no matchMedia. A mouse (no coarse pointer), and reduced motion so
// the menu's open spring does not run.
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduce'), media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const trigger = () => screen.getByRole('button', { name: /Factory pipeline: \d+ stage/ });
const menu = () => screen.queryByRole('menu', { name: 'Factory pipeline' });

describe('ChatFactoryMenu', () => {
  for (const inComposer of [true, false]) {
    describe(inComposer ? 'in the composer' : 'in the header', () => {
      it('Escape closes it and gives the caret back to the trigger', () => {
        render(<ChatFactoryMenu config={null} onConfigChange={() => {}} inComposer={inComposer} />);
        fireEvent.click(trigger());
        expect(menu()).toBeTruthy();
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(trigger());
      });

      it('a second press on the trigger closes it', () => {
        render(<ChatFactoryMenu config={null} onConfigChange={() => {}} inComposer={inComposer} />);
        fireEvent.click(trigger());
        fireEvent.click(trigger());
        expect(menu()).toBeNull();
      });
    });
  }

  it('a switch sends the explicit config and leaves the menu open for the next one', () => {
    const onChange = vi.fn();
    render(<ChatFactoryMenu config={null} onConfigChange={onChange} inComposer />);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('switch', { name: /Planning/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ planning: true, skill_extraction: false }));
    expect(menu()).toBeTruthy();
  });
});
