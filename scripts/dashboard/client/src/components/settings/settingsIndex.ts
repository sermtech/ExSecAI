/**
 * The Settings page's map: its sections, the nav groups they sit in, and every
 * setting the search box can find.
 *
 * ONE definition, read by the section nav (desktop), the grouped list (phone),
 * the deep link `/settings?section=<id>` and the search. Section ids are a
 * public contract: the /more page and the status panel link to them, so rename
 * one only together with its callers.
 *
 * Every non-voice entry's `id` is the `data-setting` of a block its section
 * renders; `settingsIndex.test.tsx` renders each section and fails when the two
 * disagree, which is what keeps search from drifting away from the page. Voice
 * settings are NOT copied here: they come from voice/voiceSettingsIndex.ts, the
 * panel's own map, and a result opens the Voice panel on that setting.
 */
import { VOICE_DISCLOSURES, VOICE_GROUPS, VOICE_SETTINGS } from '../voice/voiceSettingsIndex';

export type SettingsSectionId =
  | 'appearance' | 'navigation' | 'home' | 'chat' | 'models' | 'context' | 'budget' | 'evaluation'
  | 'voice' | 'factory' | 'telegram' | 'whatsapp'
  | 'agent-wake' | 'subagents' | 'knowledge-graph' | 'self-evolution' | 'logs';

export interface SettingsSectionDef {
  id: SettingsSectionId;
  /** The nav label and the section's heading. */
  label: string;
}

export interface SettingsNavGroup {
  /** Nav heading; null for an entry that stands alone (System logs). */
  title: string | null;
  sections: SettingsSectionDef[];
}

/** Nav order. On desktop the content pane shows a whole group at a time. */
export const SETTINGS_NAV: SettingsNavGroup[] = [
  {
    title: 'General',
    sections: [
      { id: 'appearance', label: 'Appearance' },
      { id: 'navigation', label: 'Sidebar' },
      { id: 'home', label: 'Home' },
      { id: 'chat', label: 'Chat' },
      { id: 'models', label: 'Models and reasoning' },
      { id: 'context', label: 'Context and memory' },
      { id: 'budget', label: 'Budget and operations' },
      { id: 'evaluation', label: 'Evaluation' },
    ],
  },
  { title: 'Voice and devices', sections: [{ id: 'voice', label: 'Voice' }] },
  { title: 'Task factory', sections: [{ id: 'factory', label: 'Pipeline and roles' }] },
  {
    title: 'Channels',
    sections: [
      { id: 'telegram', label: 'Telegram' },
      { id: 'whatsapp', label: 'WhatsApp' },
    ],
  },
  {
    title: 'Agents and tools',
    sections: [
      { id: 'agent-wake', label: 'Agent wake-ups' },
      { id: 'subagents', label: 'Subagent spawning' },
      { id: 'knowledge-graph', label: 'Knowledge graph' },
      { id: 'self-evolution', label: 'Self-evolution' },
    ],
  },
  { title: null, sections: [{ id: 'logs', label: 'System logs' }] },
];

export const SETTINGS_SECTIONS: SettingsSectionDef[] = SETTINGS_NAV.flatMap((g) => g.sections);

export function isSettingsSectionId(v: string | null): v is SettingsSectionId {
  return !!v && SETTINGS_SECTIONS.some((s) => s.id === v);
}

export function sectionLabel(id: SettingsSectionId): string {
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.label ?? id;
}

/** The nav group holding a section (desktop renders the whole group). */
export function groupOf(id: SettingsSectionId): SettingsNavGroup {
  return SETTINGS_NAV.find((g) => g.sections.some((s) => s.id === id)) ?? SETTINGS_NAV[0];
}

export interface SettingsEntry {
  /** `data-setting` on the rendered block (or a voice setting id). */
  id: string;
  label: string;
  section: SettingsSectionId;
  /** Former names and the names of controls inside the block. Searchable. */
  was?: string[];
  /** Set for a Voice panel setting: where it lives inside the panel. */
  voiceGroup?: string;
}

