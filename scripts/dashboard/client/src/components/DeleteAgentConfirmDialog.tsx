import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { Button } from './ui/Button';

type DeleteMode = 'choose' | 'confirm-permanent';

interface DeleteAgentConfirmDialogProps {
  agentName: string;
  onSoftDelete: () => void;
  onPermanentDelete: () => void;
  onClose: () => void;
  isLoading?: boolean;
  error?: string | null;
}

export function DeleteAgentConfirmDialog({
  agentName,
  onSoftDelete,
  onPermanentDelete,
  onClose,
  isLoading = false,
  error = null,
}: DeleteAgentConfirmDialogProps) {
  const [mode, setMode] = useState<DeleteMode>('choose');
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const messageId = useId();
  useFocusTrap(dialogRef);

  useEffect(() => {
    function handler(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (mode === 'confirm-permanent') {
          setMode('choose');
        } else {
          onClose();
        }
      }
    }
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [mode, onClose]);

  const handleSoftDelete = () => {
    onSoftDelete();
  };

  const handlePermanentDelete = () => {
    onPermanentDelete();
  };

  // PORTALED to body: rendered inline, the card's backdrop-filter made it the
  // containing block of this `fixed` layer and its overflow-hidden clipped the
  // dialog to the card -- the title and Cancel were cut off (measured at 430,
  // 2026-10-20). React still bubbles events through a portal, hence the stop.
  return createPortal(
    <div
      className="fixed inset-0 z-overlay flex items-center justify-center bg-scrim p-4"
      onClick={e => {
        // React bubbles synthetic events along the component tree regardless of DOM
        // position (a portal included): a host that mounts this dialog inside a
        // clickable element would navigate on every button click without this stop.
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        className="bg-surface rounded-xl p-5 w-full max-w-sm border border-line shadow-2xl"
      >
        {mode === 'choose' ? (
          <>
            <h3 id={titleId} className="text-note font-semibold text-fg mb-2">
              Delete agent "{agentName}"?
            </h3>
            <p id={messageId} className="text-body text-fg-2 mb-5">
              Choose how to delete this agent.
            </p>
            {error && (
              <div role="alert" className="mb-4 px-3 py-2 rounded-lg border border-err/30 text-err text-body">
                {error}
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Button variant="primary" fullWidth onClick={handleSoftDelete} disabled={isLoading}>
                Move to Trash (can restore)
              </Button>
              <Button variant="danger" fullWidth onClick={() => setMode('confirm-permanent')} disabled={isLoading}>
                Delete Permanently
              </Button>
              <Button variant="ghost" fullWidth onClick={onClose} disabled={isLoading}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <h3 id={titleId} className="text-note font-semibold text-fg mb-2">
              Delete permanently?
            </h3>
            <p id={messageId} className="text-body text-fg-2 mb-5">
              Permanently delete "{agentName}"? This cannot be undone.
            </p>
            {error && (
              <div role="alert" className="mb-4 px-3 py-2 rounded-lg border border-err/30 text-err text-body">
                {error}
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <Button variant="ghost" onClick={() => setMode('choose')} disabled={isLoading}>
                Back
              </Button>
              <Button variant="danger" onClick={handlePermanentDelete} disabled={isLoading}>
                {isLoading ? 'Deleting...' : 'Delete Permanently'}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
