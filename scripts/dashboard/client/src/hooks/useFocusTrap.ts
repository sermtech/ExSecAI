import { useEffect, type RefObject } from 'react';

/**
 * Keep keyboard focus inside an open dialog, and give it back on close.
 *
 * The audit found 49 overlay surfaces in this app and ZERO focus traps. The
 * consequence is not subtle: pressing Tab in an open modal walks the caret
 * straight out of it and into the page behind, which is still fully
 * interactive. A keyboard or screen-reader user can silently end up operating
 * controls they cannot see, underneath a scrim that says the app is busy.
 *
 * Three things are needed and all three are easy to forget individually:
 *  1. Move focus INTO the dialog when it opens, or the first Tab lands on
 *     whatever the browser had focused before.
 *  2. Wrap Tab and Shift+Tab at the two ends of the dialog's tab order.
 *  3. RESTORE focus to the element that opened it, so dismissing a dialog
 *     returns the user to where they were rather than to the top of the page.
 *
 * Deliberately not handled here: Escape. Not every dialog should be
 * Escape-dismissible (a form mid-edit may want to confirm first), so that stays
 * an explicit decision at each call site rather than a silent default.
 */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active = true,
): void {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    // Captured BEFORE we move focus, so we know where to put it back.
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const focusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
        // offsetParent is null for anything display:none or inside a collapsed
        // branch -- those are in the DOM but cannot actually take focus, and
        // including them puts dead stops in the tab cycle.
        .filter(el => el.offsetParent !== null || el === document.activeElement);

    // If nothing inside is focusable yet, focus the container itself so the
    // very first Tab is still trapped rather than escaping to the document.
    const initial = focusable()[0];
    if (initial) {
      initial.focus();
    } else {
      container.setAttribute('tabindex', '-1');
      container.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activeEl = document.activeElement;

      if (e.shiftKey && (activeEl === first || activeEl === container)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // Only restore if focus is still somewhere we put it. If the user has
      // already clicked elsewhere, yanking them back is worse than leaving them.
      // On UNMOUNT this cleanup runs after React removed the dialog's DOM, so
      // the focused element is gone and activeElement is <body> (or null):
      // that is the ordinary close, not "the user moved on", and checking
      // `container.contains` alone left focus on <body> after every Escape.
      const active = document.activeElement;
      const focusWasOurs = !active || active === document.body || container.contains(active);
      if (previouslyFocused && previouslyFocused.isConnected && focusWasOurs) {
        previouslyFocused.focus();
      }
    };
  }, [containerRef, active]);
}
