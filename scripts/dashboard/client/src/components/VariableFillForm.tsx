import { useId, useState } from 'react';
import { Button } from './ui/Button';
import { Input } from './ui/Field';

/** The {{variable}} fill form shown before a saved prompt with variables is sent. */
export default function VariableFillForm({ variables, onSubmit, onCancel }: {
  variables: string[];
  onSubmit: (values: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const idBase = useId();
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(variables.map(v => [v, '']))
  );

  return (
    <form
      onSubmit={e => { e.preventDefault(); onSubmit(values); }}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}
      className="mt-2 p-3 rounded-lg bg-bg border border-line space-y-2"
    >
      <p className="text-cap text-fg-2">Fill in template variables (Enter to send, Esc to cancel):</p>
      {variables.map((v, i) => (
        <div key={v} className="flex items-center gap-2">
          <label htmlFor={`${idBase}-${v}`} className="w-24 shrink-0 truncate font-mono text-cap text-fg-muted" title={v}>{v}</label>
          <Input
            id={`${idBase}-${v}`}
            type="text"
            autoFocus={i === 0}
            value={values[v]}
            onChange={e => setValues(prev => ({ ...prev, [v]: e.target.value }))}
            className="flex-1 min-w-0"
          />
        </div>
      ))}
      <div className="flex gap-2 pt-1">
        <Button type="submit" variant="primary" size="sm">Send</Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
