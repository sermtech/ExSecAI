import type { ReactNode } from 'react';
import { ToastContext } from './toast-context-value';
import { useNoticeQueue } from '../hooks/useNoticeQueue';

export function ToastProvider({ children }: { children: ReactNode }) {
  const { notices: toasts, show: showToast, hide: hideToast } = useNoticeQueue();

  return (
    <ToastContext.Provider value={{ toasts, showToast, hideToast }}>
      {children}
    </ToastContext.Provider>
  );
}
