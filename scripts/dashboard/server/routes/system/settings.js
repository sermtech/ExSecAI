import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../../../../core/file-ops.js';
import { DEFAULT_SETTINGS } from '../../../../core/default-settings.js';
import { isSafeEditorCommand } from './workspaces.js';
import { CHAT_BACKENDS } from '../../lib/chat-backends.js';
import { SAVE_LEVELS } from '../../../../core/agent-activity.js';
// Pure, and its only import is chat-backends.js, so this stays cheap to load --
// the reason chat-settings.js is deliberately NOT imported here.
import { validateVisionConfig } from '../../lib/vision-config.js';
import { validateHomeSettings } from '../../lib/home-settings.js';
import { verseInputError } from '../../lib/bible-verses.js';
export { DEFAULT_SETTINGS } from '../../../../core/default-settings.js';

const FIELD_VALIDATORS = {
  // Persisting an unrecognised chat_backend is silent breakage, not a soft failure:
  // agent-chat.js:575 coerces anything but 'claude-code' to 'pi', so the app keeps
  // running the old lane while the stored value says otherwise. The names come from
  // the shared list so this and chat-settings.js cannot drift into disagreeing.
  chat_backend:                          { type: 'enum', values: CHAT_BACKENDS },
  chat_claude_model:                     { type: 'string_or_null' },
  // Which harness + model READ a screen frame for Live Assist, independent of
  // the model that reasons about it. A plain 'object' rule would let an unknown
  // harness persist -- the chat_backend failure mode described above -- so this
  // delegates to the same pure validator the resolver uses.
  live_assist_vision:                    { type: 'vision_config' },
  // The every-surface vision stage (chat, workspace, Live Assist). Outranks
  // live_assist_vision per field; that key stays supported for existing roots.
  screen_vision:                         { type: 'vision_config' },
  // Ceiling on a WHOLE Live Assist chunk: the vision read plus the reasoning
  // turn it feeds. Was a hardcoded 90s -- a hosted-model number that killed a
  // local 9B mid-answer at 139.8s on this box.
  live_assist_chunk_timeout_ms:          { type: 'number', min: 10000, max: 1800000 },
  location_enabled:                      { type: 'boolean' },
  daily_cost_budget_usd:                 { type: 'number', positive: true },
  // NOT `positive: true` -- 0 is the legal value meaning "no ceiling", and it is
  // the default. `min: 0` rather than nothing, because an UNLISTED key persists
  // unchecked here and a negative budget would make `checkBudget`'s `budget > 0`
  // test silently false, i.e. the same inert brake with a number in it.
  workflow_budget_usd:                   { type: 'number', min: 0 },
  daily_cost_budget_enabled:             { type: 'boolean' },
  max_concurrent_tasks:                  { type: 'number', min: 1 },
  max_concurrent_tasks_enabled:          { type: 'boolean' },
  // Read as `=== true` by index.js#capabilityRegistry confirmRequired.
  gm_confirm_cards:                      { type: 'boolean' },
  // GLOBAL cap on simultaneously-running worktree threads, across every
  // workspace -- read by ThreadManager._maxParallel(). It had no entry here for
  // the same reason it had no UI: nothing ever asked it to. Unlisted keys
  // persist UNCHECKED (this loop walks the validators, not the body), and
  // `_maxParallel()` feeds `worktreeRunning < cap`, so a non-number cap makes
  // that false forever and EVERY worktree thread queues with none starting --
  // the chat_backend silent-breakage shape described at the top of this file.
  // Ceiling of 20 matches subagents_max: each thread costs a live agent session
  // AND a git worktree, so an unbounded cap is not a capability anyone wants.
  max_parallel_threads:                  { type: 'number', min: 1, max: 20 },
  // GLOBAL cap on workspace agent chats running a turn at once
  // (WorkspaceAgentManager._maxParallelChats, read per call). Same scar as the
  // entry above: it feeds `running >= cap`, so a non-number would hold every
  // chat's prompt forever. INTEGER because it is compared with a turn count; 16
  // because every running chat is a live agent session (a Pi session in this
  // process, or a claude child), and idle runtimes are kept up to twice it.
  max_parallel_chats:                    { type: 'number', integer: true, min: 1, max: 16 },
  lock_ttl_seconds:                      { type: 'number', positive: true },
  enable_multiagent_autodetect:          { type: 'boolean' },
  enable_hierarchical_planning_default:  { type: 'boolean' },
  enable_evaluation_medium_priority:     { type: 'boolean' },
  evaluation_skip_keywords:              { type: 'array' },
  enable_memory_flush:                   { type: 'boolean' },
  enable_agent_skill_autoinstall:        { type: 'boolean' },
  // Audio feedback chime on chat reply finish (server-wide, default ON).
  chime_on_finish_enabled:               { type: 'boolean' },
  default_model:                         { type: 'string_or_null' },
  chat_model_override:                   { type: 'string_or_null' },
  compaction_enabled:                    { type: 'boolean' },
  compaction_threshold_pct:              { type: 'number', min: 50 },
  compaction_keep_recent_tokens:         { type: 'number', positive: true },
  context_profiles:                      { type: 'object' },
  context_defaults:                      { type: 'object' },
  // Memory index sync (auto_sync toggle, etc.)
  memory_index:                          { type: 'object' },
  // Both gates are read as `=== true`, so a malformed value fails SAFE but
  // fails SILENTLY: the owner sets it, the UI echoes it back, and nothing
  // works. Refusing the write surfaces the mistake where it was made.
  whatsapp_tools:                        { type: 'whatsapp_tools' },
  // Subagent Spawning
  subagents_enabled:                     { type: 'boolean' },
  subagents_in_tasks:                    { type: 'boolean' },
  subagents_in_chat:                     { type: 'boolean' },
  subagents_in_ralph:                    { type: 'boolean' },
  subagents_in_council:                  { type: 'boolean' },
  subagents_max:                         { type: 'number', min: 1, max: 20 },
  subagents_max_steps:                   { type: 'number', min: 1, max: 100 },
  subagents_use_parent_model:            { type: 'boolean' },
  subagents_timeout_minutes:             { type: 'number', min: 1, max: 120 },
  // Factory AI Missions
  factory_enable_auto_decompose:          { type: 'boolean' },
  factory_enable_pre_execution_planning:  { type: 'boolean' },
  factory_enable_multiagent_injection:    { type: 'boolean' },
  factory_enable_evaluation:              { type: 'boolean' },
  factory_enable_model_per_role:          { type: 'boolean' },
  factory_orchestrator_model:             { type: 'string_or_null' },
  factory_worker_model:                   { type: 'string_or_null' },
  factory_validator_model:                { type: 'string_or_null' },
  factory_enable_skill_extraction:        { type: 'boolean' },
  factory_enable_checkpoints:             { type: 'boolean' },
  factory_enable_steering:                { type: 'boolean' },
  factory_enable_progress_ui:             { type: 'boolean' },
  // editor_command: the command used by the open-in-editor route.
  // Must not contain shell metacharacters (blocks cmd /c chaining injection).
  // null resets to the default ('code'). Non-string non-null values rejected.
  editor_command:                         { type: 'editor_command' },
  // Nav pages hidden from the sidebar/palette (route paths); nav-only hiding.
  hidden_pages:                           { type: 'array' },
  prompt_run_target:                      { type: 'enum', values: ['current', 'general', 'new'] },
  // Whether a stopped terminal restarts itself (and re-opens its agent) once it is on screen.
  // Read per request by TerminalSessionManager; an unknown value would silently read as off.
  terminal_auto_resume:                   { type: 'enum', values: ['off', 'visible'] },
  // The chat panel's Projects > Chats left pane, per panel mode. Had NO entry
  // here until 2026-09-27 (recorded as a standing gap in
  // components/chat/AGENTS.md) -- an unlisted key persists UNCHECKED, the
  // chat_backend silent-breakage shape at the top of this file.
  chat_panes:                             { type: 'chat_panes' },
  // The navigator's detail level (compact/standard/detailed) + focus toggle,
  // per panel mode (docked/floating/fullscreen/phone), plus the shared
  // manually-collapsed project set. See validateChatNav below.
  chat_nav:                               { type: 'chat_nav' },
  // The chat panel's open agent tabs, ONE set shared by every device and
  // browser (main is implicit; the terminal tab is never saved). Adopted by
  // every browser on load, so a malformed set must be refused here.
  chat_tabs:                              { type: 'chat_tabs' },
  // What of an agent's activity is saved with each reply (docs/plans/2026-09-28-agent-activity.md).
  chat_activity_save:                     { type: 'enum', values: SAVE_LEVELS },
  // The desktop sidebar's layout (menu rows vs icon grid, the Workspaces pane),
  // ONE layout for every device. The client owns the default and the page list,
  // so absent or null means its default layout; this checks SHAPE only.
  sidebar_layout:                         { type: 'sidebar_layout' },
  // The Home "Today" page (docs/plans/2026-10-28-home-today.md): morning read
  // time, accounts, weather, task filters, todo CLI, panels. The rules live in
  // lib/home-settings.js, which home-service.js resolves with -- one definition.
  home:                                   { type: 'home_settings' },
  // A new chat's random Bible verse: { enabled, books, translation }. Books and
  // translations are checked by lib/bible-verses.js#verseInputError, the same
  // rule GET /api/verses/random applies -- one definition.
  chat_verses:                            { type: 'chat_verses' },
};

