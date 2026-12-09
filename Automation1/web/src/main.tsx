import "@xyflow/react/dist/style.css";
import "./styles.css";
import { lazy, Suspense, useMemo, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type NodeProps,
} from "@xyflow/react";
import { createRoot } from "react-dom/client";
const MonacoDiff = lazy(async () => ({ default: (await import("./MonacoDiff.js")).MonacoDiff }));
import { boardActionAutomation, boardActionRun } from "./fixtures.js";
import { liveRuns } from "./live-runs.generated.js";
import { selectStepForNode, toFlowGraph, type RunStepNode } from "./graph.js";
import { nodeIdToSourceLine, sourceLineToNodeId } from "./workspace.js";
import { updateResearchConcurrency } from "./ast-draft.js";

type Tab = "overview" | "definition" | "source" | "runs" | "draft";
type DraftStatus = "none" | "draft" | "preview_ready" | "approved";

// Real runs recorded by the local store and exported at build time by
// scripts/export-live-runs.ts. When present they replace the canned fixture
// run on the Runs tab; the module lists none until an export has run.
const hasLiveRuns = liveRuns.length > 0;

function firstNodeId(nodes: { id: string; attempts?: number }[]): string {
  return (
    nodes.find((node) => (node.attempts ?? 0) > 1)?.id ??
    nodes.find((node) => node.attempts !== undefined)?.id ??
    nodes[0]?.id ??
    ""
  );
}

function StepNode({ data }: NodeProps<RunStepNode>) {
  const step = data.node;
  const selected = data.selectedId === step.id;
  const tone = step.attempts && step.attempts > 1 ? "retry" : step.kind === "sleep" ? "wait" : "complete";
  return <div className={`step-node ${tone} ${selected ? "selected" : ""}`}><Handle type="target" position={Position.Left} isConnectable={false} /><div className="step-top"><span className="kind">{step.kind.replace("_", " ")}</span><span className="state">{step.runStatus ?? "defined"}</span></div><strong>{step.label.split(" | ")[0]}</strong><small>{step.label.split(" | ")[1]}</small><div className="node-meta"><span>{step.attempts ?? 0} attempt{step.attempts === 1 ? "" : "s"}</span><span>{step.durationMs ?? "-"}{step.durationMs === undefined ? "" : "ms"}</span></div><Handle type="source" position={Position.Right} isConnectable={false} /></div>;
}

function GraphView({ graphType, selectedId, onSelect }: { graphType: "definition" | "run"; selectedId: string; onSelect(id: string): void }) {
  const graph = useMemo(() => {
    const base = toFlowGraph(graphType === "definition" ? boardActionAutomation.graph : boardActionRun.graph);
    return {
      ...base,
      nodes: base.nodes.map((node) => ({ ...node, data: { ...node.data, selectedId } })),
    };
  }, [graphType, selectedId]);
  return <div className="graph-panel"><div className="graph-toolbar"><div className="legend"><span><i className="green" /> completed</span><span><i className="orange" /> retried</span><span><i className="yellow" /> durable wait</span></div><span className="derived">Derived | read-only | no stored coordinates</span></div><ReactFlow nodes={graph.nodes} edges={graph.edges} nodeTypes={{ runStep: StepNode }} nodesDraggable={false} nodesConnectable={false} elementsSelectable onNodeClick={(_, node) => onSelect(node.id)} fitView proOptions={{ hideAttribution: true }}><Background gap={28} size={1} color="#1c2434" /><Controls showInteractive={false} /><MiniMap pannable zoomable nodeColor={(node) => node.id === selectedId ? "#d8fa6b" : "#94a1b5"} maskColor="rgba(10,13,18,0.72)" bgColor="#0c1017" /></ReactFlow></div>;
}

