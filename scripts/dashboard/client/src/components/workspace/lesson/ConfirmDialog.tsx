import ModalOverlay from './ModalOverlay';
import { Button } from '../../ui/Button';

export interface ConfirmDialogProps {
  title: string;
  message?: string;
  confirmText?: string;       // default "Delete"
  danger?: boolean;           // red confirm button when true (default true)
  onConfirm: () => void;
  onClose: () => void;
}

// A destructive/confirm dialog reusing the AgentDock fixed-overlay pattern.
export default function ConfirmDialog({
  title,
  message,
  confirmText = 'Delete',
  danger = true,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  return (
    <ModalOverlay testId="confirm-dialog" ariaLabel={title} onClose={onClose}>
      <div className="relative flex flex-col w-[min(440px,94vw)] rounded-xl border border-line bg-surface shadow-lg">
        <div className="px-4 py-4">
          <h2 className="text-note font-semibold text-fg">{title}</h2>
          {message ? (
            <p className="mt-2 text-body text-fg-2">{message}</p>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>{confirmText}</Button>
        </div>
      </div>
    </ModalOverlay>
  );
}
