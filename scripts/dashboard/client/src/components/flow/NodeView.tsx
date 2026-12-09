import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Node } from '@xyflow/react';
import { AlertTriangle, ArrowRight, Code2, Info, Loader2, Save, SlidersHorizontal, X } from 'lucide-react';
import { TOUCH_ICON } from './shared';

import DataView, { RefChip, type DataSource } from './DataView';
import FlowInspector from './FlowInspector';
import NodePin from './NodePin';
import PreviewForm from './PreviewForm';
import { ReferenceTargetContext, type ReferenceTarget } from './reference-target';
import { runWhen } from './run-label';
import { StatusPill } from './RunStatusPill';
import { StatusWord } from './StatusWord';
import { useSaveAutomationBodies } from '../../hooks/useAutomations';
import { useConfirm } from '../../contexts/confirm-context-value';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { ApiError } from '../../lib/api/base';
import { graphAncestry, referenceRootFor } from '../../lib/references';
import { nodeInputs, nodeOutput, runsAgent, wouldSend, type RunOutputEntry } from '../../lib/flow-run';
import type { NodeEditing } from '../../lib/draft-config';
import type {
  AgentHarnessInfo, AutomationBodies, AutomationRun, AutomationRunSummary, FlowCheckProblem, FlowDocument, FlowNode,
  NodeCatalog, RunNodeStatus,
} from '../../lib/types';

// Monaco is large; the node view is the only thing on this page that needs it.
const SimpleMonacoEditor = lazy(() => import('../files/SimpleMonacoEditor'));

/**
 * THE NODE VIEW -- n8n's node details view, over this canvas.
 *
 * Three panes, in the order data flows: what came IN (each upstream node's
 * recorded output), the node itself (its settings, and its code), and what went
 * OUT. The data is from ONE recorded run the page has selected -- a live run or
 * a preview, and the header says which, because a preview's writes were
 * captured and its downstream values are not what a live run would see.
 *
 * THE CODE PANE EDITS THE WHOLE `bodies.ts` (E1, 2026-09-26), with the node's
 * own body selected -- the file is the unit, because helpers above a body are
 * part of it. A save is the SERVER's gate: it typechecks and loads the file in a
 * child process against a throwaway copy and writes nothing unless both pass, so
 * this pane only has to send the whole file with the mtime it was read at, list
 * what a refusal found, and never lose an unsaved edit without asking.
 */
