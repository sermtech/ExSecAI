import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ReactFlow,
  useNodesState,
  useEdgesState,
  addEdge,
  type Node,
  type Connection,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Plus, Play, Square, Save, Undo2, Redo2, ShieldCheck, RotateCcw, RefreshCcw } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Field';
import { CheckRow } from '../settings/controls';
import { ABSOLUTE_MIN_ZOOM, READABLE_FIT } from '../../lib/canvas-zoom';
import type { Workflow, WorkflowDetail } from '../../lib/types';
import { workflowToFlow, flowToWorkflow, applyEditorSettings, PHASE_BOX, type BranchNodeData, type PhaseNodeData, type GateNodeData } from '../../lib/workflow-editor-utils';
import { FlowDirectionContext, type FlowDirection } from '../../lib/flow-autolayout';
import TidyControl, { type AppliedLayout } from '../flow/TidyControl';
import CanvasControls from '../flow/CanvasControls';
import CanvasBackdrop from '../flow/CanvasBackdrop';
import { useWorkflowBranches, useWorkflowLayout } from '../../hooks/useWorkflows';
import { saveWorkflowLayout } from '../../lib/api';
import { useConfirm } from '../../contexts/confirm-context-value';
import PhaseNode from './PhaseNode';
import BranchNode from './BranchNode';
import GateNode from './GateNode';
import PropertiesPanel from './PropertiesPanel';
import PersonaEditor from './PersonaEditor';
import NodeDetailPanel from './NodeDetailPanel';
import BranchContextMenu, { BranchActionsOverflow } from './BranchContextMenu';

function AddBranchButton() {
  return (
    <div
      className="w-8 h-8 rounded-full bg-surface-2 border border-dashed border-line flex items-center justify-center cursor-pointer hover:border-accent hover:text-accent text-fg-2 transition-colors"
      title="Add branch"
    >
      <Plus className="w-4 h-4" />
    </div>
  );
}

const nodeTypes = {
  phase: PhaseNode,
  branch: BranchNode,
  gate: GateNode,
  addBranch: AddBranchButton,
};

interface WorkflowEditorProps {
  workflow: WorkflowDetail;
  agents: Array<{ name: string; path: string; content: string }>;
  isRunning: boolean;
  onSave: (workflow: Workflow) => void;
  onStart: () => void;
  onStop: () => void;
  onReset: (scope: 'failed' | 'all') => void;
  onRebuild: () => void;
  onSaveAgent: (agentName: string, content: string) => void;
}

