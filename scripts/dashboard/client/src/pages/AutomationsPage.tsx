import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Connection, Edge, Node } from '@xyflow/react';
import { AlertTriangle, ArrowLeft, ChevronLeft, Link2, Maximize2, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Save, Sparkles, Workflow, X } from 'lucide-react';

import AddNodeMenu, { type AddNodeRequest } from '../components/flow/AddNodeMenu';
import AutomationList from '../components/flow/AutomationList';
import AutomationTabs, { type AutomationView } from '../components/flow/AutomationTabs';
import DescribeIt from '../components/flow/DescribeIt';
import DraftReview from '../components/flow/DraftReview';
import FilesPanel from '../components/flow/FilesPanel';
import FlowCanvas, { type MoveRequest, type PositionsRef, type SelectRequest } from '../components/flow/FlowCanvas';
import NodeView from '../components/flow/NodeView';
import PlanPanel from '../components/flow/PlanPanel';
import PageSkeleton from '../components/PageSkeleton';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { QUIET_BUTTON } from '../components/flow/shared';
import { runLabel } from '../components/flow/run-label';
import PreviewForm from '../components/flow/PreviewForm';
import RunFollowBanner from '../components/flow/RunFollowBanner';
import RunsPanel from '../components/flow/RunsPanel';
import StepsList, { DesktopNote } from '../components/flow/StepsList';
import WhenPanel from '../components/flow/WhenPanel';
import {
  useAgentHarnesses, useNodeCatalog, useAutomationBodies, useAutomationGraph, useAutomationRun, useAutomationRuns, useAutomations,
  useSaveAutomationGraph, useSaveLayout,
} from '../hooks/useAutomations';
import { useWorkflowGraph } from '../hooks/useAutomations';
import { useAutomationPins } from '../hooks/useAutomationPins';
import { useReferences } from '../hooks/useReferences';
import { useRunFollow } from '../hooks/useRunFollow';
import { useWorkflows } from '../hooks/useWorkflows';
import { useConfirm } from '../contexts/confirm-context-value';
import { useIsMobile } from '../hooks/useIsMobile';
import { usePageTitle } from '../hooks/usePageTitle';
import { ApiError } from '../lib/api/base';
import type { AutomationDraft } from '../lib/api/automations.around';
import type { NewAutomationOutcome } from '../lib/automation-draft';
import {
  commitDraft, graphWrite, isGraphDraftStale, materialize, patchNode, problemList, unsavedNodeIds,
  type GraphDraft, type NodeEditing, type NodePatch,
} from '../lib/draft-config';
import { EMPTY_HISTORY, commitEdit, forgetMoves, recordMove, redoEdit, undoEdit, undoKeyAction, type EditHistory } from '../lib/edit-history';
import { knownPositions, layoutDirection, makeRoomAfter, placeAfter, placeAtPoint, placeBeside } from '../lib/flow-graph';
import type { FlowDirection } from '../lib/flow-autolayout';
import { NO_STALE, staleNodeIds } from '../lib/stale-nodes';
import { overlayFromRun } from '../lib/run-overlay';
import { parseSelection, selectionPath, type Selection } from '../lib/flow-selection';
import {
  addAgentStep, addAndConnect, addFromCode, addMerge, addNote, addTypedNode, bodiesWithoutNodes, connect,
  defaultWireFrom, duplicateNode, insertBetween, nodeRemovalRefusal, removeEdges, removeNodes, validateNewId, type EditOutcome, type RemovableEdge, type WireFrom,
} from '../lib/graph-edit';
import type { AutomationRunSummary, FlowCheckProblem, FlowDocument, FlowGraph } from '../lib/types';

/** The canvas's own drag-to-save debounce, in ms. */
const LAYOUT_SAVE_DEBOUNCE_MS = 600;

/**
 * ONE CANVAS OVER TWO DATA FORMATS.
 *
 * An automation (`graph.json`, or a module built with refusing capabilities) and
 * a workflow (`workflow.json`, compiled server-side by the same function the
 * engine runs it through) both arrive as the same `FlowDocument`, so one
 * renderer and one inspector serve both.
 *
 * The page shell is `CouncilsPage`'s -- a list rail, a body, a URL that is the
 * selection -- rather than `WorkflowsPage`'s 1216 lines. Reading the URL instead
 * of copying it into state on mount is deliberate: an effect that setStates on
 * mount cascades a second render, which is what `react-hooks/set-state-in-effect`
 * exists to stop.
 */
/** A stable empty id set: no bodies file, so no node has a body in one. */
const NO_BODIES: ReadonlySet<string> = new Set();
/** No node has a touched field: one shared object, so `materialize` memoizes on a clean page. */
const NO_PATCHES: GraphDraft['patches'] = {};

