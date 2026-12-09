import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Code2, GitMerge, Plus, Search, StickyNote, X, Zap, type LucideIcon } from 'lucide-react';

import { useAutomationFiles } from '../../hooks/useAutomations';
import { typedNodeAsks, type TypedAnswer, type WireFrom } from '../../lib/graph-edit';
import { configFromForm, type ConditionRow } from '../../lib/typed-settings';
import type { CatalogGroup, CatalogType, NodeCatalog } from '../../lib/types';
import { ConditionsEditor } from './TypedSettings';
import { GROUP_ICONS } from './group-icons';
import { INPUT } from './shared';

/**
 * What "Add node" produces -- a REQUEST, not a graph edit. `AutomationsPage`
 * owns applying it (via `lib/graph-edit.ts`) to the draft, because this
 * component has no graph to apply it to and no business refusing anything
 * beyond what the id itself looks like.
 */
export type AddNodeRequest =
  | { kind: 'agent'; id: string; harness: string; prompt: string }
  | { kind: 'typed'; type: string; id: string; settings?: Record<string, TypedAnswer>; choices?: string[] }
  | { kind: 'merge'; id: string }
  | { kind: 'note'; id: string }
  | { kind: 'from-code'; id: string; nodeKind: 'step' | 'branch' };

const MENU_ITEM =
  'flex w-full items-start gap-3 px-4 py-2 text-left ' +
  'hover:bg-[var(--surface-wash)] focus-visible:bg-[var(--surface-wash)] focus-visible:outline-none ' +
  'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent';

const GROUP_ORDER: { group: CatalogGroup; title: string }[] = [
  { group: 'read', title: 'Read' },
  { group: 'logic', title: 'Logic' },
  { group: 'think', title: 'Think' },
  { group: 'act', title: 'Act' },
  { group: 'report', title: 'Report' },
];

/**
 * A group with MORE items than this is one drill-in row at the top level (n8n's
 * category arrows) instead of being listed in full. In the real catalog only Logic
 * (seven) drills, so the common picks stay one click away.
 */
const DRILL_AT = 4;

/** What the inline form is adding: a catalog type, the legacy hard-wired agent item, or a body-free kind. */
type FormTarget =
  | { kind: 'type'; type: CatalogType }
  | { kind: 'legacy-agent' }
  | { kind: 'merge' }
  | { kind: 'note' };

/** One row of the panel. `group` null: Merge, Note and the legacy agent, which are not catalog types. */
type Entry = {
  key: string;
  label: string;
  description: string;
  icon: LucideIcon;
  group: CatalogGroup | null;
  /** Why it cannot be picked, or undefined. */
  blocked?: string;
  target: FormTarget;
};

/**
 * Asked settings whose value is a path inside the automation's folder. The
 * catalog has no flag for this (`file.path` and `compose.template` are plain
 * `template` settings whose description says "relative to the automation"), so
 * the two keys are named here, once. The picker only SUGGESTS; typing stays free.
 */
const PATH_SETTING_KEYS: ReadonlySet<string> = new Set(['path', 'template']);
const NO_GROUPS = () => [];

/** Suggestions for a path box: the automation's own text files. Rendered only where needed, so the rest of the menu needs no query client. */
function PathSuggestions({ automation, listId }: { automation: string; listId: string }) {
  const rules = useAutomationFiles(automation, 'rules');
  const templates = useAutomationFiles(automation, 'templates');
  const data = useAutomationFiles(automation, 'data');
  const paths = [...(rules.data ?? []), ...(templates.data ?? []), ...(data.data ?? [])].map((f) => f.path);
  return <datalist id={listId}>{paths.map((p) => <option key={p} value={p} />)}</datalist>;
}

const splitChoices = (text: string): string[] => text.split(',').map((c) => c.trim()).filter((c) => c.length > 0);

