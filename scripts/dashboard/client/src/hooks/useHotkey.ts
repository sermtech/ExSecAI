import { useEffect, useRef } from 'react';

/** Returns true if the currently focused element is an editable field */
export function isEditableElement(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.closest('.monaco-editor') || el.closest('.xterm')) return true;
  return false;
}

interface HotkeyOptions {
  ctrl?: boolean;
  meta?: boolean;
  ctrlOrMeta?: boolean;
  shift?: boolean;
  disabled?: boolean;
}

/**
 * Register a single global keyboard shortcut.
 * For modifier shortcuts (ctrl/meta): fires even in input fields (standard UX).
 * For single-char shortcuts (no modifiers, or shift-only): skips when editing or dialog is open.
 */
export function useHotkey(
  key: string,
  callback: () => void,
  opts?: HotkeyOptions,
): void {
  const callbackRef = useRef(callback);
  useEffect(() => { callbackRef.current = callback; });

  useEffect(() => {
    if (opts?.disabled) return;
    // Only ctrl/meta count as "real" modifiers that bypass editable guards.
    // Shift alone (e.g. Shift+/ = ?) should still respect editable context.
    const hasModifier = opts?.ctrl || opts?.meta || opts?.ctrlOrMeta;

    function handler(e: KeyboardEvent) {
      if (opts?.ctrlOrMeta && !(e.ctrlKey || e.metaKey)) return;
      if (opts?.ctrl && !e.ctrlKey) return;
      if (opts?.meta && !e.metaKey) return;
      if (opts?.shift && !e.shiftKey) return;
      if (e.key !== key) return;

      // For single-char (no-modifier) shortcuts, skip editable/dialog contexts
      if (!hasModifier) {
        if (isEditableElement()) return;
        if (document.querySelector('[role="dialog"]')) return;
      }

      e.preventDefault();
      callbackRef.current();
    }

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [key, opts?.ctrl, opts?.meta, opts?.ctrlOrMeta, opts?.shift, opts?.disabled]);
}