export const MAX_SIDEBAR_MENU = 40;

/**
 * `sidebar_layout` -- `{ menu: string[], workspaces: { show, max, split } }`
 * (docs/plans/2026-10-27-sidebar-chat-revision-plan.md). `menu` is the ordered
 * menu rows; every other visible page is a grid tile, and `hidden_pages` stays
 * the one hide list. Routes are checked as in-app paths only: the page list is
 * the client's (`lib/nav-groups.ts`), which drops a route it does not know.
 * `split` is the Pages pane's share of the sidebar, null for the default.
 */
function validateSidebarLayout(val) {
  if (val === null) return null;
  if (typeof val !== 'object' || Array.isArray(val)) return 'sidebar_layout must be an object or null';
  if (!Array.isArray(val.menu)) return 'sidebar_layout.menu must be an array';
  if (val.menu.length > MAX_SIDEBAR_MENU) return `sidebar_layout.menu holds at most ${MAX_SIDEBAR_MENU} routes`;
  const seen = new Set();
  for (const [i, route] of val.menu.entries()) {
    if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) {
      return `sidebar_layout.menu[${i}] must be a route starting with "/"`;
    }
    if (seen.has(route)) return `sidebar_layout.menu has a duplicate route "${route}"`;
    seen.add(route);
  }
  const ws = val.workspaces;
  if (typeof ws !== 'object' || ws === null || Array.isArray(ws)) return 'sidebar_layout.workspaces must be an object';
  if (typeof ws.show !== 'boolean') return 'sidebar_layout.workspaces.show must be a boolean';
  if (!Number.isInteger(ws.max) || ws.max < 3 || ws.max > 15) return 'sidebar_layout.workspaces.max must be an integer from 3 to 15';
  if (ws.split !== null && (typeof ws.split !== 'number' || !(ws.split >= 0.05 && ws.split <= 0.95))) {
    return 'sidebar_layout.workspaces.split must be null or a number from 0.05 to 0.95';
  }
  return null;
}