export const SETTINGS_ENTRIES: SettingsEntry[] = [
  // Appearance
  { id: 'theme', label: 'Theme', section: 'appearance', was: ['Color scheme', 'Colour', 'Dark', 'Light', 'Midnight', 'Paper'] },
  // Sidebar (section id `navigation`)
  { id: 'sidebarMenu', label: 'In the menu', section: 'navigation', was: ['Navigation', 'Sidebar pages', 'Sidebar order', 'Reorder pages', 'Move to grid'] },
  { id: 'sidebarGrid', label: 'In the grid', section: 'navigation', was: ['Move to menu', 'Icon grid', 'Customize sidebar'] },
  { id: 'hiddenPages', label: 'Hidden pages', section: 'navigation', was: ['Hide pages', 'Show pages', 'Only in More'] },
  { id: 'sidebarWorkspaces', label: 'Workspaces in the sidebar', section: 'navigation', was: ['Show workspaces', 'Show up to', 'Reset divider'] },
  // Home (the "Today" page)
  { id: 'homePage', label: 'Home page', section: 'home', was: [
    'Today', 'Morning read', 'Google refresh time', 'Accounts', 'Weather', 'Location', 'Units',
    'Task lists', 'Overdue tasks', 'Tasks with no due date', 'Todos', 'Manager CLI', 'Panels', 'Rows per panel', 'Customize',
  ] },
  // Chat (what a new chat shows)
  { id: 'chatVerses', label: 'Bible verse in new chats', section: 'chat', was: [
    'Verse', 'Scripture', 'Proverbs', 'Ecclesiastes', 'Psalms', 'Books', 'Translation', 'BSB', 'KJV', 'WEB', 'Empty chat',
  ] },
  { id: 'terminalAutoResume', label: 'Resume terminals after a restart', section: 'chat', was: [
    'Terminal', 'Auto-resume', 'Autoresume', 'Stopped terminal', 'Reboot', 'Claude Code', 'Resume Claude',
  ] },
  // Models and reasoning
  { id: 'defaultModel', label: 'Default model', section: 'models', was: ['Default LLM Model', 'Refresh model list', 'Pi SDK default'] },
  { id: 'claudeCodeModel', label: 'Claude Code default', section: 'models', was: ['Claude Code default model', 'sonnet', 'opus', 'haiku'] },
  { id: 'chatHarness', label: 'Default harness for new chats', section: 'models', was: ['chat_backend', 'Default backend', 'Chat backend', 'Pi', 'Claude Code'] },
  { id: 'thinkingLevel', label: 'Thinking level', section: 'models', was: ['Reasoning effort'] },
  { id: 'fastMode', label: 'Fast mode', section: 'models', was: ['Brief answers'] },
  { id: 'compaction', label: 'Context compaction', section: 'models', was: ['Compact at % of context window', 'Keep recent tokens after compaction'] },
  // Context and memory
  { id: 'chatActivity', label: 'Save chat activity', section: 'context', was: ['Thinking', 'Tool calls', 'Tool output'] },
  { id: 'insightsPerPrompt', label: 'Insights per prompt', section: 'context', was: ['insight_injection_max_results', 'Insight injection'] },
  { id: 'contextProfiles', label: 'Context profiles', section: 'context', was: ['Full profile', 'Light profile', 'None profile', 'Default profile per session type'] },
  { id: 'memorySync', label: 'Memory and indexing', section: 'context', was: ['Auto-sync', 'Sync now', 'Watcher', 'Files indexed'] },
  // Budget and operations
  { id: 'dailyBudget', label: 'Daily cost budget', section: 'budget', was: ['Budget amount', 'Spend limit'] },
  { id: 'heartbeat', label: 'Heartbeat', section: 'budget', was: ['Check every', 'Active hours', 'Active days'] },
  { id: 'advanced', label: 'Advanced', section: 'budget', was: [
    'Limit parallel tasks', 'Parallel workspace threads', 'Parallel agent chats', 'Per-task lock TTL',
    'Multi-agent auto-detection', 'Hierarchical planning default', 'Evaluate medium priority',
    'Post-task memory flush', 'Agent skill auto-install', 'Concurrency',
  ] },
  // Evaluation
  { id: 'evaluationPriority', label: 'Evaluation by priority', section: 'evaluation', was: ['High priority', 'Medium priority', 'Low priority'] },
  { id: 'skipKeywords', label: 'Skip evaluation keywords', section: 'evaluation' },
  // Task factory
  { id: 'corePipeline', label: 'Core pipeline', section: 'factory', was: [
    'Task evaluation', 'Pre-execution planning', 'Multi-agent context injection', 'Auto-decompose tasks',
    'Mid-task checkpoints', 'Mid-execution steering',
  ] },
  { id: 'modelPerRole', label: 'Model per role', section: 'factory', was: ['Orchestrator', 'Planner', 'Worker', 'Validator', 'Evaluator model'] },
  { id: 'intelligence', label: 'Intelligence', section: 'factory', was: ['Skill learning', 'Mission progress UI'] },
  // Telegram
  { id: 'telegramBot', label: 'Telegram bot token', section: 'telegram', was: ['Bot token', 'BotFather', 'Test connection', 'Typing indicator'] },
  { id: 'telegramUsers', label: 'Telegram allowed user IDs', section: 'telegram', was: ['Allowed users', 'DMs'] },
  { id: 'telegramGroups', label: 'Telegram group chats', section: 'telegram', was: ['Groups', '@mention'] },
  // WhatsApp
  { id: 'whatsappAccess', label: 'WhatsApp agent access', section: 'whatsapp', was: ['Let the agent read my WhatsApp', 'Let the agent send WhatsApp messages', 'Send rate limit'] },
  { id: 'whatsappSession', label: 'WhatsApp session path', section: 'whatsapp', was: ['Link device', 'Pair', 'QR code', 'Typing indicator'] },
  { id: 'whatsappNumbers', label: 'WhatsApp allowed phone numbers', section: 'whatsapp' },
  { id: 'whatsappGroups', label: 'WhatsApp group chats', section: 'whatsapp', was: ['Group JID'] },
  { id: 'whatsappNotifications', label: 'WhatsApp outbound notifications', section: 'whatsapp', was: ['Default chat ID', 'Notify on task complete', 'Notify on task failure', 'Priority filter'] },
  // Agents and tools
  { id: 'agentWake', label: 'Agent wake-ups', section: 'agent-wake', was: ['Pause agents', 'Pause all agents', 'Resume all agents', 'Play', 'Pause', 'Schedule', 'Deadlines', 'Email wake-up', 'Wake up'] },
  { id: 'subagents', label: 'Subagent spawning', section: 'subagents', was: ['Environments', 'Max subagents', 'Max steps', 'Max depth', 'Use parent model', 'Timeout'] },
  { id: 'knowledgeGraph', label: 'Knowledge graph', section: 'knowledge-graph', was: ['Auto-inject graph context', 'Graph tools', 'LLM enrichment', 'Extraction on sync'] },
  { id: 'selfEvolution', label: 'Self-evolution', section: 'self-evolution', was: [
    'Auto-inject insights', 'Insight tools', 'Reflection contexts', 'User learning', 'Max insights',
    'Max insight age', 'Injection max chars', 'Reflection timeout', 'Reflect min priority',
  ] },
  // System logs
  { id: 'logs', label: 'System logs', section: 'logs', was: ['Supervisor log', 'Task log'] },
];

const VOICE_ENTRIES: SettingsEntry[] = VOICE_SETTINGS.map((v) => ({
  id: v.id,
  label: v.label,
  section: 'voice',
  // A setting inside a fold is also found by the fold's title (SET-14).
  was: v.disclosure ? [...(v.was ?? []), VOICE_DISCLOSURES[v.disclosure]] : v.was,
  voiceGroup: VOICE_GROUPS.find((g) => g.id === v.group)?.title,
}));

/** Labels first, then former names; case-insensitive substring match. */
export function searchSettings(query: string): SettingsEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const all = [...SETTINGS_ENTRIES, ...VOICE_ENTRIES];
  const byLabel = all.filter((e) => e.label.toLowerCase().includes(q));
  const byWas = all.filter((e) => !byLabel.includes(e) && e.was?.some((w) => w.toLowerCase().includes(q)));
  return [...byLabel, ...byWas];
}
