import { useState, useRef, useCallback, useEffect } from 'react';
import { clamp, loadNumber, loadString, saveToStorage, loadJson } from '../lib/storage-utils';
import { usePointerDrag, type DragState } from './usePointerDrag';
import { SPRINGS, springTo } from '../lib/motion';

const WIDTH_STORAGE_KEY = 'secretary-panel-width';
const MODE_STORAGE_KEY = 'secretary-panel-mode';
const FLOAT_POS_STORAGE_KEY = 'secretary-panel-float-pos';

const MIN_WIDTH = 320;
const DEFAULT_WIDTH = 400;
const FLOAT_INSET = 16;
const HEADER_HEIGHT = 52; // index.css --header-height without the safe-area inset (desktop has none)

export type PanelMode = 'docked' | 'floating' | 'fullscreen';

/*
 * WIDTH (owner request 2026-10-28): up to 2/3 of the window, with 1/3, 1/2 and
 * 2/3 as snap points while dragging, as the steps a double-click on the edge
 * walks through, and as the kebab's presets. The caller may add snap points of
 * its own (the chat panel adds "the navigator fits beside the chat").
 */
export const PANEL_WIDTH_PRESETS = [1 / 3, 1 / 2, 2 / 3] as const;
export type PanelWidthPreset = typeof PANEL_WIDTH_PRESETS[number];
/** A drag released within this many px of a snap point lands on it. */
const SNAP_RADIUS = 24;

export function panelMaxWidth(viewport: number): number {
  return Math.round(viewport * 2 / 3);
}

function presetWidth(fraction: number, viewport: number): number {
  return clamp(Math.round(viewport * fraction), MIN_WIDTH, panelMaxWidth(viewport));
}

export function snapPanelWidth(width: number, viewport: number, extra: number[] = []): number {
  const points = [...PANEL_WIDTH_PRESETS.map(f => presetWidth(f, viewport)), ...extra];
  let best = width;
  let bestDistance = SNAP_RADIUS + 1;
  for (const p of points) {
    const d = Math.abs(p - width);
    if (d <= SNAP_RADIUS && d < bestDistance) { best = p; bestDistance = d; }
  }
  return clamp(best, MIN_WIDTH, panelMaxWidth(viewport));
}

/** The next preset wider than `width`, wrapping to the narrowest. */
export function nextPresetWidth(width: number, viewport: number): number {
  const widths = PANEL_WIDTH_PRESETS.map(f => presetWidth(f, viewport));
  return widths.find(w => w > width + 1) ?? widths[0];
}

function activePreset(width: number, viewport: number): PanelWidthPreset | null {
  return PANEL_WIDTH_PRESETS.find(f => Math.abs(presetWidth(f, viewport) - width) <= 1) ?? null;
}

function isFloatPos(v: unknown): v is { x: number; y: number } {
  return typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>).x === 'number' && typeof (v as Record<string, unknown>).y === 'number';
}

function defaultFloatPos(): { x: number; y: number } {
  return { x: window.innerWidth - DEFAULT_WIDTH - FLOAT_INSET, y: HEADER_HEIGHT + FLOAT_INSET };
}

interface UsePanelLayoutParams {
  isOpen: boolean;
  isMobile: boolean;
  keyboardHeight?: number;
  /** More snap points for the edge drag, read when a drag moves. */
  extraSnapWidths?: () => number[];
}

