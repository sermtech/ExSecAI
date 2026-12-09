import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { SigmaContainer, useLoadGraph, useRegisterEvents, useSetSettings, useSigma } from '@react-sigma/core';
import '@react-sigma/core/lib/style.css';
import Graph from 'graphology';
import { Loader2 } from 'lucide-react';
import type { FullGraph } from '../../lib/types/graph';
import { ENTITY_COLORS, EDGE_TYPE_COLORS, PATH_COLOR, getEntityColor } from './graph-colors';
import { createNodeLongPress } from './node-long-press';
import NodeActionsMenu from './NodeActionsMenu';
import { cameraStep, entityTypeOf } from './graph-view-state';

function getNodeSize(degree: number): number {
  return Math.max(4, Math.min(20, 4 + Math.sqrt(Math.max(0, degree)) * 1.5));
}

function getEdgeSize(weight: number): number {
  return Math.max(0.3, Math.min(4, weight * 0.4));
}

// Build graphology graph structure (all nodes, no FA2 — layout done in worker)
function buildGraphStructure(data: FullGraph): Graph {
  const g = new Graph({ type: 'undirected', multi: false });

  for (const node of data.nodes) {
    const type = entityTypeOf(node);
    g.addNode(node.id, {
      label: node.entity_name,
      entity_type: type,
      description: node.description,
      mention_count: node.mention_count,
      degree: node.degree,
      x: (Math.random() - 0.5) * 100,
      y: (Math.random() - 0.5) * 100,
      size: getNodeSize(node.degree),
      color: getEntityColor(type),
      superseded: !!node.superseded,
    });
  }

  for (const edge of data.edges) {
    if (!g.hasNode(edge.source) || !g.hasNode(edge.target)) continue;
    if (g.hasEdge(edge.source, edge.target)) continue;
    g.addEdge(edge.source, edge.target, {
      keywords: edge.keywords,
      description: edge.description,
      weight: edge.weight,
      size: getEdgeSize(edge.weight),
      color: '#ffffff18',
    });
  }

  return g;
}

// ---- Inner components (must be inside SigmaContainer) ----

function GraphLoader({ graph }: { graph: Graph }) {
  const loadGraph = useLoadGraph();

  useEffect(() => {
    loadGraph(graph);
  }, [graph, loadGraph]);

  return null;
}

type LayoutResult = { graph: Graph; positions: Record<string, { x: number; y: number }> };

/**
 * Writes the worker's positions into SIGMA'S graph. `loadGraph` imports our
 * graph into sigma's own instance, so positions set on ours raised no event
 * there: the canvas kept drawing the random seed square until something else
 * happened to force a refresh (found while fixing LIBB-03). Updating sigma's
 * graph emits the event sigma redraws on.
 */
function LayoutApplier({ graph, layout }: { graph: Graph; layout: LayoutResult | null }) {
  const sigma = useSigma();

  useEffect(() => {
    if (!layout || layout.graph !== graph) return;
    sigma.getGraph().updateEachNodeAttributes((node, attr) => {
      const pos = layout.positions[node];
      return pos ? { ...attr, x: pos.x, y: pos.y } : attr;
    }, { attributes: ['x', 'y'] });
  }, [graph, layout, sigma]);

  return null;
}

interface ReducerUpdaterProps {
  hoveredNodeRef: React.MutableRefObject<string | null>;
  selectedNodeId: string | null;
  searchMatchIds: Set<string>;
  colorMode: 'type' | 'community';
  nodeColorOverrides?: Map<string, string>;
  pathNodeIds?: Set<string>;
  showOrphans?: boolean;
  activeTypes: Set<string>;
}

