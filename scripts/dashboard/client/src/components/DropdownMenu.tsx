import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';
import { SPRINGS, springTo } from '../lib/motion';
import BottomSheet from './ui/BottomSheet';

// --- DropdownMenu ---
// Renders a trigger button that opens a positioned dropdown portal.
// Handles backdrop dismissal and position calculation from the trigger ref.

/** Gap between the trigger's edge and the panel, in px. */
const GAP = 4;
/** Keep the panel this far from the viewport edge when deciding whether it fits. */
const VIEWPORT_MARGIN = 8;

/**
 * Floor for the bounded panel height.
 *
 * A trigger sitting a few pixels from the viewport edge would otherwise compute
 * a max-height of nearly zero and collapse the menu to a sliver -- which reads
 * as "the menu is broken", not as "there is no room". At this floor it
 * overflows the edge slightly and scrolls, which is recoverable.
 */
const MIN_PANEL_HEIGHT = 120;

/**
 * A jitter is not a scroll. Close-on-scroll compares the trigger's position
 * with where it was at open, and ignores anything under this many px: on a
 * phone, landing on a page (`/bench?services=open`) left a 1px settle scroll that
 * fired right after a tap had opened the menu, and dismissed it 5 times out of
 * 5 (HOME-04).
 */
const SCROLL_CLOSE_PX = 4;

/**
 * Is a finger the PRIMARY pointer? Then the menu opens as a bottom sheet
 * (DESIGN-SYSTEM section 9: a touch "..." opens a sheet, never a popover).
 *
 * The second query never changes a real browser's answer -- a primary pointer
 * is exactly one of none / coarse / fine -- but it keeps a stub that answers
 * true to EVERY query (most of this repo's jsdom suites stub matchMedia that
 * way, to get reduced motion) on the desktop path those suites were written
 * against. jsdom without a stub has no matchMedia at all.
 */
function primaryPointerIsCoarse(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches;
}

/**
 * What can take focus inside the menu. Deliberately narrow: the panel's content
 * comes from ~40 call sites as a render prop, and in practice every one of them
 * is a list of buttons and links.
 */
const ITEM_SELECTOR = 'button:not([disabled]),a[href],[role="menuitem"]';

/**
 * The trigger's wrapper: shrinkable (and bounded by its parent) only when the
 * trigger itself is `min-w-0`, so a truncating text trigger gives way and a
 * fixed-size icon trigger keeps its box. Matches the bare class, not `lg:min-w-0`.
 */
const TRIGGER_WRAP = 'inline-flex has-[>.min-w-0]:min-w-0 has-[>.min-w-0]:max-w-full';

interface DropdownMenuProps {
  /** Content rendered inside the dropdown panel */
  children: (close: () => void) => ReactNode;
  /** Custom trigger content. Rendered inside a wrapper span that handles click-to-toggle
   *  and positioning automatically. Do not add onClick to the trigger element. */
  trigger?: ReactNode;
  /** Extra className for the default trigger button (ignored when custom trigger provided) */
  triggerClassName?: string;
  /** Title attribute on the default trigger (ignored when custom trigger provided) */
  title?: string;
  /** Width class for the dropdown panel. Defaults to 'w-44'. */
  panelClassName?: string;
}

