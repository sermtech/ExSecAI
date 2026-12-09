import { useRef, type ReactNode } from 'react';
import { useFocusTrap } from '../../../hooks/useFocusTrap';

export interface ModalOverlayProps {
  testId: string;
  ariaLabel: string;
  role?: 'dialog' | 'menu';
  modal?: boolean;       // sets aria-modal (dialogs only; menus omit it)
  onClose: () => void;
  children: ReactNode;   // the centered panel
}

// The shared fixed-overlay shell for the lesson authoring dialogs (text input,
// confirm, add-block menu). Reuses the AgentDock overlay pattern: a full-screen
// backdrop button that closes on click plus an Escape-to-close handler, with the
// caller's panel centered on top.
export default function ModalOverlay({
  testId,
  ariaLabel,
  role = 'dialog',
  modal = true,
  onClose,
  children,
}: ModalOverlayProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  /*
   * The trap goes on the PANEL wrapper rather than on the outer layer, because
   * the outer layer also contains the full-screen backdrop button. Trapping
   * there would make that transparent rectangle the first tab stop -- and the
   * first thing a screen reader announces -- instead of the dialog's own
   * content.
   *
   * The trap is also what finally makes the Escape handler below reachable.
   * `onKeyDown` on a container only fires for keys pressed while focus is
   * INSIDE it, and until now focus was never moved in, so Escape did nothing
   * unless the user happened to Tab into the panel first.
   */
  useFocusTrap(panelRef);

  return (
    <div
      data-testid={testId}
      className="fixed inset-0 z-overlay flex items-center justify-center p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-scrim"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role={role}
        aria-modal={role === 'dialog' && modal ? true : undefined}
        aria-label={ariaLabel}
        className="relative"
      >
        {children}
      </div>
    </div>
  );
}
