import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X, Sparkles, AlertTriangle, RotateCcw } from 'lucide-react';
import { useFullGraph, useGraphStats, useGraphAnalysis, useGraphSearch, useGraphPath, useGraphEntity, useGraphInsights } from '../../hooks/useGraph';
import { useIsMobile } from '../../hooks/useIsMobile';
import { triggerGraphEnrich } from '../../lib/api/graph';
import GraphCanvas, { GraphLoadingOverlay } from './GraphCanvas';
import GraphToolbar from './GraphToolbar';
import GraphSidebar from './GraphSidebar';
import GraphStatsBar from './GraphStatsBar';
import GapAnalysisPanel from './GapAnalysisPanel';
import PathPanel from './PathPanel';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { describeError, entityTypeOf, graphEmptyReason } from './graph-view-state';

/** A failed load says what failed and offers a retry, never a false "empty". */
function GraphErrorLine({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="inline-flex items-center gap-2 text-body text-fg">
        <Icon icon={AlertTriangle} size="sm" className="text-err" />
        Could not load {what}.
      </p>
      <p className="text-cap text-fg-muted max-w-md break-words">{describeError(error)}</p>
      <Button variant="secondary" size="sm" icon={RotateCcw} onClick={onRetry}>Retry</Button>
    </div>
  );
}

/** An empty drawing explains itself and offers the one action that changes it. */
function GraphEmpty({ text, action }: { text: string; action: React.ReactNode }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center dot-grid">
      <p className="text-body text-fg-2">{text}</p>
      {action}
    </div>
  );
}

interface MemoryGraphViewProps {
  /** Open with this entity selected (the Memory page's Search tab hands one over). */
  initialSelectedId?: string | null;
}