export function DropdownMenu({ children, trigger, triggerClassName = '', title = 'More actions', panelClassName = 'w-44' }: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  // The trigger's viewport rect, captured at open. Everything the panel needs to
  // place itself is derived from this, including the flipped placement below.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [placement, setPlacement] = useState<'below' | 'above'>('below');
  // The panel's right offset once its WIDTH is known, clamped so its left edge
  // stays on screen. null until measured (the first commit uses the trigger's).
  const [right, setRight] = useState<number | null>(null);
  // Decided once per open, from the pointer: a sheet on a finger, a popover with a mouse.
  const [asSheet, setAsSheet] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback(() => setOpen(false), []);

  const toggle = () => {
    if (wrapRef.current) setAnchor(wrapRef.current.getBoundingClientRect());
    // A fresh open always starts by assuming the ordinary placement; the layout
    // effect below re-decides once it can measure the panel.
    setPlacement('below');
    setRight(null);
    setAsSheet(primaryPointerIsCoarse());
    setOpen(v => !v);
  };

  /*
   * FLIP, measured rather than guessed.
   *
   * The panel's height is not knowable before it renders -- the caller decides
   * how many items go in it -- so the only honest test for "would this run off
   * the bottom" is to render it, measure it, and correct.
   *
   * The measurement lives in a CALLBACK REF rather than a layout effect, and
   * that is the point: a ref callback runs inside the commit, so the correction
   * still lands before the browser paints and no frame of a menu hanging off
   * the screen is ever shown -- but it is not an effect, so it does not put a
   * setState inside one and cascade an extra render pass on every open.
   *
   * It cannot loop: changing the placement re-renders but does not remount the
   * node, so this does not run again, and the height does not depend on which
   * way the panel was placed.
   *
   * When it fits NEITHER side it takes the side with more room, where the
   * height bound below makes it scroll: its first items are at the trigger
   * either way, and the larger side shows more of them. (It used to stay below
   * regardless, and on a phone the graph actions menu then ran 39px past the
   * bottom with Type and Community unreachable -- LIBB-02.)
   *
   * The same measurement CLAMPS IT SIDEWAYS. The panel is pinned by its right
   * edge to the trigger's, so a trigger near the left edge pushed a 176px
   * panel off-screen: -88px (task detail), -41px (ralph loop), -157px (graph),
   * hiding Archive, Delete and Delete loop (TASKS-03, BUILD-03, LIBB-02).
   */
  const attachPanel = useCallback((node: HTMLDivElement | null) => {
    panelRef.current = node;
    if (!node || !anchor || asSheet) return;
    const height = node.offsetHeight;
    const roomBelow = window.innerHeight - VIEWPORT_MARGIN - (anchor.bottom + GAP);
    const roomAbove = anchor.top - GAP - VIEWPORT_MARGIN;
    const fitsBelow = height <= roomBelow;
    const fitsAbove = height <= roomAbove;
    setPlacement(fitsBelow ? 'below' : fitsAbove ? 'above' : roomAbove > roomBelow ? 'above' : 'below');
    const pinned = window.innerWidth - anchor.right;
    const leftmostRight = window.innerWidth - node.offsetWidth - VIEWPORT_MARGIN;
    setRight(Math.max(VIEWPORT_MARGIN, Math.min(pinned, leftmostRight)));
  }, [anchor, asSheet]);

  /*
   * Grow OUT of the control that opened it.
   *
   * A popover that scales up from its own centre reads as having materialised;
   * one whose transform-origin sits on the corner nearest its trigger reads as
   * having come FROM the button, which is the true statement about what just
   * happened. The origin is always on the right because the panel is pinned by
   * its right edge to the trigger's right edge; only the vertical half changes
   * when the flip fires.
   *
   * SPRINGS.ui is critically damped on purpose. Bounce is only honest when the
   * gesture that caused it carried momentum, and a click carries none.
   */
  useEffect(() => {
    if (!open || asSheet) return;
    const panel = panelRef.current;
    if (!panel) return;
    panel.style.transform = 'scale(0.94)';
    panel.style.opacity = '0';
    const anim = springTo(panel, { transform: 'scale(1)', opacity: 1 }, { spring: SPRINGS.ui });
    return () => anim.stop();
  }, [open, placement, asSheet]);

  /*
   * Close on scroll or resize, rather than re-following the trigger.
   *
   * The position is a snapshot of a viewport rect, and the triggers live inside
   * scrolling lists (task rows, file rows, loop cards) that this component does
   * not own and cannot subscribe to individually -- so following would mean
   * re-measuring an element that may have scrolled out of the list entirely.
   * Closing is also what the surrounding app already does: QuickMenu dismisses
   * on any outside interaction, and platform menus close on scroll too. The
   * listener is capturing so that scrolls inside those inner containers, which
   * do not bubble, still reach it.
   */
  useEffect(() => {
    // A sheet is modal and covers the page: nothing behind it scrolls the
    // trigger away, and a phone keyboard opening resizes the viewport.
    if (!open || asSheet) return;
    /*
     * EXCEPT THE PANEL'S OWN SCROLL (2026-08-26). The listener is capturing, so
     * it also caught the menu scrolling ITSELF -- and the menu closed on the
     * first wheel tick, which is indistinguishable from "the menu will not
     * scroll". Owner-reported as exactly that, three times.
     *
     * It was harmless while no menu could scroll internally; bounding the panel
     * height above is what armed it. That is the shape of the bug: two changes
     * that are each correct alone, and the second one turning the first into a
     * defect. Programmatic `scrollTop` assignment does NOT reproduce it -- only
     * a real wheel does, which is why it survived a check that "verified" the
     * scroll.
     */
    const dismissOnScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof Node && panelRef.current?.contains(t)) return;
      const now = wrapRef.current?.getBoundingClientRect();
      if (now && anchor
        && Math.abs(now.top - anchor.top) < SCROLL_CLOSE_PX
        && Math.abs(now.left - anchor.left) < SCROLL_CLOSE_PX) return;
      close();
    };
    const dismissOnResize = () => close();
    window.addEventListener('scroll', dismissOnScroll, true);
    window.addEventListener('resize', dismissOnResize);
    return () => {
      window.removeEventListener('scroll', dismissOnScroll, true);
      window.removeEventListener('resize', dismissOnResize);
    };
  }, [open, close, asSheet, anchor]);

  /*
   * Keyboard. NOT a focus trap: this is a menu, not a modal -- there is no
   * scrim and the page behind stays live -- and trapping focus in a non-modal
   * surface strands the user somewhere they cannot see a way out of.
   *
   * Focus moves to the first item on open so the arrow keys have somewhere to
   * start, and returns to the trigger on close so dismissing a menu leaves the
   * caret where it was rather than at the top of the document.
   */
  const items = useCallback(
    () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []),
    [],
  );

  useEffect(() => {
    if (!open) return;
    const list = items();
    // role="menu" is a promise about what is inside it. The children arrive as
    // a render prop from every call site in the app, so the roles are applied
    // here -- one place -- rather than asking forty callers to remember.
    list.forEach(el => {
      if (!el.getAttribute('role')) el.setAttribute('role', 'menuitem');
    });
    list[0]?.focus();
  }, [open, items]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      // Both stops are needed and they do different jobs. The React one keeps
      // the key from reaching parent components; the NATIVE one keeps it from
      // reaching the document-level Escape handlers that most of this app's
      // dialogs install -- without it, dismissing a menu inside a modal would
      // dismiss the modal underneath it too.
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      close();
      // Give the caret back to the control that opened the menu.
      wrapRef.current?.querySelector<HTMLElement>('button,a[href],[tabindex]')?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;

    const list = items();
    if (list.length === 0) return;
    e.preventDefault();

    const current = list.indexOf(document.activeElement as HTMLElement);
    let next: number;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    // Wrapping, because a menu is a ring: pressing Down on the last item
    // returning to the first is faster than pressing Up N times.
    else if (e.key === 'ArrowDown') next = (current + 1) % list.length;
    else next = (current - 1 + list.length) % list.length;

    list[next].focus();
  };

  return (
    <>
      {/* The wrapper is a flex item of the caller's row. With `min-width: auto`
          a text trigger could not shrink -- the chat title painted over the
          header's buttons (2026-10-28). It shrinks ONLY when its trigger is
          `min-w-0`: an unconditional min-w-0 let it collapse under fixed-size
          icon triggers (measured: toolbar 32 -> 17px, /design 32 -> 0px), which
          then overlapped their neighbours. */}
      <span ref={wrapRef} onClick={toggle} className={TRIGGER_WRAP} data-dropdown-trigger="">
        {trigger || (
          <button type="button" title={title} aria-haspopup="menu" aria-expanded={open} className={`${triggerClassName} active:opacity-70`}>
            <MoreVertical className="w-3 h-3" />
          </button>
        )}
      </span>
      {open && anchor && asSheet && (
        // On a finger: the SAME menu (role, items, keyboard) in a bottom sheet,
        // full width with 44px rows, its title pinned above the list.
        <BottomSheet
          label={title}
          onClose={close}
          header={<div className="text-note font-semibold text-fg truncate">{title}</div>}
        >
          <div ref={attachPanel} role="menu" aria-label={title} onKeyDown={onKeyDown} className="-mx-3">
            {children(close)}
          </div>
        </BottomSheet>
      )}
      {open && anchor && !asSheet && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={close} />
          {/* THE PANEL IS OPAQUE IN EVERY THEME. It painted --bg-tertiary alone,
              which on the light themes is rgba(0,0,0,.04): every dropdown was
              see-through and the page's own badges read across its rows
              (measured 2026-10-19 on the phone header's More menu). The tint is
              kept, layered over --bg-primary, which is a solid colour in all 32
              themes. */}
          <div
            ref={attachPanel}
            role="menu"
            aria-label={title}
            onKeyDown={onKeyDown}
            className={`fixed z-[9999] ${panelClassName} rounded-md border border-[var(--border-default)] py-1 shadow-lg [background:linear-gradient(var(--bg-tertiary),var(--bg-tertiary)),var(--bg-primary)]`}
            style={{
              // Pinned by whichever edge faces the trigger. Anchoring the
              // flipped panel by its BOTTOM rather than by a computed top keeps
              // it glued to the trigger even if its content reflows after the
              // measurement above.
              ...(placement === 'below'
                ? { top: anchor.bottom + GAP }
                : { bottom: window.innerHeight - anchor.top + GAP }),
              // BOUND IT TO THE SPACE IT IS PINNED IN, AND LET IT SCROLL.
              //
              // The flip above only chooses the better SIDE; when a menu fits
              // neither way it lands 'below' and simply ran off the bottom of
              // the screen, with `overflow: visible` and no max-height, so the
              // items past the fold were unreachable -- not scrollable, not
              // reachable by keyboard beyond focus, just gone. That was latent
              // for as long as every menu happened to fit: measured 2026-08-26,
              // the chat kebab was 671px in a 900px viewport with 140px to
              // spare, and adding the CHAT VIEW rows took it to 827px and 16px
              // OFF-SCREEN -- worse on a 768px laptop, and worse again with
              // every extra rostered agent.
              //
              // The bound is the distance from the pinned edge to the opposite
              // viewport edge, less the same margin the fit test uses, so a
              // menu that does not fit becomes scrollable instead of truncated.
              maxHeight: placement === 'below'
                ? Math.max(MIN_PANEL_HEIGHT, window.innerHeight - (anchor.bottom + GAP) - VIEWPORT_MARGIN)
                : Math.max(MIN_PANEL_HEIGHT, anchor.top - GAP - VIEWPORT_MARGIN),
              overflowY: 'auto',
              // CONTAIN, so a wheel that reaches the menu's end does not chain
              // to the page behind it. Without this the page scrolls, the
              // capturing listener above sees a scroll from OUTSIDE the panel,
              // and the menu dismisses itself the moment you reach its last
              // item -- which reads as "it closed while I was using it".
              overscrollBehavior: 'contain',
              right: right ?? window.innerWidth - anchor.right,
              // Never wider than the screen, whatever width class the caller gave.
              maxWidth: window.innerWidth - 2 * VIEWPORT_MARGIN,
              transformOrigin: placement === 'below' ? 'top right' : 'bottom right',
            }}
          >
            {children(close)}
          </div>
        </>,
        document.body
      )}
    </>
  );
}