function ReducerUpdater({ hoveredNodeRef, selectedNodeId, searchMatchIds, colorMode, nodeColorOverrides, pathNodeIds, showOrphans, activeTypes }: ReducerUpdaterProps) {
  const setSettings = useSetSettings();
  const sigma = useSigma();

  useEffect(() => {
    setSettings({
      nodeReducer: (node, data) => {
        // Type filter: hide nodes whose type is not in activeTypes
        if (activeTypes.size > 0 && !activeTypes.has(data.entity_type as string)) {
          return { ...data, hidden: true };
        }

        const hovered = hoveredNodeRef.current;
        const isHighlighted = searchMatchIds.size > 0 ? searchMatchIds.has(node) : true;
        const dimmed = (searchMatchIds.size > 0 && !isHighlighted) ||
          (selectedNodeId !== null && node !== selectedNodeId);

        // Path highlighting: gold for path nodes, dimmed for non-path nodes
        if (pathNodeIds && pathNodeIds.size > 0) {
          const inPath = pathNodeIds.has(node);
          return {
            ...data,
            highlighted: inPath || node === hovered,
            color: inPath ? PATH_COLOR : `${data.color as string}44`,
            zIndex: inPath ? 2 : 0,
          };
        }

        const baseColor = colorMode === 'community'
          ? (nodeColorOverrides?.get(node) ?? data.color as string)
          : data.color as string;

        // Orphan highlighting: orange ring for degree <= 1 nodes
        if (showOrphans) {
          const degree = sigma.getGraph().degree(node);
          if (degree <= 1) {
            return {
              ...data,
              highlighted: true,
              color: '#f97316',
              zIndex: 2,
            };
          }
        }

        // Superseded entities render dimmed (half alpha) to read as "replaced,
        // not deleted". Selection/hover still lifts them to full color.
        const superseded = data.superseded === true;
        const effectiveColor = (dimmed || (superseded && node !== selectedNodeId && node !== hovered))
          ? `${baseColor}44`
          : baseColor;

        return {
          ...data,
          highlighted: node === hovered || node === selectedNodeId || (searchMatchIds.size > 0 && searchMatchIds.has(node)),
          color: effectiveColor,
          zIndex: node === hovered || node === selectedNodeId ? 1 : 0,
        };
      },
      edgeReducer: (edge, data) => {
        const graph = sigma.getGraph();
        // Hide edges when either endpoint's type is filtered out
        if (activeTypes.size > 0 && graph.hasEdge(edge)) {
          const [src, tgt] = graph.extremities(edge);
          const srcType = graph.getNodeAttribute(src, 'entity_type') as string;
          const tgtType = graph.getNodeAttribute(tgt, 'entity_type') as string;
          if (!activeTypes.has(srcType) || !activeTypes.has(tgtType)) {
            return { ...data, hidden: true };
          }
        }

        const hovered = hoveredNodeRef.current;
        if (hovered) {
          if (graph.hasEdge(edge)) {
            const extremities = graph.extremities(edge);
            if (extremities.includes(hovered)) {
              const keywords = graph.getEdgeAttribute(edge, 'keywords') || '';
              return {
                ...data,
                hidden: false,
                label: keywords,
                forceLabel: true,
                color: '#ffffff44',
              };
            }
          }
        }
        // Color edge by type
        const edgeType = (graph.getEdgeAttribute(edge, 'edge_type') as string) || 'co_occurs';
        const edgeColor = EDGE_TYPE_COLORS[edgeType] || '#ffffff18';
        return { ...data, hidden: false, color: edgeColor };
      },
    });
  }, [setSettings, selectedNodeId, searchMatchIds, hoveredNodeRef, colorMode, nodeColorOverrides, pathNodeIds, showOrphans, activeTypes, sigma]);

  return null;
}

interface TooltipData {
  x: number;
  y: number;
  label: string;
  type: string;
  mentions: number;
  degree: number;
}

interface ContextMenuData {
  x: number;
  y: number;
  nodeId: string;
  nodeName: string;
}

interface EventHandlerProps {
  onNodeClick: (id: string) => void;
  onNodeEnter: (id: string) => void;
  onNodeLeave: () => void;
  onTooltipChange: (t: TooltipData | null) => void;
  onContextMenuOpen: (data: ContextMenuData | null) => void;
}

function isTouch(original: unknown): boolean {
  return typeof original === 'object' && original !== null && 'touches' in original;
}

