import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, RotateCcw, Filter } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { SearchBox } from './filters/SearchBox';
import { CheckboxFilter } from './filters/CheckboxFilter';
import { DateFilter } from './filters/DateFilter';
import { extractUnique, SUBAGENTS_MIN, SUBAGENTS_MAX } from '../lib/filterEngine';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';
import { Input } from './ui/Field';
import { TouchCheckbox } from './ui/TouchCheckbox';
import type { TaskSummary } from '../lib/types';
import type { FilterState } from '../lib/filterEngine';

function clampSubagents(raw: string, fallback: number): number {
  return Math.max(SUBAGENTS_MIN, Math.min(SUBAGENTS_MAX, parseInt(raw) || fallback));
}


function SubagentsRangeInput({ range, onRangeChange }: {
  range: [number, number];
  onRangeChange: (range: [number, number]) => void;
}) {
  const isDefault = range[0] <= SUBAGENTS_MIN && range[1] >= SUBAGENTS_MAX;

  const updateRange = (lo: number, hi: number) => {
    // Auto-swap if user enters inverted range
    onRangeChange(lo <= hi ? [lo, hi] : [hi, lo]);
  };

  return (
    <div className="pt-3 border-t border-line">
      <span className="text-cap font-medium text-fg-2 block mb-2">
        Max Subagents
      </span>
      <div className="flex items-center gap-2">
        <div className="w-16">
          <Input
            type="number"
            aria-label="Minimum subagents"
            min={SUBAGENTS_MIN}
            max={SUBAGENTS_MAX}
            value={range[0]}
            onChange={e => updateRange(clampSubagents(e.target.value, SUBAGENTS_MIN), range[1])}
            className="text-center"
          />
        </div>
        <span className="text-cap text-fg-muted">to</span>
        <div className="w-16">
          <Input
            type="number"
            aria-label="Maximum subagents"
            min={SUBAGENTS_MIN}
            max={SUBAGENTS_MAX}
            value={range[1]}
            onChange={e => updateRange(range[0], clampSubagents(e.target.value, SUBAGENTS_MAX))}
            className="text-center"
          />
        </div>
        {!isDefault && (
          <IconButton icon={RotateCcw} size="sm" label="Reset subagent range" onClick={() => onRangeChange([SUBAGENTS_MIN, SUBAGENTS_MAX])} />
        )}
      </div>
    </div>
  );
}

interface FilterModalProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: TaskSummary[];
  filters: FilterState;
  filterCount: number;
  onUpdateFilters: (updater: Partial<FilterState>) => void;
  onClearFilters: () => void;
}

