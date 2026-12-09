import { useState, useRef, useEffect } from 'react';
import { Search, X, RotateCcw, RefreshCw, Loader2, Download, Sparkles, MoreHorizontal, ChevronDown, SlidersHorizontal } from 'lucide-react';
import { ENTITY_COLORS, getEntityColor } from './graph-colors';
import { useIsMobile } from '../../hooks/useIsMobile';
import { DropdownMenu } from '../DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { OverflowMenu, MENU_ROW } from '../ui/OverflowMenu';
import { TOUCH_HIT } from '../ui/touch';
import BottomSheet from '../ui/BottomSheet';
import type { GraphEntityNeighbor } from '../../lib/types/graph';

const ALL_ENTITY_TYPES = ['person', 'topic', 'document', 'organization', 'location', 'event', 'concept', 'method', 'artifact', 'unknown'];

interface GraphToolbarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  minMentionCount: number;
  onMinMentionCountChange: (n: number) => void;
  activeTypes: Set<string>;
  onTypeToggle: (type: string) => void;
  onResetLayout: () => void;
  onReload: () => void;
  onExport?: () => void;
  isLoading: boolean;
  availableTypes: Set<string>;
  colorMode: 'type' | 'community';
  onColorModeChange: (m: 'type' | 'community') => void;
  isSearching?: boolean;
  searchResults?: GraphEntityNeighbor[];
  /** The entity search failed: shown with Retry instead of an empty dropdown (LIBB-04). */
  searchError?: string | null;
  onRetrySearch?: () => void;
  onSelectEntity?: (id: string) => void;
  showOrphans: boolean;
  onToggleOrphans: () => void;
  showSuperseded: boolean;
  onToggleSuperseded: () => void;
  onInsights?: () => void;
  insightsLoading?: boolean;
  selectedDocs?: Set<string>;
  availableDocs?: string[];
  onDocFilterChange?: (docs: Set<string>) => void;
}

