import { useState, useEffect, useCallback, useRef } from 'react';
import { isEditableElement } from './useHotkey';

interface UseKeyboardNavOptions {
  /** Total number of items in the list */
  itemCount: number;
  /** Sparse navigable indices (for grouped lists with headers to skip) */
  rowIndices?: number[];
  /** Called when Enter is pressed on highlighted item */
  onSelect?: (index: number) => void;
  /** Called on Escape */
  onEscape?: () => void;
  /** Per-key actions: e.g. { x: toggleSelect, r: runTask } */
  actions?: Record<string, (index: number) => void>;
  /** '/' focuses this element */
  searchRef?: React.RefObject<HTMLInputElement | null>;
  /** Suppress all keyboard nav (e.g. on mobile or when modal is open) */
  disabled?: boolean;
  /** Reset highlighted index when these deps change */
  resetDeps?: unknown[];
}

interface UseKeyboardNavResult {
  highlightedIndex: number;
  setHighlightedIndex: (index: number) => void;
}

export function useKeyboardNav(opts: UseKeyboardNavOptions): UseKeyboardNavResult {
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  const {
    itemCount, rowIndices,
    searchRef, disabled, resetDeps,
  } = opts;

  // Refs for values used inside the keydown handler to avoid listener churn
  const highlightRef = useRef(highlightedIndex);
  const onSelectRef = useRef(opts.onSelect);
  const onEscapeRef = useRef(opts.onEscape);
  const actionsRef = useRef(opts.actions);
  useEffect(() => {
    highlightRef.current = highlightedIndex;
    onSelectRef.current = opts.onSelect;
    onEscapeRef.current = opts.onEscape;
    actionsRef.current = opts.actions;
  });

  // Reset highlight when deps change
  useEffect(() => {
    setHighlightedIndex(-1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, resetDeps ?? []);

  const move = useCallback((direction: 1 | -1) => {
    setHighlightedIndex(prev => {
      if (rowIndices && rowIndices.length > 0) {
        const curPos = rowIndices.indexOf(prev);
        const nextPos = direction === 1
          ? Math.min(curPos + 1, rowIndices.length - 1)
          : Math.max(curPos - 1, 0);
        return rowIndices[nextPos] ?? -1;
      }
      if (itemCount === 0) return -1;
      if (prev === -1) return 0;
      const next = prev + direction;
      return Math.max(0, Math.min(next, itemCount - 1));
    });
  }, [rowIndices, itemCount]);

  useEffect(() => {
    if (disabled) return;

    function handler(e: KeyboardEvent) {
      if (isEditableElement()) return;
      if (document.querySelector('[role="dialog"]')) return;

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        move(1);
        return;
      }
      if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        move(-1);
        return;
      }
      if (e.key === 'Enter' && highlightRef.current >= 0) {
        e.preventDefault();
        onSelectRef.current?.(highlightRef.current);
        return;
      }
      if (e.key === 'Escape') {
        if (highlightRef.current >= 0) {
          setHighlightedIndex(-1);
        } else {
          onEscapeRef.current?.();
        }
        return;
      }
      if (e.key === '/' && searchRef?.current) {
        e.preventDefault();
        searchRef.current.focus();
        return;
      }

      // Custom per-key actions
      const currentActions = actionsRef.current;
      if (currentActions && highlightRef.current >= 0 && currentActions[e.key]) {
        e.preventDefault();
        currentActions[e.key](highlightRef.current);
      }
    }

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [disabled, move, searchRef]);

  // Scroll into view on highlight change
  useEffect(() => {
    if (highlightedIndex < 0) return;
    const el = document.querySelector(`[data-nav-index="${highlightedIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex]);

  return { highlightedIndex, setHighlightedIndex };
}
