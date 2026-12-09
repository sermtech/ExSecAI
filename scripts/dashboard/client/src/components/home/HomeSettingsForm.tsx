import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Field, Input, Select } from '../ui/Field';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { SaveButton } from '../ui/SaveButton';
import { PANEL_LABEL } from './today-model';
import { useSaveHomeSettings } from '../../hooks/useHome';
import { serverErrorMessage } from '../../hooks/useWorkflowContext';
import type { HomeAccountState, HomeGoogle, HomePanelSetting, HomeSettings } from '../../lib/types/home';

/**
 * Home's settings (AC9, D8): ONE form, drawn in Settings > Home and in the
 * Customize sheet on Home. It edits a draft of the `home` settings key and
 * saves it whole through `PUT /api/settings`; the SERVER validates, and its
 * refusal ("Morning time must be HH:MM, 00:00-23:59") is shown beside Save
 * as it was written. A save applies without a restart, and the page's
 * snapshot comes back with the effective value.
 */
export function HomeSettingsForm({ settings, accounts, taskLists, onSaved }: {
  /** The effective settings (`snapshot.settings`, defaults filled): the form's starting point. */
  settings: HomeSettings;
  /** The accounts Home reads now, to seed a custom account list. */
  accounts: HomeAccountState[];
  taskLists: HomeGoogle['taskLists'];
  onSaved?: () => void;
}) {
  const [draft, setDraft] = useState<HomeSettings>(settings);
  const [error, setError] = useState<string | null>(null);
  /** The draft as last saved: clean until the next edit, before the snapshot comes back with it. */
  const [savedJson, setSavedJson] = useState<string | null>(null);
  const save = useSaveHomeSettings();
  const json = JSON.stringify(draft);
  const saved = json === savedJson;
  const dirty = json !== JSON.stringify(settings) && !saved;

  const edit = (fn: (d: HomeSettings) => HomeSettings) => setDraft(fn);
  const weather = (patch: Partial<HomeSettings['weather']>) => edit((d) => ({ ...d, weather: { ...d.weather, ...patch } }));
  const tasks = (patch: Partial<HomeSettings['tasks']>) => edit((d) => ({ ...d, tasks: { ...d.tasks, ...patch } }));
  const panels = (fn: (p: HomePanelSetting[]) => HomePanelSetting[]) => edit((d) => ({ ...d, panels: fn(d.panels) }));
  const accountRows = (fn: (a: NonNullable<HomeSettings['accounts']>) => NonNullable<HomeSettings['accounts']>) =>
    edit((d) => ({ ...d, accounts: fn(d.accounts ?? []) }));

  const submit = async () => {
    setError(null);
    try {
      await save.mutateAsync(draft);
      setSavedJson(JSON.stringify(draft));
      onSaved?.();
    } catch (err) {
      setError(serverErrorMessage(err));
    }
  };

  const listLabel = (email: string) => accounts.find((a) => a.email === email)?.label ?? email;
  const num = (v: string) => (v.trim() === '' ? null : Number(v));

  return (
    <form
      aria-label="Home settings"
      className="flex flex-col gap-6"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
    >
      <Group title="Morning read">
        <Field label="Read Google every morning at" help="Agenda, tasks and mail are read once a day, and on Refresh.">
          <Input type="time" value={draft.googleRefreshAt} onChange={(e) => edit((d) => ({ ...d, googleRefreshAt: e.target.value }))} className="max-w-40" />
        </Field>
      </Group>

      <Group title="Accounts">
        <Check
          checked={draft.accounts === null}
          onChange={(all) => edit((d) => ({
            ...d,
            accounts: all ? null : accounts.map((a) => ({ email: a.email, label: a.label })),
          }))}
        >
          Every account in the calendar settings
        </Check>
        {draft.accounts !== null && (
          <div className="flex flex-col gap-2">
            {draft.accounts.map((a, i) => (
              <div key={i} className="flex flex-wrap items-end gap-2">
                <Field label="Email" className="flex-1 min-w-48">
                  <Input type="email" value={a.email} onChange={(e) => accountRows((xs) => xs.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))} />
                </Field>
                <Field label="Label" className="w-36">
                  <Input value={a.label} onChange={(e) => accountRows((xs) => xs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                </Field>
                <IconButton icon={X} label={`Remove ${a.email || 'account'}`} onClick={() => accountRows((xs) => xs.filter((_, j) => j !== i))} />
              </div>
            ))}
            <div>
              <Button type="button" size="sm" variant="ghost" icon={Plus} onClick={() => accountRows((xs) => [...xs, { email: '', label: '' }])}>
                Add account
              </Button>
            </div>
          </div>
        )}
      </Group>

      <Group title="Weather">
        <Check checked={draft.weather.enabled} onChange={(enabled) => weather({ enabled })}>Show the weather</Check>
        {draft.weather.enabled && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-3">
              <Field label="Location" className="flex-1 min-w-48">
                <Select value={draft.weather.mode} onChange={(e) => weather({ mode: e.target.value as 'last' | 'fixed' })}>
                  <option value="last">My phone&apos;s last location</option>
                  <option value="fixed">A fixed place</option>
                </Select>
              </Field>
              <Field label="Units" className="w-32">
                <Select value={draft.weather.units} onChange={(e) => weather({ units: e.target.value as 'F' | 'C' })}>
                  <option value="F">Fahrenheit</option>
                  <option value="C">Celsius</option>
                </Select>
              </Field>
            </div>
            {draft.weather.mode === 'fixed' && (
              <div className="flex flex-wrap gap-3">
                <Field label="Place name" className="flex-1 min-w-40">
                  <Input value={draft.weather.label ?? ''} onChange={(e) => weather({ label: e.target.value || null })} />
                </Field>
                <Field label="Latitude" className="w-32">
                  <Input type="number" step="any" value={draft.weather.lat ?? ''} onChange={(e) => weather({ lat: num(e.target.value) })} />
                </Field>
                <Field label="Longitude" className="w-32">
                  <Input type="number" step="any" value={draft.weather.lon ?? ''} onChange={(e) => weather({ lon: num(e.target.value) })} />
                </Field>
              </div>
            )}
          </div>
        )}
      </Group>

      <Group title="Tasks">
        {taskLists.length === 0
          ? <p className="text-cap text-fg-muted">No task lists yet: they appear after the first Google read.</p>
          : (
            <fieldset className="flex flex-col gap-1">
              <legend className="text-body font-medium text-fg-2 mb-1">Task lists (none ticked = every list)</legend>
              {taskLists.map((l) => (
                <Check
                  key={`${l.account}:${l.id}`}
                  checked={draft.tasks.lists.includes(l.id)}
                  onChange={(on) => tasks({ lists: on ? [...draft.tasks.lists, l.id] : draft.tasks.lists.filter((x) => x !== l.id) })}
                >
                  {listLabel(l.account)}: {l.title}
                </Check>
              ))}
            </fieldset>
          )}
        <Field label="Hide overdue tasks older than (days)" className="max-w-64">
          <Input type="number" min={0} max={3650} value={draft.tasks.overdueDays} onChange={(e) => tasks({ overdueDays: Number(e.target.value) })} />
        </Field>
        <Check checked={draft.tasks.includeUndated} onChange={(includeUndated) => tasks({ includeUndated })}>Show tasks with no due date</Check>
      </Group>

      <Group title="Todos">
        <Field label="Manager CLI path" help="The manager.py that reads and writes TODO.md.">
          <Input value={draft.todos.cli ?? ''} placeholder="E:/PROJECTS/toolbox/manager.py" onChange={(e) => edit((d) => ({ ...d, todos: { cli: e.target.value || null } }))} />
        </Field>
      </Group>

      <Group title="Panels">
        <ol className="flex flex-col divide-y divide-line">
          {draft.panels.map((p, i) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 py-1.5">
              <span className="flex-1 min-w-32 text-body text-fg">
                {PANEL_LABEL[p.id]}{p.id === 'projects' && <span className="text-fg-muted"> (not built yet)</span>}
              </span>
              <Check checked={p.visible} onChange={(visible) => panels((xs) => xs.map((x) => (x.id === p.id ? { ...x, visible } : x)))}>
                Show
              </Check>
              <div className="w-20">
                <Input
                  type="number" min={1} max={20} aria-label={`${PANEL_LABEL[p.id]} rows`} value={p.rows}
                  onChange={(e) => panels((xs) => xs.map((x) => (x.id === p.id ? { ...x, rows: Number(e.target.value) } : x)))}
                />
              </div>
              <IconButton icon={ArrowUp} label={`Move ${PANEL_LABEL[p.id]} up`} size="sm" disabled={i === 0} onClick={() => panels((xs) => move(xs, i, -1))} />
              <IconButton icon={ArrowDown} label={`Move ${PANEL_LABEL[p.id]} down`} size="sm" disabled={i === draft.panels.length - 1} onClick={() => panels((xs) => move(xs, i, 1))} />
            </li>
          ))}
        </ol>
      </Group>

      <div className="flex flex-wrap items-center gap-3">
        <SaveButton dirty={dirty} isPending={save.isPending} onClick={() => void submit()} />
        {error && <p role="alert" className="text-cap text-err">{error}</p>}
        {saved && !error && <p role="status" className="text-cap text-fg-muted">Saved</p>}
      </div>
    </form>
  );
}

function move<T>(xs: T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (j < 0 || j >= xs.length) return xs;
  const out = [...xs];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3 min-w-0">
      <legend className="text-body font-semibold text-fg mb-2">{title}</legend>
      {children}
    </fieldset>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (next: boolean) => void; children: ReactNode }) {
  return (
    <label className="inline-flex items-center gap-2 text-body text-fg-2 cursor-pointer">
      <TouchCheckbox checked={checked} onChange={onChange} />
      <span>{children}</span>
    </label>
  );
}
