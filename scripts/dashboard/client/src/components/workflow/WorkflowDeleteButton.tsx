import { Trash2 } from 'lucide-react';
import { useDeleteWorkflow } from '../../hooks/useWorkflows';
import { useConfirm } from '../../contexts/confirm-context-value';
import { IconButton } from '../ui/IconButton';

interface WorkflowDeleteButtonProps {
  workflowId: string;
  workflowName: string;
  onDeleted: () => void;
}

/**
 * The workflow detail header's delete control. A single click used to delete
 * the workflow (and its folder on disk) immediately, with no confirmation and
 * no accessible name for an icon-only button. `useConfirm()` is the app's
 * awaitable replacement for the banned `confirm()` -- see `contexts/
 * confirm-context-value.ts` and `components/ui/AGENTS.md`.
 */
export default function WorkflowDeleteButton({ workflowId, workflowName, onDeleted }: WorkflowDeleteButtonProps) {
  const deleteMut = useDeleteWorkflow();
  const confirm = useConfirm();

  const label = `Delete workflow "${workflowName}"`;

  const handleClick = async () => {
    const ok = await confirm({
      title: `${label}?`,
      message: 'This deletes the workflow and its folder from disk. This cannot be undone.',
      confirmLabel: 'Delete',
    });
    if (!ok) return;
    deleteMut.mutate(workflowId);
    onDeleted();
  };

  return (
    <IconButton
      icon={Trash2}
      label={label}
      onClick={handleClick}
      disabled={deleteMut.isPending}
      className="hover:text-err"
    />
  );
}
