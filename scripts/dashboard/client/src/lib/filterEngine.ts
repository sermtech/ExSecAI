import type { TaskSummary } from './types';

export const SUBAGENTS_MIN = 1;
export const SUBAGENTS_MAX = 30;

export interface FilterState {
  statuses: string[];
  priorities: string[];
  agents: string[];
  skills: string[];
  projects: string[];
  patterns: string[];
  maxSubagentsRange: [number, number];
  dateMode: 'relative' | 'range';
  dateRelative?: 'today' | 'last-7d' | 'last-30d' | 'all';
  dateRange?: { from: Date; to: Date };
  searchText: string;
  filterLogic: 'AND' | 'OR';
  enabled: boolean;
}

const DEFAULT_FILTERS: FilterState = {
  statuses: [],
  priorities: [],
  agents: [],
  skills: [],
  projects: [],
  patterns: [],
  maxSubagentsRange: [SUBAGENTS_MIN, SUBAGENTS_MAX],
  dateMode: 'relative',
  dateRelative: 'all',
  searchText: '',
  filterLogic: 'AND',
  enabled: false,
};

export function getDefaultFilters(): FilterState {
  return JSON.parse(JSON.stringify(DEFAULT_FILTERS));
}

function statusMatches(task: TaskSummary, statuses: string[]): boolean | undefined {
  if (statuses.length === 0) return undefined;
  return statuses.includes(task.status);
}

function priorityMatches(task: TaskSummary, priorities: string[]): boolean | undefined {
  if (priorities.length === 0) return undefined;
  return priorities.includes(task.priority);
}

function agentMatches(task: TaskSummary, agents: string[]): boolean | undefined {
  if (agents.length === 0) return undefined;
  if (!task.agent) return false;
  return agents.includes(task.agent);
}

function skillsMatches(task: TaskSummary, skills: string[]): boolean | undefined {
  if (skills.length === 0) return undefined;
  if (!task.skills) return false;
  const taskSkills = task.skills.split(',').map(s => s.trim());
  return skills.some(s => taskSkills.includes(s));
}

function projectMatches(task: TaskSummary, projects: string[]): boolean | undefined {
  if (projects.length === 0) return undefined;
  return projects.includes(task.project);
}

function patternMatches(task: TaskSummary, patterns: string[]): boolean | undefined {
  if (patterns.length === 0) return undefined;
  if (!task.multiAgentPattern) return false;
  return patterns.includes(task.multiAgentPattern);
}

function maxSubagentsMatches(task: TaskSummary, range: [number, number]): boolean | undefined {
  if (range[0] <= SUBAGENTS_MIN && range[1] >= SUBAGENTS_MAX) return undefined;
  if (task.maxSubagents == null) return undefined;
  return task.maxSubagents >= range[0] && task.maxSubagents <= range[1];
}

function dateMatches(
  task: TaskSummary,
  mode: 'relative' | 'range',
  dateRelative?: string,
  dateRange?: { from: Date; to: Date }
): boolean | undefined {
  if (mode === 'relative' && dateRelative === 'all') return undefined;

  const lastRun = task.lastRun ? new Date(task.lastRun) : null;
  if (!lastRun) return false;

  if (mode === 'relative') {
    const now = new Date();
    let cutoffDate: Date;

    switch (dateRelative) {
      case 'today':
        cutoffDate = new Date(now);
        cutoffDate.setHours(0, 0, 0, 0);
        break;
      case 'last-7d':
        cutoffDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'last-30d':
        cutoffDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      default:
        return undefined;
    }

    return lastRun >= cutoffDate;
  } else if (mode === 'range' && dateRange) {
    return lastRun >= dateRange.from && lastRun <= dateRange.to;
  }

  return undefined;
}

function searchMatches(task: TaskSummary, searchText: string): boolean | undefined {
  if (!searchText.trim()) return undefined;

  const query = searchText.toLowerCase();
  const taskName = task.name.toLowerCase();

  return taskName.includes(query);
}

export function applyFilters(tasks: TaskSummary[], filters: FilterState): TaskSummary[] {
  if (!filters.enabled) return tasks;

  const matched = tasks.filter(task => {
    const conditions: boolean[] = [];

    const statusMatch = statusMatches(task, filters.statuses);
    if (statusMatch !== undefined) conditions.push(statusMatch);

    const priorityMatch = priorityMatches(task, filters.priorities);
    if (priorityMatch !== undefined) conditions.push(priorityMatch);

    const agentMatch = agentMatches(task, filters.agents);
    if (agentMatch !== undefined) conditions.push(agentMatch);

    const skillsMatch = skillsMatches(task, filters.skills);
    if (skillsMatch !== undefined) conditions.push(skillsMatch);

    const projectMatch = projectMatches(task, filters.projects);
    if (projectMatch !== undefined) conditions.push(projectMatch);

    const patternMatch = patternMatches(task, filters.patterns);
    if (patternMatch !== undefined) conditions.push(patternMatch);

    const subagentMatch = maxSubagentsMatches(task, filters.maxSubagentsRange);
    if (subagentMatch !== undefined) conditions.push(subagentMatch);

    const dateMatch = dateMatches(
      task,
      filters.dateMode,
      filters.dateRelative,
      filters.dateRange
    );
    if (dateMatch !== undefined) conditions.push(dateMatch);

    const textMatch = searchMatches(task, filters.searchText);
    if (textMatch !== undefined) conditions.push(textMatch);

    // No filters applied = show all
    if (conditions.length === 0) return true;

    // Apply logic
    return filters.filterLogic === 'AND'
      ? conditions.every(c => c)
      : conditions.some(c => c);
  });

  return matched;
}

export function extractUnique(tasks: TaskSummary[], field: keyof TaskSummary): string[] {
  const values = new Set<string>();

  for (const task of tasks) {
    const val = task[field];
    if (val && typeof val === 'string') {
      if (field === 'skills') {
        // Split comma-separated values
        val.split(',').forEach(s => values.add(s.trim()));
      } else {
        values.add(val);
      }
    }
  }

  return Array.from(values).sort();
}