const CHAT_PANE_MODES = ['docked', 'floating', 'fullscreen'];
const CHAT_PANE_RIGHT_TABS = ['files', 'changes', 'agents', 'subagents'];

function validateChatPanes(val) {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return 'chat_panes must be an object';
  for (const [mode, patch] of Object.entries(val)) {
    if (!CHAT_PANE_MODES.includes(mode)) return `chat_panes has an unknown mode "${mode}"`;
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return `chat_panes.${mode} must be an object`;
    if (patch.leftOpen !== undefined && typeof patch.leftOpen !== 'boolean') return `chat_panes.${mode}.leftOpen must be a boolean`;
    if (patch.rightOpen !== undefined && typeof patch.rightOpen !== 'boolean') return `chat_panes.${mode}.rightOpen must be a boolean`;
    if (patch.leftWidth !== undefined && typeof patch.leftWidth !== 'number') return `chat_panes.${mode}.leftWidth must be a number`;
    if (patch.rightWidth !== undefined && typeof patch.rightWidth !== 'number') return `chat_panes.${mode}.rightWidth must be a number`;
    if (patch.rightTab !== undefined && !CHAT_PANE_RIGHT_TABS.includes(patch.rightTab)) {
      return `chat_panes.${mode}.rightTab must be one of ${CHAT_PANE_RIGHT_TABS.map((t) => `"${t}"`).join(' or ')}`;
    }
  }
  return null;
}