export default function AutomationsPage() {
  const { name } = useParams<{ name?: string }>();
  const navigate = useNavigate();
  const [selectedNode, setSelectedNode] = useState<Node | null>(null);
  // The node view is open over the canvas. Selection stays the canvas's; this
  // only says whether the big panel is showing it.
  const [viewOpen, setViewOpen] = useState(false);
  // The list rail costs ~310px of a canvas that already cannot show a 14-node
  // chain at a readable zoom, so it can be put away.
  const [railOpen, setRailOpen] = useState(true);
  // NARROW SCREENS (the app's own mobile breakpoint): one pane at a time. The
  // pane is derived from the URL (no selection = the list, a selection = that
  // automation), so the URL stays the selection and Back is just navigation.
  // `railOpen` is a desktop control and is ignored here.
  const narrow = useIsMobile();
  // DESKTOP WIDTHS: a docked 360px inspector column plus the list left 86px of canvas at 1024
  // and 35% of the window at 1440, so the inspector is an OVERLAY drawer at every width (it
  // shares `sheetOpen` with the narrow sheet), and below 1600 the list collapses once an
  // automation is open and returns as an overlay. Overlays are absolute, so the canvas
  // container keeps its width and no node moves.
  const listCollapses = useIsMobile(1599) && !narrow;
  const [listOverlay, setListOverlay] = useState(false);
  // The toolbar's secondary actions, folded away on a narrow screen.
  const [moreOpen, setMoreOpen] = useState(false);
  // Reference lines: session state, default OFF (a selected node still shows its own).
  const [showReferences, setShowReferences] = useState(false);
  // The run whose data the canvas and node view show. Null means "the newest",
  // so a fresh preview is what you see without choosing it.
  const [chosenRun, setChosenRun] = useState<string | null>(null);
  // Which view of the automation is showing: the canvas, or a panel around it. A PHONE
  // opens on the Steps list (inspect first; the canvas is better on desktop). `steps`
  // has no meaning on a wider screen, where it reads as the canvas (`shownView`).
  const [view, setView] = useState<AutomationView>(narrow ? 'steps' : 'canvas');
  const shownView: AutomationView = !narrow && view === 'steps' ? 'canvas' : view;

  // THE PAGE'S ONE DRAFT. Null means nothing is unsaved; otherwise `draft.graph`
  // is the topology the canvas edits (E2) and `draft.patches` the node-settings
  // fields the owner touched over it (`lib/draft-config.ts`). `materialize` turns
  // the pair into the graph the canvas, the inspector and the node view all draw
  // and the toolbar Save writes -- there is no second draft and no second Save.
  // It carries the mtime it started from, which is what Save sends.
  // UNDO/REDO (canvas slice 7): the draft is the head of an edit history, so every
  // change below -- add, delete, connect, a setting, a model's draft -- is one
  // Ctrl+Z step, and so is a drag. `setDraft(null)` (save, discard, leaving) ends
  // the history along with the draft.
  const [history, setHistory] = useState<EditHistory<GraphDraft | null>>(EMPTY_HISTORY);
  const draft = history.draft;
  function setDraft(update: null | ((cur: GraphDraft | null) => GraphDraft | null), key?: string) {
    if (update === null) setHistory(EMPTY_HISTORY);
    else setHistory((h) => commitEdit(h, update(h.draft), key));
  }
  const [moveRequest, setMoveRequest] = useState<MoveRequest | null>(null);
  // A Tidy (or its Undo) in this session; null = the saved layout's (`direction` below).
  const [tidiedDirection, setTidiedDirection] = useState<FlowDirection | null>(null);
  // The reason a gesture (a drag, a delete, an "Add node" submit) did nothing
  // -- a self-loop, a duplicate edge, deleting the trigger, a taken id. Not the
  // same thing as a refused SAVE: this is a local, immediate refusal that never
  // reaches the server.
  const [editError, setEditError] = useState<string | null>(null);
  // CANVAS AFFORDANCES (n8n pass, slice E). `addFrom`: the node creator panel is open,
  // wired from one output port ("+" or a connection dropped on empty
  // canvas). `runUpTo`: the preview form is open for one node. `placeAt`: where a
  // node added by Duplicate / "+" / drop should appear; the canvas applies it to a
  // node not yet drawn, so nothing existing moves. None of these is part of the draft.
  // `from` null: the toolbar's Add node, the control rail's "+" or Tab (canvas slice 5),
  // wired from `toolbarWire`.
  // `between`: an edge's "+" -- the new node is inserted ON that edge (canvas slice 4).
  const [addFrom, setAddFrom] = useState<{ from: WireFrom | null; flow?: { x: number; y: number }; between?: RemovableEdge } | null>(null);
  const [runUpTo, setRunUpTo] = useState<string | null>(null);
  const [placeAt, setPlaceAt] = useState<Record<string, { x: number; y: number }>>({});
  // A node just added becomes the selection once the canvas draws it (BUILD-31).
  const [selectRequest, setSelectRequest] = useState<SelectRequest | null>(null);
  // The server's 422 on a topology save: the candidate graph would not load.
  const [saveProblems, setSaveProblems] = useState<{ error: string; problems: FlowCheckProblem[] } | null>(null);
  // A successful save that still warns -- a removed node's body is still in
  // bodies.ts. Shown once; the next save or discard clears it.
  const [saveWarnings, setSaveWarnings] = useState<string[] | null>(null);
  // WHAT THE AGENT CO-BUILDER LAST DREW (phase 6): the banner's facts. The graph
  // itself lives in `draft` like any other unsaved edit -- this only remembers
  // that a model made it, what it cost, and what the load check found wrong.
  //
  // `draft` is the WHOLE answer, kept for `DraftReview` (its permissions and suggested start).
  // `saved` becomes true ONLY when a Save succeeds while this draft is loaded: "no unsaved
  // edits" is not the same thing -- Discard clears the edits too, and a discarded draft must
  // never enable "Add this trigger". `id` gives each draft's review its own state.
  const [drafted, setDrafted] = useState<{
    id: number; draft: AutomationDraft; valid: boolean; problems: string[]; costUsd: number; loaded: boolean; saved: boolean;
  } | null>(null);
  // A draft made by the New automation dialog, held until the automation it was
  // made for has loaded (the dialog navigates to it the moment it is created).
  const [pendingNew, setPendingNew] = useState<{ name: string; outcome: NewAutomationOutcome } | null>(null);
  const confirm = useConfirm();

  const { data: automations, isLoading: loadingList } = useAutomations();
  const { data: workflows } = useWorkflows();
  const { data: harnesses } = useAgentHarnesses();
  const catalogQuery = useNodeCatalog();
  // `null` while loading or failed: a typed node then SAYS so instead of guessing its form.
  const catalog = catalogQuery.data ?? null;

  // Plain call, no `useMemo`: it is two string operations, and wrapping it made
  // the React Compiler bail out of optimising the whole component
  // ("existing memoization could not be preserved").
  const sel = parseSelection(name);

  const automationDoc = useAutomationGraph(sel?.kind === 'automation' ? sel.name : null);
  const workflowDoc = useWorkflowGraph(sel?.kind === 'workflow' ? sel.name : null);
  const doc = sel?.kind === 'workflow' ? workflowDoc.data : automationDoc.data;
  // WHICH WAY THE CANVAS RUNS, the same rule `FlowCanvas` draws with: placement goes
  // along it, and every layout write sends it, so saved positions always carry the
  // direction they were laid out in.
  const direction: FlowDirection = tidiedDirection ?? (doc ? layoutDirection(doc) : 'RIGHT');
  // The header and the tab title name the automation that is open (BUILD-14).
  usePageTitle(sel && doc ? doc.label : null);
  const docError = sel?.kind === 'workflow' ? workflowDoc.error : automationDoc.error;
  const loadingDoc = sel ? (sel.kind === 'workflow' ? workflowDoc.isLoading : automationDoc.isLoading) : false;

  // The author's own file, fetched only when there is one. A 404 here is the
  // ANSWER (a module has no separate bodies file), which is why the hook does
  // not retry. Which nodes HAVE a body comes from its `outline`, parsed on the
  // server -- the client regex this replaced found 0 of 13 on priority-inbox.
  const bodies = useAutomationBodies(doc?.bodiesFile ? doc.name : null);
  const bodyIds = useMemo(
    () => (bodies.data ? new Set(bodies.data.outline.bodies.map((b) => b.id)) : undefined),
    [bodies.data],
  );
  // WHAT THE INSPECTORS READ for "has a body": the live outline, `null` while it
  // loads, and an empty set where there is no bodies file to read (a module, a
  // workflow) or it could not be read (`bodyProblem` then says why).
  const inspectorBodyIds = !doc?.bodiesFile ? NO_BODIES
    : bodies.data ? bodyIds ?? NO_BODIES
      : bodies.error ? NO_BODIES : null;
  const bodyProblem = bodies.data?.outline.problem
    ?? (bodies.error ? `bodies.ts could not be read: ${(bodies.error as Error).message}` : null);

  // RUNS ARE AN AUTOMATION'S, not a workflow's: a workflow's runs are its own
  // `workflow-state.json`, shown on /workflows.
  const runsFor = sel?.kind === 'automation' ? sel.name : null;
  const runs = useAutomationRuns(runsFor);
  const runId = chosenRun ?? runs.data?.[0]?.runId ?? null;
  const run = useAutomationRun(runsFor, runId);
  // Pinned outputs (previews only): the canvas cards say which nodes have one.
  const pins = useAutomationPins(runsFor, doc?.form === 'split');
  const pinnedIds = useMemo(() => new Set(Object.keys(pins.data ?? {})), [pins.data]);
  // The run overlay (status, item counts, fired edges) is NOT part of the layout:
  // the canvas paints it from a store, so a live tick never re-lays-out or moves a
  // node. MEMOIZED ON THE RUN so the store only updates when the run does.
  const recordedOverlay = useMemo(() => overlayFromRun(run.data ?? null), [run.data]);
  // FOLLOW THE RUN AS IT HAPPENS: a preview he started is followed automatically, a
  // live run only offers (lib/run-follow.ts). When a followed run ends, hand the
  // canvas over to that run as a recorded one, with its full outputs.
  const follow = useRunFollow(runsFor, chosenRun, handleRunEnded);
  const overlay = follow.mode === 'following' ? follow.overlay : recordedOverlay;

  // THE PICKER SHOWS THE FOLLOWED RUN AT ONCE. The runs list is a poll and lags the live topic
  // (~7s), so a run being followed may not be in it yet: the picker names it from the snapshot
  // instead of sitting on the previous run until the list catches up.
  const followedSnap = follow.mode === 'following' && follow.snapshot?.runId ? follow.snapshot : null;
  const pickerValue = followedSnap?.runId ?? runId ?? '';
  const followedOnly: AutomationRunSummary | null = followedSnap && !runs.data?.some((r) => r.runId === followedSnap.runId)
    ? {
      runId: followedSnap.runId as string, source: followedSnap.source ?? 'live', task: null,
      status: followedSnap.status === null || followedSnap.status === undefined ? 'running' : followedSnap.status,
      startedAt: followedSnap.startedAt, updatedAt: followedSnap.updatedAt ?? followedSnap.startedAt ?? '', account: null,
    }
    : null;

  /** `null` is "back to the list" (narrow screens); the URL is the selection either way. */
  const select = async (next: Selection | null) => {
    // The draft now holds every settings edit as well as the topology, so leaving
    // for another automation must not throw it away without asking.
    if (draft && !(await confirm({
      title: 'Leave with unsaved changes?',
      message: `"${doc?.label ?? 'This automation'}" has changes you have not saved. Leaving discards them.`,
      confirmLabel: 'Discard and leave',
    }))) return;
    setSelectedNode(null);
    setViewOpen(false);
    setListOverlay(false);
    setMoreOpen(false);
    setChosenRun(null);
    setView(narrow ? 'steps' : 'canvas');
    setAddFrom(null);
    setRunUpTo(null);
    setPlaceAt({});
    setSelectRequest(null);
    setMoveRequest(null);
    setTidiedDirection(null);
    setDraft(null);
    setEditError(null);
    setSaveProblems(null);
    setSaveWarnings(null);
    setDrafted(null);
    navigate(next ? selectionPath(next) : '/automations');
  };

  // A SINGLE CLICK ONLY SELECTS (n8n, canvas slice 6). The node's settings live in the
  // node view's centre pane, opened by double-click or Enter -- or, on a phone, which has
  // neither, by the chip under the canvas. The side drawer that a click used to open held
  // the same `FlowInspector` and was folded into that pane.
  const onCanvasSelect = setSelectedNode;

  const openNode = useCallback((node: Node) => {
    setSelectedNode(node);
    setViewOpen(true);
  }, []);
  const closeView = useCallback(() => setViewOpen(false), []);
  /** A row of the phone's Steps list: the same node view a double-click opens on the canvas. */
  const openStep = useCallback((nodeId: string) => {
    setSelectedNode({ id: nodeId, position: { x: 0, y: 0 }, data: {} });
    setViewOpen(true);
  }, []);

  // EDITING THE TOPOLOGY (E2). Only a SPLIT automation says `editable` -- a
  // module's wiring is code and a workflow's is `workflow.json`, both already
  // refused by the server's own `writeGraph`, so this is read straight off the
  // document rather than re-derived from `form`.
  const canEditTopology = !!doc && doc.editable && doc.uses !== null;
  // THE TOPOLOGY being edited, and what the draft means as a graph. Canvas gestures
  // apply to the topology; the panels edit `patches`; everything that DRAWS or
  // SAVES reads `currentGraph`, so the canvas, the inspector, the node view and
  // the Save cannot disagree about what the automation now is.
  const topology = draft?.graph ?? doc?.graph ?? null;
  const patches = draft?.patches ?? NO_PATCHES;
  const materialized = useMemo(
    () => (topology ? materialize(topology, patches, catalog) : null),
    [topology, patches, catalog],
  );
  const currentGraph = materialized?.graph ?? null;
  const dirty = draft !== null && doc !== undefined;
  const staleDraft = doc !== undefined && isGraphDraftStale(draft, doc);
  // What blocks the toolbar Save, each with the node it belongs to.
  const blockers = materialized && currentGraph ? problemList(materialized.problems, currentGraph) : [];
  const unsaved = useMemo(() => (doc ? unsavedNodeIds(doc.graph, draft) : new Set<string>()), [doc, draft]);
  // STALE MARKERS (spec F1): nodes the draft edited, or re-wired, since the run being shown,
  // plus everything downstream. Only meaningful with a run on screen. Source is the draft
  // alone -- a saved edit made elsewhere is not detected (run records carry no graph hash).
  const staleIds = useMemo(
    () => (doc && currentGraph && draft && run.data ? staleNodeIds(doc.graph, currentGraph, unsaved) : NO_STALE),
    [doc, currentGraph, draft, run.data, unsaved],
  );
  // Asked with the DRAFT graph when dirty (ONE DRAFT, ONE SAVE), debounced; the
  // server parses, the canvas only draws. Automations only: a workflow has no route.
  const references = useReferences(runsFor, currentGraph, dirty, doc?.mtimeMs ?? null);

  // FROM THE DRAFT, NOT `doc.graph`. A node added to an unsaved topology draft
  // has no counterpart on disk yet, and reading only `doc.graph` is what made
  // it unopenable until the draft was saved.
  const liveNode = selectedNode && currentGraph ? currentGraph.nodes.find((n) => n.id === selectedNode.id) : undefined;

  // WHERE THE TOOLBAR "ADD NODE" ATTACHES: computed ONCE, from the graph the canvas draws, so
  // `onAddNode` and the menu's hint cannot disagree. Null = ambiguous; the node is added loose.
  const toolbarWire = currentGraph ? defaultWireFrom(currentGraph, selectedNode?.id ?? null) : null;

  const outlineIds = useMemo(
    () => (bodies.data ? bodies.data.outline.bodies.map((b) => b.id) : []),
    [bodies.data],
  );
  const codeOnly = useMemo(
    () => (currentGraph ? bodiesWithoutNodes(currentGraph, outlineIds) : []),
    [currentGraph, outlineIds],
  );
  // Any INSTALLED harness: the server derives `agent:<harness>` into `uses` from
  // the step itself, and the plan hash guards the change.
  const agentHarnesses = harnesses?.harnesses.map((h) => h.harness) ?? [];
  const idProblem = (id: string) => (topology ? validateNewId(topology, id) : 'No automation is open.');

  /** Apply a graph-edit operation to the topology (the draft's, or the server's if nothing is drafted yet). */
  function runEdit(edit: (g: FlowGraph) => EditOutcome): boolean {
    if (!topology || !doc) return false;
    const outcome = edit(topology);
    if (outcome.ok) {
      setDraft((cur) => commitDraft(cur, { graph: outcome.graph }, doc, catalog));
      setEditError(null);
      return true;
    }
    setEditError(outcome.reason);
    return false;
  }

  // Plain functions, not `useCallback`: `FlowCanvas` does not depend on their
  // referential stability, and wrapping a closure over `runEdit` in a manual
  // dependency array is exactly what the React Compiler could not reconcile.
  function onCanvasConnect(params: Connection) {
    runEdit((g) => connect(g, params));
  }
  /** Asked by the canvas BEFORE it deletes: a refused node takes its edges' deletion with it. */
  function canDeleteCanvasNodes(nodes: Node[]): boolean {
    const reason = topology ? nodeRemovalRefusal(topology, nodes.map((n) => n.id)) : null;
    setEditError(reason);
    return reason === null;
  }
  function onCanvasDeleteNodes(nodes: Node[]) {
    runEdit((g) => removeNodes(g, nodes.map((n) => n.id)));
  }
  function onCanvasDeleteEdges(edges: Edge[]) {
    if (!topology || !doc) return;
    const next = removeEdges(topology, edges);
    setDraft((cur) => commitDraft(cur, { graph: next }, doc, catalog));
    setEditError(null);
  }

  /** A panel touched one node's settings: one more field on the page's single draft. */
  function onPatchNode(nodeId: string, change: NodePatch) {
    if (!doc) return;
    // Typing into one field is ONE undo step: consecutive touches of the same fields coalesce.
    const fields = [...Object.keys(change).filter((k) => k !== 'config'), ...Object.keys(change.config ?? {}).map((k) => `config.${k}`)];
    setDraft((cur) => commitDraft(cur, { patches: patchNode(cur?.patches ?? NO_PATCHES, nodeId, change) }, doc, catalog), `patch:${nodeId}:${fields.join(',')}`);
  }
  const nodeEditing: NodeEditing | null = topology && materialized
    ? { base: topology, patches, onPatch: onPatchNode, problems: materialized.problems, unsaved }
    : null;

  /** Hover bar > Duplicate: same settings, new id, no connections, placed beside the original. */
  function onDuplicateNode(nodeId: string) {
    if (!topology || !doc) return;
    const outcome = duplicateNode(topology, nodeId, { bodyIds });
    if (!outcome.ok) {
      setEditError(outcome.reason);
      return;
    }
    setDraft((cur) => commitDraft(cur, { graph: outcome.graph }, doc, catalog));
    setEditError(null);
    const at = positionsRef.current[nodeId];
    const kind = topology.nodes.find((n) => n.id === nodeId)?.kind;
    if (at && kind) setPlaceAt((cur) => ({ ...cur, [outcome.id]: placeBeside(at, kind) }));
  }

  /** A "+" or a connection dropped on empty canvas: open the node creator wired from that port. */
  function onCanvasAddFrom(from: WireFrom, _screen: { x: number; y: number }, flow?: { x: number; y: number }) {
    setEditError(null);
    setAddFrom({ from, flow });
  }

  /** An edge's "+": the same panel, wired from the edge's source port, inserting the node on the edge. */
  function onCanvasInsertOnEdge(edge: RemovableEdge, _screen: { x: number; y: number }, flow: { x: number; y: number }) {
    setEditError(null);
    setAddFrom({ from: { nodeId: edge.source, sourceHandle: edge.sourceHandle ?? '' }, flow, between: edge });
  }

  /** The toolbar's Add node, the control rail's "+" and Tab: the same panel, wired from `toolbarWire`. */
  function openNodeCreator() {
    setEditError(null);
    setAddFrom({ from: null });
  }

  function onAddNode(request: AddNodeRequest, wireFrom?: WireFrom) {
    const build = (g: FlowGraph): EditOutcome => {
      if (request.kind === 'agent') {
        const agentType = catalog?.types.find((t) => t.type === 'agent');
        return agentType
          ? addTypedNode(g, agentType, request.id, { harness: request.harness, prompt: request.prompt })
          : addAgentStep(g, request.id, { harness: request.harness, prompt: request.prompt });
      }
      if (request.kind === 'typed') {
        const type = catalog?.types.find((t) => t.type === request.type);
        if (!type) return { ok: false, reason: `The node catalog has no type "${request.type}".` };
        return addTypedNode(g, type, request.id, { settings: request.settings, choices: request.choices });
      }
      if (request.kind === 'merge') return addMerge(g, request.id);
      if (request.kind === 'note') return addNote(g, request.id);
      return addFromCode(g, request.id, request.nodeKind);
    };
    // The anchored "+" names its port; the toolbar falls back to `toolbarWire`. A note takes no connections.
    const anchored = wireFrom !== undefined;
    const wire = wireFrom ?? (request.kind === 'note' ? null : toolbarWire);
    const newId = request.id.trim();
    const selectNew = () => setSelectRequest((cur) => ({ id: newId, seq: (cur?.seq ?? 0) + 1 }));
    // The panel closes once its add went in (a port-wired add closes below).
    const closeRail = () => { if (addFrom && !addFrom.from) setAddFrom(null); };
    if (!wire) {
      if (runEdit(build)) { selectNew(); closeRail(); }
      return;
    }
    // ONE edit: the node AND its edge(s), or neither (one draft, one undo, one Save).
    const between = anchored ? addFrom?.between : undefined;
    if (!runEdit((g) => (between ? insertBetween(g, between, request.id, build) : addAndConnect(g, wire, request.id, build)))) return;
    selectNew();
    closeRail();
    const source = positionsRef.current[wire.nodeId];
    const sourceKind = topology?.nodes.find((n) => n.id === wire.nodeId)?.kind;
    // ON AN EDGE: the new node takes the target's place and the target, with everything
    // after it, moves on one node (`makeRoomAfter`); the moves are saved with the graph.
    const target = between ? positionsRef.current[between.target] : undefined;
    const at = target ?? (anchored && addFrom?.flow ? placeAtPoint(addFrom.flow, 'step', direction)
      : source && sourceKind ? placeAfter(source, sourceKind, direction) : null);
    if (at) setPlaceAt((cur) => ({ ...cur, [newId]: at }));
    if (between && target && topology) {
      const room = makeRoomAfter(positionsRef.current, topology, between.target, 'step', direction);
      setMoveRequest((cur) => ({ positions: room, seq: (cur?.seq ?? 0) + 1 }));
    }
    if (anchored) setAddFrom(null);
  }

  // POSITIONS (dragging a node to arrange the canvas). Debounced so a drag does
  // not fire a write per pixel; saved only for a split, editable document --
  // a module's layout is computed and a workflow has no `layout.json` at all.
  const saveLayout = useSaveLayout();
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The narrow "Open <label>" chip: the canvas keeps a tapped card's controls clear of it.
  const sheetRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => { if (layoutTimer.current) clearTimeout(layoutTimer.current); }, []);

  // Where the canvas draws every node right now, mirrored by `FlowCanvas`.
  const positionsRef: PositionsRef = useRef({});

  /** Save positions now (a Save's own write must not wait out a drag's debounce). */
  function persistLayout(positions: Record<string, { x: number; y: number }>, automation: string) {
    if (Object.keys(positions).length === 0) return;
    if (layoutTimer.current) clearTimeout(layoutTimer.current);
    saveLayout.mutate({ name: automation, positions, direction });
  }

  const saveMoved = useCallback((positions: Record<string, { x: number; y: number }>) => {
    if (!doc || doc.form !== 'split' || !doc.editable) return;
    // FILTERED TO `doc.graph`, NEVER THE DRAFT: a node only in an unsaved
    // topology edit has no id the server's layout route recognises, and it
    // would 422.
    const known = knownPositions(positions, doc.graph);
    if (Object.keys(known).length === 0) return;
    if (layoutTimer.current) clearTimeout(layoutTimer.current);
    layoutTimer.current = setTimeout(() => {
      saveLayout.mutate({ name: doc.name, positions: known, direction });
    }, LAYOUT_SAVE_DEBOUNCE_MS);
  }, [doc, saveLayout, direction]);

  function onNodesMoved(positions: Record<string, { x: number; y: number }>, before: Record<string, { x: number; y: number }>) {
    if (canEditTopology) setHistory((h) => recordMove(h, before));
    saveMoved(positions);
  }

  /** Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y: a draft step restores the draft; a move step puts nodes back and saves where they are. */
  function stepHistory(which: 'undo' | 'redo') {
    const result = (which === 'undo' ? undoEdit : redoEdit)(history, positionsRef.current);
    if (result.history === history) return;
    setHistory(result.history);
    setEditError(null);
    const moved = result.positions;
    if (moved) {
      setMoveRequest((cur) => ({ positions: moved, seq: (cur?.seq ?? 0) + 1 }));
      saveMoved({ ...positionsRef.current, ...moved });
    }
  }
  const stepRef = useRef(stepHistory);
  useEffect(() => { stepRef.current = stepHistory; });
  // Only while the canvas is SHOWN: on Files, Plan or Runs an undo would change a
  // graph nobody is looking at (and an undone drag writes layout.json).
  useEffect(() => {
    if (!canEditTopology || shownView !== 'canvas') return undefined;
    const onKey = (e: KeyboardEvent) => {
      const action = undoKeyAction(e);
      if (!action) return;
      e.preventDefault();
      stepRef.current(action);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [canEditTopology, shownView]);

  // A TIDY saves at once, with its direction. A module automation or a workflow
  // has no layout.json of its own, so there the tidy lasts for the session only.
  // A Tidy (or its Undo) places every node, so no earlier drag may be undone over it.
  const onTidied = useCallback((positions: Record<string, { x: number; y: number }>, tidied: FlowDirection) => {
    setHistory((h) => forgetMoves(h));
    setTidiedDirection(tidied);
    if (!doc || doc.form !== 'split' || !doc.editable) return;
    const known = knownPositions(positions, doc.graph);
    if (Object.keys(known).length === 0) return;
    if (layoutTimer.current) clearTimeout(layoutTimer.current);
    saveLayout.mutate({ name: doc.name, positions: known, direction: tidied });
  }, [doc, saveLayout]);

  const saveGraph = useSaveAutomationGraph();

  // ONE SAVE: the topology and every node's settings, from the graph the draft
  // means. A field that cannot be applied (a word in a number box, a required
  // setting emptied) disables the button -- `blockers` names each with its node --
  // so nothing is sent that the owner has not finished typing.
  function onSave() {
    if (!doc || !draft || !currentGraph || doc.uses === null) return;
    setSaveProblems(null);
    saveGraph.mutate(
      graphWrite(doc, currentGraph, draft.baseMtimeMs),
      {
        onSuccess: (saved) => {
          // A NODE ADDED ON THE CANVAS HAS NO SAVED POSITION, so a reload would
          // lay it out afresh. Persist where everything is drawn now, for the
          // ids the saved graph has (the layout route 422s any other).
          persistLayout(knownPositions(positionsRef.current, saved.graph), saved.name);
          setDraft(null);
          setDrafted((cur) => (cur && cur.loaded ? { ...cur, saved: true } : null));
          setSaveWarnings(saved.warnings && saved.warnings.length > 0 ? saved.warnings : null);
        },
        onError: (err: unknown) => {
          const problems = err instanceof ApiError ? err.body?.['problems'] : undefined;
          if (Array.isArray(problems)) setSaveProblems({ error: (err as Error).message, problems: problems as FlowCheckProblem[] });
          else setSaveProblems({ error: err instanceof Error ? err.message : String(err), problems: [] });
        },
      },
    );
  }

  function dropDraft() {
    setDraft(null);
    setDrafted(null);
    setEditError(null);
    setSaveProblems(null);
    setSaveWarnings(null);
  }

  /** Discard reverts EVERYTHING -- topology and every node's settings -- so it asks first. */
  async function onDiscard() {
    const revert = await confirm({
      title: 'Discard all unsaved changes?',
      message: 'This reverts every unsaved change on this automation: the canvas edits and the settings of every node.',
      confirmLabel: 'Discard changes',
    });
    if (revert) dropDraft();
  }

  // THE AGENT CO-BUILDER'S RESULT lands in the SAME unsaved draft a hand edit
  // makes (`applyDraft`), so Save, Discard, the stale-file warning and the
  // save-blocked reasons all apply unchanged. It is never written from here:
  // Save is the owner's, and the plan hash still needs his approval after it.
  function loadDrafted(result: AutomationDraft, server: FlowDocument) {
    const graph = result.graph;
    // The model drew a whole graph: it REPLACES the unsaved edits (the caller has
    // asked), so the touched fields go too. The base mtime stays the first edit's.
    if (graph) setDraft((cur) => commitDraft(cur && { ...cur, patches: NO_PATCHES }, { graph: { ...server.graph, nodes: graph.nodes, edges: graph.edges } }, server, catalog));
    setDrafted((cur) => ({ id: (cur?.id ?? 0) + 1, draft: result, valid: result.valid, problems: result.problems, costUsd: result.costUsd, loaded: graph !== null, saved: false }));
    setEditError(null);
    setSaveProblems(null);
    setSaveWarnings(null);
  }

  async function onDrafted(result: AutomationDraft) {
    if (!doc) return;
    // Only a draft that would REPLACE the canvas needs asking about.
    if (result.graph && dirty) {
      const replace = await confirm({
        title: 'Replace your unsaved canvas edits?',
        message: 'The model drafted a whole graph. Loading it replaces the edits you have not saved.',
        confirmLabel: 'Replace with the draft',
      });
      if (!replace) return;
    }
    loadDrafted(result, doc);
  }

  // A DRAFT FROM THE DIALOG is applied as soon as ITS automation has loaded.
  // Adjusting state during render is the sanctioned pattern here: an effect
  // would paint the blank canvas first and then cascade a second render.
  if (pendingNew && doc && doc.name === pendingNew.name && sel?.kind === 'automation') {
    const { outcome } = pendingNew;
    setPendingNew(null);
    if (outcome.draft) loadDrafted(outcome.draft, doc);
    else if (outcome.draftError) setEditError(`The automation was created, but drafting failed: ${outcome.draftError}`);
  }

  // A preview started from either "Run up to here" (the node view) or
  // "Preview" (the toolbar, below) finishing: show its result the same way
  // choosing it from the run picker would.
  function handlePreviewSettled(previewRunId: string) {
    void runs.refetch();
    setChosenRun(previewRunId);
  }
  // A run the canvas was following has ended: it is now a recorded run like any other.
  function handleRunEnded(endedRunId: string) {
    handlePreviewSettled(endedRunId);
  }

  if (loadingList) return <PageSkeleton variant="graph" />;

  // Below 1600 with an automation open, the list is an OVERLAY toggled by `listOverlay`; with nothing
  // selected there is no canvas to protect, so it shows in the row as usual.
  const listAsOverlay = listCollapses && !!sel;
  const listShown = listAsOverlay ? listOverlay : railOpen;
  const showList = narrow ? !sel : listCollapses && !sel ? true : listShown;
  const showDetail = !narrow || !!sel;
  const backButton = (
    <Button
      variant="ghost"
      size="sm"
      icon={ArrowLeft}
      onClick={() => void select(null)}
      aria-label="back to the list"
      title="Back to the list of automations"
      className="shrink-0"
    >
      List
    </Button>
  );
  const saveButtons = dirty ? (
    <>
      {dirty && (
        <>
          <Button size="sm" icon={X} onClick={() => void onDiscard()}>
            Discard
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={Save}
            onClick={onSave}
            disabled={saveGraph.isPending || blockers.length > 0}
            title={blockers.length > 0 ? 'Fix the marked settings first (listed below)' : 'Save every unsaved change'}
          >
            {saveGraph.isPending ? 'Saving...' : 'Save'}
          </Button>
        </>
      )}
    </>
  ) : null;
  // WHAT THE TOOLBAR OFFERS DEPENDS ON THE VIEW (BUILD-20). The run picker feeds the
  // canvas and the phone's Steps list; Open node, References, Add node and Describe it
  // act on the canvas only, so the When / Plan / Runs / Files tabs do not show them.
  const onCanvas = shownView === 'canvas';
  const showsRunData = onCanvas || shownView === 'steps';
  const secondary = doc ? (
    <>
      {runsFor && showsRunData && (
        <>
          <label className="text-mini text-fg-muted" htmlFor="run-picker">Data from</label>
          <select
            id="run-picker"
            aria-label="run"
            className="min-w-0 max-w-[340px] rounded-md border border-line bg-surface-2 px-2 py-1 text-mini text-fg fine:min-h-6 coarse:min-h-11 coarse:text-lead"
            value={pickerValue}
            onChange={(e) => { setChosenRun(e.target.value || null); follow.dismiss(); }}
            disabled={!runs.data || (runs.data.length === 0 && !followedOnly)}
          >
            {(!runs.data || runs.data.length === 0) && !followedOnly && <option value="">no recorded runs</option>}
            {followedOnly && <option value={followedOnly.runId}>{runLabel(followedOnly)}</option>}
            {runs.data?.map((r) => <option key={r.runId} value={r.runId}>{runLabel(r)}</option>)}
          </select>
          <IconButton
            size="sm"
            icon={RefreshCw}
            onClick={() => void runs.refetch()}
            label="refresh runs"
            className={runs.isFetching ? '[&_svg]:animate-spin' : undefined}
          />
        </>
      )}
      {onCanvas && (
        <button
          type="button"
          onClick={() => setViewOpen(true)}
          disabled={!liveNode}
          title={liveNode ? 'Open the node view (or double-click a node)' : 'Select a node first'}
          className={QUIET_BUTTON}
        >
          <Maximize2 className="h-3 w-3" /> Open node
        </button>
      )}
      {onCanvas && (
        <button
          type="button"
          onClick={() => setShowReferences(!showReferences)}
          aria-pressed={showReferences}
          title={references.isError
            ? `References unavailable: ${(references.error as Error).message}`
            : references.data?.partial
              ? `Show which node reads which (a template has a syntax error: ${references.data.problems[0]})`
              : 'Show which node reads which other node data'}
          // Pressed is NEUTRAL (house rule C1): surface-2 and full-strength text, never the accent.
          className={`${QUIET_BUTTON} ${showReferences ? 'bg-surface-2 !text-fg' : ''} ${references.isError ? '!text-err' : ''}`}
        >
          <Link2 className="h-3 w-3" /> References
        </button>
      )}
      {runsFor && (
        <PreviewForm
          automationName={doc.name}
          label="Preview"
          runs={runs.data}
          defaultRunId={runId}
          onSettled={handlePreviewSettled}
        />
      )}
      {onCanvas && canEditTopology && (
        <button type="button" title="Add a node to the canvas (Tab)" className={QUIET_BUTTON} onClick={openNodeCreator}>
          <Plus className="h-3.5 w-3.5" /> Add node
        </button>
      )}
      {onCanvas && canEditTopology && sel?.kind === 'automation' && (
        <DescribeIt key={doc.name} name={doc.name} unsavedEdits={dirty} onDrafted={(d) => void onDrafted(d)} />
      )}
    </>
  ) : null;


  // ONE h1 PER PAGE (BUILD-14). With an automation open it is the automation's name in the
  // toolbar; otherwise the page's own: a large title under "< More" on a phone (whose
  // header shows only the wordmark), and screen-reader only on desktop, whose header
  // already shows "Automations".
  const pageHeading = !sel || !doc ? (
    narrow ? (
      <div className="px-4 pb-1 pt-3">
        <Link
          to="/more"
          className="-ml-1 inline-flex items-center gap-0.5 rounded-md text-cap text-fg-2 hover:text-fg coarse:min-h-11"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />More
        </Link>
        <h1 className="text-heading font-semibold text-fg">Automations</h1>
      </div>
    ) : <h1 className="sr-only">Automations</h1>
  ) : null;

  return (
    <div className="relative flex h-full min-h-0">
      {!narrow && pageHeading}
      {showList && (() => {
        const list = (
          <AutomationList
            fullWidth={narrow}
            automations={automations ?? []}
            workflows={workflows ?? []}
            selected={sel}
            onSelect={select}
            onDraftedNew={(newName, outcome) => setPendingNew({ name: newName, outcome })}
            unsavedName={dirty ? doc?.name ?? null : null}
          />
        );
        if (narrow) return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{pageHeading}{list}</div>;
        return listAsOverlay ? (
          <>
            {/* The scrim also covers the toggle under the overlay, so it is the way to put the list away. */}
            <button type="button" aria-label="close the list" onClick={() => setListOverlay(false)} className="absolute inset-0 z-raised cursor-default" />
            <div className="absolute inset-y-0 left-0 z-raised border-r border-line bg-bg shadow-lg">{list}</div>
          </>
        ) : list;
      })()}

      {!showDetail ? null : !sel ? (
        <EmptyState />
      ) : loadingDoc ? (
        <div className="flex-1"><PageSkeleton variant="graph" /></div>
      ) : docError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
          {narrow && backButton}
          <p className="max-w-[60ch] rounded-lg border border-err/30 bg-err/10 p-4 text-cap leading-relaxed text-err">
            {(docError as Error).message}
          </p>
        </div>
      ) : doc ? (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="border-b border-line bg-surface">
          <div className="flex items-center gap-2 px-3 py-1.5">
            {narrow ? backButton : (
              <IconButton
                size="sm"
                icon={listShown ? PanelLeftClose : PanelLeftOpen}
                onClick={() => (listAsOverlay ? setListOverlay(!listOverlay) : setRailOpen(!railOpen))}
                label={listShown ? 'hide the list' : 'show the list'}
              />
            )}
            <h1 className="min-w-0 truncate text-body font-semibold text-fg" title={doc.label}>{doc.label}</h1>
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {/* Two groups so a crowded toolbar can never push Save/Discard out of the clipped row:
                  the secondary actions WRAP inside their own min-w-0 group; Save/Discard never shrink. */}
              {!narrow && <div data-testid="toolbar-secondary-group" className="flex min-w-0 flex-wrap items-center justify-end gap-2">{secondary}</div>}
              <div data-testid="toolbar-save-group" className="flex shrink-0 items-center gap-2">{saveButtons}</div>
              {narrow && (
                <Button
                  size="sm"
                  icon={MoreHorizontal}
                  onClick={() => setMoreOpen(!moreOpen)}
                  aria-label="more actions"
                  aria-expanded={moreOpen}
                  title={onCanvas ? 'Run picker, Open node, References, Preview, Add node, Describe it' : 'Run picker, Preview'}
                >
                  More
                </Button>
              )}
            </div>
          </div>
          {narrow && (
            // The folded actions stay MOUNTED (hidden, not removed): a Describe-it call in flight must
            // survive the fold. Each control's popover is anchored to THIS row (its own `relative`
            // wrapper is made static) so it opens under the row, inside the screen, not off its left edge.
            <div hidden={!moreOpen} className="relative border-t border-line px-3 py-1.5 [&>div>div.relative]:static [&_.absolute]:max-w-full">
              <div className="flex flex-wrap items-center gap-2">{secondary}</div>
            </div>
          )}
          </div>

          {drafted && (
            <div
              role="status"
              className={`border-b px-3 py-2 text-mini ${
                drafted.valid
                  ? 'border-line bg-[var(--surface-wash)] text-fg-2'
                  : 'border-warn/30 bg-warn/10 text-warn'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="flex items-start gap-1.5">
                  <Sparkles className="mt-px h-3.5 w-3.5 shrink-0" />
                  <span>
                    {!drafted.loaded
                      ? 'The model returned no usable graph, so nothing was loaded.'
                      : drafted.saved
                        ? "Saved: the model's draft is now the automation."
                        : !dirty
                        ? "The model's draft matches the saved graph: nothing changed."
                        : 'Drafted by the model -- review, then Save.'}
                    {' '}Cost ${drafted.costUsd.toFixed(4)}.
                    {drafted.loaded && dirty && !drafted.valid && " It has problems: Save will be refused by the server's load check until you fix them:"}
                    {!drafted.loaded && !drafted.valid && ' What went wrong:'}
                  </span>
                </p>
                <IconButton size="sm" icon={X} label="dismiss" onClick={() => setDrafted(null)} className="shrink-0" />
              </div>
              {drafted.loaded && <div className="mt-2"><DraftReview key={drafted.id} name={doc.name} draft={drafted.draft} saved={drafted.saved} /></div>}
              {drafted.problems.length > 0 && (
                <ul className="mt-1 max-h-32 space-y-0.5 overflow-auto font-mono">
                  {drafted.problems.map((p, i) => <li key={i}>{p}</li>)}
                </ul>
              )}
            </div>
          )}
          {staleDraft && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warn/30 bg-warn/10 px-3 py-1.5 text-mini text-warn">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-[16rem] flex-1">
                graph.json changed on disk since you started editing. Saving will be refused; discard yours to load the file as it is now.
              </span>
              <button
                type="button"
                onClick={() => void onDiscard()}
                className="relative shrink-0 rounded-md border border-warn/40 px-2 py-0.5 text-mini before:absolute before:-inset-px before:content-[''] hover:bg-warn/10 fine:min-h-6 coarse:min-h-11"
              >
                Discard mine, load theirs
              </button>
            </div>
          )}
          {dirty && blockers.length > 0 && (
            <div role="alert" className="border-b border-err/30 bg-err/10 px-3 py-2 text-mini text-err">
              <p className="mb-1 font-semibold">Save is blocked until these are fixed:</p>
              <ul className="space-y-0.5">
                {blockers.map((b, i) => (
                  <li key={i}><span className="font-semibold">{b.label}</span> <span className="font-mono">({b.nodeId})</span>: {b.message}</li>
                ))}
              </ul>
            </div>
          )}
          {editError && (
            <p className="flex items-center gap-1.5 border-b border-err/30 bg-err/10 px-3 py-1.5 text-mini text-err">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />{editError}
            </p>
          )}
          {saveProblems && (
            <div className="max-h-40 overflow-auto border-b border-err/30 bg-err/10 px-3 py-2 text-mini text-err">
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{saveProblems.error}</p>
                <IconButton size="sm" icon={X} label="dismiss" onClick={() => setSaveProblems(null)} className="shrink-0" />
              </div>
              {saveProblems.problems.length > 0 && (
                <ul className="space-y-0.5 font-mono">
                  {saveProblems.problems.map((p, i) => (
                    <li key={i}>{p.line !== null ? `line ${p.line}:${p.column ?? 1}` : p.kind === 'load' ? 'on load' : 'file'} {p.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {saveWarnings && (
            <div className="flex items-start justify-between gap-2 border-b border-warn/30 bg-warn/10 px-3 py-2 text-mini text-warn">
              <p className="flex items-start gap-1.5"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />{saveWarnings.join(' ')}</p>
              <IconButton size="sm" icon={X} label="dismiss" onClick={() => setSaveWarnings(null)} className="shrink-0" />
            </div>
          )}

          {sel?.kind === 'automation' && doc.form === 'split' ? (
            <AutomationTabs
              view={shownView}
              onChange={setView}
              views={narrow ? ['steps', 'canvas', 'when', 'plan', 'runs', 'files'] : undefined}
              segmented={narrow}
            />
          ) : narrow ? (
            // A module or a workflow has no panels around it, but a phone still opens on its steps.
            <AutomationTabs view={shownView} onChange={setView} views={['steps', 'canvas']} segmented />
          ) : null}
          {sel?.kind === 'automation' && doc.form !== 'split' && (
            <p className="border-b border-line bg-surface px-3 py-1.5 text-cap text-fg-muted">
              When, Plan, Runs and Files are offered for automations built from a graph.json folder. This one is a{' '}
              {doc.form === 'module' ? 'module (its wiring and triggers live in TypeScript and its task file)' : doc.form}, so they are not shown.
            </p>
          )}

          {shownView === 'steps' ? (
            <StepsList
              graph={currentGraph ?? doc.graph}
              overlay={overlay}
              catalog={catalog}
              onOpen={openStep}
              note={canEditTopology
                ? 'Inspect mode. Editing the graph is better on desktop; here you can inspect steps, run up to one and pin outputs.'
                : runsFor
                  ? 'Inspect mode. The canvas is better on desktop; here you can inspect steps, run up to one and pin outputs.'
                  : 'Inspect mode. The canvas is better on desktop; here you can inspect each step.'}
            />
          ) : sel?.kind === 'automation' && doc.form === 'split' && shownView !== 'canvas' ? (
            <div className="min-h-0 flex-1 overflow-auto">
              {shownView === 'when' && <WhenPanel name={doc.name} />}
              {shownView === 'plan' && <PlanPanel name={doc.name} />}
              {shownView === 'runs' && (
                <RunsPanel
                  name={doc.name}
                  onShowOnCanvas={(id) => { setChosenRun(id); follow.dismiss(); setView('canvas'); }}
                />
              )}
              {shownView === 'files' && <FilesPanel name={doc.name} />}
            </div>
          ) : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            {narrow && (
              // The Steps list says it; so does the canvas itself (BUILD-13).
              <DesktopNote className="mx-3 mt-2">
                {canEditTopology ? 'Editing the graph is better on desktop.' : 'The canvas is better on desktop.'}
              </DesktopNote>
            )}
            <div className="relative flex min-h-0 flex-1">
            <div className="relative min-w-0 flex-1">
              {runsFor && (
                <div className="absolute inset-x-2 top-2 z-sticky">
                  <RunFollowBanner
                    mode={follow.mode}
                    snapshot={follow.snapshot}
                    automationName={doc.name}
                    onFollow={follow.follow}
                    onDismiss={follow.dismiss}
                    onPin={(pinned) => { follow.dismiss(); handlePreviewSettled(pinned); }}
                  />
                </div>
              )}
              {runsFor && runUpTo && currentGraph?.nodes.some((n) => n.id === runUpTo) && (
                <div className="absolute right-2 top-14 z-raised flex items-start gap-1">
                  {/* The SAME preview form the node view uses, opened with until=node. Remounted per node. */}
                  <PreviewForm
                    key={runUpTo}
                    autoOpen
                    automationName={doc.name}
                    until={runUpTo}
                    label={`Run up to ${currentGraph.nodes.find((n) => n.id === runUpTo)?.label ?? runUpTo}`}
                    runs={runs.data}
                    defaultRunId={runId}
                    onSettled={handlePreviewSettled}
                  />
                  <IconButton size="sm" icon={X} label="dismiss run up to here" onClick={() => setRunUpTo(null)} />
                </div>
              )}
              {addFrom && canEditTopology && (
                <AddNodeMenu
                  wireFrom={addFrom.from ?? undefined}
                  insertBefore={addFrom.between?.target}
                  attachTo={addFrom.from ? undefined : toolbarWire?.nodeId ?? null}
                  error={editError}
                  catalog={catalog}
                  automation={doc.name}
                  harnesses={agentHarnesses}
                  codeOnly={codeOnly}
                  validateId={idProblem}
                  onAdd={onAddNode}
                  onDismiss={() => setAddFrom(null)}
                />
              )}
              <FlowCanvas
                // A NEW AUTOMATION IS A NEW CANVAS: positions carried across
                // re-lays must not leak between two graphs that share a node id.
                key={`${sel.kind}:${doc.name}`}
                doc={{ ...doc, graph: currentGraph ?? doc.graph, bodyIds, catalog }}
                overlay={overlay}
                references={references.data?.references}
                showReferences={showReferences}
                staleIds={staleIds}
                pinnedIds={pinnedIds}
                placeAt={placeAt}
                onRunUpTo={runsFor ? setRunUpTo : undefined}
                onDuplicateNode={onDuplicateNode}
                onAddFrom={onCanvasAddFrom}
                onInsertOnEdge={onCanvasInsertOnEdge}
                onAddNode={openNodeCreator}
                onSelect={onCanvasSelect}
                onOpen={openNode}
                editable={canEditTopology}
                onConnect={onCanvasConnect}
                canDeleteNodes={canDeleteCanvasNodes}
                onDeleteNodes={onCanvasDeleteNodes}
                onDeleteEdges={onCanvasDeleteEdges}
                onNodesMoved={onNodesMoved}
                onTidied={onTidied}
                positionsRef={positionsRef}
                // A phone: Tidy covered a quarter of a ~400px canvas, and arranging is desktop work.
                hideTidy={narrow}
                coveredBy={narrow && selectedNode ? sheetRef : undefined}
                selectRequest={selectRequest}
                moveRequest={moveRequest}
              />
            </div>
            {narrow && selectedNode && liveNode && (
              <button
                ref={sheetRef}
                type="button"
                onClick={() => setViewOpen(true)}
                aria-label="open node view"
                className="absolute inset-x-3 bottom-3 z-sticky truncate rounded-lg border border-line bg-bg px-3 py-2 text-left text-cap text-fg shadow-lg coarse:min-h-11"
              >
                Open {liveNode.label}
              </button>
            )}
            </div>
          </div>
          )}

          {viewOpen && selectedNode && liveNode && nodeEditing && (
            <NodeView
              // GRAPH IS `currentGraph`, NOT `doc.graph` -- a node opened straight
              // out of an unsaved topology draft has edges only the draft knows.
              doc={{ ...doc, graph: currentGraph ?? doc.graph }}
              selected={selectedNode}
              node={liveNode}
              run={run.data ?? null}
              runLoading={run.isLoading}
              bodies={bodies.data}
              bodyProblem={bodyProblem}
              harnesses={harnesses?.harnesses}
              onClose={closeView}
              onReloadBodies={() => void bodies.refetch()}
              bodyIds={inspectorBodyIds}
              edits={nodeEditing}
              runs={runsFor ? runs.data : undefined}
              onPreviewSettled={runsFor ? handlePreviewSettled : undefined}
              catalog={catalog}
              // A phone: a fixed sheet of its own, so its header and tabs never scroll away.
              sheet={narrow}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="dot-grid flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface-2">
        <Workflow className="h-5 w-5 text-fg-2" />
      </div>
      <h3 className="mb-1.5 text-body font-semibold text-fg">See what an automation actually does</h3>
      <p className="mb-5 max-w-[52ch] text-body text-fg-2">
        Every automation and workflow on this machine, as the graph the engine runs -- the branches it
        can take, the failure paths, which model each agent step uses, and every action it is permitted
        to perform outside this app.
      </p>
    </div>
  );
}