function App() {
  const [tab, setTab] = useState<Tab>("overview");
  const [selectedDefinitionId, setSelectedDefinitionId] = useState("research");
  const [runIndex, setRunIndex] = useState(0);
  const activeRun = hasLiveRuns && liveRuns.length > 0 ? liveRuns[Math.min(runIndex, liveRuns.length - 1)] : boardActionRun;
  const [selectedRunId, setSelectedRunId] = useState(firstNodeId(activeRun.graph.nodes) || "research-1");
  const [draftStatus, setDraftStatus] = useState<DraftStatus>("none");
  const [concurrency, setConcurrency] = useState(2);
  const [draftInput, setDraftInput] = useState(2);
  const [draftSource, setDraftSource] = useState(boardActionAutomation.source.text);
  const [draftError, setDraftError] = useState("");
  const selectedDefinition = selectStepForNode(boardActionAutomation.graph.nodes, selectedDefinitionId) ?? boardActionAutomation.graph.nodes[0];
  const selectedRun = selectStepForNode(activeRun.graph.nodes, selectedRunId) ?? activeRun.graph.nodes[0];
  // Retry alert shows the recorded error for the selected line, never a
  // canned message (a live run may have failed for another reason).
  const retriedError = (() => {
    if (!selectedRun.attempts || selectedRun.attempts <= 1) return undefined;
    return activeRun.steps.find((step) => step.source.line === selectedRun.source.line && step.error)?.error?.message;
  })();
  const sourceLine = nodeIdToSourceLine(boardActionAutomation.graph.nodes, selectedDefinitionId) ?? 1;
  const sourceLines = boardActionAutomation.source.text.split("\n");

  function selectSourceLine(line: number) { const nodeId = sourceLineToNodeId(boardActionAutomation.graph.nodes, line); if (nodeId) setSelectedDefinitionId(nodeId); }
  function createDraft() { setDraftStatus("draft"); setConcurrency(2); setDraftInput(2); setDraftSource(boardActionAutomation.source.text); setDraftError(""); setTab("draft"); }
  function changeConcurrency(value: number) {
    setDraftInput(value);
    try { const result = updateResearchConcurrency(boardActionAutomation.source.text, value); setConcurrency(value); setDraftSource(result.source); setDraftStatus("draft"); setDraftError(""); } catch (error) { setDraftError(error instanceof Error ? error.message : String(error)); setDraftStatus("draft"); }
  }
  function previewDraft() { if (draftStatus !== "none" && !draftError) setDraftStatus("preview_ready"); }
  function approveDraft() { if (draftStatus === "preview_ready") setDraftStatus("approved"); }

  return <div className="shell">
    <aside className="sidebar"><div className="logo"><span>AS</span><div><b>Automation Studio</b><small>local review workspace</small></div></div><button className="draft-create" onClick={createDraft}>Create inert draft</button><div className="nav-label">Automations</div><div className="automation-link active"><i /> Board action triage</div><div className="automation-link"><i /> Weekly lesson</div><div className="automation-link"><i /> Credential canary</div><div className="sidebar-bottom"><b>{hasLiveRuns ? "RUNS FROM LOCAL STORE" : "FIXTURE-BACKED"}</b><p>{hasLiveRuns ? `${liveRuns.length} real run(s) exported from the workflow store. Drafts, preview, and approval remain browser-state simulations.` : "Drafts, preview, and approval are browser-state simulations. No host API or runtime mutation."}</p></div></aside>
    <main>
      <header className="header"><div><span className="eyebrow">{draftStatus === "approved" ? "Simulated enabled draft" : "Enabled automation"}</span><h1>{boardActionAutomation.name}</h1><p>{boardActionAutomation.trigger.label}. Revision <code>{draftStatus === "none" ? boardActionAutomation.revision : `${boardActionAutomation.revision}-draft`}</code>.</p></div><div className="header-status"><span className="status complete">Healthy</span><span className="metric">{draftStatus === "none" ? "Read-only workspace" : `Draft: ${draftStatus.replace("_", " ")}`}</span></div></header>
      <section className="summary"><div><small>TRIGGER IDENTITY</small><b>{hasLiveRuns ? activeRun.triggerIdentity : boardActionAutomation.trigger.identityDescription}</b></div><div><small>MAX ITEMS</small><b>{boardActionAutomation.limits.maxItems}</b></div><div><small>CONCURRENCY</small><b>{concurrency}</b></div><div><small>LAST RUN</small><b>{activeRun.status === "failed" ? "Failed" : activeRun.status === "canceled" ? "Canceled" : "Completed"} in {activeRun.durationMs ?? "-"}ms</b></div></section>
      <nav className="tabs" aria-label="Automation review tabs">{(["overview", "definition", "source", "runs", "draft"] as Tab[]).map((name) => <button key={name} className={tab === name ? "active" : ""} onClick={() => setTab(name)}>{name === "runs" ? "Runs" : name === "draft" ? "Draft" : name[0].toUpperCase() + name.slice(1)}</button>)}</nav>
      {tab === "overview" && <section className="workspace-grid"><div className="panel overview-panel"><span className="eyebrow">What it does</span><h2>Code-defined automation, visible consequences.</h2><p>Board minutes are parsed, marked action items are researched two at a time, the run waits durably, then it creates tasks and sends one summary.</p><div className="overview-columns"><div><h3>Declared capabilities</h3><div className="tag-list">{boardActionAutomation.capabilities.map((capability) => <span key={capability.id} className={`tag ${capability.writes ? "write" : capability.mode === "model" ? "model" : ""}`}>{capability.id}</span>)}</div></div><div><h3>Outward actions</h3>{boardActionAutomation.outwardActions.map((action) => <div className="outward" key={action.label}><b>{action.label}</b><small>{action.destination} | {action.idempotency.replace("_", " ")}</small></div>)}</div></div></div><aside className="panel side-panel"><span className="eyebrow">Health</span><h2 className="green-text">{boardActionAutomation.health.state}</h2><p>{boardActionAutomation.health.message}</p><div className="divider" /><span className="eyebrow">Limits</span>{Object.entries(boardActionAutomation.limits).map(([key, value]) => <div className="limit" key={key}><small>{key}</small><b>{key === "maxUsd" ? `$${value}` : value}</b></div>)}</aside></section>}
      {tab === "definition" && <section className="content"><GraphView graphType="definition" selectedId={selectedDefinitionId} onSelect={setSelectedDefinitionId} /><aside className="detail-panel"><span className="eyebrow">Definition node</span><h2>{selectedDefinition.label}</h2><p className="source">Canonical source: line {selectedDefinition.source.line}</p><div className="detail-grid"><div><small>KIND</small><b>{selectedDefinition.kind}</b></div><div><small>EDITABLE</small><b>{selectedDefinition.id === "research" ? "Draft literal only" : "No"}</b></div><div><small>GRAPH</small><b>Derived</b></div><div><small>STATUS</small><b>Defined</b></div></div>{selectedDefinition.id === "research" ? <div className="draft-affordance"><b>Supported draft edit</b><p>Change the AST-recognized concurrency literal only.</p><button className="source-jump" onClick={createDraft}>Edit concurrency in draft</button></div> : <div className="read-only-note">This node is derived from TypeScript. Graph drag/drop and direct property editing are intentionally unavailable.</div>}<div className="divider" /><h3>Capabilities at this node</h3><div className="tag-list">{(selectedDefinition.capabilityIds ?? []).map((id) => <span className="tag" key={id}>{id}</span>)}{(selectedDefinition.capabilityIds ?? []).length === 0 && <small>No direct capability call.</small>}</div><button className="source-jump" onClick={() => setTab("source")}>View source line {selectedDefinition.source.line}</button></aside></section>}
      {tab === "source" && <section className="source-layout"><div className="panel source-panel"><div className="source-head"><div><span className="eyebrow">Canonical source</span><h2>{boardActionAutomation.source.path}</h2></div><span className="derived">Read-only TypeScript</span></div><pre>{sourceLines.map((line, index) => { const lineNumber = index + 1; return <code key={lineNumber} className={lineNumber === sourceLine ? "highlight" : ""} data-source-line={lineNumber} onClick={() => selectSourceLine(lineNumber)}><span>{lineNumber}</span>{line}</code>; })}</pre></div><aside className="detail-panel"><span className="eyebrow">Source mapping</span><h2>Line {sourceLine}</h2><p className="source">{selectedDefinition.label} is selected in the derived definition graph.</p><button className="source-jump" onClick={() => setTab("definition")}>Show definition node</button><div className="divider" /><div className="read-only-note">Only represented source lines are selectable. Unsupported TypeScript will later appear as a locked code node, not a lossy graph edit.</div></aside></section>}
      {tab === "runs" && <section className="content"><div className="runs-stack"><div className="panel run-list"><div className="source-head"><div><span className="eyebrow">Recent runs</span><h2>Execution history</h2></div><span className="derived">{hasLiveRuns ? "Real run data" : "Actual run data"}</span></div>{(hasLiveRuns ? liveRuns : boardActionAutomation.runs).map((run, index) => <button className="run-row" key={run.id} onClick={() => { if (hasLiveRuns) { setRunIndex(index); setSelectedRunId(firstNodeId(liveRuns[index].graph.nodes)); } else { setSelectedRunId("research-1"); } }}><span className={`run-dot ${run.status}`} /><span><b>{run.status}</b><small>{run.triggerIdentity}</small></span><span>{run.durationMs ?? "-"}ms</span></button>)}</div><GraphView graphType="run" selectedId={selectedRunId} onSelect={setSelectedRunId} /></div><aside className="detail-panel"><span className="eyebrow">Actual run step</span><h2>{selectedRun.label}</h2><p className="source">Run {activeRun.id}</p><div className="detail-grid"><div><small>KIND</small><b>{selectedRun.kind}</b></div><div><small>STATUS</small><b>{selectedRun.runStatus}</b></div><div><small>ATTEMPTS</small><b>{selectedRun.attempts}</b></div><div><small>DURATION</small><b>{selectedRun.durationMs}ms</b></div></div>{selectedRun.attempts && selectedRun.attempts > 1 && <div className="alert"><b>Retry observed</b><p><code>{retriedError ?? "The first attempt failed"}</code> was transient. A later attempt completed.</p></div>}{selectedRun.kind === "sleep" && <div className="alert wait-alert"><b>Durable wait</b><p>The worker released the run during the pause.</p></div>}<div className="divider" /><div className="read-only-note">Definition and run graphs are distinct. This view describes what happened; it does not edit what the automation means.</div></aside></section>}
      {tab === "draft" && <section className="draft-layout"><div className="panel draft-control"><span className="eyebrow">{draftStatus === "approved" ? "Simulated approved revision" : "Inert draft revision"}</span><h2>{draftStatus === "none" ? "No draft yet" : draftStatus === "approved" ? `Approved ${boardActionAutomation.revision}-draft` : `${boardActionAutomation.revision}-draft`}</h2><p>Only the Research marked items concurrency literal is supported. Enabled source is immutable.</p><label>Research concurrency<input aria-label="Research concurrency" type="number" min="1" max="10" value={draftStatus === "none" ? 2 : draftInput} disabled={draftStatus === "none"} onChange={(event) => changeConcurrency(Number(event.target.value))} /></label>{draftError && <div className="alert"><b>Edit refused</b><p>{draftError}</p></div>}<div className="draft-actions"><button className="source-jump" onClick={createDraft}>Reset/create draft</button><button className="preview-button" disabled={draftStatus === "none" || Boolean(draftError)} onClick={previewDraft}>Simulate preview</button><button className="approve-button" disabled={draftStatus !== "preview_ready"} onClick={approveDraft}>Simulate approve</button></div><div className="read-only-note">All actions are browser-state simulations. No file, task, message, host API, or runtime changes.</div></div><div className="panel draft-diff"><div className="source-head"><div><span className="eyebrow">Canonical source diff</span><h2>Enabled vs draft</h2></div><span className="derived">Monaco read-only diff</span></div><Suspense fallback={<div className="monaco-loading">Loading source diff...</div>}><MonacoDiff original={boardActionAutomation.source.text} modified={draftSource} /></Suspense></div><aside className="detail-panel"><span className="eyebrow">Preview and approval</span><h2>{draftStatus.replace("_", " ")}</h2>{draftStatus === "preview_ready" || draftStatus === "approved" ? <><div className="captured-preview"><b>Would create 3 tasks</b><small>Work/ | trigger-derived idempotency</small><b>Would send 1 summary</b><small>Telegram | trigger-derived idempotency</small></div><div className="alert wait-alert"><b>Simulated preview only</b><p>No durable runtime or external write occurred. This fixture represents the future host preview response.</p></div></> : <p className="source">Preview is required before approval. The draft is inert.</p>}<div className="divider" /><div className="read-only-note">Approval never saves source or enables a runtime automation in this local slice.</div></aside></section>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);