const CHAT_NAV_MODES = ['docked', 'floating', 'fullscreen', 'phone'];
const CHAT_NAV_DETAILS = ['compact', 'standard', 'detailed'];
/** The side panel's tabs; mirrors client components/chat/nav/scope-model.ts NAV_SCOPES. */
const CHAT_NAV_SCOPES = ['chats', 'agents', 'rooms', 'workspaces'];
const MAX_CHAT_NAV_ORDER = 200;

function validateChatNav(val) {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return 'chat_nav must be an object';
  if (val.modes !== undefined) {
    if (typeof val.modes !== 'object' || val.modes === null || Array.isArray(val.modes)) return 'chat_nav.modes must be an object';
    for (const [mode, patch] of Object.entries(val.modes)) {
      if (!CHAT_NAV_MODES.includes(mode)) return `chat_nav.modes has an unknown mode "${mode}"`;
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return `chat_nav.modes.${mode} must be an object`;
      if (patch.detail !== undefined && !CHAT_NAV_DETAILS.includes(patch.detail)) {
        return `chat_nav.modes.${mode}.detail must be one of ${CHAT_NAV_DETAILS.map((d) => `"${d}"`).join(' or ')}`;
      }
      if (patch.focus !== undefined && typeof patch.focus !== 'boolean') return `chat_nav.modes.${mode}.focus must be a boolean`;
      if (patch.scope !== undefined && !CHAT_NAV_SCOPES.includes(patch.scope)) {
        return `chat_nav.modes.${mode}.scope must be one of ${CHAT_NAV_SCOPES.map((x) => `"${x}"`).join(' or ')}`;
      }
      if (patch.filtersOpen !== undefined && typeof patch.filtersOpen !== 'boolean') return `chat_nav.modes.${mode}.filtersOpen must be a boolean`;
    }
  }
  if (val.collapsed !== undefined) {
    if (!Array.isArray(val.collapsed) || !val.collapsed.every((x) => typeof x === 'string')) {
      return 'chat_nav.collapsed must be an array of strings';
    }
  }
  // Findability (docs/plans/2026-11-06-chat-nav-findability.md): projects showing
  // every chat instead of the newest few, the Quiet projects fold, and the owner's
  // project order -- shared by every device, so server-side.
  if (val.expandedAll !== undefined) {
    if (!Array.isArray(val.expandedAll) || !val.expandedAll.every((x) => typeof x === 'string')) {
      return 'chat_nav.expandedAll must be an array of strings';
    }
  }
  if (val.quietOpen !== undefined && typeof val.quietOpen !== 'boolean') return 'chat_nav.quietOpen must be a boolean';
  if (val.order !== undefined) {
    if (!Array.isArray(val.order) || !val.order.every((x) => typeof x === 'string')) return 'chat_nav.order must be an array of strings';
    if (val.order.length > MAX_CHAT_NAV_ORDER) return `chat_nav.order holds at most ${MAX_CHAT_NAV_ORDER} projects`;
    const seen = new Set();
    for (const id of val.order) {
      if (seen.has(id)) return `chat_nav.order has a duplicate "${id}"`;
      seen.add(id);
    }
  }
  return null;
}

/** Cap on saved chat tabs: the set is adopted by every browser on load. */
export const MAX_CHAT_TABS = 30;

