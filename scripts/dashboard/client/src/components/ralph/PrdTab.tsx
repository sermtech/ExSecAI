import { useState } from 'react';
import { CircleCheck, Circle, Pencil, Save } from 'lucide-react';
import { useRalphLoopPrd, useUpdateRalphLoopPrd } from '../../hooks/useRalphLoops';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';

export function PrdTab({ loopId }: { loopId: string }) {
  const { data: prdData } = useRalphLoopPrd(loopId);
  const updatePrdMut = useUpdateRalphLoopPrd();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const storyCount = prdData?.stories.length || 0;

  const handleStartEdit = () => {
    setDraft(prdData?.content || '');
    setEditing(true);
  };

  const handleSave = () => {
    updatePrdMut.mutate({ id: loopId, content: draft }, {
      onSuccess: () => setEditing(false),
    });
  };

  return (
    <div className="rounded-xl bg-surface-2 border border-line">
      {!editing ? (
        <>
          <div className="flex items-center justify-between px-4 py-2 border-b border-line">
            <span className="text-cap text-fg-muted">
              <span className="font-mono tabular-nums">{storyCount}</span> {storyCount === 1 ? 'story' : 'stories'} - <span className="font-mono tabular-nums">{prdData?.stories.filter(s => s.complete).length || 0}</span> complete
            </span>
            <Button size="sm" variant="ghost" icon={Pencil} onClick={handleStartEdit} aria-label="Edit PRD">Edit</Button>
          </div>
          <div className="p-4 space-y-3 max-h-[500px] overflow-y-auto">
            {prdData?.stories.map(story => (
              <div key={story.id} className="p-3 rounded-lg border border-line bg-surface-2-2">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-cap font-mono text-fg-muted">{story.id}</span>
                  <span className="text-body font-medium text-fg flex-1 min-w-0">{story.title}</span>
                  {story.complete
                    ? <span className="inline-flex items-center gap-1 text-cap text-ok shrink-0"><CircleCheck className="w-3 h-3" aria-hidden="true" />Complete</span>
                    : <span className="inline-flex items-center gap-1 text-cap text-fg-muted shrink-0"><Circle className="w-3 h-3" aria-hidden="true" />Open</span>}
                </div>
                <div className="space-y-1">
                  {story.checkboxes.map((cb, i) => (
                    <div key={i} className={`text-cap flex items-start gap-1.5 ${cb.checked ? 'text-fg-2' : 'text-fg-muted'}`}>
                      <span className="shrink-0 font-mono">{cb.checked ? '[x]' : '[ ]'}</span>
                      <span>{cb.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {(!prdData?.stories || prdData.stories.length === 0) && (
              <div className="text-center text-fg-muted text-body py-4">
                No stories found in PRD. Click Edit to add content.
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between px-4 py-2 border-b border-line">
            <span className="text-cap text-fg-muted">Editing PRD</span>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
              {/* Secondary: the loop's Start holds the view's one accent fill (BUILD-16). */}
              <Button size="sm" variant="secondary" icon={Save} onClick={handleSave} disabled={updatePrdMut.isPending}>
                {updatePrdMut.isPending ? 'Saving...' : 'Save'}
              </Button>
            </div>
          </div>
          <div className="h-[400px]">
            <MarkdownEditor
              content={draft}
              onChange={setDraft}
              filePath="prd.md"
              modeKey="ralph-prd"
              className="h-full !rounded-none !border-0"
            />
          </div>
        </>
      )}
    </div>
  );
}
