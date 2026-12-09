import { useCreateCouncil } from '../../hooks/useCouncils';
import { CouncilForm } from './CouncilForm';

export function CreateCouncil({ onCreated, onCancel, initialWorkspaceDir = '' }: {
  onCreated: (id: string) => void;
  onCancel: () => void;
  /** Prefilled when the flow was opened from a workspace drawer; '' otherwise. */
  initialWorkspaceDir?: string;
}) {
  const createMut = useCreateCouncil();

  return (
    <CouncilForm
      title="Ask a council"
      showTemplates
      submitLabel="Ask the council"
      busy={createMut.isPending}
      initialWorkspaceDir={initialWorkspaceDir}
      onCancel={onCancel}
      // No `council` tier is passed: the council does not exist yet, so an
      // inheriting seat must keep hedging instead of naming a value.
      onSubmit={async ({ question, brief, seats, workflow, rounds, workspaceDir, suggestedName }) => {
        try {
          const created = await createMut.mutateAsync({
            name: suggestedName, question: question || suggestedName, brief: brief || null,
            panel: seats, workflow, rounds, workspaceDir,
          });
          onCreated(created.id);
        } catch { /* error toast shown by the mutation */ }
      }}
    />
  );
}
