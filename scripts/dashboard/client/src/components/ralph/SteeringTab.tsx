import { Save, OctagonX } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRalphSteering, useUpdateRalphSteering } from '../../hooks/useRalphLoops';
import { fetchJSON, BASE, JSON_HEADERS } from '../../lib/api/base';
import { useToast } from '../../hooks/useToast';
import { useExternalDraft } from '../../hooks/useExternalDraft';
import { useConfirm } from '../../contexts/confirm-context-value';
import RemoteChangedNotice from '../RemoteChangedNotice';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';

export function SteeringTab({ loopId }: { loopId: string }) {
  const { data: steeringData } = useRalphSteering(loopId, true);
  const updateMut = useUpdateRalphSteering();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();

  // The old guard re-seeded whenever `!dirty`, and cleared `dirty` on save --
  // so a 10-second poll whose response predated the save could reinstate the
  // older text right after it landed. Re-baselining on what was actually saved
  // closes that window.
  const draftState = useExternalDraft(steeringData?.content ?? '', loopId);
  const draft = draftState.value;
  const dirty = draftState.dirty;

  const handleSave = () => {
    updateMut.mutate({ id: loopId, content: draft }, {
      onSuccess: () => draftState.markSaved(draft),
    });
  };

  const createStopFile = useMutation({
    mutationFn: () => fetchJSON<{ ok: boolean }>(
      `${BASE}/ralph-loops/${encodeURIComponent(loopId)}/files/create`,
      { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ path: 'STOP', type: 'file', content: '' }) },
    ),
    onSuccess: () => {
      showToast('info', 'STOP file created -- loop will halt on next iteration');
      qc.invalidateQueries({ queryKey: ['ralph-loop', loopId] });
    },
    onError: (err: Error) => showToast('error', err.message),
  });

  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-surface-2 border border-line p-3">
        <p className="text-cap text-fg-muted leading-relaxed">
          <strong>Steering directives</strong> are injected into the agent's prompt at the start of each iteration.
          Use this to redirect focus, add constraints, or adjust priorities without stopping the loop.
        </p>
      </div>

      <div className="rounded-xl bg-surface-2 border border-line">
        <div className="flex items-center justify-between px-4 py-2 border-b border-line">
          <span className="font-mono text-cap text-fg-muted">steering.md</span>
          {/* Secondary: the loop's Start holds the view's one accent fill (BUILD-16). */}
          <Button size="sm" variant="secondary" icon={Save} onClick={handleSave} disabled={updateMut.isPending || !dirty} aria-label="Save steering.md">
            {updateMut.isPending ? 'Saving...' : 'Save'}
          </Button>
        </div>
        <div className="px-4 pt-3">
          <RemoteChangedNotice draft={draftState} what="steering.md" />
        </div>
        <div className="h-[300px]">
          <MarkdownEditor
            content={draft}
            onChange={draftState.setValue}
            filePath="steering.md"
            modeKey="ralph-steering"
            className="h-full !rounded-none !border-0"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          variant="secondary"
          icon={OctagonX}
          onClick={async () => {
            const ok = await confirm({
              title: 'Create a STOP file?',
              message: 'The loop will halt at the start of the next iteration.',
              confirmLabel: 'Create STOP file',
            });
            if (ok) createStopFile.mutate();
          }}
          disabled={createStopFile.isPending}
        >
          Create STOP file
        </Button>
      </div>
    </div>
  );
}
