import { createContext } from 'react';
import type { Notice, NoticeAction, NoticeType } from '../hooks/useNoticeQueue';

/** One button on a toast; clicking it runs `onClick` and closes the toast. */
export type ToastAction = NoticeAction;

export interface ToastContextValue {
  toasts: Notice[];
  /** Returns the toast's id, so a caller can close it early (hideToast) -- e.g. a newer Undo replacing an older one. */
  showToast: (type: NoticeType, message: string, duration?: number, action?: ToastAction) => string;
  hideToast: (id: string) => void;
}

export const ToastContext = createContext<ToastContextValue | null>(null);