function validateChatTabs(val) {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return 'chat_tabs must be an object';
  if (!Array.isArray(val.tabs)) return 'chat_tabs.tabs must be an array';
  if (typeof val.activeKey !== 'string') return 'chat_tabs.activeKey must be a string';
  if (val.tabs.length > MAX_CHAT_TABS) return `chat_tabs.tabs holds at most ${MAX_CHAT_TABS} tabs`;
  const keys = new Set();
  const terminalKeys = [];
  for (const [i, t] of val.tabs.entries()) {
    if (typeof t !== 'object' || t === null || Array.isArray(t)) return `chat_tabs.tabs[${i}] must be an object`;
    let key;
    if (t.kind === 'terminal') {
      // A terminal pane (docs/plans/2026-11-09-split-terminal-pane.md), checked against
      // the split below: a terminal is saved only while the split names it.
      if (typeof t.projectId !== 'string' || !t.projectId) return `chat_tabs.tabs[${i}].projectId must be a non-empty string`;
      if (typeof t.id !== 'string' || !t.id) return `chat_tabs.tabs[${i}].id must be a non-empty string`;
      key = `terminal:${t.projectId}/${t.id}`;
      terminalKeys.push([i, key]);
    } else if (t.kind === 'agent') {
      if (typeof t.workspaceId !== 'string' || !t.workspaceId) return `chat_tabs.tabs[${i}].workspaceId must be a non-empty string`;
      if (typeof t.chatId !== 'string' || !t.chatId) return `chat_tabs.tabs[${i}].chatId must be a non-empty string`;
      key = `agent:${t.workspaceId}/${t.chatId}`;
    } else {
      return `chat_tabs.tabs[${i}].kind must be "agent" or "terminal"`;
    }
    // The same key the client's chat-tabs.ts#tabKey builds.
    if (keys.has(key)) return `chat_tabs.tabs has a duplicate tab "${key}"`;
    keys.add(key);
  }
  for (const [i, key] of terminalKeys) {
    const s = val.split;
    const named = s && typeof s === 'object' && (s.otherKey === key || (val.activeKey === key && typeof s.otherKey === 'string'));
    if (!named) return `chat_tabs.tabs[${i}] is a terminal the split does not name`;
  }
  if (val.activeKey !== 'main' && !keys.has(val.activeKey)) {
    return 'chat_tabs.activeKey must be "main" or the key of a saved tab';
  }
  // Split view (client chat-tabs.ts#toSavedTabs): optional, absent = nothing remembered.
  if (val.split !== undefined) {
    const s = val.split;
    if (typeof s !== 'object' || s === null || Array.isArray(s)) return 'chat_tabs.split must be an object';
    if (typeof s.open !== 'boolean') return 'chat_tabs.split.open must be true or false';
    if (s.side !== 'left' && s.side !== 'right') return 'chat_tabs.split.side must be "left" or "right"';
    // `general:<chatId>`: a second General chat pinned in the other pane
    // (client chat-tabs.ts#generalPaneKey).
    const pinnedGeneral = typeof s.otherKey === 'string' && /^general:.+/.test(s.otherKey);
    if (s.otherKey !== 'main' && !pinnedGeneral && !keys.has(s.otherKey)) {
      return 'chat_tabs.split.otherKey must be "main", a pinned General chat ("general:<chatId>") or the key of a saved tab';
    }
    if (s.otherKey === val.activeKey) return 'chat_tabs.split.otherKey must differ from activeKey';
    // Two terminals may share a split only from different projects: a project has ONE
    // terminal surface, which cannot be shown twice (two-terminal-panes.md AC5).
    const terminalProject = (k) => (typeof k === 'string' && k.startsWith('terminal:') ? k.slice('terminal:'.length).split('/')[0] : null);
    const otherProject = terminalProject(s.otherKey);
    if (otherProject !== null && otherProject === terminalProject(val.activeKey)) return 'chat_tabs.split cannot put a terminal beside a terminal of the same project';
  }
  return null;
}

/**
 * Exported so the two chat keys can be tested directly. They were added after an agent
 * PUT `chat_backend: "claude"` here on 2026-08-02 and it persisted: there was no
 * validator entry, and `agent-chat.js:575` accepts only the exact string
 * `'claude-code'`, so the app silently kept running Pi while reporting success.
 */
