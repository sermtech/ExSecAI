import { Select } from '../ui/Field';
import { useAgents } from '../../hooks/useAgents';
import { useSetWorkspaceOwner } from '../../hooks/useWorkspaces';
import type { Workspace } from '../../lib/types';

/**
 * The workspace's owner agent: a select of "(unowned)" plus every agent pack
 * (not external ones), a "private" marker, and the server's ownerError when the
 * owner pack no longer exists. A refused change (400) shows its message here.
 */
export default function WorkspaceOwnerControl({ workspace }: { workspace: Workspace }) {
  const { data: agents } = useAgents();
  const setOwner = useSetWorkspaceOwner(workspace.id);
  const packs = (agents ?? []).filter((a) => !a.external);
  const current = workspace.owner ?? '';
  // An owner whose pack is gone is not in the list; keep it selectable so the
  // select shows the truth instead of snapping to "(unowned)".
  const missing = current !== '' && agents !== undefined && !packs.some((a) => a.id === current);
  const error = setOwner.error?.message ?? workspace.ownerError ?? null;

  return (
    <div className="shrink-0 flex flex-wrap items-center gap-2 px-3 py-1 border-b border-line bg-bg text-cap">
      <label htmlFor={`ws-owner-${workspace.id}`} className="text-fg-muted">Owner</label>
      <Select
        id={`ws-owner-${workspace.id}`}
        aria-label="Owner"
        className="w-auto max-w-56"
        value={current}
        disabled={setOwner.isPending}
        invalid={!!error}
        onChange={(e) => setOwner.mutate(e.target.value === '' ? null : e.target.value)}
      >
        <option value="">(unowned)</option>
        {missing && <option value={current}>{current}</option>}
        {packs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
      {workspace.private && <span className="text-fg-muted">private</span>}
      {error && <span role="alert" className="text-err">{error}</span>}
    </div>
  );
}