export default function GraphToolbar({
  searchQuery,
  onSearchChange,
  minMentionCount,
  onMinMentionCountChange,
  activeTypes,
  onTypeToggle,
  onResetLayout,
  onReload,
  onExport,
  isLoading,
  availableTypes,
  colorMode,
  onColorModeChange,
  isSearching,
  searchResults,
  searchError = null,
  onRetrySearch,
  onSelectEntity,
  showOrphans,
  onToggleOrphans,
  showSuperseded,
  onToggleSuperseded,
  onInsights,
  insightsLoading,
  selectedDocs = new Set(),
  availableDocs = [],
  onDocFilterChange,
}: GraphToolbarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const typesRef = useRef<HTMLDivElement>(null);
  const docsRef = useRef<HTMLDivElement>(null);
  const [showTypes, setShowTypes] = useState(false);
  const [showDocs, setShowDocs] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const isMobile = useIsMobile();

  // Click-outside to close types dropdown
  useEffect(() => {
    if (!showTypes) return;
    const handler = (e: MouseEvent) => {
      if (typesRef.current && !typesRef.current.contains(e.target as Node)) {
        setShowTypes(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showTypes]);

  // Click-outside to close docs dropdown
  useEffect(() => {
    if (!showDocs) return;
    const handler = (e: MouseEvent) => {
      if (docsRef.current && !docsRef.current.contains(e.target as Node)) {
        setShowDocs(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showDocs]);

  // Show dropdown when there are results and search is active
  const hasResults = !!searchQuery && !!searchResults && searchResults.length > 0;

  useEffect(() => {
    setShowDropdown(hasResults);
  }, [hasResults]);

  // Keyboard shortcut: / to focus search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Every type present in the data: the known palette first, then any other
  // type the extractor produced (LIBB-16: 'unknown' and others were unlisted).
  const presentTypes = [
    ...ALL_ENTITY_TYPES.filter(t => availableTypes.has(t)),
    ...[...availableTypes].filter(t => !ALL_ENTITY_TYPES.includes(t)).sort(),
  ];
  const allActive = presentTypes.every(t => activeTypes.size === 0 || activeTypes.has(t));

  /* A neutral toolbar control: no accent fill, the open state is a surface step. */
  const filterBtn = (open: boolean) =>
    `${TOUCH_HIT} inline-flex items-center gap-1.5 h-7 px-2.5 text-cap font-medium rounded-md transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
      open ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:text-fg hover:bg-surface-2'
    }`;
  const popover = 'absolute top-full mt-1 z-dropdown bg-surface border border-line rounded-lg shadow-lg py-1';
  /* An on/off chip: "on" is a raised neutral surface plus aria-pressed, never an accent fill. */
  const toggleChip = (on: boolean) =>
    `${TOUCH_HIT} inline-flex items-center h-7 px-2.5 text-cap font-medium rounded-full border transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
      on ? 'bg-surface-2 text-fg border-line-strong' : 'text-fg-2 border-transparent hover:text-fg hover:bg-surface-2'
    }`;

  const selectAllTypes = (
    <button
      onClick={() => {
        if (allActive) {
          presentTypes.forEach(t => { if (activeTypes.has(t)) onTypeToggle(t); });
        } else {
          presentTypes.forEach(t => { if (!activeTypes.has(t)) onTypeToggle(t); });
        }
      }}
      className={`${MENU_ROW} text-fg-2`}
    >
      {allActive ? 'Deselect all' : 'Select all'}
    </button>
  );

  const typeOptions = presentTypes.map(type => {
    const isActive = activeTypes.size === 0 || activeTypes.has(type);
    return (
      <button
        key={type}
        role="option"
        aria-selected={isActive}
        onClick={() => onTypeToggle(type)}
        className={MENU_ROW}
      >
        <span
          className={`w-2 h-2 rounded-full flex-shrink-0 transition-opacity ${isActive ? 'opacity-100' : 'opacity-20'}`}
          style={{ backgroundColor: getEntityColor(type) }}
          aria-hidden="true"
        />
        <span className="text-cap text-fg-muted font-mono w-4 flex-shrink-0 uppercase" aria-hidden="true">
          {type[0]}
        </span>
        <span className={`capitalize flex-1 text-left ${isActive ? 'text-fg' : 'text-fg-muted line-through'}`}>
          {type}
        </span>
      </button>
    );
  });

  const docOptions = availableDocs.map(doc => {
    const isSelected = selectedDocs.has(doc);
    return (
      <button
        key={doc}
        role="option"
        aria-selected={isSelected}
        onClick={() => {
          const next = new Set(selectedDocs);
          if (next.has(doc)) next.delete(doc); else next.add(doc);
          onDocFilterChange?.(next);
        }}
        className={MENU_ROW}
      >
        <span className={`w-3 h-3 rounded-sm flex-shrink-0 border transition-colors ${isSelected ? 'bg-fg border-fg' : 'border-line-strong'}`} aria-hidden="true" />
        <span className={`font-mono text-cap truncate flex-1 ${isSelected ? 'text-fg' : 'text-fg-2'}`}>
          {doc}
        </span>
      </button>
    );
  });

  const mentionSlider = (
    <label className="flex items-center gap-1.5 px-1 text-cap text-fg-2">
      <span className="whitespace-nowrap">Min mentions</span>
      <input
        type="range"
        min={0}
        max={10}
        step={1}
        value={minMentionCount}
        onChange={e => onMinMentionCountChange(Number(e.target.value))}
        aria-label="Minimum mention count"
        className="w-16 coarse:w-40 coarse:h-11 accent-accent"
      />
      <span className="w-4 text-center text-fg font-mono tabular-nums" aria-live="polite">{minMentionCount}</span>
    </label>
  );

  const filtersActive = !allActive || selectedDocs.size > 0;

  return (
    <div className={`flex items-center gap-x-1.5 gap-y-2 px-3 py-2 border-b border-line ${isMobile ? 'flex-nowrap' : 'flex-wrap'}`}>
      {/* Search */}
      <div className={`relative flex-1 ${isMobile ? 'min-w-0' : 'min-w-40'} lg:flex-none lg:w-56`}>
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-muted" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          placeholder="Search entities (/)"
          aria-label="Search entities"
          value={searchQuery}
          onChange={e => { onSearchChange(e.target.value); setShowDropdown(true); }}
          onFocus={() => { if (hasResults) setShowDropdown(true); }}
          onBlur={() => setTimeout(() => setShowDropdown(false), 150)}
          className="w-full h-8 bg-surface-2 border border-line rounded-md pl-8 pr-8 text-body coarse:text-lead coarse:min-h-11 text-fg placeholder-fg-muted focus:outline-none focus:border-line-strong transition-colors"
        />
        {searchQuery ? (
          <span className="absolute right-0.5 top-1/2 -translate-y-1/2">
            <IconButton icon={X} label="Clear search" size="sm" onClick={() => { onSearchChange(''); setShowDropdown(false); }} />
          </span>
        ) : isSearching ? (
          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-muted">
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-label="Searching" />
          </span>
        ) : null}

        {/* A failed search says so (it used to show no dropdown and no message) */}
        {searchError && searchQuery.length > 1 && (
          <div role="alert" className="absolute top-full mt-1 left-0 right-0 z-dropdown bg-surface border border-line rounded-lg shadow-lg px-3 py-2 flex items-center gap-2">
            <p className="flex-1 min-w-0 text-cap text-err break-words">Search failed: {searchError}</p>
            {onRetrySearch && (
              <Button variant="secondary" size="sm" onMouseDown={e => e.preventDefault()} onClick={onRetrySearch} aria-label="Retry search">
                Retry
              </Button>
            )}
          </div>
        )}

        {/* No results state */}
        {showDropdown && !searchError && searchQuery.length > 1 && searchResults && searchResults.length === 0 && !isSearching && (
          <div role="listbox" aria-label="Search results" className="absolute top-full mt-1 left-0 right-0 z-dropdown bg-surface border border-line rounded-lg shadow-lg px-3 py-2.5">
            <p className="text-cap text-fg-muted" role="option" aria-selected={false}>No entities found</p>
          </div>
        )}

        {/* Search results dropdown */}
        {showDropdown && searchResults && searchResults.length > 0 && (
          <div role="listbox" aria-label="Search results" className="absolute top-full mt-1 left-0 right-0 z-dropdown bg-surface border border-line rounded-lg shadow-lg overflow-hidden py-1">
            {searchResults.slice(0, 8).map(entity => (
              <button
                key={entity.entity_id}
                role="option"
                aria-selected={false}
                onMouseDown={() => {
                  onSelectEntity?.(entity.entity_id);
                  onSearchChange('');
                  setShowDropdown(false);
                }}
                className={MENU_ROW}
              >
                <span
                  className="w-2 h-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: ENTITY_COLORS[entity.entity_type?.toLowerCase()] || ENTITY_COLORS.unknown }}
                  aria-hidden="true"
                />
                <span className="text-fg truncate flex-1">{entity.entity_name}</span>
                <span className="text-cap text-fg-muted flex-shrink-0">{entity.entity_type}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {isMobile ? (
        /* Phone: ONE row -- search, Filters (a sheet), and the actions menu
           (LIBB-05: the two-row toolbar left the canvas 182px tall). */
        <>
          <button
            type="button"
            onClick={() => setShowFilters(true)}
            aria-haspopup="dialog"
            className={`${filterBtn(showFilters)} shrink-0`}
          >
            <Icon icon={SlidersHorizontal} size="sm" />
            Filters
            {filtersActive && <span className="w-1.5 h-1.5 rounded-full bg-fg-2" aria-label="(active)" />}
          </button>
          {showFilters && (
            <BottomSheet
              label="Graph filters"
              onClose={() => setShowFilters(false)}
              header={(
                <div className="flex items-center justify-between px-4 py-2">
                  <p className="text-title font-semibold text-fg">Filters</p>
                  <Button variant="secondary" size="sm" onClick={() => setShowFilters(false)}>Done</Button>
                </div>
              )}
            >
              <div className="px-2 pb-4 space-y-3">
                {mentionSlider}
                <div role="listbox" aria-label="Entity types" aria-multiselectable="true">
                  <p className="px-3 pb-1 text-cap text-fg-muted">Types</p>
                  {selectAllTypes}
                  {typeOptions}
                </div>
                {availableDocs.length > 0 && (
                  <div role="listbox" aria-label="Document filter" aria-multiselectable="true">
                    <div className="flex items-center justify-between gap-2 px-3 pb-1">
                      <p className="text-cap text-fg-muted">Documents</p>
                      {selectedDocs.size > 0 && (
                        <Button variant="ghost" size="sm" onClick={() => { onDocFilterChange?.(new Set()); }}>
                          Clear ({selectedDocs.size})
                        </Button>
                      )}
                    </div>
                    {docOptions}
                  </div>
                )}
              </div>
            </BottomSheet>
          )}

          <span className="shrink-0">
            <DropdownMenu
              trigger={
                <IconButton icon={MoreHorizontal} label="More graph actions" />
              }
              panelClassName="w-56"
            >
              {(close) => (
                <div className="py-0.5">
                  <button onClick={() => { onResetLayout(); close(); }} className={`${MENU_ROW} text-fg`}>
                    <Icon icon={RotateCcw} size="sm" className="text-fg-muted" />
                    Re-run layout
                  </button>
                  <button onClick={() => { onReload(); close(); }} disabled={isLoading} className={`${MENU_ROW} text-fg`}>
                    <Icon icon={RefreshCw} size="sm" className={`text-fg-muted ${isLoading ? 'animate-spin' : ''}`} />
                    Reload data
                  </button>
                  {onExport && (
                    <button onClick={() => { onExport?.(); close(); }} className={`${MENU_ROW} text-fg`}>
                      <Icon icon={Download} size="sm" className="text-fg-muted" />
                      Export PNG
                    </button>
                  )}
                  {onInsights && (
                    <button onClick={() => { onInsights?.(); close(); }} disabled={insightsLoading} className={`${MENU_ROW} text-fg`}>
                      <Icon icon={insightsLoading ? Loader2 : Sparkles} size="sm" className={`text-fg-muted ${insightsLoading ? 'animate-spin' : ''}`} />
                      AI Insights
                    </button>
                  )}
                  <div className="border-t border-line my-0.5" />
                  <button onClick={() => { onToggleOrphans(); close(); }} className={`${MENU_ROW} text-fg`}>
                    {showOrphans ? 'Hide orphans' : 'Show orphans'}
                  </button>
                  <button onClick={() => { onToggleSuperseded(); close(); }} className={`${MENU_ROW} text-fg`}>
                    {showSuperseded ? 'Hide superseded' : 'Show superseded'}
                  </button>
                  <div className="border-t border-line my-0.5" />
                  <div className="px-3 py-1.5">
                    <p className="text-cap text-fg-muted mb-1.5">Colour by</p>
                    <div className="flex gap-0.5 p-0.5 rounded-lg bg-surface-2">
                      {(['type', 'community'] as const).map(mode => (
                        <button
                          key={mode}
                          onClick={() => { onColorModeChange(mode); close(); }}
                          aria-pressed={colorMode === mode}
                          className={`active:opacity-70 flex-1 min-h-7 coarse:min-h-11 text-cap font-medium rounded-md transition-colors ${
                            colorMode === mode ? 'bg-surface text-fg shadow-sm' : 'text-fg-2'
                          }`}
                        >{mode === 'type' ? 'Type' : 'Community'}</button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </DropdownMenu>
          </span>
        </>
      ) : (
        /* Desktop: the filters and toggles inline, the one-shot actions behind "..." */
        <>
          {mentionSlider}

          {/* Entity type filter */}
          <div className="relative" ref={typesRef}>
            <button
              onClick={() => setShowTypes(v => !v)}
              aria-haspopup="listbox"
              aria-expanded={showTypes}
              aria-label="Filter by entity type"
              className={filterBtn(showTypes)}
            >
              Types
              {!allActive && <span className="w-1.5 h-1.5 rounded-full bg-fg-2" aria-hidden="true" />}
              <Icon icon={ChevronDown} size="xs" className="text-fg-muted" />
            </button>

            {showTypes && (
              <div
                role="listbox"
                aria-label="Entity types"
                aria-multiselectable="true"
                className={`${popover} left-0 min-w-44`}
              >
                {selectAllTypes}
                <div className="border-t border-line my-1" />
                {typeOptions}
              </div>
            )}
          </div>

          {/* Document filter picker */}
          {availableDocs.length > 0 && (
            <div className="relative" ref={docsRef}>
              <button
                onClick={() => setShowDocs(v => !v)}
                aria-haspopup="listbox"
                aria-expanded={showDocs}
                aria-label="Filter by document"
                className={filterBtn(showDocs)}
              >
                Docs
                {selectedDocs.size > 0 && <span className="w-1.5 h-1.5 rounded-full bg-fg-2" aria-hidden="true" />}
                <Icon icon={ChevronDown} size="xs" className="text-fg-muted" />
              </button>

              {showDocs && (
                <div
                  role="listbox"
                  aria-label="Document filter"
                  aria-multiselectable="true"
                  className={`${popover} left-0 min-w-56 max-w-72`}
                >
                  <div className="flex items-center justify-between gap-2 px-3 min-h-8 border-b border-line mb-1">
                    <span className="text-cap text-fg-muted">Filter by document</span>
                    {selectedDocs.size > 0 && (
                      <Button variant="ghost" size="sm" onClick={() => { onDocFilterChange?.(new Set()); }}>
                        Clear ({selectedDocs.size})
                      </Button>
                    )}
                  </div>
                  <div className="max-h-56 overflow-y-auto">
                    {docOptions}
                  </div>
                </div>
              )}
            </div>
          )}

          <div role="radiogroup" aria-label="Colour by" className="flex items-center gap-1 pl-1">
            <span className="text-cap text-fg-2" aria-hidden="true">Colour</span>
            <div className="flex gap-0.5 p-0.5 rounded-lg bg-surface-2">
              {(['type', 'community'] as const).map(mode => (
                <button
                  key={mode}
                  role="radio"
                  aria-checked={colorMode === mode}
                  onClick={() => onColorModeChange(mode)}
                  className={`active:opacity-70 h-6 px-2 text-cap font-medium rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                    colorMode === mode ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  {mode === 'type' ? 'Type' : 'Community'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            aria-pressed={showOrphans}
            onClick={onToggleOrphans}
            title={showOrphans ? 'Stop highlighting orphan nodes' : 'Highlight orphan/weak nodes'}
            className={toggleChip(showOrphans)}
          >
            Orphans
          </button>

          <button
            type="button"
            aria-pressed={showSuperseded}
            onClick={onToggleSuperseded}
            title={showSuperseded ? 'Superseded entities are shown dimmed; click to hide them' : 'Superseded entities are hidden; click to show them dimmed'}
            className={toggleChip(showSuperseded)}
          >
            Show superseded
          </button>

          <div className="flex items-center gap-1 ml-auto">
            {isLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-fg-muted" aria-label="Loading graph data" />}
            {onInsights && (
              <Button
                variant="ghost"
                size="sm"
                icon={Sparkles}
                loading={insightsLoading}
                onClick={onInsights}
                title="Generate AI insights about this graph"
              >
                Insights
              </Button>
            )}
            <OverflowMenu
              label="knowledge graph"
              icon={MoreHorizontal}
              size="sm"
              panelClassName="w-52"
              actions={[
                { label: 'Re-run layout', icon: RotateCcw, onSelect: onResetLayout },
                { label: 'Reload graph data', icon: RefreshCw, onSelect: onReload, disabled: isLoading },
                ...(onExport ? [{ label: 'Export graph as PNG', icon: Download, onSelect: onExport }] : []),
              ]}
            />
          </div>
        </>
      )}
    </div>
  );
}