export default function WorkflowEditor({
  workflow,
  agents,
  isRunning,
  onSave,
  onStart,
  onStop,
  onReset,
  onRebuild,
  onSaveAgent,
}: WorkflowEditorProps) {
  const { data: branchDetails } = useWorkflowBranches(workflow.id);
  const { data: layoutData, isFetched: layoutFetched } = useWorkflowLayout(workflow.id);
  const confirm = useConfirm();
  /* eslint-disable react-hooks/preserve-manual-memoization, react-hooks/exhaustive-deps */
  const { nodes: initialNodes, edges: initialEdges } = useMemo(
    () => workflowToFlow(workflow, workflow.state, branchDetails ?? undefined, layoutData),
    [],
  );
  /* eslint-enable react-hooks/preserve-manual-memoization, react-hooks/exhaustive-deps */

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const onConnect = useCallback(
    (connection: Connection) => {
      // Check if this connects phase/gate nodes -- tag as dependency edge
      const srcNode = nodes.find(n => n.id === connection.source);
      const tgtNode = nodes.find(n => n.id === connection.target);
      const isInterPhase =
        (srcNode?.type === 'phase' || srcNode?.type === 'gate') &&
        tgtNode?.type === 'phase';
      const enriched = isInterPhase
        ? { ...connection, data: { kind: 'dependency' } }
        : connection;
      setEdges(eds => addEdge(enriched, eds));
    },
    [setEdges, nodes],
  );
  const [selectedNode, setSelectedNode] = useState<Node | null>(null);
  const [editingPersona, setEditingPersona] = useState<{ path: string; content: string } | null>(null);
  const [localMaxParallel, setLocalMaxParallel] = useState<number | undefined>(
    workflow.maxParallelBranches ?? 1,
  );
  const [localParallelPhases, setLocalParallelPhases] = useState(workflow.parallelPhases ?? false);
  const [contextMenu, setContextMenu] = useState<{
    branchId: string; status: string; ralphLoopId: string | null; position: { x: number; y: number };
  } | null>(null);

  // TIDY's direction decides which sides the cards' handles sit on. A Tidy in
  // this session wins; otherwise the saved file's; otherwise top to bottom -- DELIBERATELY
  // not the automations canvas's left to right, because this editor's own first layout
  // (`workflow-editor-utils.ts`, dagre TB) stacks the phases vertically.
  const [tidiedDirection, setTidiedDirection] = useState<FlowDirection | null>(null);
  const direction: FlowDirection = tidiedDirection ?? layoutData?.direction ?? 'DOWN';

  /**
   * ONE writer for `workflow-layout.json`: positions (a branch's relative to its
   * phase), each phase box's size, and the direction. Save, a drag and a Tidy all
   * come here, so none of them can drop a field the others wrote.
   */
  const persistLayout = useCallback((current: Node[], dir: FlowDirection) => {
    const positions: Record<string, { x: number; y: number }> = {};
    const sizes: Record<string, { width: number; height: number }> = {};
    for (const n of current) {
      positions[n.id] = n.position;
      const width = n.width ?? n.measured?.width;
      const height = n.height ?? n.measured?.height;
      if (n.type === 'phase' && width && height) sizes[n.id] = { width, height };
    }
    saveWorkflowLayout(workflow.id, { positions, sizes, direction: dir }).catch(() => {});
  }, [workflow.id]);

  const handleTidied = useCallback((layout: AppliedLayout) => {
    setTidiedDirection(layout.direction);
    setNodes((current) => {
      persistLayout(current, layout.direction);
      return current; // read only
    });
  }, [persistLayout, setNodes]);

  // Undo/redo history
  const [history, setHistory] = useState<Workflow[]>([workflow]);
  const [historyIndex, setHistoryIndex] = useState(0);

  // Phase 1: Rebuild nodes only on structural changes (phases/branches added or removed)
  const structureKey = useMemo(() => JSON.stringify(workflow.phases.map(p => ({
    id: p.id, branches: p.branches.map(b => b.id), gate: p.gate?.id,
  }))), [workflow.phases]);

  useEffect(() => {
    const { nodes: newNodes, edges: newEdges } = workflowToFlow(workflow, workflow.state, branchDetails ?? undefined, layoutData);
    setNodes(newNodes);
    setEdges(newEdges);
  }, [structureKey, layoutData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Phase 2: Patch live data into existing nodes (status, iteration, stories)
  /* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
  useEffect(() => {
    if (!branchDetails && !workflow.state) return;
    setNodes(prev => prev.map(node => {
      // --- Branch nodes ---
      if (node.type === 'branch') {
        const d = node.data as BranchNodeData;
        const detail = branchDetails?.find(bd => bd.id === d.branchId);
        const bs = workflow.state?.phases[d.phaseId]?.branches[d.branchId];
        if (!detail && !bs) return node;

        const newStatus = bs?.status ?? d.status;
        const newStoriesDone = detail?.loop?.storiesDone ?? d.storiesDone;
        const newCurrentIteration = detail?.loop?.currentIteration
          ?? detail?.loop?.storiesDone ?? d.currentIteration;

        if (newStatus === d.status &&
            newStoriesDone === d.storiesDone &&
            newCurrentIteration === d.currentIteration) return node;

        return { ...node, data: {
          ...d,
          status: newStatus,
          startedAt: bs?.startedAt ?? d.startedAt,
          storiesDone: newStoriesDone,
          storiesTotal: detail?.loop?.storiesTotal ?? d.storiesTotal,
          currentIteration: newCurrentIteration,
        } };
      }
      // --- Phase nodes ---
      if (node.type === 'phase') {
        const d = node.data as PhaseNodeData;
        const ps = workflow.state?.phases[d.phaseId];
        if (!ps) return node;
        const branchesComplete = Object.values(ps.branches).filter((b: { status: string }) => b.status === 'complete').length;
        if (d.status === ps.status && d.branchesComplete === branchesComplete && d.gateStatus === ps.gate?.status) return node;
        return { ...node, data: { ...d, status: ps.status, branchesComplete, gateStatus: ps.gate?.status } };
      }
      // --- Gate nodes ---
      if (node.type === 'gate') {
        const d = node.data as GateNodeData;
        const ps = workflow.state?.phases[d.phaseId];
        if (!ps || (d.status === ps.gate?.status && d.retries === ps.gate?.retries)) return node;
        return { ...node, data: { ...d, status: ps.gate?.status, retries: ps.gate?.retries, attempts: ps.gate?.attempts?.map(a => ({ verdict: a.verdict, reasoning: a.reasoning })) } };
      }
      return node;
    }));

    // Update selected node data if it still exists
    if (selectedNode) {
      setSelectedNode(prev => {
        if (!prev) return null;
        const updated = nodes.find(n => n.id === prev.id);
        return updated ?? prev;
      });
    }
  }, [branchDetails, workflow.state]);
  /* eslint-enable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */

  const pushHistory = useCallback((wf: Workflow) => {
    setHistory(prev => {
      const newHist = prev.slice(0, historyIndex + 1);
      newHist.push(structuredClone(wf));
      if (newHist.length > 50) newHist.shift();
      return newHist;
    });
    setHistoryIndex(prev => Math.min(prev + 1, 49));
  }, [historyIndex]);

  const undo = useCallback(() => {
    if (historyIndex <= 0) return;
    const idx = historyIndex - 1;
    setHistoryIndex(idx);
    const wf = history[idx];
    const { nodes: n, edges: e } = workflowToFlow(wf, workflow.state);
    setNodes(n);
    setEdges(e);
  }, [historyIndex, history, workflow.state, setNodes, setEdges]);

  const redo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    const idx = historyIndex + 1;
    setHistoryIndex(idx);
    const wf = history[idx];
    const { nodes: n, edges: e } = workflowToFlow(wf, workflow.state);
    setNodes(n);
    setEdges(e);
  }, [historyIndex, history, workflow.state, setNodes, setEdges]);

  const handleSave = useCallback(() => {
    const wf = applyEditorSettings(flowToWorkflow(nodes, edges, workflow), {
      maxParallelBranches: localMaxParallel,
      parallelPhases: localParallelPhases,
    });
    pushHistory(wf);
    onSave(wf);
    persistLayout(nodes, direction);
  }, [nodes, edges, workflow, onSave, pushHistory, localMaxParallel, localParallelPhases, persistLayout, direction]);

  // Keyboard shortcuts. Ctrl+S goes through handleSave rather than assembling
  // its own workflow: the second copy set maxParallelBranches and forgot
  // parallelPhases, so toggling the checkbox and pressing Ctrl+S silently
  // discarded the choice. Declared AFTER handleSave -- the dep array is
  // evaluated during render, so referencing it earlier is a TDZ error.
  useEffect(() => {
    function handler(e: KeyboardEvent) {
      if (e.ctrlKey && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      if (e.ctrlKey && e.key === 'z' && e.shiftKey) { e.preventDefault(); redo(); }
      if (e.ctrlKey && e.key === 's') { e.preventDefault(); handleSave(); }
    }
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [undo, redo, handleSave]);

  const dragSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleNodeDragStop = useCallback(() => {
    if (dragSaveTimer.current) clearTimeout(dragSaveTimer.current);
    dragSaveTimer.current = setTimeout(() => {
      // Read current nodes via setNodes callback to avoid stale closure
      setNodes(currentNodes => {
        persistLayout(currentNodes, direction);
        return currentNodes; // no mutation
      });
    }, 500);
  }, [persistLayout, direction, setNodes]);

  function addBranchToPhase(phaseId: string) {
    const existingBranches = nodes.filter(n => n.type === 'branch' && (n.data as { phaseId: string }).phaseId === phaseId);
    const letter = String.fromCharCode(97 + existingBranches.length);
    const branchId = `${phaseId.replace('phase-', 'branch-')}${letter}`;

    const newNode: Node = {
      id: `branch-${branchId}`,
      type: 'branch',
      position: { x: existingBranches.length * 200 + 50, y: 60 },
      parentId: `phase-${phaseId}`,
      data: {
        label: 'New branch',
        branchId,
        phaseId,
        agent: 'pi',
        agentPersona: null,
        // 'prd' is the default; flowToWorkflow omits the key for it, so a new
        // branch is written exactly as branches were before modes existed.
        mode: 'prd',
        maxIterations: 10,
        timeout: 1800000,
        delay: 2000,
        prdFile: `branches/${branchId}/prd.md`,
        contextDir: `branches/${branchId}/context/`,
      },
    };

    setNodes(nds => [...nds, newNode]);
    setSelectedNode(newNode);
  }

  function handleNodeClick(_: React.MouseEvent, node: Node) {
    if (node.type === 'addBranch') {
      addBranchToPhase((node.data as { phaseId: string }).phaseId);
    } else {
      setSelectedNode(node);
    }
  }

  function handlePaneClick() {
    setSelectedNode(null);
    setContextMenu(null);
  }

  const handleNodeUpdate = useCallback((nodeId: string, data: Record<string, unknown>) => {
    setNodes(nds => nds.map(n => n.id === nodeId ? { ...n, data: { ...n.data, ...data } } : n));
  }, [setNodes]);

  const handleNodeDelete = useCallback((nodeId: string) => {
    setNodes(nds => nds.filter(n => n.id !== nodeId && n.parentId !== nodeId));
    setEdges(eds => eds.filter(e => e.source !== nodeId && e.target !== nodeId));
    setSelectedNode(null);
  }, [setNodes, setEdges]);

  function addPhase() {
    const phaseNum = nodes.filter(n => n.type === 'phase').length + 1;
    const phaseId = `phase-${phaseNum}`;
    const branchId = `branch-${phaseNum}a`;

    const newNodes: Node[] = [
      {
        id: `phase-${phaseId}`,
        type: 'phase',
        position: { x: 200, y: phaseNum * 300 },
        data: { label: `Phase ${phaseNum}`, phaseId, dependsOn: [] },
      },
      {
        id: `branch-${branchId}`,
        type: 'branch',
        position: { x: 50, y: 60 },
        parentId: `phase-${phaseId}`,
        data: {
          label: 'New branch',
          branchId,
          phaseId,
          agent: 'pi',
          agentPersona: null,
          mode: 'prd',
          maxIterations: 10,
          timeout: 1800000,
          delay: 2000,
          prdFile: `branches/${branchId}/prd.md`,
          contextDir: `branches/${branchId}/context/`,
        },
      },
      {
        id: `add-branch-${phaseId}`,
        type: 'addBranch',
        position: { x: 250, y: 80 },
        parentId: `phase-${phaseId}`,
        data: { phaseId },
      },
    ];

    setNodes(nds => [...nds, ...newNodes]);
  }

  function addGate(phaseId: string) {
    const existing = nodes.find(n => n.type === 'gate' && (n.data as { phaseId: string }).phaseId === phaseId);
    if (existing) return; // Already has a gate

    const gateId = phaseId.replace('phase-', 'gate-');
    const newNode: Node = {
      id: `gate-${gateId}`,
      type: 'gate',
      position: { x: 150, y: 200 },
      data: {
        label: gateId,
        gateId,
        phaseId,
        evaluator: '',
        criteria: [],
        actionOnFail: 'retry_branch',
        maxRetries: 2,
        synthesisEnabled: false,
        synthesisAgent: null,
        synthesisOutputFile: null,
        verifyCmd: null,
      } satisfies GateNodeData,
    };

    setNodes(nds => [...nds, newNode]);
  }

  /**
   * What the branch actions apply to, or null when there are none: shared by the
   * right-click menu and the "..." button in the node's panel (the touch path).
   * The menu shows when there are actions OR a loop to open.
   */
  function branchMenuTarget(node: Node) {
    if (node.type !== 'branch') return null;
    const d = node.data as BranchNodeData;
    const status = d.status || 'pending';
    const detail = branchDetails?.find(bd => bd.id === d.branchId);
    const ralphLoopId = detail?.ralphLoopId || null;
    if (!isRunning && status === 'pending' && !workflow.state && !ralphLoopId) return null;
    return { branchId: d.branchId, status, ralphLoopId };
  }

  function handleEditPersona(personaPath: string) {
    const agent = agents.find(a => a.path === personaPath || a.name === personaPath.split('/').pop());
    if (agent) {
      setEditingPersona({ path: personaPath, content: agent.content });
    }
  }

  // Determine which side panel to show
  const showDetailPanel = selectedNode && isRunning && selectedNode.type !== 'addBranch';
  const showPropertiesPanel = selectedNode && !isRunning && selectedNode.type !== 'addBranch';
  const selectedBranchTarget = selectedNode ? branchMenuTarget(selectedNode) : null;
  const branchActions = selectedBranchTarget && (
    <BranchActionsOverflow
      branchId={selectedBranchTarget.branchId}
      workflowId={workflow.id}
      status={selectedBranchTarget.status}
      ralphLoopId={selectedBranchTarget.ralphLoopId}
    />
  );

  return (
    <div className="flex h-full max-lg:flex-col max-lg:overflow-y-auto">
      <div className="flex-1 flex flex-col min-h-0 min-w-0 max-lg:flex-none">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-line bg-surface">
          <Button size="sm" icon={Plus} onClick={addPhase} disabled={isRunning}>Phase</Button>
          <Button size="sm" icon={ShieldCheck} disabled={isRunning} onClick={() => {
            const phases = nodes.filter(n => n.type === 'phase');
            if (phases.length > 0) {
              const lastPhase = phases[phases.length - 1];
              addGate((lastPhase.data as { phaseId: string }).phaseId);
            }
          }}>Gate</Button>

          {!isRunning && (
            <label className="flex items-center gap-2 lg:ml-2 lg:pl-2 lg:border-l border-line text-body text-fg-2">
              Max parallel
              <div className="w-24">
                <Input
                  type="number"
                  min={1}
                  max={20}
                  value={localMaxParallel ?? ''}
                  placeholder="No limit"
                  onChange={(e) => setLocalMaxParallel(e.target.value ? parseInt(e.target.value, 10) : undefined)}
                />
              </div>
            </label>
          )}

          {!isRunning && (
            <div
              className="lg:ml-2 lg:pl-2 lg:border-l border-line"
              title={
                'Off (default): phases run one at a time in dependency order.\n' +
                'On: phases with no dependency between them overlap.\n\n' +
                'Only turn this on against a backend that can serve concurrent agents. ' +
                'A single-slot local model will queue the extra requests and time them out.'
              }
            >
              <CheckRow checked={localParallelPhases} onChange={(e) => setLocalParallelPhases(e.target.checked)}>
                <span className="text-body text-fg-2">Parallel phases</span>
              </CheckRow>
            </div>
          )}

          {/*
            The Engine <select> was deleted with the second engine (2026-09-11).
            It defaulted to 'legacy' for any workflow with the field absent --
            which is all seven live ones -- and `updateWorkflow` answers anything
            but 'graph' with a 410, so Save failed on every one of them. There is
            one engine; the editor no longer names it at all.
          */}

          <div className="flex-1" />

          <IconButton icon={Undo2} label="Undo (Ctrl+Z)" onClick={undo} disabled={historyIndex <= 0} />
          <IconButton icon={Redo2} label="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={historyIndex >= history.length - 1} />

          <Button size="sm" icon={Save} onClick={handleSave} disabled={isRunning}>Save</Button>

          {!isRunning && (workflow.state?.status === 'complete' || workflow.state?.status === 'failed') && (
            <Button size="sm" icon={RotateCcw} onClick={() => onReset('failed')} title="Reset failed branches and re-run">
              Reset failed
            </Button>
          )}

          {!isRunning && (
            <Button
              size="sm"
              // Destructive: the quiet danger look (red text and hairline), so the
              // cue is on the control and not only in its confirm (BUILD-39).
              variant="danger"
              icon={RefreshCcw}
              onClick={async () => {
                const ok = await confirm({
                  title: 'Rebuild this workflow?',
                  message: 'Rebuild deletes ALL outputs, logs, and progress, then regenerates from project-brief.md. Context files are preserved.',
                  confirmLabel: 'Rebuild',
                });
                if (ok) onRebuild();
              }}
              title="Delete all artifacts and regenerate from brief"
            >
              Rebuild
            </Button>
          )}

          {isRunning ? (
            <Button size="sm" variant="secondary" icon={Square} onClick={onStop}>Stop</Button>
          ) : (
            <Button size="sm" variant="primary" icon={Play} onClick={onStart}>
              {workflow.state?.status === 'complete' || workflow.state?.status === 'failed' ? 'Re-run all' : 'Run'}
            </Button>
          )}
        </div>

        {/* Canvas */}
        <div className="flex-1 min-h-0 max-lg:min-h-[60dvh]">
          <FlowDirectionContext.Provider value={direction}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={isRunning ? undefined : onNodesChange}
            onEdgesChange={isRunning ? undefined : onEdgesChange}
            onConnect={isRunning ? undefined : onConnect}
            nodeTypes={nodeTypes}
            onNodeClick={handleNodeClick}
            onNodeDragStop={handleNodeDragStop}
            onNodeContextMenu={(event, node) => {
              const target = branchMenuTarget(node);
              if (!target) return;
              event.preventDefault();
              setContextMenu({ ...target, position: { x: event.clientX, y: event.clientY } });
            }}
            onPaneClick={handlePaneClick}
            fitView
            /*
              IT OPENED AT 4.8px. With no fit options it fitted all the way down
              to its own `minZoom` of 0.3, which on the owner's 28-node workflow
              put 2 nodes in the pane and rendered every label as a speck --
              measured in a real browser on 2026-09-18, and it is what "I have
              nodes and can't do anything with it" looked like. The floor and the
              reasoning are shared with the automation canvas in
              `lib/canvas-zoom.ts`; the whole graph is still one click away.
            */
            fitViewOptions={READABLE_FIT}
            minZoom={ABSOLUTE_MIN_ZOOM}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            {/* Tidy rides the control rail. After the saved layout has loaded, so its choices start on the saved direction. */}
            <CanvasControls fitTitle="Fit the whole workflow, however small">
              {layoutFetched && (
                <TidyControl nodes={nodes} edges={edges} setNodes={setNodes} direction={direction} onApplied={handleTidied} container={PHASE_BOX} />
              )}
            </CanvasControls>
            <CanvasBackdrop />
          </ReactFlow>
          </FlowDirectionContext.Provider>
        </div>
      </div>

      {/* Node detail panel (during execution) */}
      {showDetailPanel && (
        <NodeDetailPanel
          node={selectedNode}
          workflow={workflow}
          branchDetails={branchDetails ?? []}
          onClose={() => setSelectedNode(null)}
          branchActions={branchActions}
        />
      )}

      {/* Properties panel (during editing) */}
      {showPropertiesPanel && (
        <PropertiesPanel
          node={selectedNode}
          agents={agents}
          onUpdate={handleNodeUpdate}
          onDelete={handleNodeDelete}
          onEditPersona={handleEditPersona}
          onAddBranch={addBranchToPhase}
          onClose={() => setSelectedNode(null)}
          branchActions={branchActions}
        />
      )}

      {/* Branch context menu */}
      {contextMenu && (
        <BranchContextMenu
          branchId={contextMenu.branchId}
          workflowId={workflow.id}
          status={contextMenu.status}
          ralphLoopId={contextMenu.ralphLoopId}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Persona editor modal */}
      {editingPersona && (
        <PersonaEditor
          personaPath={editingPersona.path}
          content={editingPersona.content}
          onSave={(content) => {
            const agentName = editingPersona.path.split('/').pop() || '';
            onSaveAgent(agentName, content);
            setEditingPersona(null);
          }}
          onClose={() => setEditingPersona(null)}
        />
      )}
    </div>
  );
}