export default function NodeView({
  doc, selected, node, run, runLoading, bodies, bodyProblem, harnesses, onClose, onReloadBodies, edits, bodyIds,
  runs, onPreviewSettled, catalog, sheet = false,
}: {
  doc: FlowDocument;
  selected: Node;
  node: FlowNode;
  run: AutomationRun | null;
  runLoading: boolean;
  bodies: AutomationBodies | undefined;
  bodyProblem: string | null;
  harnesses: AgentHarnessInfo[] | undefined;
  onClose: () => void;
  /** Re-read `bodies.ts` from the server -- after a conflict, to take theirs. */
  onReloadBodies: () => void;
  /**
   * The page's single graph draft, passed straight to `FlowInspector`. The
   * Settings tab has no Save of its own: an edit here is a touch on the same draft
   * the toolbar Save writes. This view covers the toolbar, so the header says so
   * while anything is unsaved. The Code tab is different -- `bodies.ts` is another
   * file and keeps its own save.
   */
  edits: NodeEditing;
  /** The live outline's body ids for the Settings tab's inspector (see FlowInspector). */
  bodyIds?: ReadonlySet<string> | null;
  /**
   * Recorded runs, for "Run up to here"'s reuse-event picker. Automations
   * only -- absent (and the button hidden) on a workflow document, which has
   * no preview-job route.
   */
  runs?: AutomationRunSummary[];
  onPreviewSettled?: (runId: string) => void;
  /** The typed-node catalog, for the Settings tab's form (see `FlowInspector`). */
  catalog?: NodeCatalog | null;
  /**
   * A PHONE: render as a fixed full-screen sheet on `document.body` with its header
   * and tabs pinned, instead of an overlay inside the page. Inside the page the
   * view was as tall as its content (1003px measured), so the page scrolled and
   * took the header and the tabs away with it (BUILD-13).
   */
  sheet?: boolean;
}) {
  const [tab, setTab] = useState<'settings' | 'code'>('settings');
  // Narrow screens show ONE of the three panels at a time (CSS `md:` decides; no JS media query).
  // It opens on INPUT, the order data flows in (the prototype's node sheet does the same).
  const [panel, setPanel] = useState<'input' | 'settings' | 'output'>('input');
  // The Settings form's template boxes register here when focused, so a field in
  // the data panes can be inserted by button as well as dragged (see reference-target.ts).
  const [insertFn, setInsertFn] = useState<((expr: string) => void) | null>(null);
  const [dragging, setDragging] = useState(false);
  const referenceTarget = useMemo<ReferenceTarget>(() => ({
    insert: insertFn,
    register: (fn) => setInsertFn(() => fn),
    unregister: (fn) => setInsertFn((cur: ((expr: string) => void) | null) => (cur === fn ? null : cur)),
    dragging,
    setDragging,
  }), [insertFn, dragging]);
  // The code DRAFT lives here, not in the pane, so switching to Settings and
  // back does not drop it, and closing can ask about it. Null = nothing edited.
  //
  // IT REMEMBERS THE MTIME IT STARTED FROM, and the save sends THAT. The bodies
  // query refetches on window focus, so `bodies.mtimeMs` moves when the file is
  // edited elsewhere while the draft keeps the old text -- sending the fresh
  // mtime would pass the server's 409 and silently overwrite the other edit.
  const [codeDraft, setCodeDraft] = useState<{ text: string; baseMtimeMs: number } | null>(null);
  const dirty = codeDraft !== null && bodies !== undefined && codeDraft.text !== bodies.content;
  const staleDraft = dirty && bodies !== undefined && codeDraft !== null && codeDraft.baseMtimeMs !== bodies.mtimeMs;

  // UNSAVED CODE IS NEVER THROWN AWAY WITHOUT ASKING -- in the app's own dialog,
  // the one the toolbar Discard uses, never the browser's blocking confirm().
  const confirm = useConfirm();
  const pressedBackdrop = useRef(false);
  // `aria-modal` promises the rest of the app is out of reach: Tab must not walk
  // into the canvas and sidebar behind the scrim, and closing gives focus back.
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef);
  const requestClose = useCallback(async () => {
    if (dirty && !(await confirm({
      title: 'Discard your unsaved code?',
      message: 'Your changes to bodies.ts have not been saved. Closing the node view discards them.',
      confirmLabel: 'Discard code',
    }))) return;
    onClose();
  }, [dirty, onClose, confirm]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Esc inside the editor belongs to the editor (its suggest and find
      // widgets close on it); closing the whole view there would be a surprise.
      if ((e.target as HTMLElement | null)?.closest?.('.monaco-editor')) return;
      void requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  const inputs = nodeInputs(doc.graph, node.id, run);
  const output = nodeOutput(run, node.id);
  const record = run?.record.nodes[node.id];
  const sends = wouldSend(run, node.id);

  // What may be dragged out of the Input pane is `referenceRootFor` -- the picker's
  // own rule -- so the panes never offer what the loader would refuse on save.
  const roots = catalog?.referenceRoots ?? [];
  const sourceOf = (id: string): DataSource => {
    const r = referenceRootFor(doc.graph, node.id, id, roots);
    return 'root' in r ? { root: r.root } : { blocked: r.reason };
  };
  // A node cannot read its own output; only a node after it can.
  const outputSource: DataSource = { blocked: 'a node cannot reference its own output. Open a later node to use these fields.' };
  const directIds = new Set(inputs.map((i) => i.from));
  const ancestry = graphAncestry(doc.graph);
  const earlier = node.kind === 'trigger' ? [] : doc.graph.nodes.filter((n) => {
    if (directIds.has(n.id) || !(ancestry.ancestors.get(node.id) ?? []).includes(n.id)) return false;
    return 'root' in referenceRootFor(doc.graph, node.id, n.id, roots) && nodeOutput(run, n.id) !== null;
  });
  const inLoop = ancestry.loopOf.has(node.id);
  const show = (p: 'input' | 'settings' | 'output') => (panel === p ? 'flex' : 'hidden md:flex');

  const panelView = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`node ${node.id}`}
      aria-modal="true"
      // `nokey`: React Flow's document-wide key handling (Space = pan, Backspace =
      // delete) skips anything inside it. The canvas stays mounted under this view,
      // and Monaco types through an EditContext div that React Flow does not
      // recognise as an input -- without this, Space was default-prevented and never
      // reached bodies.ts (BUILD-05), and Backspace was the canvas's delete key.
      className={`nokey flex flex-col bg-bg ${sheet
        ? 'fixed inset-0 z-overlay pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
        : 'min-h-0 flex-1 overflow-hidden rounded-xl border border-line shadow-lg'}`}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-4 py-2.5">
        <div className="min-w-[8rem] flex-1 basis-40">
          <div className="truncate text-cap font-semibold text-fg">{node.label}</div>
          <div className="truncate font-mono text-micro text-fg-muted">{node.id} - {node.kind}</div>
        </div>
        {record && <StatusPill status={record.status} />}
        {edits.unsaved.size > 0 && (
          <span
            role="status"
            className="rounded-[4px] border border-line px-1.5 py-0.5 text-micro text-warn"
          >
            Unsaved edits on {edits.unsaved.size} {edits.unsaved.size === 1 ? 'node' : 'nodes'} -- close this view, then Save in the toolbar
          </span>
        )}
        <RunLabel run={run} loading={runLoading} />
        {doc.form !== 'workflow' && onPreviewSettled && (
          <PreviewForm
            automationName={doc.name}
            until={node.id}
            label="Run up to here"
            runs={runs}
            defaultRunId={run?.runId ?? null}
            onSettled={onPreviewSettled}
            agentsOption={runsAgent(node)}
          />
        )}
        <button
          type="button"
          onClick={() => void requestClose()}
          aria-label="close node view"
          title="Close (Esc)"
          className={`rounded-md p-1.5 text-fg-muted hover:bg-[var(--surface-wash)] hover:text-fg ${TOUCH_ICON}`}
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      <div role="tablist" aria-label="node panels" className="flex border-b border-line px-3 pt-1 md:hidden">
        {(['input', 'settings', 'output'] as const).map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={panel === p}
            onClick={() => setPanel(p)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-mini capitalize coarse:min-h-11 ${
              panel === p ? 'border-fg text-fg' : 'border-transparent text-fg-muted'
            }`}
          >
            {p}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col md:grid md:grid-cols-[minmax(0,1fr)_minmax(380px,1.25fr)_minmax(0,1fr)]">
        <Pane title="Input" className={show('input')}>
          {node.kind === 'trigger' ? (
            <Note>A trigger starts the run. What it emits -- the event -- is its output, on the right.</Note>
          ) : inputs.length === 0 ? (
            <Note>Nothing is wired into this node.</Note>
          ) : (
            <div className="space-y-4">
              {inLoop && (
                <div>
                  <div className="mb-1 text-micro text-fg-muted">This node runs once per item of a loop:</div>
                  <RefChip expr="item" hint="The loop's current item" />
                </div>
              )}
              {inputs.map((i) => (
                <div key={`${i.from}-${i.edgeKind}-${i.port}`}>
                  <div className="mb-1.5 flex items-center gap-1.5 text-mini">
                    <span className="font-semibold text-fg">{i.fromLabel}</span>
                    <span className="font-mono text-fg-muted">{i.from}</span>
                    {i.edgeKind === 'error' && (
                      <span className="rounded-[4px] border border-line px-1 font-mono text-micro text-warn">error edge</span>
                    )}
                    <ArrowRight className="h-3 w-3 text-fg-muted" />
                  </div>
                  <Recorded entry={i.entry} run={run} sourceStatus={run?.record.nodes[i.from]?.status ?? null} source={sourceOf(i.from)} />
                </div>
              ))}
              {earlier.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-mini text-fg-muted hover:text-fg-2 fine:min-h-6 coarse:min-h-11 coarse:py-3">
                    Earlier nodes ({earlier.length})
                  </summary>
                  <div className="mt-2 space-y-4">
                    {earlier.map((n) => (
                      <div key={n.id}>
                        <div className="mb-1.5 flex items-center gap-1.5 text-mini">
                          <span className="font-semibold text-fg">{n.label}</span>
                          <span className="font-mono text-fg-muted">{n.id}</span>
                        </div>
                        <Recorded entry={nodeOutput(run, n.id)} run={run} sourceStatus={run?.record.nodes[n.id]?.status ?? null} source={sourceOf(n.id)} />
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}
        </Pane>

        <section className={`${show('settings')} min-h-0 flex-1 flex-col border-x border-line md:flex-none`}>
          <div className="flex gap-1 border-b border-line px-3 pt-2">
            <TabButton on={tab === 'settings'} onClick={() => setTab('settings')} icon={<SlidersHorizontal className="h-3.5 w-3.5" />}>Settings</TabButton>
            <TabButton on={tab === 'code'} onClick={() => setTab('code')} icon={<Code2 className="h-3.5 w-3.5" />}>Code</TabButton>
          </div>
          <div className="min-h-0 flex-1">
            {tab === 'settings'
              ? <FlowInspector doc={doc} selected={selected} harnesses={harnesses} bodyProblem={bodyProblem} edits={edits} bodyIds={bodyIds} catalog={catalog} run={run} />
              : (
                <CodePane
                  doc={doc}
                  node={node}
                  bodies={bodies}
                  bodyProblem={bodyProblem}
                  draft={codeDraft?.text ?? null}
                  baseMtimeMs={codeDraft?.baseMtimeMs ?? null}
                  stale={staleDraft}
                  onEdit={(text) => setCodeDraft((cur) => (cur
                    ? { ...cur, text }
                    : { text, baseMtimeMs: bodies?.mtimeMs ?? 0 }))}
                  onSaved={(sent) => setCodeDraft((cur) => (cur?.text === sent ? null : cur))}
                  onDiscard={() => setCodeDraft(null)}
                  dirty={dirty}
                  onReloadBodies={onReloadBodies}
                />
              )}
          </div>
        </section>

        <Pane title="Output" className={show('output')}>
          {record && (
            <div className="mb-3 grid grid-cols-[80px_1fr] gap-y-0.5 text-mini">
              <span className="text-fg-muted">status</span><span><StatusWord status={record.status} /></span>
              {/* Only a SUBGRAPH or a node carrying `retry` counts attempts; any other
                  record says 0, which would read as "never tried". */}
              {record.attempts > 0 && <><span className="text-fg-muted">attempts</span><span className="font-mono">{record.attempts}</span></>}
              {record.startedAt && <><span className="text-fg-muted">started</span><span className="font-mono" title={record.startedAt}>{runWhen(record.startedAt, true) ?? record.startedAt}</span></>}
              {record.completedAt && <><span className="text-fg-muted">finished</span><span className="font-mono" title={record.completedAt}>{runWhen(record.completedAt, true) ?? record.completedAt}</span></>}
            </div>
          )}
          {doc.form !== 'workflow' && onPreviewSettled && <NodePin automationName={doc.name} node={node} run={run} />}
          <WouldSendView items={sends} />
          <Recorded entry={output} run={run} sourceStatus={record?.status ?? null} source={outputSource} />
        </Pane>
      </div>
    </div>
  );
  // n8n's node details view: the WHOLE window, sidebar included, over a dim backdrop
  // (canvas slice 6). Inside the page it covered only the content area, and the
  // sidebar beside it read as still usable. `z-overlay` keeps the app's confirm
  // dialog (`z-modal`) above it. A press that STARTS on the backdrop closes, so a
  // text selection dragged out of the panel does not.
  const view = (
    <ReferenceTargetContext.Provider value={referenceTarget}>
      {sheet ? panelView : (
        <div
          data-node-view-backdrop=""
          className="fixed inset-0 z-overlay flex bg-scrim p-4 lg:p-6"
          onMouseDown={(e) => { pressedBackdrop.current = e.target === e.currentTarget; }}
          onClick={(e) => {
            if (e.target === e.currentTarget && pressedBackdrop.current) void requestClose();
            pressedBackdrop.current = false;
          }}
        >
          {panelView}
        </div>
      )}
    </ReferenceTargetContext.Provider>
  );
  return createPortal(view, document.body);
}

/**
 * One recorded value, or the precise reason there is none. Four reasons are
 * different facts and are said differently: no run selected, a run recorded
 * before outputs were captured, a node the run never reached, and a node that
 * ran but whose entry is missing.
 */
function Recorded({ entry, run, sourceStatus, source }: {
  entry: RunOutputEntry | null;
  run: AutomationRun | null;
  sourceStatus: RunNodeStatus | null;
  /** Makes the value's fields draggable; see `DataView`. */
  source?: DataSource;
}) {
  if (!run) {
    return (
      <Note>
        No run selected. Record one with <span className="font-semibold">Run up to here</span> above
        -- reads are real, every write is captured -- or let the automation fire.
      </Note>
    );
  }
  if (run.outputs === null) return <Note>This run was recorded before node outputs were captured, so only its status is known.</Note>;
  if (entry === null) {
    if (sourceStatus === 'blocked') return <Note>Not reached in this run: nothing fired into it.</Note>;
    if (sourceStatus === 'skipped') return <Note>Skipped by an operator in this run.</Note>;
    return <Note>Nothing recorded for this node in this run.</Note>;
  }
  if (!('output' in entry)) return <Note>Ended <span className="font-mono">{entry.outcome}</span> with no value.</Note>;
  return <DataView value={entry.output} source={source} />;
}

/** What the last save attempt came back with, when it was not a success. */
type SaveOutcome =
  | { kind: 'refused'; problems: FlowCheckProblem[] }
  | { kind: 'conflict'; message: string }
  | { kind: 'failed'; message: string };

type MonacoEditor = {
  setSelection: (r: object) => void;
  revealRangeAtTop: (r: object) => void;
  revealLineInCenter: (line: number) => void;
  setPosition: (p: { lineNumber: number; column: number }) => void;
  focus: () => void;
};

function CodePane({
  doc, node, bodies, bodyProblem, draft, baseMtimeMs, stale, onEdit, onSaved, onDiscard, dirty, onReloadBodies,
}: {
  doc: FlowDocument;
  node: FlowNode;
  bodies: AutomationBodies | undefined;
  bodyProblem: string | null;
  draft: string | null;
  /** The mtime the draft started from -- what a save must be checked against. */
  baseMtimeMs: number | null;
  /** The file moved on disk after the draft started; a save will be refused. */
  stale: boolean;
  onEdit: (text: string) => void;
  /** Clears the draft only if it still holds exactly what was sent. */
  onSaved: (sent: string) => void;
  onDiscard: () => void;
  dirty: boolean;
  onReloadBodies: () => void;
}) {
  const save = useSaveAutomationBodies();
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null);
  // Bumped to remount the editor on "discard mine", so its buffer is reseeded
  // rather than left holding text the draft no longer claims.
  const [generation, setGeneration] = useState(0);
  const editorRef = useRef<MonacoEditor | null>(null);

  if (doc.form === 'module') {
    return <div className="p-4"><Note>This automation is a single module, so its bodies live in <span className="font-mono">{doc.file}</span> beside its wiring, and are edited there.</Note></div>;
  }
  if (doc.form !== 'split') {
    return <div className="p-4"><Note>A workflow node runs a Ralph loop or a gate defined in <span className="font-mono">workflow.json</span>; there is no body file.</Note></div>;
  }
  if (!doc.bodiesFile) {
    return <div className="p-4"><Note>This automation has no <span className="font-mono">bodies.ts</span>: every step is configured on the graph.</Note></div>;
  }
  if (!bodies) return <div className="p-4"><Note>Loading bodies.ts...</Note></div>;

  const editable = doc.editable;
  const span = bodies.outline.bodies.find((b) => b.id === node.id);

  function onSave() {
    if (!bodies || draft === null || !dirty || save.isPending) return;
    const sending = draft;
    setOutcome(null);
    save.mutate({ name: doc.name, content: sending, expectedMtimeMs: baseMtimeMs ?? bodies.mtimeMs }, {
      onSuccess: () => {
        // Only clear the draft if nothing was typed while the check ran: text
        // typed during those seconds is still unsaved and must stay a draft.
        onSaved(sending);
        setOutcome(null);
      },
      onError: (err: unknown) => {
        const problems = err instanceof ApiError ? err.body?.['problems'] : undefined;
        if (Array.isArray(problems)) setOutcome({ kind: 'refused', problems: problems as FlowCheckProblem[] });
        else if (err instanceof ApiError && err.status === 409) setOutcome({ kind: 'conflict', message: err.message });
        else setOutcome({ kind: 'failed', message: err instanceof Error ? err.message : String(err) });
      },
    });
  }

  function jumpTo(p: FlowCheckProblem) {
    const editor = editorRef.current;
    if (!editor || p.line === null) return;
    editor.revealLineInCenter(p.line);
    editor.setPosition({ lineNumber: p.line, column: p.column ?? 1 });
    editor.focus();
  }

  function discardMine() {
    onDiscard();
    setOutcome(null);
    setGeneration((g) => g + 1);
    onReloadBodies();
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-micro text-fg-muted">
          {bodies.file}{span ? `  lines ${span.startLine}-${span.endLine}` : ''}{editable ? '' : '  (read-only)'}
        </span>
        {editable && (
          <>
            {save.isPending && (
              <span className="inline-flex items-center gap-1 text-micro text-fg-muted">
                <Loader2 className="h-3 w-3 animate-spin" /> checking: typecheck + load
              </span>
            )}
            {dirty && !save.isPending && <span className="text-micro text-warn">unsaved</span>}
            <button
              type="button"
              onClick={onSave}
              disabled={!dirty || save.isPending}
              aria-label="Save code"
              title="Save bodies.ts (Ctrl+S). It is typechecked and loaded first; nothing is written if either fails."
              className="relative inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-mini text-fg-2 before:absolute before:-inset-px before:content-[''] hover:border-line-strong disabled:opacity-40 fine:min-h-6 coarse:min-h-11"
            >
              <Save className="h-3 w-3" /> Save
            </button>
          </>
        )}
      </div>

      {stale && !outcome && (
        <OutcomeBanner
          outcome={{ kind: 'conflict', message: 'bodies.ts changed on disk since you started editing. Saving will be refused; discard yours to load the file as it is now.' }}
          onJump={jumpTo}
          onDiscardMine={discardMine}
        />
      )}
      {outcome && <OutcomeBanner outcome={outcome} onJump={jumpTo} onDiscardMine={discardMine} />}

      {!span && (
        <div className="p-3">
          <Note>
            {bodyProblem
              ? <>Could not tell from source where this node&apos;s body is: {bodyProblem}</>
              : <>No body for <span className="font-mono">{node.id}</span> in this file.</>}
          </Note>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <Suspense fallback={<div className="p-4"><Note>Loading editor...</Note></div>}>
          <SimpleMonacoEditor
            // Keyed on the node, so switching node re-reveals its own span; and on
            // the generation, so "discard mine" reseeds the buffer.
            key={`${node.id}:${generation}`}
            content={draft ?? bodies.content}
            filePath={bodies.file}
            onChange={(next) => onEdit(next)}
            onSave={onSave}
            readOnly={!editable}
            onMount={(editor) => {
              editorRef.current = editor as unknown as MonacoEditor;
              if (!span) return;
              const range = { startLineNumber: span.startLine, startColumn: 1, endLineNumber: span.endLine + 1, endColumn: 1 };
              editor.setSelection(range);
              editor.revealRangeAtTop(range);
            }}
          />
        </Suspense>
      </div>
    </div>
  );
}

/** What a refused save found, each problem a jump to its line; or the conflict. */
function OutcomeBanner({ outcome, onJump, onDiscardMine }: {
  outcome: SaveOutcome;
  onJump: (p: FlowCheckProblem) => void;
  onDiscardMine: () => void;
}) {
  const box = 'max-h-48 overflow-auto border-b border-err/30 bg-err/10 px-3 py-2 text-mini text-err';
  if (outcome.kind === 'conflict') {
    return (
      <div className={box}>
        <p className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" />{outcome.message}</p>
        <button
          type="button"
          onClick={onDiscardMine}
          className="relative mt-1.5 rounded-md border border-err/40 px-2 py-0.5 text-mini before:absolute before:-inset-px before:content-[''] hover:bg-err/10 fine:min-h-6 coarse:min-h-11"
        >
          Discard mine, load the file on disk
        </button>
      </div>
    );
  }
  if (outcome.kind === 'failed') {
    return <div className={box}><p className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" />{outcome.message}</p></div>;
  }
  return (
    <div className={box}>
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="h-3.5 w-3.5" />
        bodies.ts was NOT saved -- {outcome.problems.length} problem{outcome.problems.length === 1 ? '' : 's'}
      </p>
      <ul className="space-y-0.5 font-mono">
        {outcome.problems.map((p, i) => (
          <li key={i}>
            {p.line !== null
              ? <button type="button" onClick={() => onJump(p)} className="underline decoration-dotted underline-offset-2 coarse:inline-flex coarse:min-h-11 coarse:items-center">line {p.line}:{p.column ?? 1}</button>
              : <span>{p.kind === 'load' ? 'on load' : 'file'}</span>}
            {' '}{p.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Pane({ title, className = 'flex', children }: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <section className={`${className} min-h-0 flex-1 flex-col md:flex-none`}>
      {/* Below md the pane's TAB names it, so a heading here said "Input" twice (BUILD-41). */}
      <h4 className="hidden border-b border-line px-3 py-2 text-cap font-semibold text-fg-2 md:block">{title}</h4>
      <div className="min-h-0 flex-1 overflow-auto p-3">{children}</div>
    </section>
  );
}

function TabButton({ on, onClick, icon, children }: { on: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-mini coarse:min-h-11 ${
        on
          ? 'border-fg text-fg'
          : 'border-transparent text-fg-muted hover:text-fg-2'
      }`}
    >
      {icon}{children}
    </button>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-line bg-[var(--surface-wash)] p-2.5 text-mini leading-relaxed text-fg-2">
      <Info className="mt-px h-3.5 w-3.5 shrink-0" /><span>{children}</span>
    </p>
  );
}

