import { useState } from 'react';
import { Plus, Trash2, Loader2, Clock } from 'lucide-react';
import {
  useWorkspaceSchedule,
  useCreateWorkspaceScheduleEntry,
  useDeleteWorkspaceScheduleEntry,
} from '../../hooks/useWorkspaceSchedule';
import type { WorkspaceScheduleEntry } from '../../lib/types/workspace';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Input, Select, Textarea } from '../ui/Field';

function formatNextRun(ts: string | null | undefined): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return ts;
  }
}

function EntryRow({ entry, onDelete }: { entry: WorkspaceScheduleEntry; onDelete: (id: string) => void }) {
  return (
    <div className="py-2.5 border-b border-line last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-body font-medium text-fg truncate flex-1" title={entry.title}>
          {entry.title}
        </span>
        <IconButton icon={Trash2} label="Delete schedule entry" size="sm" onClick={() => onDelete(entry.id)} />
      </div>
      <div className="text-mini text-fg-muted font-mono mb-0.5" title="Cron expression">
        {entry.cron}
      </div>
      <div className="text-mini text-fg-2 line-clamp-2 mb-1" title={entry.prompt}>
        {entry.prompt}
      </div>
      <div className="flex items-center gap-1 text-micro text-fg-muted">
        <Clock className="w-3 h-3" />
        <span>Next: <span className="font-mono tabular-nums">{formatNextRun(entry.nextRun)}</span></span>
      </div>
    </div>
  );
}

export default function WorkspaceScheduleTab({ workspaceId }: { workspaceId: string }) {
  const { data, isLoading } = useWorkspaceSchedule(workspaceId);
  const createEntry = useCreateWorkspaceScheduleEntry(workspaceId);
  const deleteEntry = useDeleteWorkspaceScheduleEntry(workspaceId);

  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [cron, setCron] = useState('');
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<'local' | 'worktree'>('local');

  const handleCreate = () => {
    if (!cron.trim() || !prompt.trim()) return;
    createEntry.mutate(
      { title: title.trim() || undefined, cron: cron.trim(), prompt: prompt.trim(), mode },
      {
        onSuccess: () => {
          setTitle('');
          setCron('');
          setPrompt('');
          setMode('local');
          setShowForm(false);
        },
      },
    );
  };

  const entries = data?.entries ?? [];

  return (
    <div className="p-3 space-y-2">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-note font-semibold text-fg">
          Schedule <span className="font-mono tabular-nums text-fg-muted font-normal">({entries.length})</span>
        </h3>
        <Button variant="secondary" size="sm" icon={Plus} aria-expanded={showForm} onClick={() => setShowForm(v => !v)}>
          New
        </Button>
      </div>

      {showForm && (
        <div className="p-2 bg-surface-2 rounded-lg border border-line space-y-2">
          <Input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (optional)"
            aria-label="Title (optional)"
          />
          <Input
            type="text"
            value={cron}
            onChange={(e) => setCron(e.target.value)}
            placeholder="Cron or 'every 5 minutes'"
            aria-label="Schedule (cron or 'every 5 minutes')"
            className="font-mono"
          />
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Prompt..."
            aria-label="Prompt"
            rows={3}
            className="resize-y"
          />
          <Select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'local' | 'worktree')}
            title="Execution mode"
            aria-label="Execution mode"
          >
            <option value="local">Local (current branch)</option>
            <option value="worktree">Worktree (isolated)</option>
          </Select>
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setTitle(''); setCron(''); setPrompt(''); }}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={handleCreate} disabled={!cron.trim() || !prompt.trim() || createEntry.isPending}>
              {createEntry.isPending ? 'Creating...' : 'Create'}
            </Button>
          </div>
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-6 text-fg-muted">
          <Loader2 className="w-4 h-4 animate-spin" />
        </div>
      )}

      {!isLoading && entries.length === 0 && (
        <div className="text-center py-6 text-cap text-fg-muted">
          No schedule entries.
        </div>
      )}

      {entries.length > 0 && (
        <div>
          {entries.map(entry => (
            <EntryRow key={entry.id} entry={entry} onDelete={(id) => deleteEntry.mutate(id)} />
          ))}
        </div>
      )}
    </div>
  );
}
