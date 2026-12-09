import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';

import FlowCanvas, { type ContextTarget } from '../components/flow/FlowCanvas';
import IcmAddStepMenu from '../components/flow/IcmAddStepMenu';
import IcmFlowAdminDialog from '../components/flow/IcmFlowAdminDialog';
import IcmKitEditBar from '../components/flow/IcmKitEditBar';
import IcmNodeView from '../components/flow/IcmNodeView';
import IcmPromoteDialog from '../components/flow/IcmPromoteDialog';
import { Button } from '../components/ui/Button';
import { ContextMenu, type ContextMenuItem } from '../components/ui/ContextMenu';
import { NameInputDialog } from '../components/ui/NameInputDialog';
import { ApiError } from '../lib/api/base';
import {
  fetchIcmFlows, fetchIcmInspect, icmEditProblem, icmProblem, kitName,
  postIcmCopyStep, postIcmEdit, postIcmNewFlow, postIcmRefresh, type IcmEditOp,
} from '../lib/api/icm';
import { icmDropIndex, indexAfter, LESSONS_LAST, toIcmCanvas, type IcmList, type IcmLoaded } from '../lib/icm-graph';

/**
 * ICM flows (`kits/<name>/FLOW.md` in the exsecai-ralph-icm skill) and their runs
 * (`RALPH/.../runs/<run>/`), drawn on the flow canvas through
 * `lib/icm-graph.ts`. Everything comes from `/api/icm`, which spawns `icm.py`.
 * A kit's structure is edited through `IcmKitEditBar` (the selected step), by
 * dragging a step along the canvas (one `move` edit), and through
 * `IcmAddStepMenu`; a run stays read-only on the canvas. Sections are edited in
 * `IcmNodeView`. An INVALID flow is drawn as far as inspect got, its errors in a banner.
 * The canvas is KEYED on the drawn structure (`layoutKey`) and on each drop, so
 * any structural edit -- or a drag that changed nothing -- re-lays out from list order.
 * A run whose files drifted gets a banner; when PROJECT.md is the only one, it
 * offers Refresh checklist (`icm.py refresh`, owner only) and re-inspects after.
 * New flow and Duplicate flow (`icm.py new-flow`) create a kit and open it. Rename... and
 * Delete... on a kit header open `IcmFlowAdminDialog` (`rename-flow` / `delete-flow`, US-12);
 * the page then reloads the list and selects the renamed kit by its LIST entry, or clears the
 * selection. The page keeps no skill rule: Duplicate sends `as: 'auto'` (the skill picks the
 * id) and the skill's `insert_max` greys out "Add step after..." and Duplicate on the step
 * past which nothing may go (the closing lessons step). Every kit
 * action (`openAddStep`, `duplicateStep`, `openPromote`, `setGate`, `removeStep`, ...)
 * is a function HERE and the edit bar only calls them, so a context menu can call the
 * same code; a run has no kit, so none of them is reachable on one.
 * The canvas context menu (right-click, Shift+F10, the Menu key; US-11) lists those same
 * actions for the clicked step (a gate node acts on its step) or, on the background, adding
 * a step at the end. On a run a step offers only Open and the background no menu. Every item
 * also has a button (edit bar, node creator), so touch loses nothing.
 */