export function validateSettings(body) {
  for (const [field, rule] of Object.entries(FIELD_VALIDATORS)) {
    if (body[field] === undefined) continue;
    const val = body[field];
    if (rule.type === 'boolean' && typeof val !== 'boolean') {
      return `${field} must be a boolean`;
    }
    if (rule.type === 'number') {
      if (typeof val !== 'number') return `${field} must be a number`;
      if (rule.integer && !Number.isInteger(val)) return `${field} must be an integer`;
      if (rule.positive && val <= 0) return `${field} must be a positive number`;
      if (rule.min !== undefined && val < rule.min) return `${field} must be at least ${rule.min}`;
      if (rule.max !== undefined && val > rule.max) return `${field} must be at most ${rule.max}`;
    }
    if (rule.type === 'array' && !Array.isArray(val)) {
      return `${field} must be an array`;
    }
    if (rule.type === 'enum' && !rule.values.includes(val)) {
      return `${field} must be one of ${rule.values.map((v) => `"${v}"`).join(' or ')}`;
    }
    if (rule.type === 'string_or_null' && val !== null && typeof val !== 'string') {
      return `${field} must be a string or null`;
    }
    if (rule.type === 'object' && (typeof val !== 'object' || val === null)) {
      return `${field} must be an object`;
    }
    if (rule.type === 'vision_config') {
      // The FIELD name, so a bad screen_vision is not reported against
      // live_assist_vision -- a key the user may never have touched.
      const err = validateVisionConfig(val, field);
      if (err) return err;
    }
    if (rule.type === 'whatsapp_tools') {
      if (typeof val !== 'object' || val === null || Array.isArray(val)) {
        return `${field} must be an object`;
      }
      for (const gate of ['read_enabled', 'send_enabled']) {
        if (val[gate] !== undefined && typeof val[gate] !== 'boolean') {
          return `${field}.${gate} must be a boolean`;
        }
      }
      const rate = val.send_rate_per_minute;
      if (rate !== undefined && (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 1 || rate > 60)) {
        // A ceiling of 60/minute is still far above any human conversation;
        // anything higher is not a rate limit, and this one exists to keep an
        // agent's mistake from looking like bulk messaging.
        return `${field}.send_rate_per_minute must be a number between 1 and 60`;
      }
    }
    if (rule.type === 'editor_command') {
      // null is allowed (resets to default); non-null must be a safe string.
      if (val !== null && !isSafeEditorCommand(val)) {
        return `${field} must be a string without shell metacharacters (no & | ^ < > " % or control chars)`;
      }
    }
    if (rule.type === 'chat_panes') {
      const err = validateChatPanes(val);
      if (err) return err;
    }
    if (rule.type === 'chat_nav') {
      const err = validateChatNav(val);
      if (err) return err;
    }
    if (rule.type === 'chat_tabs') {
      const err = validateChatTabs(val);
      if (err) return err;
    }
    if (rule.type === 'home_settings') {
      const err = validateHomeSettings(val);
      if (err) return err;
    }
    if (rule.type === 'chat_verses') {
      if (typeof val !== 'object' || val === null || Array.isArray(val)) return 'chat_verses must be an object';
      if (typeof val.enabled !== 'boolean') return 'chat_verses.enabled must be true or false';
      const err = verseInputError(val.books, val.translation);
      if (err) return `chat_verses: ${err}`;
    }
    if (rule.type === 'sidebar_layout') {
      const err = validateSidebarLayout(val);
      if (err) return err;
    }
  }
  return null;
}

/**
 * REST API for managing system settings (cost budget, advanced settings, etc.).
 * Config lives in CONFIG/advanced-settings.json.
 *
 * @param {string} configDir
 * @returns {import('express').Router}
 */
/**
 * @param {string} configDir
 * @param {{onHomeSaved?: () => void}} [hooks] - called after a successful PUT that
 *   carried `home`, so the Home page applies it at once (lib/home-service.js).
 */