/**
 * The RENDERED prompt(s) this node would send, from a preview's journal. The
 * Settings tab holds the template; this is the text after its inputs were filled
 * in, which is what a reviewer actually needs to judge.
 */
function WouldSendView({ items }: { items: ReturnType<typeof wouldSend> }) {
  if (items.length === 0) return null;
  const label = { model: 'Model prompt', decide: 'Decide prompt', agent: 'Agent prompt' } as const;
  const real = items.filter((it) => it.real).length;
  return (
    <div className="mb-3 space-y-2">
      <div className="flex items-center gap-2">
        <h5 className="text-mini font-semibold text-fg">Would send</h5>
        <span className="rounded-[4px] border border-line px-1 text-micro font-semibold text-warn">
          {real === 0
            ? 'PREVIEW: nothing was sent'
            : `PREVIEW: ${real} real ${real === 1 ? 'call' : 'calls'} made; no mail or message was sent`}
        </span>
      </div>
      {items.map((it, i) => (
        <div key={i} className="rounded-lg border border-line bg-[var(--surface-wash)] p-2">
          <div className="mb-1 text-micro text-fg-muted">
            {label[it.kind]}{it.detail ? ` (${it.detail})` : ''}{it.real ? (it.kind === 'agent' ? ' - really run in this preview' : ' - really sent to the model') : ' - captured, not sent'}
          </div>
          <pre className="whitespace-pre-wrap break-words font-mono text-mini text-fg">{it.prompt}</pre>
          {it.choices && <div className="mt-1 text-micro text-fg-muted">choices: {it.choices.join(', ')}</div>}
        </div>
      ))}
    </div>
  );
}

/** Which run the panes are showing, and whether it was a preview. */
function RunLabel({ run, loading }: { run: AutomationRun | null; loading: boolean }) {
  if (loading) return <span className="text-mini text-fg-muted">loading run...</span>;
  if (!run) return <span className="text-mini text-fg-muted">no run selected</span>;
  // A person's date, not the raw ISO stamp (BUILD-20, BUILD-29); the stamp stays in the tooltip.
  const when = runWhen(run.record.startedAt);
  return (
    <span className="text-mini text-fg-2" title={run.record.startedAt ?? run.runId}>
      {run.source === 'preview'
        ? <span title="Reads were real; every write was captured, so values downstream of a write are synthetic" className="font-semibold text-warn">Preview </span>
        : <span className="font-semibold">Live </span>}
      {when ?? <span className="font-mono">{run.runId}</span>}
    </span>
  );
}
