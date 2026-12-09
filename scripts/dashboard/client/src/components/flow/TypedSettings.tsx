import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AtSign, Plus, Trash2 } from 'lucide-react';

import { useAutomationFiles } from '../../hooks/useAutomations';
import { useReferenceGroups } from '../../hooks/useReferenceGroups';
import type { ChoiceItem } from '../../lib/graph-edit';
import { carriesReference, dropAllowed, readDraggedRef } from '../../lib/reference-drag';
import { insertAtCursor, referenceText, type ReferenceGroup } from '../../lib/references';
import {
  blankValue, operandOf, type ConditionRow, type FieldRow, type FormProblems, type TypedForm,
} from '../../lib/typed-settings';
import type {
  AutomationRun, CatalogSetting, CatalogType, FlowDocument, FlowNode, NodeCatalog,
} from '../../lib/types';
import ReferencePicker from './ReferencePicker';
import { ReferenceTargetContext } from './reference-target';
import ResolvedPreview from './ResolvedPreview';
import { ResolveScopeContext, type ResolveScope } from './resolve-scope';
import { INPUT } from './shared';
import { TouchCheckbox } from '../ui/TouchCheckbox';

/**
 * The settings form of a TYPED node (and an agent step's prompt), generated from
 * the node catalog by setting `kind` -- see `lib/typed-settings.ts` for why the
 * catalog is the only definition and for the rules on keys.
 *
 * This file is presentation. The form's shape, every refusal and the conversion
 * back to `config` are pure and live in the lib; this only draws one control per
 * kind and shows each problem beside its field.
 */

const ERROR_BOX = 'text-micro leading-snug text-err';
const SMALL_BUTTON =
  'inline-flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-micro ' +
  'text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-40';

/**
 * A template box with an "Insert reference" button. Choosing from the picker
 * puts `{{ path }}` where the caret was (over the selection, if there was one) and
 * puts the caret after it.
 *
 * THE CARET IS REMEMBERED BY THE FIELD, not read off the box at insert time. By
 * then the person has clicked the button, so the box has lost focus, and a
 * blurred box is not guaranteed to keep reporting where its caret was: the
 * journey run found references landing at position 0. A box nobody has touched
 * has no caret to honour, so the reference is appended.
 */