/** One item: icon, title and a one-line description (n8n's node creator row). */
function ItemRow({ icon: Icon, label, description, blocked, onPick, trailing }: {
  icon: LucideIcon; label: string; description: string; blocked?: string; onPick: () => void; trailing?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={label}
      disabled={blocked !== undefined}
      title={blocked ?? description}
      className={MENU_ITEM}
      onClick={onPick}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-fg-2" />
      <span className="min-w-0 flex-1">
        <span className="block text-mini font-medium text-fg">{label}</span>
        <span data-item-description className="block truncate text-micro text-fg-muted">{description}</span>
      </span>
      {trailing}
    </button>
  );
}

/**
 * THE NODE CREATOR (canvas slice 5, after n8n's): a full-height panel on the right
 * of the canvas with a search box; every item is an icon + title + one-line
 * description, grouped Read / Logic / Think / Act / Report, a big group behind a
 * drill-in row. EVERY door opens this one panel -- the toolbar's Add node, the rail's
 * "+", Tab, an output's "+", a connection dropped on empty canvas, an edge's "+" --
 * and the page says which port it is wired from. Picking an item opens its asked
 * settings in the same panel. Escape, Cancel, the X or a click outside closes it.
 */
export default function AddNodeMenu({ catalog, automation, harnesses, codeOnly, validateId, onAdd, wireFrom, error, onDismiss, attachTo, insertBefore, catalogOnly, groupTitles, suggestId }: {
  /** The typed-node catalog. Absent (loading, or not served) leaves Agent step, Merge, Note and From code. */
  catalog?: NodeCatalog | null;
  /** The automation being edited: its files are suggested for a path setting. Absent, the path box is plain text. */
  automation?: string;
  /** Harnesses INSTALLED here (`GET /api/agent-harnesses`). The server derives `agent:<harness>` from the step, so `uses` no longer limits this. Empty disables the agent step. */
  harnesses: string[];
  /** Body ids in `bodies.ts` with no node yet (`bodiesWithoutNodes`). */
  codeOnly: string[];
  /** Live feedback as the id is typed. Returns the reason it is not usable, or null. */
  validateId: (id: string) => string | null;
  /** `wireFrom` is passed back only when the panel was opened from a port. */
  onAdd: (request: AddNodeRequest, wireFrom?: WireFrom) => void;
  /**
   * Opened from a port (spec E2/E3): the new node is pre-wired from it, and a Note
   * is not offered (it takes no connections). Absent: the toolbar, the rail or Tab.
   */
  wireFrom?: WireFrom;
  /** The page's refusal of the last add, shown at the top of the panel. */
  error?: string | null;
  /** Closes the panel: Escape, Cancel, the X, a click outside. */
  onDismiss: () => void;
  /**
   * Opened with no `wireFrom`: the node id the page will wire the new node after (`defaultWireFrom`),
   * or null when it cannot pick one. Absent means no hint. The page decides the wire; this only says it.
   */
  attachTo?: string | null;
  /** Opened on an edge's "+" (canvas slice 4): the edge's target, so the panel says "Between <source> and <target>". The page does the insert. */
  insertBefore?: string;
  /**
   * Offer ONLY the catalog's types, listed in full (no drill-in): no Agent step,
   * Merge or Note. `/flows` feeds the ICM library as the catalog, where a step is
   * always a library piece.
   */
  catalogOnly?: boolean;
  /** Overrides a group's heading; a group not named keeps its default title. */
  groupTitles?: Partial<Record<CatalogGroup, string>>;
  /** The id field's starting value for a picked catalog type (`/flows`: the source step's id); empty when absent. */
  suggestId?: (type: string) => string;
}) {
  const [target, setTarget] = useState<FormTarget | null>(null);
  const [id, setId] = useState('');
  const [harness, setHarness] = useState(harnesses[0] ?? '');
  const [prompt, setPrompt] = useState('');
  const [choices, setChoices] = useState('');
  /** The values of the settings the catalog says this type needs at add time, by setting key. */
  const [values, setValues] = useState<Record<string, string>>({});
  /** The rows of each asked `conditions` setting, edited with the settings form's own row editor. */
  const [rowsByKey, setRowsByKey] = useState<Record<string, ConditionRow[]>>({});
  /**
   * Enter was pressed on an unfinished form. Until then, or until an id is typed,
   * no problem is shown in red: a fresh form saying "Name the node." before anything
   * was typed read as an error (BUILD-31). The Add button's title still says why.
   */
  const [tried, setTried] = useState(false);
  const [query, setQuery] = useState('');
  /** The group drilled into, or null at the top level. */
  const [drilled, setDrilled] = useState<CatalogGroup | null>(null);

  // FOCUS GOES BACK TO THE OPENER on close. Read during the FIRST RENDER, before the
  // search box's autoFocus moves it; on close the panel's DOM is gone and focus sits on
  // the body, which is where a Tab used to reopen this panel (fix round 1). Focus the
  // user already moved somewhere else is left alone.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => () => {
    const active = document.activeElement;
    if (opener instanceof HTMLElement && opener.isConnected && (!active || active === document.body)) opener.focus();
  }, [opener]);

  // The list is a `role=menu`, so the arrow keys walk its items (from the search box too).
  const menuRef = useRef<HTMLDivElement>(null);
  function moveInMenu(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const down = e.key === 'ArrowDown';
    items[at < 0 ? (down ? 0 : items.length - 1) : (at + (down ? 1 : -1) + items.length) % items.length].focus();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDismiss(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  const asks = target?.kind === 'type'
    ? typedNodeAsks(target.type)
    : { settings: [], prompt: target?.kind === 'legacy-agent', choices: false, harness: target?.kind === 'legacy-agent' };
  const isAgent = target?.kind === 'legacy-agent' || (target?.kind === 'type' && target.type.type === 'agent');

  const idProblem = target ? validateId(id) : null;
  const promptProblem = asks.prompt && prompt.trim().length === 0 ? 'Name a prompt.' : null;
  const conditionRows = (key: string): ConditionRow[] => rowsByKey[key] ?? [{ left: '', op: '', right: '' }];
  /** One asked conditions setting run through the settings form's own rules: the rows as config, and the first problem. */
  function conditionsAnswer(key: string): { rows: Record<string, unknown>[]; problem: string | null } {
    if (target?.kind !== 'type' || !catalog) return { rows: [], problem: 'The condition editor needs the node catalog.' };
    const narrowed = { ...target.type, settings: { [key]: target.type.settings[key] } };
    const { config, problems } = configFromForm(narrowed, { [key]: conditionRows(key) }, catalog.conditionOps);
    return { rows: (config[key] as Record<string, unknown>[] | undefined) ?? [], problem: problems[key]?.[0] ?? null };
  }
  const settingProblem = asks.settings
    .map((s) => (s.kind === 'conditions'
      ? conditionsAnswer(s.key).problem
      : ((values[s.key] ?? '').trim().length === 0 ? `${s.label} is required.` : null)))
    .find((p) => p !== null) ?? null;
  const choiceList = splitChoices(choices);
  const choicesProblem = asks.choices && choiceList.length < 2 ? 'List at least two choices, separated by commas.' : null;
  const canAdd = target !== null && !idProblem && !promptProblem && !settingProblem && !choicesProblem;

  function reset() {
    setTried(false);
    setTarget(null);
    setId('');
    setHarness(harnesses[0] ?? '');
    setPrompt('');
    setChoices('');
    setValues({});
    setRowsByKey({});
  }

  /** Opened from a port, `onAdd` also gets that port; otherwise the request alone. */
  function emit(request: AddNodeRequest) {
    if (wireFrom) onAdd(request, wireFrom);
    else onAdd(request);
  }

  /** Cancel: back to nothing, and close the panel. */
  function cancel() {
    reset();
    onDismiss();
  }

  function begin(next: FormTarget) {
    setTarget(next);
    if (next.kind === 'type' && suggestId) setId(suggestId(next.type.type));
    setHarness(harnesses[0] ?? '');
  }

  function submit() {
    if (!canAdd || !target) {
      setTried(true);
      return;
    }
    if (isAgent) emit({ kind: 'agent', id, harness, prompt });
    else if (target.kind === 'type') {
      emit({
        kind: 'typed',
        type: target.type.type,
        id,
        ...(asks.settings.length > 0
          ? {
            settings: Object.fromEntries(asks.settings.map((s): [string, TypedAnswer] => [
              s.key,
              s.kind === 'conditions' ? conditionsAnswer(s.key).rows : (values[s.key] ?? ''),
            ])),
          }
          : {}),
        ...(asks.choices ? { choices: choiceList } : {}),
      });
    } else emit({ kind: target.kind, id });
    reset();
  }

  const catalogTypes = catalog?.types ?? [];
  const hasAgentType = catalogTypes.some((t) => t.type === 'agent');
  const noHarnessReason = 'No agent harness is installed on this machine.';
  const noHarness = harnesses.length === 0 ? noHarnessReason : undefined;

  const entries: Entry[] = [
    ...catalogTypes.map((t): Entry => ({
      key: t.type,
      label: t.label,
      description: t.description,
      icon: t.type === 'agent' ? Zap : GROUP_ICONS[t.group],
      group: t.group,
      blocked: t.type === 'agent' ? noHarness : undefined,
      target: { kind: 'type', type: t },
    })),
    ...(hasAgentType || catalogOnly ? [] : [{
      key: 'legacy-agent', label: 'Agent step', description: 'Run a full agent session with tools.',
      icon: Zap, group: null, blocked: noHarness, target: { kind: 'legacy-agent' },
    } satisfies Entry]),
    ...(catalogOnly ? [] : [{
      key: 'merge', label: 'Merge', description: 'Join several paths into one node.', icon: GitMerge, group: null, target: { kind: 'merge' },
    } satisfies Entry]),
    // A Note takes no connections, so a panel opened from a port does not offer one.
    ...(wireFrom || catalogOnly ? [] : [{
      key: 'note', label: 'Note', description: 'A sticky note on the canvas; it runs nothing.',
      icon: StickyNote, group: null, target: { kind: 'note' },
    } satisfies Entry]),
  ];

  const q = query.trim().toLowerCase();
  const matches = entries.filter((e) => e.blocked === undefined && `${e.label} ${e.description} ${e.key}`.toLowerCase().includes(q));
  const codeMatches = codeOnly.filter((bodyId) => bodyId.toLowerCase().includes(q));

  const row = (e: Entry) => (
    <ItemRow key={e.key} icon={e.icon} label={e.label} description={e.description} blocked={e.blocked} onPick={() => begin(e.target)} />
  );
  const heading = (title: string) => <div className="px-4 pb-1 pt-3 text-cap font-semibold text-fg-2">{title}</div>;

  const fromCode = codeMatches.length > 0 && (
    <div className="mt-1 border-t border-line pt-1">
      {heading('From code')}
      {codeMatches.map((bodyId) => (
        <div key={bodyId} className="flex items-center gap-2 px-4 py-1">
          <Code2 className="h-4 w-4 shrink-0 text-fg-2" />
          <span className="min-w-0 flex-1 truncate font-mono text-micro text-fg-2" title={bodyId}>
            {bodyId}
          </span>
          <button
            type="button"
            role="menuitem"
            className="rounded-[4px] border border-line px-1.5 py-0.5 text-micro text-fg-2 hover:border-line-strong"
            onClick={() => emit({ kind: 'from-code', id: bodyId, nodeKind: 'step' })}
          >
            step
          </button>
          <button
            type="button"
            role="menuitem"
            className="rounded-[4px] border border-line px-1.5 py-0.5 text-micro text-fg-2 hover:border-line-strong"
            onClick={() => emit({ kind: 'from-code', id: bodyId, nodeKind: 'branch' })}
          >
            branch
          </button>
        </div>
      ))}
    </div>
  );

  function listBody() {
    // SEARCHING flattens every group, drilled or not, into one list.
    if (q.length > 0) {
      return (
        <>
          {matches.map(row)}
          {fromCode}
          {matches.length === 0 && codeMatches.length === 0 && (
            <div className="px-4 py-3 text-mini text-fg-muted">No node matches "{query.trim()}".</div>
          )}
        </>
      );
    }
    if (drilled) {
      const title = groupTitles?.[drilled] ?? GROUP_ORDER.find((g) => g.group === drilled)?.title ?? drilled;
      return (
        <>
          <button
            type="button"
            aria-label="Back"
            onClick={() => setDrilled(null)}
            className="flex w-full items-center gap-1 px-3 py-2 text-left text-mini font-semibold text-fg-2 hover:bg-[var(--surface-wash)]"
          >
            <ChevronLeft className="h-4 w-4" /> {title}
          </button>
          {entries.filter((e) => e.group === drilled).map(row)}
        </>
      );
    }
    return (
      <>
        {GROUP_ORDER.map(({ group, title: defaultTitle }) => {
          const title = groupTitles?.[group] ?? defaultTitle;
          const inGroup = entries.filter((e) => e.group === group);
          if (inGroup.length === 0) return null;
          if (inGroup.length <= DRILL_AT || catalogOnly) return <div key={group}>{heading(title)}{inGroup.map(row)}</div>;
          return (
            <ItemRow
              key={group}
              icon={GROUP_ICONS[group]}
              label={title}
              description={`${inGroup.slice(0, 3).map((e) => e.label).join(', ')} and ${inGroup.length - 3} more`}
              onPick={() => setDrilled(group)}
              trailing={<ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-fg-muted" />}
            />
          );
        })}
        <div className={catalogTypes.length > 0 ? 'mt-1 border-t border-line pt-1' : undefined}>
          {entries.filter((e) => e.group === null).map(row)}
        </div>
        {fromCode}
      </>
    );
  }

  const formPanel = target ? (
        <div className="flex flex-wrap items-center gap-1.5 px-4 py-3">
          {isAgent ? <Zap className="h-3.5 w-3.5 text-fg-muted" />
            : target.kind === 'merge' ? <GitMerge className="h-3.5 w-3.5 text-fg-muted" />
              : target.kind === 'note' ? <StickyNote className="h-3.5 w-3.5 text-fg-muted" />
                : <Plus className="h-3.5 w-3.5 text-fg-muted" />}
          {target.kind === 'type' && (
            <>
              <span className="text-mini text-fg-2">{target.type.label}</span>
              <p className="w-full basis-full text-micro text-fg-muted">{target.type.description}</p>
            </>
          )}
          <input
            aria-label="new node id"
            placeholder="id"
            className={`${INPUT} w-32`}
            value={id}
            onChange={(e) => setId(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') cancel(); }}
            autoFocus
          />
          {asks.harness && (
            <select
              aria-label="harness"
              className={`${INPUT} w-28`}
              value={harness}
              onChange={(e) => setHarness(e.target.value)}
            >
              {harnesses.map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          )}
          {asks.settings.map((s) => s.kind === 'conditions' && catalog ? (
            <div key={s.key} className="w-full basis-full">
              <div className="mb-1 text-cap font-semibold text-fg-2">{s.label}</div>
              <ConditionsEditor
                setting={s.key}
                rows={conditionRows(s.key)}
                onChange={(rows) => setRowsByKey({ ...rowsByKey, [s.key]: rows })}
                catalog={catalog}
                groupsFor={NO_GROUPS}
              />
            </div>
          ) : s.kind === 'choice' ? (
            <select
              key={s.key}
              aria-label={s.key}
              title={s.label}
              className={`${INPUT} w-28`}
              value={values[s.key] ?? ''}
              onChange={(e) => setValues({ ...values, [s.key]: e.target.value })}
            >
              <option value="">{s.label}</option>
              {(s.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : (
            <span key={s.key} className="contents">
              <input
                aria-label={s.key}
                placeholder={s.label}
                className={`${INPUT} w-48`}
                list={automation && PATH_SETTING_KEYS.has(s.key) ? `add-node-files-${s.key}` : undefined}
                value={values[s.key] ?? ''}
                onChange={(e) => setValues({ ...values, [s.key]: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && canAdd) submit(); if (e.key === 'Escape') cancel(); }}
              />
              {automation && PATH_SETTING_KEYS.has(s.key) && <PathSuggestions automation={automation} listId={`add-node-files-${s.key}`} />}
            </span>
          ))}
          {asks.prompt && (
            <input
              aria-label="prompt"
              placeholder="prompt"
              className={`${INPUT} w-48`}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && canAdd) submit(); if (e.key === 'Escape') cancel(); }}
            />
          )}
          {asks.choices && (
            <input
              aria-label="choices"
              placeholder="choices, comma separated"
              className={`${INPUT} w-48`}
              value={choices}
              onChange={(e) => setChoices(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && canAdd) submit(); if (e.key === 'Escape') cancel(); }}
            />
          )}
          <button
            type="button"
            disabled={!canAdd}
            onClick={submit}
            title={idProblem ?? promptProblem ?? settingProblem ?? choicesProblem ?? 'Add this node to the canvas'}
            className="rounded-md border border-line px-2 py-1 text-mini text-fg-2 hover:border-line-strong disabled:opacity-40"
          >
            Add
          </button>
          <button
            type="button"
            onClick={cancel}
            className="rounded-md px-2 py-1 text-mini text-fg-muted hover:text-fg"
          >
            Cancel
          </button>
          {(tried || id.length > 0) && (idProblem || promptProblem || settingProblem || choicesProblem) && (
            <span className="text-micro text-err">{idProblem ?? promptProblem ?? settingProblem ?? choicesProblem}</span>
          )}
        </div>
  ) : null;

  const where = wireFrom
    ? (insertBefore ? `Between ${wireFrom.nodeId} and ${insertBefore}` : `After ${wireFrom.nodeId}`)
    : attachTo === undefined ? null : attachTo === null ? 'Not connected -- connect it before saving' : `After ${attachTo}`;

  return (
    <>
      {/* At the HEADER's layer on purpose (measured 2026-10-20): later in the DOM, it
          catches a click on the header and the canvas, while the sidebar (z-dropdown)
          stays live above it. The panel itself is z-dropdown. */}
      <div className="fixed inset-0 z-header" onClick={cancel} aria-hidden="true" />
      <div
        role="dialog"
        aria-label={wireFrom && insertBefore ? `insert a node between ${wireFrom.nodeId} and ${insertBefore}` : wireFrom ? `add a node after ${wireFrom.nodeId}` : 'add a node'}
        className="animate-slide-in-right absolute inset-y-0 right-0 z-dropdown flex w-[22rem] max-w-full flex-col border-l border-line bg-bg shadow-lg"
      >
        <div className="flex items-start gap-2 px-4 pb-2 pt-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-body font-semibold text-fg">What happens next?</h2>
            {where && <div className="text-micro text-fg-muted">{where}</div>}
          </div>
          <button type="button" aria-label="close the node creator" onClick={cancel} className="rounded-md p-1 text-fg-muted hover:text-fg">
            <X className="h-4 w-4" />
          </button>
        </div>
        {error && <div role="alert" className="px-4 pb-1 text-micro text-err">{error}</div>}
        {target ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{formPanel}</div>
        ) : (
          <>
            <div className="px-4 pb-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
                <input
                  aria-label="search nodes"
                  placeholder="Search nodes..."
                  className={`${INPUT} !pl-7 !font-sans`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && q.length > 0 && matches.length > 0) begin(matches[0].target); moveInMenu(e); }}
                  autoFocus
                />
              </div>
            </div>
            <div ref={menuRef} role="menu" onKeyDown={moveInMenu} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
              {listBody()}
            </div>
          </>
        )}
      </div>
    </>
  );
}
