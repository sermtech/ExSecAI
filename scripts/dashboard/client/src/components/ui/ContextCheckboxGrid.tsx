import { useId } from 'react';
import { CheckRow } from '../settings/controls';

/** Agent execution contexts a setting can apply to. Default for ContextCheckboxGrid. */
export const AGENT_CONTEXTS = ['task', 'chat', 'live_assist', 'council', 'subagent'] as const;

/**
 * Grid of context checkboxes (task / chat / live_assist / ...) with a label +
 * description. A named `group`; each checkbox row is its own hit area (44px on a
 * touch screen), not a 12px box beside a label.
 */
export function ContextCheckboxGrid({ label, description, values, onChange, contexts }: {
  label: string;
  description: string;
  values: Record<string, boolean>;
  onChange: (ctx: string) => void;
  contexts?: readonly string[];
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={`${id}-label`} aria-describedby={`${id}-desc`} className="space-y-2">
      <div id={`${id}-label`} className="block text-body font-medium text-fg-2">{label}</div>
      <p id={`${id}-desc`} className="text-xs text-fg-muted mb-2">{description}</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-2">
        {(contexts || AGENT_CONTEXTS).map(ctx => (
          <CheckRow key={ctx} checked={!!values[ctx]} onChange={() => onChange(ctx)} className="text-xs text-fg-2">
            {ctx.replace(/_/g, ' ')}
          </CheckRow>
        ))}
      </div>
    </div>
  );
}
