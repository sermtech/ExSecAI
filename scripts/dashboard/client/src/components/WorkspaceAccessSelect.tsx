import { Field, Select } from './ui/Field';
import { useWorkspaces } from '../hooks/useWorkspaces';

export type WorkspaceAccess = 'read-only' | 'full';

export interface WorkspaceAccessValue {
  workspace?: string;
  access?: WorkspaceAccess;
}

/**
 * Which project (a registered workspace) a prompt or task runs inside, and with
 * what access. Shared by the prompt editor and the New task page so the two
 * cannot word it differently. The access tier only exists once a project is
 * chosen, and defaults to read-only; "No project" clears both.
 */
export default function WorkspaceAccessSelect({
  value,
  onChange,
}: {
  value: WorkspaceAccessValue;
  onChange: (next: WorkspaceAccessValue) => void;
}) {
  const { data: workspaces } = useWorkspaces();
  const list = workspaces ?? [];
  const known = !value.workspace || list.some((w) => w.id === value.workspace);

  return (
    <>
      <Field label="Run inside">
        <Select
          value={value.workspace ?? ''}
          onChange={(e) => {
            const workspace = e.target.value;
            onChange(workspace ? { workspace, access: value.access ?? 'read-only' } : {});
          }}
        >
          <option value="">No project (data root)</option>
          {!known && <option value={value.workspace}>{value.workspace}</option>}
          {list.map((w) => (
            <option key={w.id} value={w.id}>{w.name}</option>
          ))}
        </Select>
      </Field>
      {value.workspace && (
        <Field label="Access">
          <Select
            value={value.access ?? 'read-only'}
            onChange={(e) => onChange({ workspace: value.workspace, access: e.target.value as WorkspaceAccess })}
          >
            <option value="read-only">Read only - can look, cannot change</option>
            <option value="full">Full - can edit files</option>
          </Select>
        </Field>
      )}
    </>
  );
}
