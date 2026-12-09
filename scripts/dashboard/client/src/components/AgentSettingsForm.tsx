import { AGENT_SETTING_FIELDS, readSettings, setSetting, settingsProblem, type SettingField } from '../lib/agent-settings';
import { Field, Input, Select } from './ui/Field';
import { TouchCheckbox } from './ui/TouchCheckbox';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * One control per agent.md frontmatter key, over the SAME text the raw editor shows: every
 * change goes out as the whole new text (`lib/agent-settings.ts#setSetting` replaces only that
 * key's line). The server's rules stay the authority; the form only marks a required value left
 * blank. When the text cannot be read as settings it says why and edits nothing.
 */
export default function AgentSettingsForm({ text, onChange, readOnly }: {
  text: string;
  onChange: (next: string) => void;
  readOnly: boolean;
}) {
  const problem = settingsProblem(text);
  if (problem) {
    return <p role="note" className="text-body text-fg-2">{problem} Fix it in the Text view.</p>;
  }
  const values = readSettings(text);
  const set = (key: string) => (value: string) => onChange(setSetting(text, key, value));

  const control = (f: SettingField) => {
    const value = values[f.key] ?? '';
    const change = set(f.key);
    switch (f.type) {
      case 'select':
        return (
          <Select value={value} disabled={readOnly} onChange={(e) => change(e.target.value)}>
            {/* A kind the file holds that the server would refuse stays selectable, so the form never rewrites it silently. */}
            {f.options!.includes(value) ? null : <option value={value}>{value || '(blank)'}</option>}
            {f.options!.map((o) => <option key={o} value={o}>{o}</option>)}
          </Select>
        );
      case 'number':
        return <Input type="number" min={0} step={1} value={value} readOnly={readOnly} onChange={(e) => change(e.target.value)} />;
      case 'color':
        // A colour picker can only show a valid #rrggbb; anything else is shown as the
        // text it is, so it can be corrected (the server reports it as a finding).
        return HEX_COLOR.test(value) ? (
          <div className="flex items-center gap-2">
            <Input type="color" className="w-14 p-0.5" value={value} disabled={readOnly} onChange={(e) => change(e.target.value)} />
            <span className="font-mono text-cap text-fg-muted">{value}</span>
          </div>
        ) : (
          <Input type="text" value={value} readOnly={readOnly} placeholder="#rrggbb" onChange={(e) => change(e.target.value)} />
        );
      default:
        return <Input type="text" value={value} readOnly={readOnly} onChange={(e) => change(e.target.value)} />;
    }
  };

  return (
    <div className="h-full overflow-y-auto grid gap-4 content-start sm:grid-cols-2">
      {AGENT_SETTING_FIELDS.map((f) => {
        const value = values[f.key] ?? '';
        if (f.type === 'checkbox') {
          return (
            <div key={f.key}>
              <label className="flex items-center gap-2 text-body font-medium text-fg-2">
                <TouchCheckbox checked={value === 'true'} disabled={readOnly} onChange={(next) => set(f.key)(String(next))} />
                {f.label}
              </label>
              {f.hint && <p className="text-cap text-fg-muted mt-1">{f.hint}</p>}
            </div>
          );
        }
        return (
          <Field
            key={f.key}
            label={f.label}
            required={f.required}
            help={f.hint}
            error={f.required && value === '' ? `${f.label} needs a value` : undefined}
          >
            {control(f)}
          </Field>
        );
      })}
    </div>
  );
}