export function usePanelLayout({ isOpen, isMobile, keyboardHeight = 0, extraSnapWidths }: UsePanelLayoutParams) {
  const [panelWidth, setPanelWidth] = useState(() => loadNumber(WIDTH_STORAGE_KEY, DEFAULT_WIDTH));
  const [panelMode, setPanelMode] = useState<PanelMode>(() =>
    loadString(MODE_STORAGE_KEY, 'docked' as PanelMode, ['docked', 'floating', 'fullscreen'])
  );
  const [floatPos, setFloatPos] = useState(() =>
    loadJson(FLOAT_POS_STORAGE_KEY, defaultFloatPos(), isFloatPos)
  );

  const panelRef = useRef<HTMLDivElement>(null);

  // Resize refs (avoid re-renders during drag)
  const isResizingRef = useRef(false);
  const startWidthRef = useRef(0);
  const startFloatXRef = useRef(0);
  const extraSnapsRef = useRef(extraSnapWidths);
  useEffect(() => { extraSnapsRef.current = extraSnapWidths; });

  // A tap on the edge keeps the width it had; only a drag snaps. Keyed on the
  // distance, not `moved`: with threshold 0 a still pointermove counts as moved.
  const draggedWidth = useCallback(({ dx }: DragState) => dx !== 0
    ? snapPanelWidth(startWidthRef.current - dx, window.innerWidth, extraSnapsRef.current?.() ?? [])
    : startWidthRef.current, []);

  // Drag refs (floating mode)
  const isDraggingRef = useRef(false);
  const dragOffsetRef = useRef({ x: 0, y: 0 });

  /*
   * OPEN / CLOSE. This was a `chat-panel-slide-in` @keyframes, which is exactly
   * the shape of animation that cannot be interrupted: a keyframe is a timeline
   * the element is partway through, so grabbing a panel mid-open and pushing it
   * back had to wait for the open to finish first.
   *
   * A spring has no timeline -- only a value, a velocity and a target -- so
   * re-pointing the target is the ordinary case. Motion reads the element's
   * LIVE transform when it starts, which is what makes a reversal continue from
   * where the panel actually is on screen rather than snapping to where the
   * logic thinks it is.
   *
   * Enter and exit run along the SAME path (in from the right edge, out to the
   * right edge). A surface that arrives one way and leaves another breaks the
   * spatial model the user is building of where things live.
   */
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // Skip the very first commit: the panel should simply be wherever it
    // belongs on load, not animate in because the page finished parsing.
    if (wasOpen.current === isOpen) {
      panel.style.transform = isOpen ? 'translateX(0px)' : 'translateX(100%)';
      return;
    }
    wasOpen.current = isOpen;
    springTo(panel, { transform: isOpen ? 'translateX(0%)' : 'translateX(100%)' }, { spring: SPRINGS.move });
  }, [isOpen]);

  // Sync CSS variable so main-content gets margin-right when DOCKED (not on mobile).
  // Fullscreen reserves nothing: the panel covers the page from below the top
  // bar, and the bar must keep its full width -- a 100vw margin squeezed it to
  // 0px and its two clusters drew over each other (Quick over the theme icon).
  useEffect(() => {
    const root = document.documentElement;
    if (isOpen && !isMobile) {
      if (panelMode === 'docked') {
        root.style.setProperty('--panel-docked-width', panelWidth + 'px');
      } else {
        root.style.setProperty('--panel-docked-width', '0px');
      }
    } else {
      root.style.setProperty('--panel-docked-width', '0px');
    }
    return () => {
      root.style.setProperty('--panel-docked-width', '0px');
    };
  }, [isOpen, panelMode, panelWidth, isMobile]);

  /*
   * RESIZE. Both of the gestures below used to be `mousedown` plus a pair of
   * window-level `mousemove`/`mouseup` listeners, which meant the panel could
   * not be resized or moved by finger or pen at all -- on a tablet these were
   * painted affordances with nothing behind them. They now run through the one
   * pointer-capture primitive, so they work for mouse, touch and pen alike and
   * survive a drag that leaves the window.
   *
   * What has NOT changed: the panel's width is written straight to the DOM
   * during the gesture and only committed to React state on release. That is
   * deliberate -- a state update per pointermove would re-render the whole chat
   * transcript on every frame, and 1:1 tracking is the first thing to die when
   * it does.
   */
  const resizeStart = useCallback(() => {
    isResizingRef.current = true;
    startWidthRef.current = panelWidth;
    startFloatXRef.current = floatPos.x;
    document.body.style.userSelect = 'none';
  }, [panelWidth, floatPos.x]);

  const resizeMove = useCallback((state: DragState) => {
    const panel = panelRef.current;
    if (!panel) return;

    // Inverted: the handle is on the panel's LEFT edge, so dragging left (a
    // negative dx) makes the panel wider.
    const newWidth = draggedWidth(state);
    panel.style.width = newWidth + 'px';

    if (panelMode === 'docked') {
      document.documentElement.style.setProperty('--panel-docked-width', newWidth + 'px');
    }
    if (panelMode === 'floating') {
      panel.style.left = Math.max(0, startFloatXRef.current - (newWidth - startWidthRef.current)) + 'px';
    }
  }, [panelMode, draggedWidth]);

  /** Commit a width; a floating panel keeps its RIGHT edge where it was. */
  const commitWidth = useCallback((finalWidth: number, fromWidth: number, fromX: number) => {
    setPanelWidth(finalWidth);
    saveToStorage(WIDTH_STORAGE_KEY, String(finalWidth));

    if (panelMode === 'floating') {
      const newX = Math.max(0, fromX - (finalWidth - fromWidth));
      setFloatPos(prev => {
        const updated = { ...prev, x: newX };
        saveToStorage(FLOAT_POS_STORAGE_KEY, JSON.stringify(updated));
        return updated;
      });
    }
  }, [panelMode]);

  const resizeEnd = useCallback((state: DragState) => {
    isResizingRef.current = false;
    document.body.style.userSelect = '';
    commitWidth(draggedWidth(state), startWidthRef.current, startFloatXRef.current);
  }, [commitWidth, draggedWidth]);

  const setWidthPreset = useCallback((fraction: PanelWidthPreset) => {
    commitWidth(presetWidth(fraction, window.innerWidth), panelWidth, floatPos.x);
  }, [commitWidth, panelWidth, floatPos.x]);

  /** The edge's double-click: 1/3 -> 1/2 -> 2/3 -> 1/3. */
  const cycleWidth = useCallback(() => {
    commitWidth(nextPresetWidth(panelWidth, window.innerWidth), panelWidth, floatPos.x);
  }, [commitWidth, panelWidth, floatPos.x]);

  const resizeDrag = usePointerDrag({
    onStart: resizeStart,
    onMove: resizeMove,
    onEnd: resizeEnd,
    cursor: 'col-resize',
    // A resize should start on the first pixel -- there is no competing gesture
    // on a 5px edge strip for a slop circle to disambiguate against.
    threshold: 0,
  });

  // --- Move (floating mode) ---
  const moveStart = useCallback((e: React.PointerEvent<HTMLElement>) => {
    isDraggingRef.current = true;
    // The offset from where the header was actually GRABBED. Without it the
    // panel jumps so its corner sits under the pointer on contact.
    dragOffsetRef.current = { x: e.clientX - floatPos.x, y: e.clientY - floatPos.y };
    document.body.style.userSelect = 'none';
  }, [floatPos]);

  const moveMove = useCallback((state: DragState) => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.style.left = clamp(state.x - dragOffsetRef.current.x, 0, window.innerWidth - panelWidth) + 'px';
    panel.style.top = clamp(state.y - dragOffsetRef.current.y, 0, window.innerHeight - 100) + 'px';
  }, [panelWidth]);

  const moveEnd = useCallback((state: DragState) => {
    isDraggingRef.current = false;
    document.body.style.userSelect = '';
    const updated = {
      x: clamp(state.x - dragOffsetRef.current.x, 0, window.innerWidth - panelWidth),
      y: clamp(state.y - dragOffsetRef.current.y, 0, window.innerHeight - 100),
    };
    setFloatPos(updated);
    saveToStorage(FLOAT_POS_STORAGE_KEY, JSON.stringify(updated));
  }, [panelWidth]);

  const moveDrag = usePointerDrag({
    onStart: moveStart,
    onMove: moveMove,
    onEnd: moveEnd,
    cursor: 'grabbing',
  });

  /**
   * The header is only draggable in floating mode, and never by its buttons --
   * both were true before and both must stay true, so the guard sits here
   * rather than being pushed into the shared primitive.
   */
  const handleHeaderPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (panelMode !== 'floating') return;
    if ((e.target as HTMLElement).closest('button')) return;
    moveDrag.onPointerDown(e);
  }, [panelMode, moveDrag]);

  // --- Mode toggle (docked <-> floating) ---
  // Both toggles are desktop-only: a compact screen presents ONE layout (see
  // `layoutMode` below), so flipping the saved mode there -- a stray double-tap
  // on the header -- would silently change the desktop layout and show nothing.
  const toggleMode = useCallback(() => {
    if (isMobile) return;
    const next: PanelMode = panelMode === 'docked' ? 'floating' : 'docked';
    setPanelMode(next);
    saveToStorage(MODE_STORAGE_KEY, next);

    if (next === 'floating') {
      const pos = {
        x: window.innerWidth - panelWidth - FLOAT_INSET,
        y: HEADER_HEIGHT + FLOAT_INSET,
      };
      setFloatPos(pos);
      saveToStorage(FLOAT_POS_STORAGE_KEY, JSON.stringify(pos));
    }
  }, [panelMode, panelWidth, isMobile]);

  // --- Fullscreen toggle ---
  const toggleFullscreen = useCallback(() => {
    if (isMobile) return;
    if (panelMode === 'fullscreen') {
      setPanelMode('docked');
      saveToStorage(MODE_STORAGE_KEY, 'docked');
    } else {
      setPanelMode('fullscreen');
      saveToStorage(MODE_STORAGE_KEY, 'fullscreen');
    }
  }, [panelMode, isMobile]);

  // Compute panel styles based on mode
  let panelStyle: React.CSSProperties;
  let panelClasses: string;

  // On a phone the sheet stops ABOVE the tab bar (calm redesign: Chat is a tab,
  // and the other tabs must stay reachable while it is open). With the virtual
  // keyboard up it sits on the keyboard instead, which covers the tab bar anyway.
  const mobileBottom: number | string = keyboardHeight > 0
    ? keyboardHeight
    : 'calc(var(--tabbar-height) + env(safe-area-inset-bottom))';
  // Below the header in every mode; the header's height is one token (index.css).
  const panelTop = 'var(--header-height)';

  // The panel is a solid surface in every mode, desktop and mobile (no
  // translucency / blur): the page showing through distracted from the chat,
  // and a solid fill is cheaper to composite.
  const surfaceBg = isOpen ? 'var(--bg-primary)' : undefined;

  // A COMPACT screen (< 1024px) presents one layout, the full-width sheet,
  // whatever mode is SAVED -- the saved mode is a desktop choice and comes back
  // untouched when the window widens. A saved `fullscreen` used to keep
  // `left: var(--sidebar-width)` on a phone (no sidebar there), squeezing the
  // panel to 150px with Close off-screen on every reopen (iPhone 13, 2026-09-27).
  const layoutMode: PanelMode = isMobile ? 'docked' : panelMode;

  if (layoutMode === 'fullscreen') {
    panelStyle = {
      top: panelTop,
      bottom: isMobile ? mobileBottom : 0,
      background: surfaceBg,
      visibility: isOpen ? 'visible' : 'hidden',
    };
    panelClasses = `fixed right-0 z-40 flex flex-col border-l border-[var(--border-default)] ${isMobile ? '' : 'bottom-0'} ${isOpen ? '' : 'pointer-events-none'}`;
    (panelStyle as Record<string, unknown>).left = 'var(--sidebar-width, 240px)';
  } else if (layoutMode === 'docked') {
    panelStyle = {
      width: isMobile ? '100vw' : panelWidth,
      top: panelTop,
      bottom: isMobile ? mobileBottom : 0,
      background: surfaceBg,
      visibility: isOpen ? 'visible' : 'hidden',
    };
    panelClasses = `fixed right-0 z-40 flex flex-col border-l border-[var(--border-default)] ${isMobile ? 'left-0' : 'bottom-0'} ${isOpen ? '' : 'pointer-events-none'}`;
  } else {
    const floatHeight = isMobile && keyboardHeight > 0
      ? `calc(70vh - ${keyboardHeight}px)`
      : '70vh';
    panelStyle = {
      width: isMobile ? '100vw' : panelWidth,
      height: floatHeight,
      top: isMobile ? panelTop : floatPos.y,
      left: isMobile ? 0 : floatPos.x,
      borderRadius: isMobile ? 0 : 8,
      border: isMobile ? undefined : '1px solid var(--border-default)',
      background: surfaceBg,
      visibility: isOpen ? 'visible' : 'hidden',
    };
    panelClasses = `fixed z-40 flex flex-col panel-float-shadow ${isOpen ? '' : 'pointer-events-none'}`;
  }

  return {
    panelRef,
    panelWidth,
    panelMode,
    panelStyle,
    panelClasses,
    /** Spread onto the panel's left edge strip: `<div {...resizeDrag} />`. */
    resizeDrag,
    /** The header's pointer-down; guards floating-mode-only and button hits. */
    handleHeaderPointerDown,
    toggleMode,
    toggleFullscreen,
    /** The kebab's Width presets; `widthPreset` is the one the width sits on, if any. */
    setWidthPreset,
    widthPreset: activePreset(panelWidth, window.innerWidth),
    /** Spread beside `resizeDrag` as the edge's `onDoubleClick`. */
    cycleWidth,
  };
}
