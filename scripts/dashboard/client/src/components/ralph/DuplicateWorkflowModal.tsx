import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy } from 'lucide-react';
import { useDuplicateWorkflow } from '../../hooks/useWorkflows';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { Field, Input } from '../ui/Field';

/**
 * Duplicates a workflow's design files under a new name (POST
 * /api/workflows/:id/duplicate). Opened from the workflow detail's "..." menu.
 */
export function DuplicateWorkflowModal({ workflowId, workflowName, onClose }: {
  workflowId: string;
  workflowName: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(`${workflowName} (copy)`);
  const duplicateMut = useDuplicateWorkflow();
  const dialogRef = useRef<HTMLDivElement>(null);
  // The name field is the first focusable thing in the panel, so the trap lands
  // where `autoFocus` below already put the caret.
  useFocusTrap(dialogRef);

  // Escape closes, matching the scrim click that already discards this form.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const canSubmit = name.trim() && !duplicateMut.isPending;

  const handleDuplicate = () => {
    if (!canSubmit) return;
    duplicateMut.mutate(
      { id: workflowId, name: name.trim() },
      { onSuccess: () => onClose() },
    );
  };

  return createPortal(
    <div className="fixed inset-0 bg-scrim z-modal flex items-center justify-center p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="duplicate-workflow-title"
        className="w-full max-w-sm rounded-xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-5 py-4 border-b border-line">
          <Copy className="w-4 h-4 text-fg-2" aria-hidden="true" />
          <h2 id="duplicate-workflow-title" className="text-note font-semibold text-fg">Duplicate workflow</h2>
        </div>

        <div className="px-5 py-4">
          <Field label="New workflow name" help="Copies all design files (brief, agents, branch PRDs). Runtime state is reset.">
            <Input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter') handleDuplicate(); }}
            />
          </Field>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={Copy} onClick={handleDuplicate} disabled={!canSubmit}>Duplicate</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