function EventHandler({ onNodeClick, onNodeEnter, onNodeLeave, onTooltipChange, onContextMenuOpen }: EventHandlerProps) {
  const registerEvents = useRegisterEvents();
  const sigma = useSigma();

  useEffect(() => {
    const openMenuFor = (node: string) => {
      const graph = sigma.getGraph();
      if (!graph.hasNode(node)) return;
      const attrs = graph.getNodeAttributes(node);
      const displayData = sigma.getNodeDisplayData(node);
      if (displayData) {
        const viewPos = sigma.graphToViewport({ x: displayData.x, y: displayData.y });
        onTooltipChange(null);
        onContextMenuOpen({ x: viewPos.x, y: viewPos.y, nodeId: node, nodeName: (attrs.label as string) || node });
      }
    };
    // Touch-and-hold is the finger's right-click (C-318).
    const longPress = createNodeLongPress(openMenuFor);
    registerEvents({
      clickNode: ({ node }) => {
        if (longPress.consumeClick()) return; // the lift that ended a hold
        onTooltipChange(null); onContextMenuOpen(null); onNodeClick(node);
      },
      rightClickNode: ({ node }) => openMenuFor(node),
      downNode: ({ node, event }) => {
        if (isTouch(event.original)) longPress.down(node, event.x, event.y);
      },
      moveBody: ({ event }) => longPress.move(event.x, event.y),
      upNode: () => longPress.up(),
      upStage: () => longPress.up(),
      enterNode: ({ node }) => {
        onNodeEnter(node);
        const graph = sigma.getGraph();
        const attrs = graph.getNodeAttributes(node);
        const displayData = sigma.getNodeDisplayData(node);
        if (displayData) {
          const viewPos = sigma.graphToViewport({ x: displayData.x, y: displayData.y });
          onTooltipChange({
            x: viewPos.x,
            y: viewPos.y,
            label: (attrs.label as string) || node,
            type: (attrs.entity_type as string) || 'unknown',
            mentions: (attrs.mention_count as number) || 0,
            degree: (attrs.degree as number) || 0,
          });
        }
      },
      leaveNode: () => { onNodeLeave(); onTooltipChange(null); },
      clickStage: () => {
        if (longPress.consumeClick()) return;
        onTooltipChange(null); onContextMenuOpen(null); onNodeClick('');
      },
      rightClickStage: () => { onContextMenuOpen(null); },
    });
    return () => longPress.cancel();
  }, [registerEvents, onNodeClick, onNodeEnter, onNodeLeave, onTooltipChange, onContextMenuOpen, sigma]);

  return null;
}

/**
 * Moves the camera to the selected node -- but only once the layout has placed
 * the CURRENT graph (LIBB-03: a move made against the random seed positions,
 * e.g. an entity handed over from Search, left the canvas blank until reload).
 * A re-run layout resets the camera, and a camera that is no longer finite is
 * reset rather than left showing nothing forever. Decisions: `cameraStep`.
 */
function CameraController({ selectedNodeId, layoutReady, layoutKey }: { selectedNodeId: string | null; layoutReady: boolean; layoutKey: number }) {
  const sigma = useSigma();
  const lastRef = useRef<string | null>(null);

  useEffect(() => {
    lastRef.current = null;
    sigma.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
  }, [layoutKey, sigma]);

  useEffect(() => {
    if (!selectedNodeId) { lastRef.current = null; }
    const camera = sigma.getCamera();
    const graph = sigma.getGraph();
    // Positions set by the layout are processed on sigma's next frame; process
    // them now so the display position read below is the laid-out one.
    if (layoutReady && selectedNodeId && selectedNodeId !== lastRef.current) sigma.refresh();
    const display = selectedNodeId && graph.hasNode(selectedNodeId) ? sigma.getNodeDisplayData(selectedNodeId) : undefined;
    const step = cameraStep({ selectedNodeId, lastTarget: lastRef.current, layoutReady, node: display, camera: camera.getState() });
    if (step.kind === 'reset') {
      camera.setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
      lastRef.current = null;
    } else if (step.kind === 'goto' && display) {
      void camera.animate({ x: display.x, y: display.y }, { duration: 300 });
      lastRef.current = selectedNodeId;
    }
  }, [selectedNodeId, layoutReady, sigma]);

  return null;
}

function ExportController({ triggerRef }: { triggerRef: React.MutableRefObject<(() => void) | null> }) {
  const sigma = useSigma();

  useEffect(() => {
    triggerRef.current = () => {
      const canvas = sigma.getCanvases().nodes as HTMLCanvasElement | undefined;
      if (!canvas) return;
      // Composite all sigma layers onto a single canvas for export
      const layers = sigma.getCanvases();
      const out = document.createElement('canvas');
      out.width = canvas.width;
      out.height = canvas.height;
      const ctx = out.getContext('2d');
      if (!ctx) return;
      // Fill dark background
      ctx.fillStyle = '#1a1b1e';
      ctx.fillRect(0, 0, out.width, out.height);
      // Draw each sigma layer in order
      (['edges', 'nodes', 'edgeLabels', 'labels', 'hovers'] as const).forEach(layer => {
        const c = (layers as Record<string, HTMLCanvasElement>)[layer];
        if (c) ctx.drawImage(c, 0, 0);
      });
      out.toBlob(blob => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'knowledge-graph.png';
        a.click();
        URL.revokeObjectURL(url);
      }, 'image/png');
    };
  }, [sigma, triggerRef]);

  return null;
}