export function TemplateField({ label, value, onChange, groupsFor, multiline = false, placeholder, rows = 3 }: {
  /** Names the control for assistive tech and tests: `aria-label`. */
  label: string;
  value: string;
  onChange: (next: string) => void;
  groupsFor: () => ReferenceGroup[];
  multiline?: boolean;
  placeholder?: string;
  rows?: number;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Where the caret was the last time the person had it; null = never touched.
  const caret = useRef<{ start: number; end: number } | null>(null);
  // Where to put the caret after an insert re-renders the box.
  const cursor = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const target = useContext(ReferenceTargetContext);

  // After an insert the value changes and React re-renders the box; only then
  // can the cursor be placed. Nothing else moves it.
  useEffect(() => {
    const el = multiline ? areaRef.current : inputRef.current;
    if (cursor.current === null || !el) return;
    el.focus();
    el.setSelectionRange(cursor.current, cursor.current);
    caret.current = { start: cursor.current, end: cursor.current };
    cursor.current = null;
  }, [value, multiline]);

  const remember = (el: HTMLTextAreaElement | HTMLInputElement) => {
    caret.current = { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.selectionStart ?? el.value.length };
  };
  const tracking = {
    onSelect: (e: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => remember(e.currentTarget),
    onKeyUp: (e: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => remember(e.currentTarget),
    onMouseUp: (e: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => remember(e.currentTarget),
    onBlur: (e: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => remember(e.currentTarget),
  };

  function insert(expr: string) {
    const at = caret.current ?? { start: value.length, end: value.length };
    const next = insertAtCursor(value, at.start, at.end, referenceText(expr));
    cursor.current = next.cursor;
    onChange(next.value);
    setOpen(false);
  }

  // The node view's Insert buttons and drops reach this box through the LAST-FOCUSED
  // registration. `insert` closes over the current value, so the registered function
  // reads it through a ref that every render refreshes.
  const insertRef = useRef(insert);
  const forward = useRef((expr: string) => insertRef.current(expr));
  const targetRef = useRef(target);
  useEffect(() => { insertRef.current = insert; targetRef.current = target; });
  // Unmounting (a tab switch) must not leave a dead box as the insert target.
  useEffect(() => {
    const fn = forward.current;
    return () => targetRef.current.unregister(fn);
  }, []);
  const focusing = { onFocus: () => target.register(forward.current) };

  // A drop needs the box to say it accepts one (preventDefault), and any other input
  // does not, so the cursor reads "not allowed" over a number or a choice. While a
  // field is in flight every box lights up; the one under it lights up harder.
  // WHERE it lands is the remembered caret (or the end): the browser reports no caret
  // for a custom drag type, so the drop point cannot be read.
  const dropping = {
    onDragOver: (e: React.DragEvent) => {
      if (!carriesReference(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      setOver(false);
      const expr = readDraggedRef(e.dataTransfer);
      if (expr === null) return;
      e.preventDefault();
      // Second gate, after the drag source's own: only what THIS setting may name.
      if (dropAllowed(expr, groupsFor())) insert(expr);
    },
  };
  const glow = over
    ? ' outline outline-2 outline-accent'
    : target.dragging ? ' outline outline-1 outline-accent/50' : '';

  return (
    <div>
      <div className="flex items-start gap-1">
        {multiline ? (
          <textarea
            ref={areaRef}
            aria-label={label}
            rows={rows}
            placeholder={placeholder}
            className={`${INPUT} min-w-0 flex-1 resize-y leading-relaxed${glow}`}
            value={value}
            onChange={(e) => { remember(e.target); onChange(e.target.value); }}
            {...tracking}
            {...focusing}
            {...dropping}
          />
        ) : (
          <input
            ref={inputRef}
            aria-label={label}
            placeholder={placeholder}
            className={`${INPUT} min-w-0 flex-1${glow}`}
            value={value}
            onChange={(e) => { remember(e.target); onChange(e.target.value); }}
            {...tracking}
            {...focusing}
            {...dropping}
          />
        )}
        <button
          type="button"
          aria-label={`insert reference into ${label}`}
          title="Insert a reference to an earlier node's output"
          onClick={() => setOpen((o) => !o)}
          className={SMALL_BUTTON}
        >
          <AtSign className="h-3 w-3" />
        </button>
      </div>
      {open && <ReferencePicker groups={groupsFor()} onInsert={insert} onClose={() => setOpen(false)} />}
      <ResolvedPreview text={value} />
    </div>
  );
}

/**
 * What a node's template boxes need to show "resolves to": null for a workflow,
 * which has no resolve route. Memoized so the boxes are not re-rendered by a
 * fresh object each render.
 */
function useResolveScope(doc: FlowDocument, node: FlowNode, run: AutomationRun | null): ResolveScope | null {
  const { name, form, graph } = doc;
  return useMemo(
    () => (form === 'workflow' ? null : { automation: name, nodeId: node.id, run, graph }),
    [name, form, graph, node.id, run],
  );
}

// ---------------------------------------------------------------------------
// One control per kind
// ---------------------------------------------------------------------------

export function ConditionsEditor({ setting, rows, onChange, catalog, groupsFor }: {
  setting: string;
  rows: ConditionRow[];
  onChange: (rows: ConditionRow[]) => void;
  catalog: NodeCatalog;
  groupsFor: () => ReferenceGroup[];
}) {
  const patch = (i: number, p: Partial<ConditionRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <div className="space-y-2">
      {rows.map((row, i) => {
        const operand = operandOf(catalog.conditionOps, row.op);
        return (
          <div key={i} className="space-y-1 rounded-md border border-line bg-[var(--surface-wash)] p-1.5">
            <TemplateField
              label={`${setting} ${i + 1} left`}
              placeholder="{{ something }}"
              value={row.left}
              onChange={(left) => patch(i, { left })}
              groupsFor={groupsFor}
            />
            <div className="flex items-center gap-1">
              <select
                aria-label={`${setting} ${i + 1} operator`}
                className={INPUT}
                value={row.op}
                // Changing the operator changes what the right side MEANS, so the
                // old operand is dropped rather than carried into a shape it was
                // never written for.
                onChange={(e) => patch(i, { op: e.target.value, right: '' })}
              >
                <option value="">-- operator --</option>
                {catalog.conditionOps.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
              </select>
              <button
                type="button"
                aria-label={`remove ${setting} ${i + 1}`}
                onClick={() => onChange(rows.filter((_, k) => k !== i))}
                className={SMALL_BUTTON}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
            {(operand === 'value' || operand === 'number') && (
              <TemplateField
                label={`${setting} ${i + 1} right`}
                placeholder={operand === 'number' ? 'a number' : 'value'}
                value={row.right}
                onChange={(right) => patch(i, { right })}
                groupsFor={groupsFor}
              />
            )}
            {operand === 'numbers' && (
              <input
                aria-label={`${setting} ${i + 1} right`}
                placeholder="numbers 1-5, comma separated"
                className={INPUT}
                value={row.right}
                onChange={(e) => patch(i, { right: e.target.value })}
              />
            )}
          </div>
        );
      })}
      <button type="button" className={SMALL_BUTTON} onClick={() => onChange([...rows, { left: '', op: '', right: '' }])}>
        <Plus className="h-3 w-3" /> Add condition
      </button>
    </div>
  );
}

function FieldsEditor({ setting, rows, onChange, groupsFor }: {
  setting: string;
  rows: FieldRow[];
  onChange: (rows: FieldRow[]) => void;
  groupsFor: () => ReferenceGroup[];
}) {
  const patch = (i: number, p: Partial<FieldRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <div className="space-y-1.5">
      {rows.map((row, i) => (
        <div key={i} className="flex flex-wrap items-start gap-1">
          {/* The width lives on the wrapper: INPUT is w-full, and two width classes on one element leave the winner to CSS order. */}
          <div className="w-28 shrink-0">
            <input
              aria-label={`${setting} ${i + 1} name`}
              placeholder="name"
              className={INPUT}
              value={row.name}
              onChange={(e) => patch(i, { name: e.target.value })}
            />
          </div>
          <div className="min-w-[10rem] flex-1">
            <TemplateField
              label={`${setting} ${i + 1} value`}
              placeholder="value or {{ reference }}"
              value={row.value}
              onChange={(value) => patch(i, { value })}
              groupsFor={groupsFor}
            />
          </div>
          <button
            type="button"
            aria-label={`remove ${setting} ${i + 1}`}
            onClick={() => onChange(rows.filter((_, k) => k !== i))}
            className={SMALL_BUTTON}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      ))}
      <button type="button" className={SMALL_BUTTON} onClick={() => onChange([...rows, { name: '', value: '' }])}>
        <Plus className="h-3 w-3" /> Add field
      </button>
    </div>
  );
}

/** A `file` setting: a choice among the text files in `rules/` and `templates/`, never a free path -- the loader refuses one that escapes the folder. */
function FilePicker({ automation, label, value, onChange }: {
  automation: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const rules = useAutomationFiles(automation, 'rules');
  const templates = useAutomationFiles(automation, 'templates');
  const listed = [...(rules.data ?? []), ...(templates.data ?? [])].map((f) => f.path);
  const err = rules.error ?? templates.error;
  return (
    <div>
      <select aria-label={label} className={INPUT} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">-- pick a file --</option>
        {value !== '' && !listed.includes(value) && <option value={value}>{value} (not found)</option>}
        {listed.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      {err instanceof Error && <p className={ERROR_BOX}>Could not list files: {err.message}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------

function SettingBlock({ setting, keyName, removable, onRemove, problems, children }: {
  setting: CatalogSetting;
  keyName: string;
  removable: boolean;
  onRemove: () => void;
  problems: string[] | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-mini text-fg-muted">
          {setting.label}
          {setting.required && <span className="text-err" title="required"> *</span>}
        </span>
        {removable && (
          <button type="button" aria-label={`remove ${keyName}`} onClick={onRemove} className={SMALL_BUTTON}>
            <Trash2 className="h-3 w-3" /> Remove
          </button>
        )}
      </div>
      {children}
      {setting.description && <p className="text-micro leading-snug text-fg-muted">{setting.description}</p>}
      {problems?.map((p) => <p key={p} role="alert" className={ERROR_BOX}>{p}</p>)}
    </div>
  );
}

/** Read-only rendering of one value, for a document the server said is not editable. */
function shown(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
}

/**
 * Every setting of one typed node, one control per catalog `kind`. Required
 * settings are always present; an optional one is added from the list at the
 * bottom and removed with its own button -- the only key changes a typed node
 * allows (its key set is fixed by the TYPE, not by the file).
 */
export default function TypedSettings({ doc, node, type, catalog, run, form, onChange, problems, editing }: {
  doc: FlowDocument;
  node: FlowNode;
  type: CatalogType;
  catalog: NodeCatalog;
  run: AutomationRun | null;
  form: TypedForm;
  onChange: (form: TypedForm) => void;
  problems: FormProblems;
  editing: boolean;
}) {
  const { groupsFor, filesError } = useReferenceGroups(doc, node, run, catalog, type);
  const scope = useResolveScope(doc, node, run);
  const set = (key: string, value: TypedForm[string]) => onChange({ ...form, [key]: value });
  const remove = (key: string) => {
    const next = { ...form };
    delete next[key];
    onChange(next);
  };

  const entries = Object.entries(type.settings);
  const present = entries.filter(([key]) => Object.hasOwn(form, key));
  const absent = entries.filter(([key, s]) => !Object.hasOwn(form, key) && !s.required);
  // A required setting missing from the form: the problem list names it, and it
  // is drawn so the owner can fill it in rather than only being told.
  const missingRequired = entries.filter(([key, s]) => s.required && !Object.hasOwn(form, key));

  if (!editing) {
    return (
      <dl className="space-y-1">
        {present.map(([key, s]) => (
          <div key={key} className="grid grid-cols-[104px_1fr] items-baseline gap-x-3 py-0.5">
            <dt className="text-mini text-fg-muted">{s.label}</dt>
            <dd className="whitespace-pre-wrap break-words font-mono text-cap text-fg">
              {shown(s.kind === 'fields' || s.kind === 'conditions' ? rowsAsJson(form[key]) : form[key])}
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  return (
    <ResolveScopeContext.Provider value={scope}>
    <div className="space-y-3">
      {[...missingRequired, ...present].map(([key, s]) => {
        const value = form[key];
        const label = `setting ${key}`;
        return (
          <SettingBlock
            key={key}
            setting={s}
            keyName={key}
            removable={!s.required}
            onRemove={() => remove(key)}
            problems={problems[key]}
          >
            {value === undefined ? (
              <button type="button" className={SMALL_BUTTON} onClick={() => set(key, blankValue(s))}>
                <Plus className="h-3 w-3" /> Set {s.label}
              </button>
            ) : s.kind === 'boolean' ? (
              <TouchCheckbox
                aria-label={label}
                checked={value === true}
                onChange={(next) => set(key, next)}
              />
            ) : s.kind === 'choice' ? (
              <select aria-label={label} className={INPUT} value={String(value)} onChange={(e) => set(key, e.target.value)}>
                {(s.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            ) : s.kind === 'file' ? (
              <FilePicker automation={doc.name} label={label} value={String(value)} onChange={(v) => set(key, v)} />
            ) : s.kind === 'template' ? (
              <TemplateField
                label={label}
                multiline
                value={String(value)}
                onChange={(v) => set(key, v)}
                groupsFor={() => groupsFor(key)}
              />
            ) : s.kind === 'json-schema' ? (
              <textarea
                aria-label={label}
                rows={7}
                spellCheck={false}
                className={`${INPUT} resize-y leading-snug`}
                value={String(value)}
                onChange={(e) => set(key, e.target.value)}
              />
            ) : s.kind === 'fields' ? (
              <FieldsEditor
                setting={key}
                rows={value as FieldRow[]}
                onChange={(rows) => set(key, rows)}
                groupsFor={() => groupsFor(key)}
              />
            ) : s.kind === 'conditions' ? (
              <ConditionsEditor
                setting={key}
                rows={value as ConditionRow[]}
                onChange={(rows) => set(key, rows)}
                catalog={catalog}
                groupsFor={() => groupsFor(key)}
              />
            ) : (
              // text and number. `type="text"` even for a number: a number input reports "" for every invalid keystroke, so the refusal could never quote what was typed.
              <input aria-label={label} className={INPUT} value={String(value)} onChange={(e) => set(key, e.target.value)} />
            )}
          </SettingBlock>
        );
      })}

      {absent.length > 0 && (
        <div>
          <div className="mb-1 text-cap font-semibold text-fg-2">Optional settings</div>
          <div className="flex flex-wrap gap-1">
            {absent.map(([key, s]) => (
              <button
                key={key}
                type="button"
                aria-label={`add ${key}`}
                title={s.description}
                className={SMALL_BUTTON}
                onClick={() => set(key, blankValue(s))}
              >
                <Plus className="h-3 w-3" /> {s.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {filesError && <p className={ERROR_BOX}>Could not list rules and templates: {filesError}</p>}
    </div>
    </ResolveScopeContext.Provider>
  );
}

/** Rows back to plain JSON-ish for the read-only view. */
function rowsAsJson(value: TypedForm[string] | undefined): unknown {
  if (!Array.isArray(value)) return value;
  return (value as Array<FieldRow | ConditionRow>).map((r) => ('name' in r ? { [r.name]: r.value } : r));
}

/**
 * An agent step's prompt, with the reference picker. A separate component because
 * the picker needs `rules/` and `templates/` -- and only a caller that HAS a
 * catalog can name the reserved roots, so a caller without one keeps the plain box.
 */
export function AgentPromptField({ doc, node, catalog, run, value, onChange }: {
  doc: FlowDocument;
  node: FlowNode;
  catalog: NodeCatalog;
  run: AutomationRun | null;
  value: string;
  onChange: (next: string) => void;
}) {
  const agentType = catalog.types.find((t) => t.type === 'agent') ?? null;
  const { groupsFor } = useReferenceGroups(doc, node, run, catalog, agentType);
  const scope = useResolveScope(doc, node, run);
  return (
    <ResolveScopeContext.Provider value={scope}>
      <TemplateField label="prompt" multiline rows={5} value={value} onChange={onChange} groupsFor={() => groupsFor(null)} />
    </ResolveScopeContext.Provider>
  );
}

const swap = (list: ChoiceItem[], a: number, b: number): ChoiceItem[] => {
  const next = [...list];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
};

/**
 * A `choices`-mode node's outputs (a `decide`'s choices) as an editable list.
 * `refusal` is `setChoices`' reason -- removing or moving a choice that has an
 * outgoing edge -- shown here so the reason sits beside the list it is about.
 */
export function ChoicesEditor({ choices, onChange, refusal }: {
  choices: ChoiceItem[];
  onChange: (next: ChoiceItem[]) => void;
  refusal: string | null;
}) {
  return (
    <div className="space-y-1.5">
      {choices.map((c, i) => (
        <div key={i} className="flex items-center gap-1">
          <input
            aria-label={`choice ${i + 1}`}
            className={INPUT}
            value={c.text}
            onChange={(e) => onChange(choices.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))}
          />
          <button
            type="button"
            aria-label={`move choice ${i + 1} up`}
            disabled={i === 0}
            onClick={() => onChange(swap(choices, i, i - 1))}
            className={SMALL_BUTTON}
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={`move choice ${i + 1} down`}
            disabled={i === choices.length - 1}
            onClick={() => onChange(swap(choices, i, i + 1))}
            className={SMALL_BUTTON}
          >
            <ArrowDown className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={`remove choice ${i + 1}`}
            onClick={() => onChange(choices.filter((_, k) => k !== i))}
            className={SMALL_BUTTON}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      ))}
      <button type="button" className={SMALL_BUTTON} onClick={() => onChange([...choices, { text: '', from: null }])}>
        <Plus className="h-3 w-3" /> Add choice
      </button>
      {refusal && <p role="alert" className={ERROR_BOX}>{refusal}</p>}
    </div>
  );
}