export function FilterModal({
  isOpen,
  onClose,
  tasks,
  filters,
  filterCount,
  onUpdateFilters,
  onClearFilters,
}: FilterModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  // Extract unique values for dropdown filters
  const uniqueStatuses = extractUnique(tasks, 'status');
  const uniquePriorities = extractUnique(tasks, 'priority');
  const uniqueAgents = extractUnique(tasks, 'agent');
  const uniqueSkills = extractUnique(tasks, 'skills');
  const uniqueProjects = extractUnique(tasks, 'project');
  const uniquePatterns = extractUnique(tasks, 'multiAgentPattern');

  useFocusTrap(dialogRef, isOpen);

  // Close on Escape key
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      document.addEventListener('keydown', handleEsc);
      return () => document.removeEventListener('keydown', handleEsc);
    }
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-start justify-center pt-[10dvh]">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-scrim backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Modal */}
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="filter-modal-title" className="relative w-full max-w-md mx-4 bg-surface border border-line-strong rounded-xl shadow-lg max-h-[75dvh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-line flex-shrink-0">
          <div className="flex items-center gap-2">
            <Icon icon={Filter} className="text-fg-muted" />
            <h2 id="filter-modal-title" className="text-note font-semibold text-fg">
              Filter Tasks
            </h2>
            {filterCount > 0 && (
              <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-surface-2 text-fg font-mono text-cap">
                {filterCount} active
              </span>
            )}
          </div>
          <IconButton icon={X} size="sm" label="Close filters" onClick={onClose} />
        </div>

        {/* Content - scrollable */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Master enable/disable */}
          <label className="flex items-center gap-2 cursor-pointer pb-3 border-b border-line min-h-8 coarse:min-h-11">
            <TouchCheckbox
              checked={filters.enabled}
              onChange={enabled => onUpdateFilters({ enabled })}
            />
            <span className="text-body font-medium text-fg-2">
              Enable Filters
            </span>
          </label>

          {/* Only show filters if enabled */}
          {filters.enabled && (
            <>
              {/* Search */}
              <SearchBox
                value={filters.searchText}
                onChange={text => onUpdateFilters({ searchText: text })}
              />

              {/* Two-column grid for checkbox filters */}
              <div className="grid grid-cols-2 gap-4">
                {/* Status */}
                <CheckboxFilter
                  label="Status"
                  options={uniqueStatuses}
                  selected={filters.statuses}
                  onChange={statuses => onUpdateFilters({ statuses })}
                />

                {/* Priority */}
                <CheckboxFilter
                  label="Priority"
                  options={uniquePriorities}
                  selected={filters.priorities}
                  onChange={priorities => onUpdateFilters({ priorities })}
                />

                {/* Project */}
                <CheckboxFilter
                  label="Project"
                  options={uniqueProjects}
                  selected={filters.projects}
                  onChange={projects => onUpdateFilters({ projects })}
                />

                {/* Agent */}
                <CheckboxFilter
                  label="Agent"
                  options={uniqueAgents}
                  selected={filters.agents}
                  onChange={agents => onUpdateFilters({ agents })}
                />

                {/* Skills */}
                <CheckboxFilter
                  label="Skills"
                  options={uniqueSkills}
                  selected={filters.skills}
                  onChange={skills => onUpdateFilters({ skills })}
                />

                {/* Pattern */}
                <CheckboxFilter
                  label="Pattern"
                  options={uniquePatterns}
                  selected={filters.patterns}
                  onChange={patterns => onUpdateFilters({ patterns })}
                />
              </div>

              {/* Date */}
              <DateFilter
                mode={filters.dateMode}
                relativeValue={filters.dateRelative}
                rangeValue={filters.dateRange}
                onModeChange={mode => onUpdateFilters({ dateMode: mode })}
                onRelativeChange={value => onUpdateFilters({ dateRelative: value })}
                onRangeChange={value => onUpdateFilters({ dateRange: value })}
              />

              {/* Max Subagents Range */}
              <SubagentsRangeInput
                range={filters.maxSubagentsRange}
                onRangeChange={range => onUpdateFilters({ maxSubagentsRange: range })}
              />

              {/* Filter Logic Toggle */}
              <div className="pt-3 border-t border-line">
                <span className="text-cap font-medium text-fg-2 block mb-2">
                  Match Logic
                </span>
                <div className="flex gap-2">
                  <Button
                    variant={filters.filterLogic === 'AND' ? 'primary' : 'secondary'}
                    aria-pressed={filters.filterLogic === 'AND'}
                    onClick={() => onUpdateFilters({ filterLogic: 'AND' })}
                    className="flex-1"
                  >
                    AND (Match All)
                  </Button>
                  <Button
                    variant={filters.filterLogic === 'OR' ? 'primary' : 'secondary'}
                    aria-pressed={filters.filterLogic === 'OR'}
                    onClick={() => onUpdateFilters({ filterLogic: 'OR' })}
                    className="flex-1"
                  >
                    OR (Match Any)
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-4 border-t border-line flex-shrink-0">
          {filterCount > 0 ? (
            <Button variant="danger" icon={RotateCcw} onClick={onClearFilters}>Clear All</Button>
          ) : (
            <div />
          )}
          <Button variant="primary" onClick={onClose}>Done</Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
