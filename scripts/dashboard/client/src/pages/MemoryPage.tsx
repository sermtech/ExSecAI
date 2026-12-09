import { useState, lazy, Suspense } from 'react';
import MemoryFilesView from '../components/graph/MemoryFilesView';
import MemorySearchView from '../components/graph/MemorySearchView';
import { MEMORY_ACTIVE_TAB_KEY } from '../components/graph/memory-files';
import { MemorySyncBadge } from '../components/MemorySyncControl';
import PageSkeleton from '../components/PageSkeleton';

const MemoryGraphView = lazy(() => import('../components/graph/MemoryGraphView'));

type ViewMode = 'search' | 'files' | 'graph';
const VIEWS: { mode: ViewMode; label: string }[] = [
  { mode: 'search', label: 'Search' },
  { mode: 'files', label: 'Files' },
  { mode: 'graph', label: 'Graph' },
];

function readViewMode(): ViewMode {
  try {
    const v = localStorage.getItem('memory.viewMode');
    return v === 'search' || v === 'graph' ? v : 'files';
  } catch { return 'files'; }
}

export default function MemoryPage() {
  const [viewMode, setViewMode] = useState<ViewMode>(readViewMode);
  // An entity handed over by a Search hit; the graph opens with it selected.
  const [graphEntity, setGraphEntity] = useState<string | null>(null);

  const handleViewChange = (mode: ViewMode) => {
    setViewMode(mode);
    try { localStorage.setItem('memory.viewMode', mode); } catch { /* ignore */ }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-x-4 gap-y-2 flex-wrap">
        <h1 className="text-heading font-semibold tracking-tight text-fg">Memory</h1>
        <MemorySyncBadge />
      </div>

      {/* Underlined text tabs on one hairline. 32px with a mouse, 44px on a finger;
          square hit boxes so WebKit's rounded hit-test never takes a corner. */}
      <div role="tablist" aria-label="Memory view" className="flex items-center gap-5 border-b border-line">
        {VIEWS.map(({ mode, label }) => {
          const active = viewMode === mode;
          return (
            <button
              key={mode}
              role="tab"
              type="button"
              aria-selected={active}
              aria-controls={`memory-panel-${mode}`}
              id={`memory-tab-${mode}`}
              onClick={() => handleViewChange(mode)}
              className={`relative -mb-px h-8 coarse:min-h-11 coarse:min-w-11 px-0.5 text-body font-medium border-b-2 transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                active ? 'border-fg text-fg' : 'border-transparent text-fg-2 hover:text-fg'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {viewMode === 'search' && (
        <div role="tabpanel" id="memory-panel-search" aria-labelledby="memory-tab-search">
          <MemorySearchView
            onOpenEntity={id => { setGraphEntity(id); handleViewChange('graph'); }}
            onOpenFile={key => {
              try { localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, key); } catch { /* ignore */ }
              handleViewChange('files');
            }}
          />
        </div>
      )}

      {viewMode === 'files' && (
        <div role="tabpanel" id="memory-panel-files" aria-labelledby="memory-tab-files">
          <MemoryFilesView />
        </div>
      )}

      {viewMode === 'graph' && (
        <div role="tabpanel" id="memory-panel-graph" aria-labelledby="memory-tab-graph">
          <Suspense fallback={<PageSkeleton variant="graph" />}>
            <MemoryGraphView key={graphEntity ?? 'none'} initialSelectedId={graphEntity} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
