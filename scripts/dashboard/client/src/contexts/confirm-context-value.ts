import { createContext, useContext } from 'react';

/** The raw context object and its hook live in their own non-component file so
 *  ConfirmContext.tsx exports only components
 *  (satisfies react-refresh/only-export-components). Mirrors
 *  contexts/stream-hub-context-value.ts. */

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Label for the affirmative button. Name the ACTION ("Delete"), not "OK". */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Styles the affirmative button as destructive. Default true -- these are
   *  overwhelmingly delete paths, and the safe default is the loud one. */
  destructive?: boolean;
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

export const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * An awaitable, themed replacement for the browser's blocking `confirm()`.
 *
 *     const confirm = useConfirm();
 *     if (!await confirm({ title: 'Delete this prompt?' })) return;
 *
 * Fails fast rather than resolving a default: a silently-truthy stub would turn
 * a missing provider into deletions that happen with no prompt at all, which is
 * strictly worse than a crash in development.
 */
export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error('useConfirm must be used inside a ConfirmProvider');
  return confirm;
}
