import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FolderOpen, Plus, Search } from 'lucide-react';
import { useWorkspaces, useDeleteWorkspace } from '../hooks/useWorkspaces';
import { useConfirm } from '../contexts/confirm-context-value';
import { useWorkspaceActivity } from '../hooks/useWorkspaceActivity';
import WorkspaceCard from '../components/workspace/WorkspaceCard';
import CreateWorkspaceDialog from '../components/workspace/CreateWorkspaceDialog';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { Input } from '../components/ui/Field';

export default function WorkspacesPage() {
  const { data: workspaces, isLoading } = useWorkspaces();
  // ONE subscription for the whole grid, off the shared SSE connection. A
  // per-card hook would be the same topic N times, and a per-card socket is
  // what the stream hub exists to prevent.
  const { activity } = useWorkspaceActivity();
  const navigate = useNavigate();
  const deleteMutation = useDeleteWorkspace();
  const confirm = useConfirm();
  const [showCreateLocal, setShowCreate] = useState(false);
  // `?new=1` opens the create dialog: the chat panel's "+ Project" lands here,
  // so a new project is made by the ONE existing create flow. Derived, not an
  // effect, so it also works when the page is already mounted.
  const [searchParams, setSearchParams] = useSearchParams();
  const showCreate = showCreateLocal || searchParams.get('new') === '1';
  const closeCreate = () => {
    setShowCreate(false);
    if (searchParams.has('new')) {
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  };
  const [searchQuery, setSearchQuery] = useState('');

  const handleDelete = async (id: string) => {
    if (await confirm({
      title: 'Remove this workspace from the list?',
      message: 'The folder and its .exsecai/ directory will not be deleted.',
      confirmLabel: 'Remove',
    })) {
      deleteMutation.mutate(id);
    }
  };

  const filtered = workspaces?.filter((ws) =>
    ws.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="max-w-4xl mx-auto px-1 sm:px-4 py-2 sm:py-6">
      {/* Calm header (2026-10-27): the large title with the one accent-filled
          control beside it; the description is a quiet line under the title. */}
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h1 className="text-heading font-semibold text-fg">Workspaces</h1>
          <p className="text-cap text-fg-muted mt-0.5">
            Open any folder as an AI-powered workspace with chat, file browsing, and Ralph loops.
          </p>
        </div>
        <Button variant="primary" icon={Plus} onClick={() => setShowCreate(true)} className="shrink-0" aria-label="Add Workspace">
          Add
        </Button>
      </div>

      {/* Search filter (C3) */}
      {workspaces && workspaces.length > 0 && (
        <div className="relative mb-4">
          <Input
            type="text"
            aria-label="Search workspaces"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`Search ${workspaces.length} workspace${workspaces.length === 1 ? '' : 's'}`}
            className="pl-8"
          />
          <Icon icon={Search} size="xs" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none" />
        </div>
      )}

      {isLoading && (
        <div className="text-body text-fg-muted py-8 text-center">Loading workspaces...</div>
      )}

      {workspaces && workspaces.length === 0 && (
        <div className="text-center py-16 border border-dashed border-line rounded-xl">
          <Icon icon={FolderOpen} size="lg" className="text-fg-muted mx-auto mb-3" />
          <p className="text-note font-semibold text-fg mb-1">No workspaces yet</p>
          <p className="text-cap text-fg-muted mb-4">Add a folder to get started with an AI-powered IDE experience.</p>
          <Button variant="primary" onClick={() => setShowCreate(true)}>Add Your First Workspace</Button>
        </div>
      )}

      {filtered && filtered.length > 0 && (
        <div className="rounded-xl border border-line bg-surface overflow-hidden divide-y divide-line">
          {filtered.map((ws) => (
            <WorkspaceCard
              key={ws.id}
              workspace={ws}
              onDelete={() => { void handleDelete(ws.id); }}
              activity={activity[ws.id]}
            />
          ))}
        </div>
      )}

      {filtered && filtered.length === 0 && workspaces && workspaces.length > 0 && (
        <div className="text-body text-fg-muted py-8 text-center">
          No workspaces match "{searchQuery}"
        </div>
      )}

      {showCreate && (
        <CreateWorkspaceDialog onClose={closeCreate} onCreated={(ws) => navigate(`/workspaces/${ws.id}`)} />
      )}
    </div>
  );
}
