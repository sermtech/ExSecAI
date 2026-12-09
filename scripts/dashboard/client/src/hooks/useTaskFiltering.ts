import { useState, useCallback, useEffect } from 'react';
import { applyFilters, getDefaultFilters, type FilterState } from '../lib/filterEngine';
import type { TaskSummary } from '../lib/types';

const STORAGE_KEY = 'taskFilters';

export function useTaskFiltering(tasks: TaskSummary[]) {
  const [filters, setFilters] = useState<FilterState>(() => {
    // Load from localStorage on mount
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // Validate and merge with defaults
        return {
          ...getDefaultFilters(),
          ...parsed,
        };
      }
    } catch (e) {
      console.error('Failed to load filters from localStorage', e);
    }
    return getDefaultFilters();
  });

  // Save to localStorage whenever filters change
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
    } catch (e) {
      console.error('Failed to save filters to localStorage', e);
    }
  }, [filters]);

  const updateFilters = useCallback((updater: Partial<FilterState>) => {
    setFilters(prev => ({ ...prev, ...updater }));
  }, []);

  const clearFilters = useCallback(() => {
    setFilters(getDefaultFilters());
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(prev => ({
      ...getDefaultFilters(),
      filterLogic: prev.filterLogic, // Preserve AND/OR choice
    }));
  }, []);

  const filteredTasks = applyFilters(tasks, filters);

  return {
    filters,
    updateFilters,
    clearFilters,
    resetFilters,
    filteredTasks,
    isFiltering: filters.enabled,
    filterCount: getActiveFilterCount(filters),
  };
}

function getActiveFilterCount(filters: FilterState): number {
  let count = 0;
  if (filters.statuses.length > 0) count++;
  if (filters.priorities.length > 0) count++;
  if (filters.agents.length > 0) count++;
  if (filters.skills.length > 0) count++;
  if (filters.projects.length > 0) count++;
  if (filters.patterns.length > 0) count++;
  if (filters.searchText.trim().length > 0) count++;
  if (filters.dateMode === 'relative' && filters.dateRelative && filters.dateRelative !== 'all') count++;
  if (filters.dateMode === 'range' && filters.dateRange) count++;
  return count;
}