/** Clamp a popup position so it stays within the container. */
function clampPosition(
  raw: { x: number; y: number },
  container: { width: number; height: number },
  popup: { width: number; height: number },
  offset: { x: number; y: number } = { x: 0, y: 0 },
): { x: number; y: number } {
  return {
    x: Math.min(raw.x + offset.x, container.width - popup.width - 8),
    y: Math.max(8, Math.min(raw.y + offset.y, container.height - popup.height - 8)),
  };
}

// ---- Main GraphCanvas component ----

interface GraphCanvasProps {
  data: FullGraph;
  activeTypes: Set<string>;
  selectedNodeId: string | null;
  searchMatchIds: Set<string>;
  onNodeClick: (id: string) => void;
  layoutKey: number; // increment to force re-layout
  colorMode: 'type' | 'community';
  nodeColorOverrides?: Map<string, string>;
  pathNodeIds?: Set<string>;
  onExportReady?: (exportFn: () => void) => void;
  showOrphans?: boolean;
  onContextMenuSetPath?: (id: string, name: string) => void;
  onContextMenuFocus?: (id: string) => void;
  onContextMenuFindSimilar?: (query: string) => void;
}

export default function GraphCanvas({
  data,
  activeTypes,
  selectedNodeId,
  searchMatchIds,
  onNodeClick,
  layoutKey,
  colorMode,
  nodeColorOverrides,
  pathNodeIds,
  onExportReady,
  showOrphans,
  onContextMenuSetPath,
  onContextMenuFocus,
  onContextMenuFindSimilar,
}: GraphCanvasProps) {
  const hoveredNodeRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const [tooltipState, setTooltipState] = useState<TooltipData | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  // The finished layout and the graph object it belongs to. Keyed to the
  // OBJECT, so a new graph is never treated as laid out for even one render.
  const [layout, setLayout] = useState<LayoutResult | null>(null);
  // Each layout job's id. The worker echoes it, so a slower stale job (an older
  // graph with the same layoutKey) can never position the current one.
  const layoutJobRef = useRef(0);
  const exportTriggerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (onExportReady) {
      onExportReady(() => exportTriggerRef.current?.());
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Terminate worker on unmount to prevent thread leaks
  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  // Build graph structure (no FA2) — only when data or layoutKey changes, NOT activeTypes
  const graph = useMemo(
    () => buildGraphStructure(data),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, layoutKey],
  );

  const layoutComputing = layout?.graph !== graph;

  // Run ForceAtlas2 in a web worker when graph changes
  useEffect(() => {
    if (!workerRef.current) {
      workerRef.current = new Worker(
        new URL('../../workers/graph-layout.worker.ts', import.meta.url),
        { type: 'module' },
      );
    }

    const worker = workerRef.current;

    const nodesForWorker = graph.nodes().map(id => ({
      id,
      ...graph.getNodeAttributes(id),
    }));
    const edgesForWorker = graph.edges().map(edge => ({
      source: graph.source(edge),
      target: graph.target(edge),
      attrs: graph.getEdgeAttributes(edge),
    }));

    const job = ++layoutJobRef.current;
    // Guard stale results: the worker echoes the job id back, skip if outdated
    worker.onmessage = (e: MessageEvent<{ positions: Record<string, { x: number; y: number }>; layoutKey: number }>) => {
      const { positions, layoutKey: completedJob } = e.data;
      if (completedJob !== job) return;
      setLayout({ graph, positions });
    };

    worker.postMessage({ nodes: nodesForWorker, edges: edgesForWorker, layoutKey: job });

    return () => {
      worker.onmessage = null;
    };
  }, [graph, layoutKey]);

  const handleNodeEnter = useCallback((id: string) => {
    hoveredNodeRef.current = id;
  }, []);

  const handleNodeLeave = useCallback(() => {
    hoveredNodeRef.current = null;
  }, []);

  // Close context menu on Escape
  useEffect(() => {
    if (!contextMenu) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setContextMenu(null); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [contextMenu]);

  return (
    <div
      ref={containerRef}
      className="flex-1 relative isolate select-none [-webkit-touch-callout:none] dot-grid"
      role="img"
      aria-label="Knowledge graph visualization"
      style={{ minHeight: 0 }}
    >
      <SigmaContainer
        graph={Graph}
        style={{ width: '100%', height: '100%', background: 'transparent' }}
        settings={{
          defaultNodeType: 'circle',
          defaultEdgeType: 'line',
          labelFont: 'Inter, system-ui, sans-serif',
          labelSize: 11,
          labelColor: { color: '#94a3b8' },
          labelWeight: '500',
          edgeLabelSize: 9,
          renderEdgeLabels: true,
          enableEdgeEvents: false,
          hideEdgesOnMove: true,
          hideLabelsOnMove: true,
          minCameraRatio: 0.02,
          maxCameraRatio: 8,
        }}
      >
        <GraphLoader graph={graph} />
        <LayoutApplier graph={graph} layout={layout} />
        <ReducerUpdater
          hoveredNodeRef={hoveredNodeRef}
          selectedNodeId={selectedNodeId}
          searchMatchIds={searchMatchIds}
          colorMode={colorMode}
          nodeColorOverrides={nodeColorOverrides}
          pathNodeIds={pathNodeIds}
          showOrphans={showOrphans}
          activeTypes={activeTypes}
        />
        <EventHandler
          onNodeClick={onNodeClick}
          onNodeEnter={handleNodeEnter}
          onNodeLeave={handleNodeLeave}
          onTooltipChange={setTooltipState}
          onContextMenuOpen={setContextMenu}
        />
        <CameraController selectedNodeId={selectedNodeId} layoutReady={!layoutComputing} layoutKey={layoutKey} />
        <ExportController triggerRef={exportTriggerRef} />
      </SigmaContainer>

      {/* Layout computing overlay */}
      {layoutComputing && (
        <div className="absolute inset-0 z-sticky flex items-center justify-center bg-black/20 pointer-events-none">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-surface rounded-lg border border-line text-cap text-fg-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Computing layout...
          </div>
        </div>
      )}

      {/* Hover tooltip (clamped to container bounds) */}
      {tooltipState && (() => {
        const container = { width: containerRef.current?.offsetWidth ?? 800, height: containerRef.current?.offsetHeight ?? 600 };
        const pos = clampPosition(tooltipState, container, { width: 250, height: 56 }, { x: 12, y: -10 });
        return (
          <div
            className="absolute z-dropdown pointer-events-none bg-surface border border-line rounded-lg px-3 py-2 shadow-lg"
            style={{ left: pos.x, top: pos.y, maxWidth: 250 }}
          >
            <p className="text-cap font-semibold text-fg truncate">{tooltipState.label}</p>
            <div className="flex items-center gap-2 mt-0.5 text-mini text-fg-muted">
              <span className="inline-flex items-center gap-1 capitalize">
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: ENTITY_COLORS[tooltipState.type] || ENTITY_COLORS.unknown }} aria-hidden="true" />
                {tooltipState.type}
              </span>
              <span className="font-mono tabular-nums">{tooltipState.mentions} mentions</span>
              <span className="font-mono tabular-nums">{tooltipState.degree} connections</span>
            </div>
          </div>
        );
      })()}

      {/* Node menu: right-click, or touch-and-hold on a phone (clamped to container bounds) */}
      {contextMenu && (() => {
        const container = { width: containerRef.current?.offsetWidth ?? 800, height: containerRef.current?.offsetHeight ?? 600 };
        const pos = clampPosition(contextMenu, container, { width: 184, height: 220 });
        return (
          <NodeActionsMenu
            x={Math.max(8, pos.x)}
            y={pos.y}
            nodeId={contextMenu.nodeId}
            nodeName={contextMenu.nodeName}
            onSetPath={onContextMenuSetPath}
            onFocus={onContextMenuFocus}
            onFindSimilar={onContextMenuFindSimilar}
            onClose={() => setContextMenu(null)}
          />
        );
      })()}
    </div>
  );
}

// Separate loading overlay component
export function GraphLoadingOverlay({ message }: { message: string }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 text-fg-muted">
      <Loader2 className="w-6 h-6 animate-spin text-fg-muted" />
      <p className="text-body">{message}</p>
    </div>
  );
}