export default function settingsRouter(configDir, { onHomeSaved } = {}) {
  const router = Router();
  const configPath = path.join(configDir, 'advanced-settings.json');

  function parseJsonForgiving(raw, label) {
    try { return JSON.parse(raw); } catch (firstErr) {
      const stripped = raw.replace(/,(\s*[\]}])/g, '$1');
      try {
        const parsed = JSON.parse(stripped);
        console.warn(`[settings] Recovered ${label} via trailing-comma strip: ${firstErr.message}`);
        return parsed;
      } catch (secondErr) {
        const m = /position (\d+)/.exec(secondErr.message);
        const pos = m ? Number(m[1]) : -1;
        const ctx = pos >= 0 ? raw.slice(Math.max(0, pos - 40), pos + 40) : '';
        const e = new Error(`Invalid JSON in ${label}: ${secondErr.message}${ctx ? ` | near: ${JSON.stringify(ctx)}` : ''}`);
        e.cause = secondErr;
        throw e;
      }
    }
  }

  function readConfig() {
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function writeConfig(config) {
    atomicWrite(configPath, JSON.stringify(config, null, 2) + '\n');
  }

  // GET /api/settings
  router.get('/', (req, res) => {
    res.json(readConfig());
  });

  // PUT /api/settings
  router.put('/', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Request body must be a JSON object' });
    }

    const error = validateSettings(body);
    if (error) return res.status(400).json({ error });

    // Merge with existing config
    const config = readConfig();

    // Changing the global "Default LLM Model" un-pins any stale
    // chat_model_override. The Pi chat backend resolves its model at session
    // creation with chat_model_override (Tier-1) beating default_model
    // (Tier-2), so an override pinned once via the chat-header picker otherwise
    // permanently shadows the Settings default. Setting the default is an
    // explicit intent to make THAT model win; only fire on a real change so a
    // wholesale settings save that merely echoes the same default (or omits it)
    // never disturbs a deliberate chat pin.
    const defaultModelChanged =
      body.default_model !== undefined && body.default_model !== config.default_model;

    Object.assign(config, body);
    // Only auto-clear when THIS request didn't itself set an override (a single
    // PUT carrying both default_model and chat_model_override is an explicit pin
    // and must be honoured, not clobbered).
    if (defaultModelChanged && body.chat_model_override === undefined) {
      config.chat_model_override = null;
    }
    writeConfig(config);

    res.json({ ok: true, config });
    if (body.home !== undefined && onHomeSaved) onHomeSaved();
  });

  // GET /api/settings/global-guardrails
  router.get('/global-guardrails', (req, res) => {
    const p = path.join(configDir, 'global-guardrails.md');
    const content = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    res.json({ content });
  });

  // GET /api/settings/patch-status -- verify nanogpt stopReason patch is applied
  router.get('/patch-status', (_req, res) => {
    const projectRoot = path.resolve(configDir, '..');
    const patchTarget = path.join(projectRoot, 'node_modules', '@mariozechner', 'pi-ai', 'dist', 'providers', 'openai-completions.js');
    const marker = 'output.stopReason = "toolUse"';
    let patched = false;
    try {
      const content = fs.readFileSync(patchTarget, 'utf8');
      patched = content.includes(marker);
    } catch { /* file not found */ }
    res.json({ nanogpt_stopreason_fix: patched });
  });

  // PUT /api/settings/global-guardrails
  router.put('/global-guardrails', (req, res) => {
    const { content } = req.body;
    if (content === undefined) return res.status(400).json({ error: 'content required' });
    atomicWrite(path.join(configDir, 'global-guardrails.md'), content);
    res.json({ ok: true });
  });

  // GET /api/settings/thinking-level
  router.get('/thinking-level', (_req, res) => {
    const piSettingsPath = path.join(process.env.HOME || process.env.USERPROFILE || '', '.pi', 'agent', 'settings.json');
    const available = ['off', 'minimal', 'low', 'medium', 'high', 'unlimited'];
    try {
      const piSettings = parseJsonForgiving(fs.readFileSync(piSettingsPath, 'utf8'), '~/.pi/agent/settings.json');
      const level = available.includes(piSettings.defaultThinkingLevel) ? piSettings.defaultThinkingLevel : 'medium';
      res.json({ level, available });
    } catch {
      res.json({ level: 'medium', available });
    }
  });

  // PUT /api/settings/thinking-level
  router.put('/thinking-level', (req, res) => {
    const { level } = req.body || {};
    const available = ['off', 'minimal', 'low', 'medium', 'high', 'unlimited'];
    if (!level || !available.includes(level)) {
      return res.status(400).json({ error: `level must be one of: ${available.join(', ')}` });
    }
    const piSettingsPath = path.join(process.env.HOME || process.env.USERPROFILE || '', '.pi', 'agent', 'settings.json');
    try {
      const piSettings = parseJsonForgiving(fs.readFileSync(piSettingsPath, 'utf8'), '~/.pi/agent/settings.json');
      piSettings.defaultThinkingLevel = level;
      atomicWrite(piSettingsPath, JSON.stringify(piSettings, null, 2) + '\n');
      res.json({ ok: true, level });
    } catch (err) {
      res.status(500).json({ error: `Failed to update Pi SDK settings: ${err.message}` });
    }
  });

  return router;
}
