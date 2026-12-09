import type { MemoryFile } from '../../lib/types';

/** The pseudo-file that edits the global Ralph guardrails beside the memory files. */
export const GLOBAL_GUARDRAILS_TAB = '__global_guardrails__';
/** localStorage key holding the Files view's open tab (a file name or the guardrails key). */
export const MEMORY_ACTIVE_TAB_KEY = 'memory.activeTab';

const FILE_DESCRIPTIONS: Record<string, string> = {
  [GLOBAL_GUARDRAILS_TAB]: 'Rules injected into every Ralph loop run, regardless of workflow or project.',
  'core.md': 'User profile, preferences, and weekly routines',
  'SOUL.md': 'Agent personality, values, and behavior principles',
  'knowledge/learnings.md': 'Accumulated operational learnings from agent sessions',
  'knowledge/personal/learnings.md': 'Personal observations about the user from agent reflections',
  'system-overview.md': 'System architecture overview',
  'contacts.csv': 'Contact directory (CSV format)',
  'subagent-registry.json': 'Active subagent tracking',
  'daily_cost.json': 'Daily cost tracking data',
  'events.jsonl': 'Audit event log',
};

const SYSTEM_NAMES = new Set(['subagent-registry.json', 'daily_cost.json', 'events.jsonl']);

export function getDescription(name: string): string {
  if (FILE_DESCRIPTIONS[name]) return FILE_DESCRIPTIONS[name];
  const dailyMatch = name.match(/^daily\/(\d{4}-\d{2}-\d{2})\.md$/);
  if (dailyMatch) return `Daily summary for ${dailyMatch[1]}`;
  return '';
}

export type FileGroupLabel = 'Core' | 'System' | 'Daily';

/** Which tab group a memory file belongs to. Anything unrecognised is Core. */
export function fileGroupOf(name: string): FileGroupLabel {
  if (SYSTEM_NAMES.has(name)) return 'System';
  if (name.startsWith('daily/')) return 'Daily';
  return 'Core';
}

export type FileGroup = { label: FileGroupLabel; files: MemoryFile[] };

export function groupFiles(files: MemoryFile[]): FileGroup[] {
  const by: Record<FileGroupLabel, MemoryFile[]> = { Core: [], System: [], Daily: [] };
  for (const f of files) by[fileGroupOf(f.name)].push(f);
  return (['Core', 'System', 'Daily'] as const)
    .filter(label => by[label].length > 0)
    .map(label => ({ label, files: by[label] }));
}

/** The short name a tab shows: no `daily/` or `knowledge/` prefix. */
export function shortName(name: string): string {
  return name.replace(/^daily\//, '').replace(/^knowledge\//, '');
}
