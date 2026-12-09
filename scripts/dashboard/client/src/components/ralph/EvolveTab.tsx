import { useState } from 'react';
import { Save } from 'lucide-react';
import { useRalphEvolve, useRalphEvolveState, useUpdateRalphEvolve } from '../../hooks/useRalphLoops';
import type { EvolveHistoryEntry } from '../../lib/types';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';

export function EvolveTab({ loopId }: { loopId: string }) {
  const { data: evolveData } = useRalphEvolve(loopId);
  const { data: evolveState } = useRalphEvolveState(loopId, true);
  const updateEvolveMut = useUpdateRalphEvolve();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const handleStartEdit = () => {
    setDraft(evolveData?.content || '');
    setEditing(true);
  };

  const handleSave = () => {
    updateEvolveMut.mutate({ id: loopId, content: draft }, {
      onSuccess: () => setEditing(false),
    });
  };

  const history = evolveState?.history || [];

  return (
    <div className="space-y-4">
      {/* Evolve definition */}
      <div className="rounded-xl bg-surface-2 border border-line">
        {!editing ? (
          <>
            <div className="flex items-center justify-between px-4 py-2 border-b border-line">
              <span className="text-cap text-fg-muted">
                Best score <span className="font-mono tabular-nums text-fg-2">{evolveState?.bestScore ?? 0}</span> · Iterations <span className="font-mono tabular-nums text-fg-2">{evolveState?.iterations ?? 0}</span>
              </span>
              <Button size="sm" variant="ghost" onClick={handleStartEdit} aria-label="Edit evolve definition">Edit</Button>
            </div>
            <div className="p-4 space-y-3">
              {evolveData?.goal && (
                <div>
                  <div className="text-cap font-semibold text-fg mb-1">Goal</div>
                  <div className="text-body text-fg-2 whitespace-pre-wrap">{evolveData.goal}</div>
                </div>
              )}
              {evolveData?.verification && (
                <div>
                  <div className="text-cap font-semibold text-fg mb-1">Verification</div>
                  <div className="text-body text-fg-2 whitespace-pre-wrap">{evolveData.verification}</div>
                </div>
              )}
              {evolveData?.constraints && (
                <div>
                  <div className="text-cap font-semibold text-fg mb-1">Constraints</div>
                  <div className="text-body text-fg-2 whitespace-pre-wrap">{evolveData.constraints}</div>
                </div>
              )}
              {!evolveData?.content && (
                <div className="text-center text-fg-muted text-body py-4">
                  No evolve definition found. Click Edit to add content.
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between px-4 py-2 border-b border-line">
              <span className="text-cap text-fg-muted">Editing evolve definition</span>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
                <Button size="sm" variant="secondary" icon={Save} onClick={handleSave} disabled={updateEvolveMut.isPending}>
                  {updateEvolveMut.isPending ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </div>
            <div className="h-[300px]">
              <MarkdownEditor
                content={draft}
                onChange={setDraft}
                filePath="evolve.md"
                modeKey="ralph-evolve"
                className="h-full !rounded-none !border-0"
              />
            </div>
          </>
        )}
      </div>

      {/* Score history table */}
      {history.length > 0 && (
        <div className="rounded-xl bg-surface-2 border border-line">
          <div className="px-4 py-2 border-b border-line">
            <h3 className="text-body font-semibold text-fg">Score history</h3>
          </div>
          <div className="max-h-[300px] overflow-y-auto">
            <table className="w-full text-cap">
              <thead>
                <tr className="text-fg-muted border-b border-line">
                  <th className="text-left px-4 py-1.5 font-normal">#</th>
                  <th className="text-left px-4 py-1.5 font-normal">Score</th>
                  <th className="text-left px-4 py-1.5 font-normal">Result</th>
                  <th className="text-left px-4 py-1.5 font-normal">Duration</th>
                  <th className="text-left px-4 py-1.5 font-normal">Message</th>
                </tr>
              </thead>
              <tbody>
                {history.map((entry: EvolveHistoryEntry, i: number) => (
                  <tr key={i} className="border-b border-line last:border-b-0">
                    <td className="px-4 py-1.5 font-mono tabular-nums text-fg-muted">{entry.iteration}</td>
                    <td className="px-4 py-1.5 font-mono tabular-nums font-semibold">{entry.score}</td>
                    <td className="px-4 py-1.5">
                      <span className={entry.kept ? 'text-ok' : 'text-err'}>
                        {entry.kept ? 'Kept' : 'Reverted'}
                      </span>
                    </td>
                    <td className="px-4 py-1.5 text-fg-muted">
                      <span className="font-mono tabular-nums">{entry.duration ? `${Math.round(entry.duration)}s` : '--'}</span>
                    </td>
                    <td className="px-4 py-1.5 text-fg-muted truncate max-w-[200px]" title={entry.message}>
                      {entry.message || '--'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
