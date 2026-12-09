import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from './confirm-context-value';

/**
 * One themed, awaitable confirmation, replacing the browser's `confirm()`.
 *
 * WHY: the audit found 51 native `confirm()`/`alert()` calls, and every one of
 * them sat on a DESTRUCTIVE path -- deleting a prompt, a workflow, a ralph
 * loop, a recorded session. Three problems with the native box, in order of how
 * much they cost:
 *
 *  1. It cannot say which thing is about to be destroyed in any way the user
 *     can verify. A themed dialog can name it, and can style the destructive
 *     action as destructive.
 *  2. It is unthemeable and unbranded, so the most consequential moment in the
 *     product is the one that looks least like the product. That reads as an
 *     unfinished edge exactly where trust matters most.
 *  3. It blocks the main thread outright, freezing animation, streaming
 *     transcripts and websocket rendering until it is dismissed.
 *
 * A themed `ConfirmDialog` component ALREADY existed at components/ui, unused
 * by any of those 51 sites -- which is this codebase's most-repeated defect
 * shape: a finished capability behind a control nobody wired up. The only thing
 * genuinely missing was an API shaped like the call sites, because they are all
 * `if (!confirm('...')) return;` inside an event handler and converting that to
 * rendered state would have meant new state in 51 components.
 *
 * So this is imperative on purpose:
 *
 *     const confirm = useConfirm();
 *     if (!await confirm({ title: 'Delete this prompt?', ... })) return;
 *
 * which is the same line with an `await` in front of it.
 */

interface PendingConfirm {
  options: ConfirmOptions;
  settle: (result: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback<ConfirmFn>((options) => (
    new Promise<boolean>((resolve) => {
      setPending({
        options,
        settle: (result) => { setPending(null); resolve(result); },
      });
    })
  ), []);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && <ConfirmSurface pending={pending} />}
    </ConfirmContext.Provider>
  );
}

function ConfirmSurface({ pending }: { pending: PendingConfirm }) {
  const { options, settle } = pending;
  const {
    title,
    message,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    destructive = true,
  } = options;

  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  // Escape cancels. A confirmation is by definition safe to back out of, so
  // this one IS an unconditional default, unlike a half-filled form.
  const onKeyDown = (e: React.KeyboardEvent) => {
    // preventDefault (not just stopPropagation) so a window-level Escape
    // listener behind this dialog -- e.g. ChatPanel's overlaid-pane close --
    // can check e.defaultPrevented and skip its own action.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); settle(false); }
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-scrim p-4"
      onClick={e => { if (e.target === e.currentTarget) settle(false); }}
      onKeyDown={onKeyDown}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={message ? 'confirm-message' : undefined}
        className="glass rounded-lg p-5 w-full max-w-sm border border-[var(--border-hover)] shadow-2xl"
      >
        <h2 id="confirm-title" className="text-note font-semibold text-[var(--text-primary)] mb-1.5">
          {title}
        </h2>
        {message && (
          <p id="confirm-message" className="text-body text-[var(--text-secondary)] mb-5 leading-snug">
            {message}
          </p>
        )}
        <div className="flex gap-2 justify-end">
          {/*
            Cancel is FIRST in the DOM, so the focus trap lands on it: the
            reversible choice should be the one a blind Enter press takes.
          */}
          <button
            onClick={() => settle(false)}
            className="min-h-[44px] lg:min-h-0 px-4 py-2 text-body rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
          >
            {cancelLabel}
          </button>
          <button
            onClick={() => settle(true)}
            className={`min-h-[44px] lg:min-h-0 px-4 py-2 text-body font-semibold rounded-md transition-press duration-100 active:scale-[0.97] ${
 destructive
 ? 'bg-[var(--status-error)] text-white hover:opacity-90'
 : 'bg-[var(--accent-primary)] text-[var(--on-accent)] hover:bg-[var(--accent-primary-hover)]'
 }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
