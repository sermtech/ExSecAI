import { useCouncil, useUpdateCouncil } from '../../hooks/useCouncils';
import { CouncilForm } from './CouncilForm';

export function EditCouncil({ councilId, onSaved, onCancel }: {
  councilId: string; onSaved: (id: string) => void; onCancel: () => void;
}) {
  const { data: council, isLoading } = useCouncil(councilId);
  const updateMut = useUpdateCouncil();

  if (isLoading || !council) {
    return <div className="flex-1 flex items-center justify-center text-sm text-fg-muted">Loading…</div>;
  }

  return (
    <CouncilForm
      title="Edit council"
      submitLabel="Save changes"
      busy={updateMut.isPending}
      initialQuestion={council.question}
      initialBrief={council.brief ?? ''}
      initialSeats={council.panel}
      initialWorkflow={council.workflow}
      initialRounds={council.rounds}
      initialWorkspaceDir={council.workspaceDir ?? ''}
      // The council-level harness/model tier exists here, so a seat set to
      // Inherit can name what will actually run it instead of hedging.
      council={{ backend: council.backend, model: council.model }}
      onCancel={onCancel}
      onSubmit={async ({ question, brief, seats, workflow, rounds, workspaceDir, suggestedName }) => {
        try {
          await updateMut.mutateAsync({
            id: councilId,
            // Keep name in sync with the question (as create does), so the list
            // row and header title never go stale after an edit.
            patch: {
              name: question || suggestedName, question: question || suggestedName,
              brief: brief || null, panel: seats, workflow, rounds, workspaceDir,
            },
          });
          onSaved(councilId);
        } catch { /* error toast shown by the mutation */ }
      }}
    />
  );
}