export default function FlowsPage() {
  const list = useQuery({ queryKey: ['icm-flows'], queryFn: fetchIcmFlows });
  const [selected, setSelected] = useState<string | null>(null);
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addAfter, setAddAfter] = useState<string | null>(null);
  const [addOnly, setAddOnly] = useState<'library' | 'flows' | undefined>();
  const [promoting, setPromoting] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [editProblem, setEditProblem] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [flowDialog, setFlowDialog] = useState<{ title: string; initial: string; from?: string } | null>(null);
  const [flowError, setFlowError] = useState<string | undefined>();
  // True from the name dialog's Save until the create request settles: the dialog calls
  // `onClose` right after `onSave`, and that must not close it when the request is refused.
  const creating = useRef(false);
  const qc = useQueryClient();
  const [drops, setDrops] = useState(0);
  const [dragProblem, setDragProblem] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshProblem, setRefreshProblem] = useState<string | null>(null);
  const [menu, setMenu] = useState<ContextTarget | null>(null);
  const [admin, setAdmin] = useState<'rename' | 'delete' | null>(null);
  const inspect = useQuery({
    queryKey: ['icm-inspect', selected],
    queryFn: () => fetchIcmInspect(selected as string),
    enabled: !!selected,
  });
  const canvas = useMemo(() => (inspect.data ? toIcmCanvas(inspect.data) : null), [inspect.data]);
  const step = openStep ? inspect.data?.steps.find((s) => s.id === openStep) : undefined;
  // The editing views need a flow; broken YAML has none and gets only the banner.
  const loaded = inspect.data?.flow ? (inspect.data as IcmLoaded) : null;
  const kit = loaded && !loaded.run ? loaded : null;

  const refreshChecklist = async (runPath: string) => {
    setRefreshing(true);
    setRefreshProblem(null);
    try {
      await postIcmRefresh({ path: runPath });
    } catch (err) {
      const p = icmProblem(err);
      setRefreshProblem(p.kind === 'invalid' ? p.errors.join('; ') : p.kind === 'conflict' ? 'The run changed while refreshing; try again.' : p.message);
    }
    await inspect.refetch();
    setRefreshing(false);
  };

  /** Run one kit write, then re-inspect (also after a refusal or a conflict, so the sha is fresh). */
  const runEdit = async (write: () => Promise<void>) => {
    setEditBusy(true);
    setEditProblem(null);
    try {
      await write();
    } catch (err) {
      setEditProblem(icmEditProblem(err));
    } finally {
      await inspect.refetch();
      setEditBusy(false);
    }
  };
  const needKit = () => {
    if (!kit) throw new Error('No kit is open: a run is not edited on the canvas');
    return kit;
  };
  const applyEdit = (op: IcmEditOp) => {
    const k = needKit();
    return runEdit(async () => { await postIcmEdit({ path: k.flow.path, expectSha: k.flow.sha256, ...op }); });
  };
  const moveStep = (stepId: string, to: number) => applyEdit({ op: 'move', step: stepId, to });
  const setGate = (stepId: string, value: string) => applyEdit({ op: 'gate', step: stepId, value });
  const setModule = (stepId: string, value: string) => applyEdit({ op: 'module', step: stepId, value });
  const removeStep = (stepId: string) => applyEdit({ op: 'remove', step: stepId });
  /** A copy of the step AND its flow section, right after it, under the first free `<id>-N`. */
  const duplicateStep = (stepId: string) => {
    const k = needKit();
    const to = indexAfter(k, stepId);
    if (to === null) throw new Error(`Nothing may follow ${stepId}: ${LESSONS_LAST}`);
    return runEdit(async () => {
      const result = await postIcmCopyStep({
        path: k.flow.path, expectSha: k.flow.sha256, shared: true,
        from: `${kitName(k.flow)}/${stepId}`, as: 'auto',
        to, section: !!k.steps[to - 1].flow_section?.trim(),
      });
      if (result.warnings?.length) setWarnings(result.warnings);
    });
  };
  /**
   * Open the node creator; the new step goes after `afterStepId`, or at the end for null (before a closing
   * lift-lessons step: the skill decides). `only` narrows it to the library or to other flows' steps.
   */
  const openAddStep = (afterStepId: string | null, only?: 'library' | 'flows') => { setAddAfter(afterStepId); setAddOnly(only); setAdding(true); };
  const openPromote = (stepId: string) => setPromoting(stepId);

  const select = (path: string | null) => {
    setSelected(path); setOpenStep(null); setPicked(null); setAdding(false); setPromoting(null); setMenu(null); setAdmin(null);
    setDragProblem(null); setRefreshProblem(null); setEditProblem(null); setWarnings([]);
  };

  const createFlow = async (slug: string) => {
    creating.current = true;
    setFlowError(undefined);
    try {
      const made = await postIcmNewFlow({ slug, ...(flowDialog?.from ? { from: flowDialog.from } : {}), shared: true });
      await qc.invalidateQueries({ queryKey: ['icm-flows'] });
      // Select the LIST entry: icm.py answers the real path, while the list may reach the skill through a junction.
      const listed = qc.getQueryData<IcmList>(['icm-flows'])?.flows.find((f) => f.name === slug);
      if (!listed) throw new Error(`Created ${made.path}, but /flows does not list "${slug}"; reload the page.`);
      select(listed.path);
      setFlowDialog(null);
    } catch (err) {
      setFlowError(newFlowProblem(err, slug));
    } finally {
      creating.current = false;
    }
  };
  /** After a rename or delete landed: reload the list, then select the renamed kit by its LIST entry, or nothing. */
  const adminDone = async (to: string) => {
    await qc.invalidateQueries({ queryKey: ['icm-flows'] });
    if (admin === 'delete') return select(null);
    const listed = qc.getQueryData<IcmList>(['icm-flows'])?.flows.find((f) => f.name === to);
    if (!listed) throw new Error(`Renamed to "${to}", but /flows does not list it; reload the page.`);
    select(listed.path);
  };
  const closeFlowDialog = () => {
    if (creating.current) return;
    setFlowDialog(null);
    setFlowError(undefined);
  };
  const openFlowDialog = (dialog: { title: string; initial: string; from?: string }) => {
    setFlowError(undefined);
    setFlowDialog(dialog);
  };

  /** The context menu's items for `target`: the same page actions the edit bar and node creator use. */
  const menuItems = (target: ContextTarget): ContextMenuItem[] => {
    const id = target.nodeId?.startsWith('gate:') ? target.nodeId.slice('gate:'.length) : target.nodeId;
    const s = id ? inspect.data?.steps.find((x) => x.id === id) : undefined;
    if (!kit) return s ? [{ key: 'open', label: 'Open', onSelect: () => setOpenStep(s.id) }] : [];
    if (!s) {
      return [
        { key: 'add', label: 'Add step from library...', onSelect: () => openAddStep(null, 'library') },
        { key: 'add-other', label: 'Add step from another flow...', onSelect: () => openAddStep(null, 'flows') },
      ];
    }
    // The gate group opens with a separator: on "Remove gate" when there is a gate, else on the first "Gate: ...".
    // The skill says how far a step may go (`insert_max`); past it nothing may follow, because the lessons step stays last.
    const lessonsLast = indexAfter(kit, s.id) === null ? LESSONS_LAST : undefined;
    const gates = (['approve', 'edit'] as const).filter((g) => g !== s.gate)
      .map((g, i): ContextMenuItem => ({
        key: `gate-${g}`, label: `Gate: ${g}`, separatorBefore: !s.gate && i === 0, onSelect: () => void setGate(s.id, g),
      }));
    return [
      { key: 'open', label: 'Open', onSelect: () => setOpenStep(s.id) },
      { key: 'add', label: 'Add step after...', separatorBefore: true, onSelect: () => openAddStep(s.id, 'library'), disabledWhy: lessonsLast },
      { key: 'add-other', label: 'Add step from another flow...', onSelect: () => openAddStep(s.id, 'flows'), disabledWhy: lessonsLast },
      { key: 'duplicate', label: 'Duplicate', onSelect: () => void duplicateStep(s.id), disabledWhy: lessonsLast },
      ...(s.gate ? [{ key: 'gate-none', label: 'Remove gate', separatorBefore: true, onSelect: () => void setGate(s.id, 'none') }] : []),
      ...gates,
      s.module
        ? { key: 'module', label: 'Make required', onSelect: () => void setModule(s.id, 'none') }
        // The slug is typed in the edit bar: select the step there and put the cursor in its module field.
        : { key: 'module', label: 'Make optional...', onSelect: () => { setPicked(s.id); setTimeout(() => document.querySelector<HTMLInputElement>('input[aria-label="Module"]')?.focus()); } },
      { key: 'share', label: 'Make a shared piece...', separatorBefore: true, onSelect: () => openPromote(s.id),
        disabledWhy: s.flow_section?.trim() ? undefined : 'no flow section' },
      { key: 'delete', label: 'Delete step', danger: true, onSelect: () => void removeStep(s.id) },
    ];
  };
  const openMenu = (target: ContextTarget) => {
    if (menuItems(target).length) setMenu(target);
  };

  /** A step dropped on the canvas: one `move` to where it now sits by x, then a re-inspect. */
  const onDropped = async (positions: Record<string, { x: number; y: number }>, before: Record<string, unknown>) => {
    setDrops((n) => n + 1);
    if (!kit) return;
    const ids = kit.steps.map((s) => s.id);
    const dragged = Object.keys(before).find((id) => ids.includes(id));
    const to = dragged ? icmDropIndex(ids, positions, dragged) : null;
    if (dragged === undefined || to === null) return;
    setDragProblem(null);
    try {
      await postIcmEdit({ path: kit.flow.path, expectSha: kit.flow.sha256, op: 'move', step: dragged, to });
    } catch (err) {
      setDragProblem(icmEditProblem(err));
    }
    await inspect.refetch();
  };

  const item = (path: string, label: string, sub?: string) => (
    <li key={path}>
      <button
        type="button"
        onClick={() => select(path)}
        aria-current={selected === path ? 'true' : undefined}
        className={`w-full rounded px-2 py-1.5 text-left text-body ${selected === path ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-surface-2'}`}
      >
        <span className="block truncate">{label}</span>
        {sub && <span className="block truncate text-cap text-fg-muted">{sub}</span>}
      </button>
    </li>
  );

  return (
    <div className="flex min-h-0 lg:h-full">
      <aside className="w-64 shrink-0 overflow-auto border-r border-line p-3">
        <h1 className="mb-2 text-lead font-semibold text-fg">Flows</h1>
        {list.error && <p className="text-cap text-err">{(list.error as Error).message}</p>}
        <h2 className="mt-2 text-cap font-semibold uppercase text-fg-muted">Kits</h2>
        <Button size="sm" className="my-1" onClick={() => openFlowDialog({ title: 'New flow (lowercase letters, digits and dashes)', initial: '' })}>New flow</Button>
        <ul>{list.data?.flows.map((f) => item(f.path, f.name))}</ul>
        <h2 className="mt-4 text-cap font-semibold uppercase text-fg-muted">Runs</h2>
        <ul>{list.data?.runs.map((r) => item(r.path, r.name, r.project))}</ul>
      </aside>
      <main className="flex min-h-[60vh] min-w-0 flex-1 flex-col">
        {!selected && <p className="p-4 text-body text-fg-muted">Pick a kit or a run.</p>}
        {inspect.isLoading && <p className="p-4 text-body text-fg-muted">Inspecting...</p>}
        {inspect.error && <p className="p-4 text-body text-err">{(inspect.error as Error).message}</p>}
        {canvas && canvas.errors.length > 0 && (
          <div role="alert" aria-label="Flow errors" className="border-b border-line bg-surface-2 px-4 py-2 text-cap text-err">
            <p className="font-semibold">This flow is invalid; drawn as far as icm.py could read it.</p>
            <ul className="list-disc pl-5">{canvas.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </div>
        )}
        {canvas && loaded && (
          <>
            <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-cap text-fg-muted">
              <span className="font-semibold text-fg">{canvas.doc.label}</span>
              {inspect.data?.run
                ? <span>run: {inspect.data.run.path} (read-only on the canvas: its prd.md checklist is frozen; its project section stays editable in the step view)</span>
                : <span>kit (no run)</span>}
              {kit && (
                <Button
                  size="sm"
                  onClick={() => openFlowDialog({
                    title: `Duplicate flow ${kitName(kit.flow)} (lowercase letters, digits and dashes)`,
                    initial: `${kitName(kit.flow)}-copy`,
                    from: kitName(kit.flow),
                  })}
                >
                  Duplicate flow
                </Button>
              )}
              {kit && <Button size="sm" onClick={() => setAdmin('rename')}>Rename...</Button>}
              {kit && <Button size="sm" variant="danger" onClick={() => setAdmin('delete')}>Delete...</Button>}
            </div>
            {canvas.drift.length > 0 && inspect.data?.run && (
              <div role="alert" aria-label="Drift" className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-cap text-warn">
                <AlertTriangle className="h-3.5 w-3.5" />
                {canvas.drift.length === 1 && canvas.drift[0] === 'PROJECT.md' ? (
                  <>
                    <span>PROJECT.md changed after this run's checklist was built. Instructions already use it; the judge's checklist does not.</span>
                    <Button size="sm" disabled={refreshing} onClick={() => void refreshChecklist(inspect.data!.run!.path)}>Refresh checklist</Button>
                  </>
                ) : (
                  <span>{[...canvas.drift].sort().join(', ')} changed since this run started. Only a PROJECT.md change can be refreshed; start a new run to pick these up.</span>
                )}
                {refreshProblem && <span className="basis-full text-err">{refreshProblem}</span>}
              </div>
            )}
            {kit && (
              <IcmKitEditBar
                inspect={kit}
                selected={picked}
                actions={{ busy: editBusy, problem: editProblem, move: moveStep, gate: setGate, module: setModule, remove: removeStep, duplicate: duplicateStep }}
                onAddStep={() => openAddStep(picked)}
                onPromote={openPromote}
              />
            )}
            {kit && warnings.length > 0 && (
              <div role="status" aria-label="Warnings" className="flex items-start gap-2 border-b border-line px-4 py-1 text-cap text-warn">
                <ul className="min-w-0 flex-1 list-disc pl-5">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                <Button size="sm" variant="ghost" aria-label="Dismiss warnings" onClick={() => setWarnings([])}>Dismiss</Button>
              </div>
            )}
            {dragProblem && <p role="alert" className="border-b border-line px-4 py-1 text-cap text-err">{dragProblem}</p>}
            <div className="relative min-h-0 flex-1">
              <FlowCanvas
                key={`${selected}|${canvas.layoutKey}|${drops}`}
                doc={canvas.doc}
                overlay={canvas.overlay}
                onSelect={(node) => setPicked(node?.id ?? null)}
                onOpen={(node) => setOpenStep(node.id)}
                onNodesMoved={kit ? (positions, before) => void onDropped(positions, before) : undefined}
                hideTidy
                onContextMenu={openMenu}
              />
              {kit && adding && (
                <IcmAddStepMenu
                  inspect={kit}
                  after={addAfter}
                  only={addOnly}
                  onChanged={() => inspect.refetch()}
                  onClose={() => setAdding(false)}
                  onWarnings={setWarnings}
                />
              )}
            </div>
          </>
        )}
      </main>
      {menu && (
        <ContextMenu
          label="Step actions"
          anchor={menu}
          items={menuItems(menu)}
          onClose={(returnFocus) => { const { opener } = menu; setMenu(null); if (returnFocus) opener.focus(); }}
        />
      )}
      {kit && promoting && (
        <IcmPromoteDialog inspect={kit} step={promoting} onChanged={() => inspect.refetch()} onClose={() => setPromoting(null)} />
      )}
      {kit && admin && (
        <IcmFlowAdminDialog
          mode={admin}
          slug={kitName(kit.flow)}
          sha256={kit.flow.sha256}
          onDone={adminDone}
          onStale={() => void inspect.refetch()}
          onClose={() => setAdmin(null)}
        />
      )}
      {flowDialog && (
        <NameInputDialog
          title={flowDialog.title}
          defaultValue={flowDialog.initial}
          error={flowError}
          onSave={(name) => void createFlow(name)}
          onClose={closeFlowDialog}
        />
      )}
      {step && loaded && (
        <IcmNodeView
          step={step}
          inspect={loaded}
          reinspect={async () => (await inspect.refetch()).data}
          onClose={() => setOpenStep(null)}
        />
      )}
    </div>
  );
}

/** Why `new-flow` refused `slug`, for the name dialog. A 400 from the route (a bad slug) carries `error`. */
function newFlowProblem(err: unknown, slug: string): string {
  const p = icmProblem(err);
  if (p.kind === 'conflict') return `A flow named ${slug} already exists.`;
  if (p.kind === 'invalid') return p.errors.join('; ');
  if (err instanceof ApiError && typeof err.body?.error === 'string') return err.body.error;
  return p.message;
}