export default function MemoryGraphView({ initialSelectedId = null }: MemoryGraphViewProps = {}) {
  const [minMentionCount, setMinMentionCount] = useState(2);
  const [activeTypes, setActiveTypes] = useState<Set<string>>(new Set());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialSelectedId);
  const [searchQuery, setSearchQuery] = useState('');
  const [layoutKey, setLayoutKey] = useState(0);
  const [colorMode, setColorMode] = useState<'type' | 'community'>('type');
  const [pathFrom, setPathFrom] = useState<{ id: string; name: string } | null>(null);
  const [showOrphans, setShowOrphans] = useState(false);
  const [showSuperseded, setShowSuperseded] = useState(true);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [insightsVisible, setInsightsVisible] = useState(false);
  const [selectedDocs, setSelectedDocs] = useState<Set<string>>(new Set());
  const [gapsExpanded, setGapsExpanded] = useState(false);
  const exportFnRef = useRef<(() => void) | null>(null);
  const neighborNavIdxRef = useRef(-1);
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const insightsMutation = useGraphInsights();

  const fullGraph = useFullGraph(minMentionCount, showSuperseded);
  const { data: graphData, isLoading: graphLoading, isFetching } = fullGraph;
  const { data: stats, isLoading: statsLoading } = useGraphStats();

  // Analysis loads for Community colouring OR when the Gap panel is opened --
  // the panel promised "expand to load" while expanding loaded nothing.
  const analysisEnabled = colorMode === 'community' || gapsExpanded;
  const analysisQuery = useGraphAnalysis(analysisEnabled);
  const { data: analysis, isLoading: analysisLoading } = analysisQuery;

  // Semantic search via LanceDB vector search
  const graphSearch = useGraphSearch(searchQuery);
  const { data: searchResults, isFetching: searchFetching } = graphSearch;

  const enrich = useMutation({
    mutationFn: () => triggerGraphEnrich(undefined, true),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['graph'] }); },
  });

  // Entity data for selected node (used by keyboard nav + sidebar)
  const { data: selectedEntity } = useGraphEntity(selectedNodeId);

  // Focus / ego-graph: fetch neighbors of focus node to filter the graph
  const { data: focusEntity } = useGraphEntity(focusNodeId);
  const focusedGraphData = useMemo(() => {
    if (!focusNodeId || !focusEntity || !graphData) return graphData;
    const neighborIds = new Set([focusNodeId, ...focusEntity.neighbors.map(n => n.entity_id)]);
    return {
      nodes: graphData.nodes.filter(n => neighborIds.has(n.id)),
      edges: graphData.edges.filter(e => neighborIds.has(e.source) && neighborIds.has(e.target)),
    };
  }, [focusNodeId, focusEntity, graphData]);

  // Available document sources for the doc filter picker
  const availableDocs = useMemo(() => {
    if (!graphData) return [] as string[];
    const docsSet = new Set<string>();
    for (const node of graphData.nodes) {
      if (node.sources) {
        for (const s of node.sources) docsSet.add(s);
      }
    }
    return [...docsSet].sort();
  }, [graphData]);

  // Document-scoped subgraph filter (chained after ego/focus filter)
  const docFilteredData = useMemo(() => {
    const source = focusedGraphData ?? graphData;
    if (!source || selectedDocs.size === 0) return source;
    const nodeIdSet = new Set(
      source.nodes
        .filter(n => n.sources?.some(s => selectedDocs.has(s)))
        .map(n => n.id),
    );
    return {
      nodes: source.nodes.filter(n => nodeIdSet.has(n.id)),
      edges: source.edges.filter(e => nodeIdSet.has(e.source) && nodeIdSet.has(e.target)),
    };
  }, [focusedGraphData, graphData, selectedDocs]);

  // Path fetch: auto-fetches when pathFrom + a different selectedNodeId are both set
  const pathToId = pathFrom && selectedNodeId && selectedNodeId !== pathFrom.id ? selectedNodeId : null;
  const pathQuery = useGraphPath(pathFrom?.id ?? null, pathToId);
  const { data: pathData, isFetching: pathFetching } = pathQuery;

  // Every entity type present in the loaded data, a missing type as 'unknown'
  // (the canvas already drew those as Unknown; the Types filter could not list them).
  const availableTypes = useMemo(() => {
    const types = new Set<string>();
    for (const node of graphData?.nodes ?? []) types.add(entityTypeOf(node));
    return types;
  }, [graphData]);

  // Semantic search match IDs from LanceDB vector search results
  const searchMatchIds = useMemo(() => {
    if (!searchQuery.trim() || !searchResults) return new Set<string>();
    return new Set(searchResults.entities.map(e => e.entity_id));
  }, [searchQuery, searchResults]);

  // Build node->color map from analysis communities (all members via entityIds)
  const nodeColorOverrides = useMemo<Map<string, string>>(() => {
    const overrides = new Map<string, string>();
    if (!analysis || colorMode !== 'community') return overrides;
    analysis.communities.forEach((community, index) => {
      const color = `hsl(${(index * 137.5) % 360}, 65%, 55%)`;
      for (const entityId of community.entityIds) {
        overrides.set(entityId, color);
      }
    });
    return overrides;
  }, [analysis, colorMode]);

  // Path node IDs for gold highlighting in canvas
  const pathNodeIds = useMemo(() => {
    if (!pathData) return undefined;
    return new Set(pathData.nodes.map(n => n.entity_id));
  }, [pathData]);

  const handleNodeClick = useCallback((id: string) => {
    setSelectedNodeId(id || null);
  }, []);

  const handleTypeToggle = useCallback((type: string) => {
    setActiveTypes(prev => {
      const next = new Set(prev);
      if (next.has(type)) {
        next.delete(type);
      } else {
        next.add(type);
      }
      return next;
    });
  }, []);

  const handleReload = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['graph', 'full'] });
    qc.invalidateQueries({ queryKey: ['graph', 'stats'] });
    qc.invalidateQueries({ queryKey: ['graph', 'analysis'] });
  }, [qc]);

  const handleResetLayout = useCallback(() => {
    setLayoutKey(k => k + 1);
  }, []);

  const handleInsights = useCallback(() => {
    if (!graphData || insightsMutation.isPending) return;
    setInsightsVisible(true);
    insightsMutation.mutate({
      nodeCount: graphData.nodes.length,
      edgeCount: graphData.edges.length,
      communities: analysis?.communities.slice(0, 5) ?? [],
      gaps: analysis?.gaps.slice(0, 5) ?? [],
      bridges: analysis?.bridges.slice(0, 3) ?? [],
    });
  }, [graphData, analysis, insightsMutation]);

  // Reset neighbor nav index when selected node changes (-1 so first ArrowRight reaches index 0)
  useEffect(() => { neighborNavIdxRef.current = -1; }, [selectedNodeId]);

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        // Progressive Escape: dismiss one thing at a time
        if (searchQuery) {
          setSearchQuery('');
        } else if (selectedNodeId) {
          setSelectedNodeId(null);
        } else if (selectedDocs.size > 0) {
          setSelectedDocs(new Set());
        } else if (focusNodeId) {
          setFocusNodeId(null);
        } else if (pathFrom) {
          setPathFrom(null);
        }
      } else if (e.key === 'f' && selectedNodeId) {
        setFocusNodeId(selectedNodeId);
      } else if (e.key === 'ArrowRight' && selectedNodeId && selectedEntity?.neighbors.length) {
        neighborNavIdxRef.current = (neighborNavIdxRef.current + 1) % selectedEntity.neighbors.length;
        setSelectedNodeId(selectedEntity.neighbors[neighborNavIdxRef.current].entity_id);
      } else if (e.key === 'ArrowLeft' && selectedNodeId && selectedEntity?.neighbors.length) {
        neighborNavIdxRef.current = neighborNavIdxRef.current <= 0
          ? selectedEntity.neighbors.length - 1
          : neighborNavIdxRef.current - 1;
        setSelectedNodeId(selectedEntity.neighbors[neighborNavIdxRef.current].entity_id);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedNodeId, selectedEntity, focusNodeId, pathFrom, searchQuery, selectedDocs]);

  // Counts describe what is DRAWN: focus, document and type filters applied
  // (the stats bar said "10,854 nodes" while Focus showed 8).
  const shownData = docFilteredData ?? graphData;
  const shownIds = useMemo(() => {
    if (!shownData) return new Set<string>();
    return new Set(shownData.nodes.filter(n => activeTypes.size === 0 || activeTypes.has(entityTypeOf(n))).map(n => n.id));
  }, [shownData, activeTypes]);
  const visibleNodeCount = shownIds.size;
  const visibleEdgeCount = useMemo(
    () => (shownData ? shownData.edges.filter(e => shownIds.has(e.source) && shownIds.has(e.target)).length : 0),
    [shownData, shownIds],
  );

  const emptyReason = graphData
    ? graphEmptyReason({ loaded: graphData.nodes.length, shown: visibleNodeCount, minMentionCount, total: stats?.nodeCount })
    : 'none';
  const clearFilters = () => { setActiveTypes(new Set()); setSelectedDocs(new Set()); setFocusNodeId(null); };
  const focusName = focusNodeId
    ? (focusEntity?.entity_name ?? graphData?.nodes.find(n => n.id === focusNodeId)?.entity_name ?? focusNodeId)
    : null;

  const mainArea = () => {
    if (graphLoading) return <GraphLoadingOverlay message="Loading knowledge graph..." />;
    if (fullGraph.isError) {
      return <GraphErrorLine what="the knowledge graph" error={fullGraph.error} onRetry={() => { void fullGraph.refetch(); }} />;
    }
    if (!shownData) return <GraphLoadingOverlay message="Loading knowledge graph..." />;
    if (emptyReason === 'min-mentions') {
      return (
        <GraphEmpty
          text={`No entities have ${minMentionCount} or more mentions. Lower Min mentions to see more.`}
          action={<Button variant="secondary" size="sm" onClick={() => setMinMentionCount(0)}>Show all entities</Button>}
        />
      );
    }
    if (emptyReason === 'filters') {
      return (
        <GraphEmpty
          text="No entities match the current filters."
          action={<Button variant="secondary" size="sm" onClick={clearFilters}>Clear filters</Button>}
        />
      );
    }
    if (emptyReason === 'no-data') {
      return (
        <GraphEmpty
          text="The knowledge graph is empty. Run enrichment to extract entities from memory files."
          action={(
            <>
              <Button variant="primary" icon={Sparkles} loading={enrich.isPending} onClick={() => enrich.mutate()}>Run Enrichment</Button>
              {enrich.isError && <p role="alert" className="text-cap text-err max-w-md break-words">Enrichment failed: {describeError(enrich.error)}</p>}
            </>
          )}
        />
      );
    }
    return (
      <GraphCanvas
        data={shownData}
        activeTypes={activeTypes}
        selectedNodeId={selectedNodeId}
        searchMatchIds={searchMatchIds}
        onNodeClick={handleNodeClick}
        layoutKey={layoutKey}
        colorMode={colorMode}
        nodeColorOverrides={nodeColorOverrides}
        pathNodeIds={pathNodeIds}
        onExportReady={(fn) => { exportFnRef.current = fn; }}
        showOrphans={showOrphans}
        onContextMenuSetPath={(id, name) => setPathFrom({ id, name })}
        onContextMenuFocus={(id) => setFocusNodeId(id)}
        onContextMenuFindSimilar={(q) => setSearchQuery(q)}
      />
    );
  };

  return (
    <div
      className="flex flex-col rounded-lg overflow-hidden border border-line bg-surface"
      /* Phone: the view fills what the page title, tabs and tab bar leave
         (LIBB-05: the canvas was 182px tall under a two-row toolbar). */
      style={isMobile
        ? { height: 'calc(100dvh - 15.5rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))', minHeight: 380 }
        : { height: 'calc(100dvh - 200px)', minHeight: 500 }}
    >
      {/* Toolbar */}
      <GraphToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        minMentionCount={minMentionCount}
        onMinMentionCountChange={v => { setMinMentionCount(v); setSelectedNodeId(null); }}
        activeTypes={activeTypes}
        onTypeToggle={handleTypeToggle}
        onResetLayout={handleResetLayout}
        onReload={handleReload}
        onExport={() => exportFnRef.current?.()}
        isLoading={isFetching}
        availableTypes={availableTypes}
        colorMode={colorMode}
        onColorModeChange={setColorMode}
        isSearching={searchFetching && searchQuery.length > 1}
        searchResults={searchResults?.entities}
        searchError={graphSearch.isError && searchQuery.length > 1 ? describeError(graphSearch.error) : null}
        onRetrySearch={() => { void graphSearch.refetch(); }}
        onSelectEntity={(id) => { setSelectedNodeId(id); setSearchQuery(''); }}
        showOrphans={showOrphans}
        onToggleOrphans={() => setShowOrphans(v => !v)}
        showSuperseded={showSuperseded}
        onToggleSuperseded={() => setShowSuperseded(v => !v)}
        onInsights={handleInsights}
        insightsLoading={insightsMutation.isPending}
        selectedDocs={selectedDocs}
        availableDocs={availableDocs}
        onDocFilterChange={setSelectedDocs}
      />

      {/* AI Insights banner */}
      {insightsVisible && (
        <div className="flex items-start gap-2 px-3 py-2 bg-surface-2 border-b border-line text-cap text-fg-2 animate-slide-down">
          {insightsMutation.isPending ? (
            <span className="text-fg-muted">Generating insights...</span>
          ) : insightsMutation.isError ? (
            <span className="flex-1 leading-relaxed text-err">Could not generate insights: {describeError(insightsMutation.error)}</span>
          ) : (
            <span className="flex-1 leading-relaxed">{insightsMutation.data?.insights ?? ''}</span>
          )}
          <IconButton icon={X} label="Dismiss insights" size="sm" onClick={() => setInsightsVisible(false)} className="flex-shrink-0 -my-1.5" />
        </div>
      )}

      {/* What is narrowing the drawing, with the way out (LIBB-23: the Focus
          chip used to wrap the toolbar onto a second row). */}
      {(focusName || selectedDocs.size > 0) && (
        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap px-3 py-1 border-b border-line text-cap text-fg-2">
          {focusName && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <span className="truncate">Focused on <span className="text-fg font-medium">{focusName}</span> and its neighbours</span>
              <Button variant="ghost" size="sm" onClick={() => setFocusNodeId(null)}>Exit focus</Button>
            </span>
          )}
          {selectedDocs.size > 0 && (
            <span className="inline-flex items-center gap-1">
              Filtered to {selectedDocs.size} {selectedDocs.size === 1 ? 'document' : 'documents'}
              <Button variant="ghost" size="sm" onClick={() => setSelectedDocs(new Set())}>Clear</Button>
            </span>
          )}
        </div>
      )}

      {/* Main area: canvas + sidebar */}
      <div className="flex flex-1 min-h-0">
        {mainArea()}

        <GraphSidebar
          selectedNodeId={selectedNodeId}
          onClose={() => setSelectedNodeId(null)}
          onNodeClick={(id) => {
            setSelectedNodeId(id);
            setSearchQuery('');
          }}
          pathFrom={pathFrom}
          onSetPathFrom={(node) => { setPathFrom(node); setSearchQuery(''); }}
          onClearPath={() => { setPathFrom(null); setSelectedNodeId(null); }}
          pathReady={!!pathData && !pathFetching}
          onFocusNode={(id) => setFocusNodeId(id)}
          onFindSimilar={(q) => setSearchQuery(q.slice(0, 200))}
          onDocFilter={(docs) => setSelectedDocs(new Set(docs))}
        />
      </div>

      {/* Path storytelling panel */}
      <PathPanel
        path={pathData}
        isLoading={pathFetching}
        error={pathQuery.isError ? pathQuery.error : null}
        onRetry={() => { void pathQuery.refetch(); }}
        pathFrom={pathFrom}
        targetName={pathToId ? (graphData?.nodes.find(n => n.id === pathToId)?.entity_name ?? pathToId) : null}
        onClearPath={() => { setPathFrom(null); setSelectedNodeId(null); }}
        onNodeClick={handleNodeClick}
      />

      {/* Gap analysis panel (above stats bar) */}
      <GapAnalysisPanel
        analysis={analysis}
        isLoading={analysisEnabled && analysisLoading}
        error={analysisQuery.isError ? analysisQuery.error : null}
        onRetry={() => { void analysisQuery.refetch(); }}
        expanded={gapsExpanded}
        onExpandedChange={setGapsExpanded}
        onNodeClick={handleNodeClick}
      />

      {/* Stats bar */}
      <GraphStatsBar
        stats={stats}
        visibleNodeCount={visibleNodeCount}
        visibleEdgeCount={visibleEdgeCount}
        isLoading={statsLoading}
        communityCount={analysis?.communities.length}
        gapCount={analysis?.gaps.length}
        compact={isMobile}
      />
    </div>
  );
}
