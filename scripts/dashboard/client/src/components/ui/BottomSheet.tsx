import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { usePointerDrag, type DragState } from '../../hooks/usePointerDrag';
import { SPRINGS, project, rubberband, springTo, prefersReducedMotion } from '../../lib/motion';

/**
 * A bottom sheet you can actually drag.
 *
 * THE BUG THIS REPLACES
 * ---------------------
 * The mobile model picker in ChatPanel drew the standard 36x4 grabber pill at
 * the top of the sheet and had NO drag handler behind it. A grabber is not
 * decoration -- it is a specific promise, understood by everyone who has used a
 * phone, that this surface can be pulled down and thrown away. Drawing one over
 * a sheet that only closes by tapping the scrim teaches people that affordances
 * in this app cannot be trusted, which is more expensive than the missing
 * gesture itself.
 *
 * HOW IT BEHAVES
 * --------------
 * - The sheet tracks the finger 1:1 downward, from wherever it was grabbed.
 * - Dragging UP is rubber-banded rather than blocked. A hard stop reads as a
 *   freeze -- the user cannot tell a limit from a hang -- whereas progressive
 *   resistance says "responsive, but there is nothing above here", which is the
 *   true statement.
 * - On release the decision uses PROJECTED momentum, not the release position:
 *   a fast flick that only travelled 40px still dismisses, because that is
 *   where the gesture was going. Slow-dragging a third of the way down also
 *   dismisses. Anything else springs home.
 * - The spring is handed the finger's exact release velocity, so there is no
 *   seam between the drag and the animation that follows it.
 * - The scrim's opacity is tied to drag progress, so the background comes back
 *   as you pull, and the gesture is reversible the whole way.
 *
 * IT FITS THE SCREEN (LIBA-01 / SHELL-01, P0, 2026-10-27). The sheet is capped
 * at the dynamic viewport minus the top safe area and is a column: the grab
 * strip and an optional `header` are pinned, and only the body scrolls
 * (`overscroll-contain`, so reaching its end never scrolls the page behind).
 * Without the cap a tall sheet ran off the TOP of the screen -- Prompts
 * Filters measured 1,697px in 659 with its title and Done unreachable. A
 * caller whose sheet has a title or a Done/close control passes it as
 * `header`, so it can never scroll away.
 *
 * IT IS ON THE MODAL LAYER (2026-10-27). The scrim and the panel are `z-modal`
 * (DESIGN-SYSTEM.md section 6), not the old z-[9998]/z-[9999] that sat above
 * every named layer and hid a dialog opened from inside the sheet
 * (FileActionDialog at z-toast, the useConfirm dialog). Within the tier the
 * later portal paints on top, so a modal opened from a sheet covers it and a
 * sheet opened from a modal (a DropdownMenu on a finger inside the graph's
 * entity sheet) covers that. A dialog on a LOWER tier (z-overlay) opened from
 * a sheet would sit under it: dialogs belong on z-modal or above.
 *
 * It renders through a portal on document.body (an ancestor with a transform,
 * a filter or `container-type` would otherwise become the containing block of
 * its `fixed` layers), paints the opaque `bg-surface`, and traps focus, as
 * every surface with a blocking scrim must (ui/AGENTS.md).
 */

/** Past this fraction of the sheet's height, a slow drag counts as dismiss. */
const DISMISS_FRACTION = 0.35;
/** Or this much downward speed, px/sec, regardless of distance travelled. */
const DISMISS_VELOCITY = 500;

interface BottomSheetProps {
  onClose: () => void;
  children: ReactNode;
  /** Accessible name for the dialog. */
  label: string;
  className?: string;
  /** Pinned above the scrolling body: the sheet's title and its Done / close control. */
  header?: ReactNode;
}

export default function BottomSheet({ onClose, children, label, className = '', header }: BottomSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  useFocusTrap(sheetRef);
  const scrimRef = useRef<HTMLDivElement>(null);
  const heightRef = useRef(0);

  // Escape closes. Every dismissible surface owes the user this, and it is the
  // keyboard equivalent of the drag the sheet now supports.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Enter along the path it will leave by: up from the bottom edge.
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    heightRef.current = sheet.offsetHeight;
    if (prefersReducedMotion()) return;
    sheet.style.transform = `translateY(${heightRef.current}px)`;
    springTo(sheet, { transform: 'translateY(0px)' }, { spring: SPRINGS.sheet });
  }, []);

  const dismiss = useCallback((velocity: number) => {
    const sheet = sheetRef.current;
    if (!sheet) { onClose(); return; }
    const height = heightRef.current || sheet.offsetHeight;
    scrimRef.current?.style.setProperty('opacity', '0');
    springTo(sheet, { transform: `translateY(${height}px)` }, { spring: SPRINGS.sheet, velocity })
      .finished.then(onClose, onClose);
  }, [onClose]);

  const onMove = useCallback(({ dy }: DragState) => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    const height = heightRef.current || sheet.offsetHeight;
    // Downward is 1:1. Upward resists, and never blocks.
    const offset = dy >= 0 ? dy : rubberband(dy, height);
    sheet.style.transform = `translateY(${offset}px)`;
    if (scrimRef.current) {
      const progress = Math.min(1, Math.max(0, offset / height));
      scrimRef.current.style.opacity = String(1 - progress);
    }
  }, []);

  const onEnd = useCallback(({ dy, vy, moved }: DragState) => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    if (!moved) return;

    const height = heightRef.current || sheet.offsetHeight;
    // Where the gesture was GOING, not where the finger stopped.
    const projectedEnd = dy + project(vy);

    if (vy > DISMISS_VELOCITY || projectedEnd > height * DISMISS_FRACTION) {
      dismiss(vy);
      return;
    }
    // Springs home carrying the release velocity, so a flick that did not quite
    // qualify still decelerates continuously rather than stopping and restarting.
    springTo(sheet, { transform: 'translateY(0px)' }, { spring: SPRINGS.sheet, velocity: vy });
    if (scrimRef.current) scrimRef.current.style.opacity = '1';
  }, [dismiss]);

  const drag = usePointerDrag({ onMove, onEnd, threshold: 4 });

  return createPortal(
    <>
      <div
        ref={scrimRef}
        className="fixed inset-0 bg-scrim z-modal transition-opacity"
        onClick={() => dismiss(0)}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`fixed bottom-0 left-0 right-0 z-modal flex flex-col max-h-[calc(100dvh-env(safe-area-inset-top)-1rem)] bg-surface rounded-t-[18px] border-t border-line ${className}`}
        style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', willChange: 'transform' }}
      >
        {/*
          The grab region is the whole strip, not the 36px pill: the pill is the
          SIGN of the gesture, and a 36x4 target is far below any usable hit
          size. touch-none is required -- without it the browser claims the
          drag for scrolling and pointermove events stop arriving mid-gesture.
        */}
        <div
          {...drag}
          className="shrink-0 touch-none cursor-grab active:cursor-grabbing pt-3 pb-2 px-4 -mb-1"
          aria-hidden="true"
        >
          <div className="w-9 h-1 bg-[var(--surface-strong)] rounded-full mx-auto" />
        </div>
        {header && <div className="shrink-0 px-4 pt-1 pb-2">{header}</div>}
        <div data-testid="bottom-sheet-body" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
          {children}
        </div>
      </div>
    </>,
    document.body,
  );
}
