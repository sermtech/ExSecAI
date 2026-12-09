/**
 * Shared custom tools available to all Pi SDK agent sessions.
 * Extracted from supervisor.js so chat, live-assist, and supervisor contexts
 * all have access to structured task creation and memory operations.
 *
 * spawn_subagent is gated by settings: subagents_enabled + subagents_in_{env}.
 */
import { Type } from '@sinclair/typebox';
import fs from 'fs';
import path from 'path';
import { atomicWrite, readAdvancedSettings } from '../core/file-ops.js';
import { assertSchedule } from '../core/schedule-parser.js';
import { AGENT_HARNESSES } from '../core/agent-harness.js';
import { writeScopedMemory, MEMORY_OPS } from '../core/memory-scoped-write.js';
import { appendJsonl } from '../core/jsonl.js';
import { resolveRelEndpoint } from '../core/entity-extractor.js';
import { updateInsightScore } from './self-evolution.js';
import { nearbyPlaces, formatNearbyResult, PLACE_KINDS } from '../core/places.js';
import { sendTelegramMessage } from '../dashboard/server/lib/notification-service.js';
import { openWhatsAppStore } from '../dashboard/server/lib/whatsapp-store.js';
import { createWorkspaceContext } from '../dashboard/server/lib/workspace-context.js';
import { listKinds, listEntities, getEntity, KIND_NAMES } from './app-index.js';
import { createCapabilityTools } from '../dashboard/server/lib/capabilities/tools.js';
import { CAPABILITY_MODULES } from '../dashboard/server/lib/capabilities/modules.js';
import { chatKey } from '../dashboard/server/lib/chat-activity.js';
import { GENERAL_PROJECT_ID } from '../dashboard/server/lib/chat-kinds.js';
import { createShowUiTool } from '../dashboard/server/lib/show-ui-tool.js';
import { searchScope, isAgentSource } from '../core/memory-scope.js';
import { withLocalAuth } from '../core/local-token.js';

/**
 * Create the shared agent tools array.
 *
 * @param {string} projectRoot - Absolute path to the project root
 * @param {object} [options]
 * @param {string} [options.sourceLabel] - Label for log context (e.g. '[Chat]', task name)
 * @param {string|null} [options.taskName] - Task name for context
 * @param {object|null} [options.memoryIndex] - LanceDB MemoryIndex instance for memory_search
 * @param {function} [options.logFn] - Logging function (defaults to console.log)
 * @param {string|null} [options.env] - Environment identifier (e.g. 'tasks', 'chat')
 * @param {function|null} [options.spawnSubagentFn] - Function to spawn subagents
 * @param {(() => {provider: string, id: string}|null)|null} [options.getParentModel] - the model of the
 *   session that calls spawn_subagent, read AT SPAWN TIME (a chat can switch models mid-conversation).
 *   It reaches spawnSubagentFn as the 5th argument; subagent.js#resolveSubagentModel applies it while
 *   `subagents_use_parent_model` is on. Null/absent means the spawner has no parent model to offer.
 * @param {string|null} [options.subagentsOverride] - Subagents override from task frontmatter
 * @param {number|null} [options.taskMaxSubagents] - Per-task max subagents from frontmatter
 * @param {function} [options.dashboardFetch] - fetch impl for settings_set (test seam)
 * @param {string} [options.dashboardBaseUrl] - dashboard origin for settings_set
 * @param {boolean} [options.capabilityTools] - add the CHAT-SURFACE tools: the app-capability
 *   tools (council, task, ralph, ...; lib/capabilities/tools.js) and `show_ui`
 *   (lib/show-ui-tool.js). CHAT SURFACES ONLY: a headless task or a council seat has nobody
 *   to tap Confirm or to see a UI block, and a seat convening councils would recurse.
 * @param {string|null} [options.chatId] - the id of the CHAT this tool set serves (a main General
 *   chat, or a workspace agent chat with `workspaceId`). When a non-empty string, adds `chat_control`
 *   (new chat / rewind / fork of THIS conversation). Tasks and council seats never pass it.
 * @param {string|null} [options.workspaceId] - the workspace of a workspace agent chat; posted with
 *   the chat id so the dashboard routes the action to that workspace (null: a main chat).
 * @param {string|(() => string|null)|null} [options.agentName] - the agent this session IS (a pack slug), for
 *   memory_write scope 'self'. A function is read at each call, so a chat whose agent is switched mid-way
 *   writes to the agent it is now. Absent/null: scope 'self' is refused. The model never names it.
 * @param {string|null} [options.projectDir] - the project folder this session works in (a workspace chat or a
 *   `Workspace:` task), for memory_write scope 'project'. Absent/null: scope 'project' is refused.
 * @returns {object[]} Array of Pi SDK custom tool definitions
 */
export function createSharedAgentTools(projectRoot, options = {}) {
  const { sourceLabel = 'agent', taskName = null, memoryIndex = null, logFn = console.log,
    env = null, spawnSubagentFn = null, getParentModel = null, subagentsOverride = null,
    taskMaxSubagents = null, agentName = null, projectDir = null } = options;
  const memoryDir = path.join(projectRoot, 'MEMORY');
  const configDir = path.join(projectRoot, 'CONFIG');

  const createTaskTool = {
    name: 'create_task',
    label: 'Create Task',
    description: 'Creates a new task file in the TASKS/ directory for follow-up work. Supports project organization and full frontmatter fields.',
    parameters: Type.Object({
      title: Type.String({ description: 'The task title.' }),
      description: Type.String({ description: 'Detailed description of what needs to be done.' }),
      project: Type.Optional(Type.String({
        description: "Project folder name (e.g. 'Work', 'Personal', 'GENERAL'). Defaults to 'GENERAL'. Creates the project if it doesn't exist.",
      })),
      priority: Type.Optional(Type.String({
        description: 'Priority: Low, Medium, or High. Defaults to Medium.',
      })),
      agent: Type.Optional(Type.String({
        description: 'Agent role name from the AGENTS/ directory. Omit unless the task '
          + 'genuinely needs that persona -- no agent is the correct default, and a '
          + 'mismatched one puts its constraints on work they do not fit.',
      })),
      schedule: Type.Optional(Type.String({
        description: "Recurrence schedule (e.g. 'daily', 'weekly', 'every 2 hours').",
      })),
      depends_on: Type.Optional(Type.String({
        description: 'Filename of a task this depends on (for documentation purposes).',
      })),
    }),
    execute: async (toolCallId, params) => {
      if (params.schedule) {
        try {
          assertSchedule(params.schedule);
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e.message}` }], details: {} };
        }
      }
      const project = params.project || 'GENERAL';
      const tasksDir = path.join(projectRoot, 'TASKS', project);

      // Ensure project directory exists
      fs.mkdirSync(tasksDir, { recursive: true });

      // If project is new, add to projects-config.json
      const configPath = path.join(projectRoot, 'CONFIG', 'projects-config.json');
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (!config[project]) {
          config[project] = { enabled: true, order: Object.keys(config).length };
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
          logFn(`${sourceLabel} Added new project to config: ${project}`);
        }
      } catch (e) {
        logFn(`${sourceLabel} Warning: Could not update projects-config.json: ${e.message}`);
      }

      const sanitized = params.title.replace(/[^a-zA-Z0-9-_ ]/g, '').replace(/\s+/g, '-').toLowerCase();
      const filename = `${sanitized}.md`;
      const taskPath = path.join(tasksDir, filename);

      if (fs.existsSync(taskPath)) {
        return {
          content: [{ type: 'text', text: `Error: Task file "${project}/${filename}" already exists.` }],
          details: {},
        };
      }

      const priority = params.priority || 'Medium';
      let taskContent = `# Task: ${params.title}\nStatus: Pending\nPriority: ${priority}\n`;
      if (params.agent) taskContent += `Agent: ${params.agent}\n`;
      if (params.schedule) taskContent += `Schedule: ${params.schedule}\n`;
      if (params.depends_on) taskContent += `Depends On: ${params.depends_on}\n`;
      taskContent += `\n## Description\n${params.description}\n`;

      fs.writeFileSync(taskPath, taskContent);
      logFn(`${sourceLabel} Created task: ${project}/${filename}`);
      return {
        content: [{ type: 'text', text: `Task created: ${project}/${filename}` }],
        details: {},
      };
    },
  };

  const notifyTool = {
    name: 'notify',
    label: 'Notify User',
    description: 'Push a short message to the user out-of-band (Telegram). Use to proactively surface something -- a daily briefing, an ambient alert -- when running on a schedule with no live chat channel. Respects the telegram channel config and the system_notification action tier. When it does not send, the result names the reason and the settings file it read -- report that to the user; do not search the disk for a bot token.',
    parameters: Type.Object({
      text: Type.String({ description: 'The message to send. Keep it short and scannable (it lands in a chat).' }),
      channel: Type.Optional(Type.String({ description: "Delivery channel. Only 'telegram' is supported today (default)." })),
    }),
    execute: async (toolCallId, params) => {
      try {
        const channel = params.channel || 'telegram';
        if (channel !== 'telegram') {
          return { content: [{ type: 'text', text: `Channel '${channel}' is not supported; only 'telegram'.` }], details: { sent: false, reason: 'unsupported-channel' } };
        }
        const result = await sendTelegramMessage(configDir, params.text);
        let text = 'Notification sent to Telegram.';
        if (!result.sent) {
          // LOUD, not a quiet no-op: name the file read so a wrong root is visible at once.
          const settingsFile = path.join(configDir, 'channels-config.json');
          text = `Notification NOT sent (${result.reason}). Telegram settings were read from ${settingsFile}. Tell the user; do not search for a bot token.`;
          logFn(`[notify] NOT sent (${result.reason}) -- settings read from ${settingsFile} (${sourceLabel})`);
        }
        return { content: [{ type: 'text', text }], details: result };
      } catch (e) {
        return { content: [{ type: 'text', text: `Error: ${e.message}` }], details: { sent: false } };
      }
    },
  };

  const memoryWriteTool = {
    name: 'memory_write',
    label: 'Write Memory',
    description: 'Write to memory. `scope` says where. '
      + "scope 'library' (the DEFAULT, kept only so existing callers that pass no scope keep working: that is the existing contract) writes or appends a .md file in the shared MEMORY/knowledge/, MEMORY/daily/ or MEMORY/evolution/ with file_path, content, mode. Use evolution/ for scored insights (via reflection prompts), knowledge/ for research content, summaries and reference material, daily/ for task-related data only, not reflections. "
      + "scope 'self' is YOUR OWN memory (your AGENTS/<you>/MEMORY.md and MEMORY/ folder); scope 'project' is the project folder you work in (its MEMORY.md, sections 1-5, and MEMORY/). Both take `op` and cannot be pointed at another folder. Ops: "
      + 'append_entry {section, text}: add a dated line (newest first; the date is added for you, so do not start text with one) to section 3 (decision or lesson, with why), 4 (open thread) or 7 (journal line for the run that just ended: what ran -- outcome; self only). '
      + 'rewrite_state {text}: replace section 2 (current state; rewrite, never append). '
      + 'remember {text} (self only): ONLY when the owner says "remember ..."; pass their words as they said them. '
      + 'add_deadline {date YYYY-MM-DD, what, source} / remove_deadline {date, what} (self only): a date you must act before; remove it once handled. '
      + 'record_rating {week YYYY-Www, rating 1-5, used, total, note?} (self only): ONLY when the owner answers your weekly "rate me 1-5" question; rating is their 1-5, used of total is how many of your suggestions they used. '
      + 'propose_skill {name, description, body} (self only): ONLY after you did the same multi-step workflow 2-3 times; drafts AGENTS/<you>/skills/<name>/SKILL.md as a PROPOSAL (name: a plain file name that is not a shared skill; description: one line; body: the steps). The owner approves it; ask them in this chat right after, and never use a skill that is only proposed. '
      + 'open_topic {topic, title, summary, closes?} / append_topic {topic, text} / close_topic {topic, outcome} / archive_topic {topic}: a topic file MEMORY/<topic>.md for a subject or event that will outlive a week or collect about 5 entries (smaller things are a journal line or a section 3 entry); close it with an outcome when it ends, archive it when it is no longer needed. '
      + 'The reply names the file written and warns when MEMORY.md is over its 16 KB cap: then move older entries into MEMORY/ before adding more.',
    parameters: Type.Object({
      scope: Type.Optional(Type.String({ description: "'library' (default, existing behaviour), 'self' (your own memory) or 'project' (this session's project)" })),
      file_path: Type.Optional(Type.String({ description: "scope library only: relative path within MEMORY/, e.g. 'knowledge/learnings.md' or 'daily/2026-02-12.md'" })),
      content: Type.Optional(Type.String({ description: 'scope library only: content to write or append.' })),
      mode: Type.Optional(Type.String({ description: "scope library only: 'append' (default) or 'overwrite'" })),
      op: Type.Optional(Type.String({ description: `scope self/project: one of ${MEMORY_OPS.join(', ')}` })),
      section: Type.Optional(Type.Number({ description: 'append_entry: section number 3, 4 or 7' })),
      text: Type.Optional(Type.String({ description: 'append_entry, rewrite_state, remember, append_topic: the text (one line, except rewrite_state)' })),
      date: Type.Optional(Type.String({ description: 'add_deadline / remove_deadline: YYYY-MM-DD' })),
      what: Type.Optional(Type.String({ description: 'add_deadline / remove_deadline: what is due (one line)' })),
      source: Type.Optional(Type.String({ description: 'add_deadline: where you learned of it (calendar, email, CourseSite, owner said, ...)' })),
      topic: Type.Optional(Type.String({ description: 'topic ops: the topic name, a plain file name without .md (letters, digits, . _ -)' })),
      title: Type.Optional(Type.String({ description: 'open_topic: the topic title (also its one line in the section 5 index)' })),
      summary: Type.Optional(Type.String({ description: 'open_topic: the 2-5 line summary' })),
      closes: Type.Optional(Type.String({ description: 'open_topic: expected end, YYYY-MM-DD' })),
      outcome: Type.Optional(Type.String({ description: 'close_topic: the outcome, about 3 lines' })),
      week: Type.Optional(Type.String({ description: 'record_rating: the ISO week the rating is for, YYYY-Www' })),
      rating: Type.Optional(Type.Number({ description: 'record_rating: the owner rating, a whole number 1-5' })),
      used: Type.Optional(Type.Number({ description: 'record_rating: how many of your suggestions the owner used' })),
      total: Type.Optional(Type.Number({ description: 'record_rating: how many suggestions the owner was asked about' })),
      note: Type.Optional(Type.String({ description: 'record_rating: one line, what the owner said besides the numbers' })),
      name: Type.Optional(Type.String({ description: 'propose_skill: the skill name, a plain folder name (letters, digits, . _ -)' })),
      description: Type.Optional(Type.String({ description: 'propose_skill: one line, what the skill does and when to use it' })),
      body: Type.Optional(Type.String({ description: 'propose_skill: the skill text (markdown): the steps of the workflow' })),
    }),
    execute: async (toolCallId, params) => {
      const scope = params.scope || 'library';
      if (scope !== 'library') {
        try {
          const who = typeof agentName === 'function' ? agentName() : agentName;
          const reply = await writeScopedMemory({
            scope, op: params.op, params, agentsDir: path.join(projectRoot, 'AGENTS'),
            agentName: who || null, projectDir, now: new Date(),
          });
          logFn(`${sourceLabel} memory_write: ${scope} ${params.op}`);
          return { content: [{ type: 'text', text: reply }], details: {} };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e.message}` }], details: {} };
        }
      }
      if (typeof params.file_path !== 'string' || typeof params.content !== 'string') {
        return { content: [{ type: 'text', text: "Error: scope library needs file_path and content (or pass scope 'self' or 'project' with an op)." }], details: {} };
      }
      const relPath = params.file_path.replace(/\\/g, '/');
      if (!relPath.endsWith('.md')) {
        return { content: [{ type: 'text', text: 'Error: Only .md files are allowed.' }], details: {} };
      }
      if (!relPath.startsWith('knowledge/') && !relPath.startsWith('daily/') && !relPath.startsWith('evolution/')) {
        return { content: [{ type: 'text', text: 'Error: File must be in knowledge/, daily/, or evolution/ directory.' }], details: {} };
      }
      if (relPath.includes('..')) {
        return { content: [{ type: 'text', text: 'Error: Path traversal not allowed.' }], details: {} };
      }
      const fullPath = path.join(memoryDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const mode = params.mode === 'overwrite' ? 'overwrite' : 'append';
      if (mode === 'overwrite') {
        fs.writeFileSync(fullPath, params.content);
      } else {
        // Dedup: skip if content already exists in the file
        if (fs.existsSync(fullPath)) {
          const existing = fs.readFileSync(fullPath, 'utf8');
          const trimmed = params.content.trim();
          if (trimmed.length > 20 && existing.includes(trimmed)) {
            logFn(`${sourceLabel} memory_write: skipped duplicate append to ${relPath}`);
            return { content: [{ type: 'text', text: `Memory already contains this content: ${relPath} (skipped duplicate)` }], details: {} };
          }
        }
        fs.appendFileSync(fullPath, '\n' + params.content);
      }
      logFn(`${sourceLabel} memory_write: ${mode} ${relPath}`);
      if (memoryIndex) memoryIndex.markDirty();
      return { content: [{ type: 'text', text: `Memory written: ${relPath} (${mode})` }], details: {} };
    },
  };

  const memorySearchTool = {
    name: 'memory_search',
    label: 'Search Memory',
    description: 'Search across all memory files (core.md, learnings, daily logs, etc.) using semantic and keyword search. Returns the most relevant passages.',
    parameters: Type.Object({
      query: Type.String({ description: 'The search query (natural language or keywords).' }),
      max_results: Type.Optional(Type.Number({ description: 'Maximum results to return (default 6).' })),
      all_agents: Type.Optional(Type.Boolean({ description: "Also search every other agent's memory (default: your own memory and the shared library only)." })),
    }),
    execute: async (toolCallId, params) => {
      if (!memoryIndex) {
        return { content: [{ type: 'text', text: 'Memory search is not available (index not initialized).' }], details: {} };
      }
      try {
        const who = typeof agentName === 'function' ? agentName() : agentName;
        const results = await memoryIndex.search(params.query, params.max_results || 6, searchScope(who, { allAgents: params.all_agents === true }));
        if (results.length === 0) {
          return { content: [{ type: 'text', text: 'No results found.' }], details: {} };
        }
        const formatted = results.map((r, i) =>
          `[${i + 1}] Source: ${isAgentSource(r.source) ? '' : 'MEMORY/'}${r.source} (chars ${r.start_char}-${r.end_char})\n${r.text.slice(0, 500)}`
        ).join('\n\n---\n\n');
        return { content: [{ type: 'text', text: formatted }], details: {} };
      } catch (e) {
        return { content: [{ type: 'text', text: `Search error: ${e.message}` }], details: {} };
      }
    },
  };

  const memoryGraphQueryTool = {
    name: 'memory_graph_query',
    label: 'Knowledge Graph Query',
    description: 'Search the knowledge graph for entities, relationships, and connections between concepts in memory. Supports local (entity-focused), global (relationship-focused), or hybrid search modes.',
    parameters: Type.Object({
      query: Type.String({ description: 'Natural language query to search the knowledge graph.' }),
      mode: Type.Optional(Type.String({ description: "Search mode: 'local' (entity VDB + neighbors), 'global' (relationship VDB + entities), or 'hybrid' (both, round-robin merged). Default: hybrid." })),
      max_results: Type.Optional(Type.Number({ description: 'Maximum entities to return (default 10).' })),
      as_of: Type.Optional(Type.String({ description: 'ISO timestamp for time-travel: return the relationships that were valid AT this moment ("who was X\'s manager then"). Omit for the current state.' })),
    }),
    execute: async (toolCallId, params) => {
      if (!memoryIndex) {
        return { content: [{ type: 'text', text: 'Knowledge graph is not available (index not initialized).' }], details: {} };
      }
      try {
        const mode = params.mode || 'hybrid';
        const maxResults = params.max_results || 10;
        // asOf undefined when omitted => graphSearch defaults to now (identical
        // to the pre-temporal behavior).
        const result = await memoryIndex.graphSearch(params.query, { mode, maxResults, asOf: params.as_of });

        if (result.entities.length === 0 && result.relationships.length === 0) {
          return { content: [{ type: 'text', text: 'No graph results found.' }], details: {} };
        }

        let text = '';
        if (result.entities.length > 0) {
          text += '## Entities\n\n';
          for (const e of result.entities) {
            text += `- **${e.entity_name}** (${e.entity_type}): ${(e.description || '').slice(0, 200)}\n`;
          }
        }
        if (result.relationships.length > 0) {
          text += '\n## Relationships\n\n';
          for (const r of result.relationships) {
            const src = resolveRelEndpoint(r, 'source');
            const tgt = resolveRelEndpoint(r, 'target');
            text += `- ${src} --[${r.keywords}]--> ${tgt}: ${(r.description || '').slice(0, 150)}\n`;
          }
        }

        return { content: [{ type: 'text', text }], details: {} };
      } catch (e) {
        return { content: [{ type: 'text', text: `Graph search error: ${e.message}` }], details: {} };
      }
    },
  };

  const memoryEnrichTool = {
    name: 'memory_enrich',
    label: 'Enrich Memory',
    description: 'Trigger entity and relationship extraction on memory files for richer knowledge graph. Can target a specific file or the entire corpus.',
    parameters: Type.Object({
      file: Type.Optional(Type.String({ description: 'Specific file path relative to MEMORY/ (e.g. "core.md"). If omitted and all=true, enriches everything.' })),
      all: Type.Optional(Type.Boolean({ description: 'Set to true to enrich the entire memory corpus.' })),
    }),
    execute: async (toolCallId, params) => {
      if (!memoryIndex) {
        return { content: [{ type: 'text', text: 'Memory index not available.' }], details: {} };
      }
      try {
        if (params.file) {
          if (params.file.includes('..')) {
            return { content: [{ type: 'text', text: 'Error: path traversal not allowed.' }], details: {} };
          }
          const result = await memoryIndex.enrichDocument(params.file);
          if (result.error) {
            return { content: [{ type: 'text', text: `Enrich error: ${result.error}` }], details: {} };
          }
          return { content: [{ type: 'text', text: `Enriched ${params.file}: ${result.entities.length} entities, ${result.relationships.length} relationships extracted.` }], details: {} };
        }
        if (params.all) {
          const result = await memoryIndex.enrichAll();
          return { content: [{ type: 'text', text: `Enriched ${result.filesProcessed} files: ${result.totalEntities} entities, ${result.totalRelationships} relationships.` }], details: {} };
        }
        return { content: [{ type: 'text', text: 'Specify either file or all=true.' }], details: {} };
      } catch (e) {
        return { content: [{ type: 'text', text: `Enrich error: ${e.message}` }], details: {} };
      }
    },
  };

  const insightFeedbackTool = {
    name: 'insight_feedback',
    label: 'Insight Feedback',
    description: 'Mark a previously injected insight as helpful (upvote) or unhelpful (downvote). Use this when you notice an insight helped or misled you.',
    parameters: Type.Object({
      insight_id: Type.String({ description: 'The insight ID (e.g. "ins_1712345678").' }),
      action: Type.String({ description: "'upvote' or 'downvote'" }),
    }),
    execute: async (toolCallId, params) => {
      if (params.action !== 'upvote' && params.action !== 'downvote') {
        return { content: [{ type: 'text', text: 'Error: action must be "upvote" or "downvote".' }], details: {} };
      }
      try {
        const delta = params.action === 'upvote' ? 1 : -1;
        const result = updateInsightScore(memoryDir, params.insight_id, delta);
        if (!result.found) {
          return { content: [{ type: 'text', text: `Insight "${params.insight_id}" not found.` }], details: {} };
        }
        logFn(`${sourceLabel} insight_feedback: ${params.action} ${params.insight_id} -> score=${result.newScore}`);
        return { content: [{ type: 'text', text: `Insight ${params.action}d. New score: ${result.newScore}` }], details: {} };
      } catch (e) {
        return { content: [{ type: 'text', text: `Insight feedback error: ${e.message}` }], details: {} };
      }
    },
  };

  // Conditionally include insight_feedback tool only when self_evolution is enabled
  const advSettings = readAdvancedSettings(projectRoot);
  const seEnabled = advSettings.self_evolution?.enabled === true;
  /**
   * `settings_set` -- change a LIVE chat setting, over the dashboard's own HTTP API.
   *
   * It lives in the SHARED set, not as a chat-only custom tool, and that placement is
   * the whole point. Its first version held the in-process `ChatSessionManager`, which
   * made it Pi-lane-only: the Claude lane's tools come from `pi-mcp-server.js`, a
   * SEPARATE PROCESS with no handle on that singleton. Memory does not hit this because
   * its work is self-contained (LanceDB + files) and so travels over MCP; swapping a
   * live backend lane does not travel. HTTP is the layer every harness shares, so the
   * rules live behind `POST /api/chat/settings` and this is a thin client of it --
   * which is exactly what the agent improvised with `curl` on 2026-08-02, except now
   * the endpoint validates and actually swaps the lane.
   *
   * Base URL uses the same expression the server does (`index.js:129`,
   * `process.env.PORT || 3001`); every consumer is spawned as a descendant of the
   * dashboard, so it inherits PORT when one is set. If the dashboard is unreachable
   * this FAILS LOUDLY -- it must never fall back to writing the config file, because
   * `_backendName` is read once at construction (`agent-chat.js:82`) and a file write
   * would look applied while the live session stayed on its old lane.
   */
  // Loopback calls carry the boot's local token (core/local-token.js) past DASHBOARD_PASS.
  const dashboardFetch = withLocalAuth(options.dashboardFetch || globalThis.fetch, { dataRoot: projectRoot });
  const dashboardBaseUrl = options.dashboardBaseUrl
    || `http://127.0.0.1:${process.env.PORT || 3001}`;
  const textResult = (text) => ({ content: [{ type: 'text', text }] });
  /**
   * POST JSON to the dashboard. Returns `{ body }` on a 2xx, else `{ text }` -- the
   * failure message for the tool to return as-is. `noEffect` closes that message.
   */
  async function postDashboard(route, payload, noEffect) {
    const url = `${dashboardBaseUrl}${route}`;
    let res;
    try {
      res = await dashboardFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      return { text: `failed: could not reach the dashboard at ${url} -- ${err.message}. ${noEffect}` };
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { text: `rejected (${res.status}): ${body.error || 'unknown error'}. ${noEffect}` };
    }
    return { body };
  }
  const settingsSetTool = {
    name: 'settings_set',
    description: 'Change one of this app\'s chat settings on the RUNNING app. '
      + 'THE TWO MODEL KEYS BELONG TO DIFFERENT LANES -- check chat_backend first: '
      + 'chat_model_override is the DEFAULT model for "pi" chats without their own model; '
      + 'chat_claude_model is the DEFAULT model for "claude-code" chats without their own model. '
      + 'A chat with its own model (chat_control set_model, the header model picker) ignores both. '
      + 'Setting the wrong one changes nothing the user can see. '
      + 'Use this instead of editing CONFIG/advanced-settings.json or calling the REST '
      + 'API by hand: writing the file does not switch the running chat backend or model.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', enum: ['chat_backend', 'chat_claude_model', 'chat_model_override'] },
        value: {
          description: 'chat_backend: "pi" or "claude-code". chat_model_override: a Pi '
            + 'model spec such as "zen_bridge/big-pickle" (validated against the model '
            + 'registry; an unknown one is REFUSED), or null to fall back to the global '
            + 'default. chat_claude_model: a Claude Code model such as "sonnet", or null.',
        },
      },
      required: ['key', 'value'],
    },
    execute: async (_toolCallId, params) => {
      const { key, value } = params || {};
      const r = await postDashboard('/api/chat/settings', { key, value }, 'Nothing was changed.');
      if (r.text) return textResult(r.text);
      return textResult(`applied: ${JSON.stringify(r.body.applied || { key, value })}`);
    },
  };

  /**
   * What is physically around a point. Backed by Google Maps read through the
   * user's own Chrome (smart-crawler headed bridge), with OpenStreetMap
   * (Overpass) as the fallback -- not a web search engine. Measured: searching
   * "coffee shops near 42.3601,-71.0589" through this repo's own crawler
   * returned a neighbourhood guide, the Google Maps homepage and an antipode
   * page, and zero coffee shops. A search index cannot answer this question; a
   * places index can. When both sources fail the error says so and tells the
   * model NOT to retry (it once looped 29.5 minutes on "wait and try again").
   *
   * The coordinates are PARAMETERS, not ambient state. When location sharing is
   * on, the turn carries a [Location] block and the agent reads them from there;
   * the tool itself knows nothing about the user and works for any point, which
   * is what lets it answer "what is near the hotel I am flying to tomorrow".
   */
  const nearbyPlacesTool = {
    name: 'nearby_places',
    label: 'Nearby Places',
    description:
      'Finds real, named places around a coordinate. Reads Google Maps through the user\'s Chrome first and '
      + 'falls back to OpenStreetMap. Use it for "what is around me", "is there a pharmacy nearby", '
      + '"where can I get coffee". If the conversation carries a [Location] block, take the coordinates '
      + 'from it. Returns names, details (address, hours, phone), ratings and distances, nearest first. '
      + 'If it fails, tell the user the search is unavailable; do not retry. '
      + 'Kinds: ' + PLACE_KINDS.join(', ') + '.',
    parameters: Type.Object({
      latitude: Type.Number({ description: 'Latitude, -90 to 90.' }),
      longitude: Type.Number({ description: 'Longitude, -180 to 180.' }),
      kinds: Type.Array(Type.String(), {
        description: `What to look for. One or more of: ${PLACE_KINDS.join(', ')}. The OpenStreetMap fallback needs these.`,
      }),
      query: Type.Optional(Type.String({
        description: "Free-text search such as 'public restroom' or 'coffee'; used for Google Maps. Defaults to the kinds.",
      })),
      radius_m: Type.Optional(Type.Number({
        description: 'Search radius in metres (default 800, max 5000).',
      })),
    }),
    execute: async (toolCallId, params) => {
      try {
        const found = await nearbyPlaces(params.latitude, params.longitude, {
          kinds: params.kinds,
          query: params.query || undefined,
          radiusM: params.radius_m || undefined,
        });
        if (found.places.length === 0) {
          // A real, useful answer -- and distinguishable from a failure, which
          // throws. "Nothing nearby" must never be how a broken lookup reads.
          return { content: [{ type: 'text', text: `No ${params.kinds.join('/')} found within ${params.radius_m || 800} m.` }] };
        }
        return { content: [{ type: 'text', text: formatNearbyResult(found) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: `failed: ${err.message}` }] };
      }
    },
  };

  /**
   * WhatsApp read tools.
   *
   * They open the SQLite archive BY PATH rather than reaching for the live
   * socket, and that is what makes them work at all: these tools are built in
   * the supervisor process AND in the dashboard process, and only the
   * dashboard holds the Baileys connection. A file is reachable from both.
   *
   * Off unless `whatsapp_tools.read_enabled` is true -- the archive is the
   * owner's private correspondence, and everything a tool returns goes into a
   * model prompt.
   */
  const waReadEnabled = advSettings.whatsapp_tools?.read_enabled === true;

  /** Open the archive for one call. @param {(store: any) => any} fn */
  const withWhatsAppStore = (fn) => {
    const store = openWhatsAppStore(createWorkspaceContext(projectRoot).whatsappStorePath);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };

  /** An empty archive means "not linked yet", NOT "you have no friends". */
  const emptyArchiveNote = 'The WhatsApp archive is empty. Link a device in Settings > Channels; '
    + 'contacts and history arrive on the first connection.';

  const waTimestamp = (ts) => (ts ? new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ') : 'unknown');

  /**
   * Render the "I could not tell which chat you meant" answer. Naming the
   * candidates is the difference between a recoverable turn and a guess.
   */
  const waAmbiguous = (input, candidates) => ({
    content: [{
      type: 'text',
      text: candidates.length
        ? `"${input}" matches ${candidates.length} chats. Say which one:\n`
          + candidates.map((c) => `- ${c.name || c.jid} (${c.jid})`).join('\n')
        : `No chat or contact matches "${input}".`,
    }],
    details: { resolved: false, candidates },
  });

  const whatsappListChatsTool = {
    name: 'whatsapp_list_chats',
    label: 'List WhatsApp Chats',
    description: 'List the user\'s WhatsApp conversations, most recently active first. Use to find the exact name of a chat before reading it.',
    parameters: Type.Object({
      groups_only: Type.Optional(Type.Boolean({ description: 'Only list group chats.' })),
      limit: Type.Optional(Type.Number({ description: 'How many chats to list (default 30).' })),
    }),
    execute: async (toolCallId, params) => withWhatsAppStore((store) => {
      const chats = store.listChats({ groupsOnly: !!params.groups_only, limit: params.limit || 30 });
      if (!chats.length) return { content: [{ type: 'text', text: emptyArchiveNote }], details: { count: 0 } };
      const lines = chats.map((c) => `- ${c.name || c.jid}${c.isGroup ? ' [group]' : ''} -- last activity ${waTimestamp(c.lastMessageAt)}`);
      return { content: [{ type: 'text', text: `${chats.length} chats:\n${lines.join('\n')}` }], details: { count: chats.length } };
    }),
  };

  const whatsappReadChatTool = {
    name: 'whatsapp_read_chat',
    label: 'Read WhatsApp Chat',
    description: 'Read recent messages from one WhatsApp conversation, newest first. Accepts a contact name, a group name, or a phone number.',
    parameters: Type.Object({
      chat: Type.String({ description: 'Contact name, group name, or phone number.' }),
      count: Type.Optional(Type.Number({ description: 'How many messages (default 30).' })),
    }),
    execute: async (toolCallId, params) => withWhatsAppStore((store) => {
      const target = store.resolveChat(params.chat);
      if (!target.jid) return waAmbiguous(params.chat, target.candidates);
      const messages = store.readChat(target.jid, params.count || 30);
      if (!messages.length) {
        return { content: [{ type: 'text', text: `No stored messages for ${target.name || target.jid}.` }], details: { count: 0 } };
      }
      const lines = messages.map((m) => {
        const who = m.fromMe ? 'You' : (m.pushName || m.sender || target.name || 'Them');
        return `[${waTimestamp(m.ts)}] ${who}: ${m.text || '(media or unsupported message)'}`;
      });
      return {
        content: [{ type: 'text', text: `${target.name || target.jid}, newest first:\n${lines.join('\n')}` }],
        details: { jid: target.jid, count: messages.length },
      };
    }),
  };

  const whatsappSearchTool = {
    name: 'whatsapp_search_messages',
    label: 'Search WhatsApp Messages',
    description: 'Search the text of stored WhatsApp messages across every conversation.',
    parameters: Type.Object({
      query: Type.String({ description: 'Text to look for.' }),
      limit: Type.Optional(Type.Number({ description: 'Maximum hits (default 30).' })),
    }),
    execute: async (toolCallId, params) => withWhatsAppStore((store) => {
      const hits = store.searchMessages(params.query, params.limit || 30);
      if (!hits.length) {
        // Distinguishable from a broken lookup, which throws.
        return { content: [{ type: 'text', text: `No stored message contains "${params.query}".` }], details: { count: 0 } };
      }
      const lines = hits.map((m) => `[${waTimestamp(m.ts)}] ${m.fromMe ? 'You' : (m.pushName || 'Them')} in ${m.jid}: ${m.text}`);
      return { content: [{ type: 'text', text: `${hits.length} matches:\n${lines.join('\n')}` }], details: { count: hits.length } };
    }),
  };

  const whatsappListContactsTool = {
    name: 'whatsapp_list_contacts',
    label: 'List WhatsApp Contacts',
    description: 'Look up the user\'s WhatsApp contacts, optionally filtered by name. Use to confirm exactly who a name refers to before messaging them.',
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: 'Filter by name or number.' })),
      limit: Type.Optional(Type.Number({ description: 'Maximum contacts (default 50).' })),
    }),
    execute: async (toolCallId, params) => withWhatsAppStore((store) => {
      const contacts = store.listContacts({ query: params.query, limit: params.limit || 50 });
      if (!contacts.length) {
        return {
          content: [{ type: 'text', text: params.query ? `No contact matches "${params.query}".` : emptyArchiveNote }],
          details: { count: 0 },
        };
      }
      const lines = contacts.map((c) => `- ${c.name || c.notify || '(no name)'} -- ${c.jid}`);
      return { content: [{ type: 'text', text: `${contacts.length} contacts:\n${lines.join('\n')}` }], details: { count: contacts.length } };
    }),
  };

  /**
   * app_index -- the one way an agent can SEE the app it is running inside.
   *
   * Before this existed the agent could `create_task` but could not list one.
   * Every registry (CONFIG/workspaces.json, CONFIG/ralph-loops/, TASKS/,
   * <ws>/.exsecai/threads/) was real, structured and reachable ONLY by guessing
   * a path with the shell -- so an agent asked "what workspaces do I have"
   * either guessed right, or improvised, and improvising looks exactly like
   * succeeding. That is the defect this closes.
   *
   * THREE LEVELS, deliberately, because the alternative is paying for depth on
   * every turn whether or not anyone asks:
   *   no args   -> the census. One line per kind with a count. Tiny.
   *   kind      -> a capped list, one line each, with the true total.
   *   kind + id -> the full record and its path, so the agent can Read on.
   * The always-injected MEMORY/APP-MAP.md carries only level 0's shape and
   * points here; everything below it is pulled on demand.
   */
  const appIndexTool = {
    name: 'app_index',
    label: 'App Index',
    description: 'List and open the things that exist in THIS app: '
      + KIND_NAMES.join(', ') + '. '
      + 'Call with no arguments for a count of every kind. Call with `kind` to list them. '
      + 'Call with `kind` and `id` for one full record and its file path. '
      + 'Use this instead of guessing directory paths or running ls -- it reads the real '
      + 'registries, so it is correct even when a folder layout has changed.',
    parameters: Type.Object({
      kind: Type.Optional(Type.String({ description: 'One of: ' + KIND_NAMES.join(', ') + '. Omit for the census of all kinds.' })),
      id: Type.Optional(Type.String({ description: 'A specific entity id from a prior listing. Requires kind.' })),
      query: Type.Optional(Type.String({ description: 'Case-insensitive filter over name and signal. Requires kind.' })),
      limit: Type.Optional(Type.Number({ description: 'Maximum rows (default 40).' })),
    }),
    execute: async (_toolCallId, params) => {
      try {
        if (!params.kind) {
          const kinds = listKinds(projectRoot);
          const lines = kinds.map(k => `${k.kind}: ${k.count}${k.error ? ` (unreadable: ${k.error})` : ''}`);
          return {
            content: [{ type: 'text', text: `App contents at ${projectRoot}:\n${lines.join('\n')}\n\nCall app_index with a kind to list any of these.` }],
            details: { kinds },
          };
        }

        if (params.id) {
          const record = getEntity(projectRoot, params.kind, params.id);
          if (!record) {
            return {
              content: [{ type: 'text', text: `No ${params.kind} with id "${params.id}". Call app_index with just kind to list what exists.` }],
              details: { found: false },
            };
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(record, null, 2) }],
            details: { found: true },
          };
        }

        const result = listEntities(projectRoot, params.kind, { query: params.query, limit: params.limit });
        if (result.validKinds) {
          return {
            content: [{ type: 'text', text: `Unknown kind "${params.kind}". Valid kinds: ${result.validKinds.join(', ')}.` }],
            details: { validKinds: result.validKinds },
          };
        }
        if (result.error) {
          return {
            content: [{ type: 'text', text: `Could not read ${params.kind}: ${result.error}` }],
            details: { error: result.error },
          };
        }
        if (result.total === 0) {
          const note = params.query ? ` matching "${params.query}"` : '';
          return { content: [{ type: 'text', text: `No ${params.kind} entries${note}.` }], details: { total: 0 } };
        }
        const lines = result.rows.map(r => {
          const status = r.status ? ` [${r.status}]` : '';
          const signal = r.signal ? ` -- ${r.signal}` : '';
          return `- ${r.id}${status} ${r.name || ''}${signal}`;
        });
        // The tail line exists so a truncated list can never read as a complete
        // one: an agent that believes it saw everything stops looking.
        const tail = result.shown < result.total
          ? `\n\nShowing ${result.shown} of ${result.total}. Narrow with query, or raise limit.`
          : '';
        return {
          content: [{ type: 'text', text: `${result.total} ${params.kind}(s):\n${lines.join('\n')}${tail}` }],
          details: { total: result.total, shown: result.shown },
        };
      } catch (e) {
        return { content: [{ type: 'text', text: `app_index error: ${e.message}` }], details: {} };
      }
    },
  };

  /**
   * telegram_ask / telegram_ask_check -- ask the owner on Telegram with buttons and
   * wait for his tap (plan docs/plans/2026-10-02-telegram-approval-buttons.md).
   *
   * HTTP clients of /api/channels/telegram/asks for the same reason whatsapp_send is:
   * this factory also runs in the supervisor, which holds no bot, and only the
   * dashboard can receive a tap. AVAILABLE TO EVERY SESSION and opt-in by
   * construction: nothing in any prompt or guard tells an agent to call it, and it
   * only ever messages the owner, exactly as `notify` does (owner ruling 2026-10-02).
   * Every result short of an answer says it is NOT approval.
   */
  const asksUrl = `${dashboardBaseUrl}/api/channels/telegram/asks`;
  const ASK_WAIT_DEFAULT = 240; // under the chat lane's 5-minute inactivity watchdog
  const ASK_WAIT_MAX = 600;
  const ASK_POLL_CHUNK = 55; // the route's cap per long poll
  const NOT_APPROVAL = 'Do NOT treat this as approval.';

  function describeAsk(ask, waited) {
    if (ask.status === 'answered') {
      return { text: `Owner chose: ${ask.answer.value} (${ask.answer.label}).`, choice: ask.answer.value };
    }
    if (ask.status === 'expired') return { text: `No answer before the deadline (ask ${ask.id}). Treat as NOT approved.`, choice: null };
    if (ask.status === 'cancelled') return { text: `Ask ${ask.id} was cancelled. Treat as NOT approved.`, choice: null };
    return {
      text: `No answer yet after ${waited}s. Ask id ${ask.id} stays open until ${new Date(ask.expiresAt).toISOString()}. `
        + `Call telegram_ask_check("${ask.id}") later. ${NOT_APPROVAL}`,
      choice: null,
    };
  }

  /** Long-poll an ask in route-sized chunks until it settles or `waitSeconds` is spent. */
  async function awaitAsk(id, waitSeconds) {
    let remaining = Math.max(0, Math.min(ASK_WAIT_MAX, Math.floor(waitSeconds)));
    const waited = remaining;
    let ask = null;
    do {
      const chunk = Math.min(ASK_POLL_CHUNK, remaining);
      remaining -= chunk;
      let res;
      try {
        res = await dashboardFetch(`${asksUrl}/${encodeURIComponent(id)}?waitSeconds=${chunk}`);
      } catch (err) {
        return { text: `dashboard connection lost; ask ${id} is still recorded (${err.message}). `
          + `Call telegram_ask_check("${id}") later. ${NOT_APPROVAL}`, details: { status: 'unknown', choice: null, askId: id } };
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { text: `Could not read ask ${id} (${res.status}): ${body.error || body.reason || 'unknown error'}. ${NOT_APPROVAL}`,
          details: { status: 'unknown', choice: null, askId: id } };
      }
      ask = body.ask;
    } while (ask.status === 'pending' && remaining > 0);
    const d = describeAsk(ask, waited);
    return { text: d.text, details: { status: ask.status, choice: d.choice, askId: ask.id } };
  }

  const telegramAskTool = {
    name: 'telegram_ask',
    label: 'Ask the Owner on Telegram',
    description: 'Ask the owner a question on Telegram with buttons (default Approve/Deny, or up to 8 '
      + 'choices) and wait for his tap. Use it for a decision the owner should make before you act. '
      + 'Only his tap answers. Anything other than an answer -- no answer yet, expired, cancelled, '
      + 'refused, unreachable -- means NOT approved: do not proceed as if it were approval. '
      + 'Keep wait_seconds under 300 in a chat, which aborts a turn after 5 silent minutes; '
      + 'when it returns pending, call telegram_ask_check later.',
    parameters: Type.Object({
      question: Type.String({ description: 'The question, shown as the message text (max 3500 characters).' }),
      choices: Type.Optional(Type.Array(Type.Object({
        label: Type.String({ description: 'Button text, 1-40 characters.' }),
        value: Type.String({ description: 'What you get back: lower case letters, digits, "_" or "-", max 32.' }),
      }), { description: 'Buttons, in order. Default: Approve (approve), Deny (deny).' })),
      timeout_minutes: Type.Optional(Type.Number({ description: 'How long the buttons stay live, 1-1440 minutes. Default 60.' })),
      wait_seconds: Type.Optional(Type.Number({ description: `How long this call waits for the tap, 0-${ASK_WAIT_MAX}. Default ${ASK_WAIT_DEFAULT}.` })),
    }),
    execute: async (_toolCallId, params) => {
      let res;
      try {
        res = await dashboardFetch(asksUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: params.question,
            choices: params.choices,
            timeoutMinutes: params.timeout_minutes,
            source: { kind: 'agent', label: taskName || sourceLabel },
          }),
        });
      } catch (err) {
        return { content: [{ type: 'text', text: `Could not reach the dashboard at ${asksUrl} -- ${err.message}. Nothing was asked.` }],
          details: { status: 'unreachable', choice: null } };
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const reason = body.reason || `http-${res.status}`;
        const settingsFile = path.join(configDir, 'channels-config.json');
        logFn(`[telegram_ask] NOT asked (${reason}) -- ${body.error || ''} (${sourceLabel})`);
        return { content: [{ type: 'text', text: `NOT ASKED (${reason}): ${body.error || 'refused'}. `
          + `Telegram settings were read from ${settingsFile}. Tell the user.` }],
          details: { status: 'refused', reason, choice: null } };
      }
      const r = await awaitAsk(body.ask.id, params.wait_seconds ?? ASK_WAIT_DEFAULT);
      return { content: [{ type: 'text', text: r.text }], details: r.details };
    },
  };

  const telegramAskCheckTool = {
    name: 'telegram_ask_check',
    label: 'Check a Telegram Ask',
    description: 'Read the state of an ask made with telegram_ask, optionally waiting for the tap. '
      + 'Anything other than "Owner chose" means NOT approved.',
    parameters: Type.Object({
      id: Type.String({ description: 'The ask id telegram_ask returned.' }),
      wait_seconds: Type.Optional(Type.Number({ description: `How long to wait for the tap, 0-${ASK_WAIT_MAX}. Default 0.` })),
    }),
    execute: async (_toolCallId, params) => {
      const r = await awaitAsk(params.id, params.wait_seconds ?? 0);
      return { content: [{ type: 'text', text: r.text }], details: r.details };
    },
  };

  const tools = [createTaskTool, notifyTool, appIndexTool, memoryWriteTool, memorySearchTool, memoryGraphQueryTool, memoryEnrichTool, settingsSetTool, nearbyPlacesTool, telegramAskTool, telegramAskCheckTool];

  /**
   * `chat_control` -- start a new chat, rewind, fork, or change the model of THIS conversation. A
   * thin HTTP client of `POST /api/chat/control` for the same reason as settings_set (the Claude
   * lane's tools live in a separate process). The server validates and defers the action until the
   * reply ends. `harness` is an enum built from core/agent-harness.js#AGENT_HARNESSES, so a new
   * harness appears here with no edit.
   */
  if (typeof options.chatId === 'string' && options.chatId) {
    const chatId = options.chatId;
    tools.push({
      name: 'chat_control',
      label: 'Chat Control',
      description: 'Control THIS conversation when the user asks: "start a fresh chat / new chat" -> new_chat; '
        + '"rewind / undo to my last message / go back" -> rewind (count = how many of the user\'s earlier '
        + 'messages to remove; this request is always removed too, and the removed prompt returns to the '
        + 'user\'s composer); "fork / branch this chat" -> fork. Nothing happens unless you CALL this tool: '
        + 'call it first, and only after it returns reply with one short line saying what will happen. The '
        + 'action runs after that reply ends. It is reversible (rewind keeps a snapshot copy; a new chat '
        + 'leaves the old one intact), so do not ask for confirmation, even in voice mode. '
        + 'Pass carry_summary ONLY when the user asks to keep the context or the gist: a short summary '
        + 'written for the new chat. "switch to <model>" -> set_model with model. new_chat and fork take '
        + 'harness and model: omit both to stay on this chat\'s harness and model; set them only when the '
        + 'user names one ("new chat on Claude Code with Opus"). A fork onto ANOTHER harness cannot copy '
        + 'this transcript: it needs carry_summary. An unknown harness or model is refused with the legal '
        + 'names; tell the user. Never call this on your own initiative.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['new_chat', 'rewind', 'fork', 'set_model'] },
          count: { type: 'integer', minimum: 1, description: 'rewind only: how many of the user\'s previous messages to undo (default 1).' },
          carry_summary: { type: 'string', description: 'new_chat, or fork onto another harness: a short summary written for the new chat.' },
          harness: { type: 'string', enum: [...AGENT_HARNESSES], description: 'new_chat / fork only, optional: the harness the new chat runs on. Omit to stay on this chat\'s.' },
          model: { type: 'string', description: 'new_chat / fork optional, set_model required: the model, as the user named it. Omit to keep this chat\'s.' },
        },
        required: ['action'],
      },
      execute: async (_toolCallId, params) => {
        const { action, count, carry_summary: carrySummary, harness, model } = params || {};
        const payload = { chatId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}), action };
        if (count !== undefined) payload.count = count;
        if (carrySummary !== undefined) payload.carrySummary = carrySummary;
        if (harness !== undefined) payload.harness = harness;
        if (model !== undefined) payload.model = model;
        const r = await postDashboard('/api/chat/control', payload, 'Nothing will happen.');
        if (r.text) return textResult(r.text);
        return textResult(`queued: ${r.body.description || action}. It happens when this reply ends -- tell the user in one short line.`);
      },
    });
  }
  /**
   * whatsapp_send.
   *
   * It POSTs to the dashboard instead of calling `sock.sendMessage`, and that is
   * not indirection for its own sake: this factory runs in the supervisor
   * process too, where no Baileys socket exists, so a direct call would work in
   * chat and fail in every scheduled task. Routing through HTTP gives one code
   * path from both processes -- and puts every guard (kill switch, known
   * recipient, rate limit, first-contact confirmation, audit) on the server
   * where no caller can skip them.
   */
  const whatsappSendTool = {
    name: 'whatsapp_send',
    label: 'Send WhatsApp Message',
    description: 'Send a WhatsApp message from the user\'s own number to one of their contacts. '
      + 'ASK THE USER FIRST unless they have just told you to send this exact message: the first '
      + 'message to any recipient is held until confirm is true, and the reply names who it was for. '
      + 'Always tell the user whether it was sent or held.',
    parameters: Type.Object({
      recipient: Type.String({ description: 'Contact name or phone number. Must be someone in the user\'s contacts.' }),
      text: Type.Optional(Type.String({ description: 'The message to send. Required unless file_path is given.' })),
      file_path: Type.Optional(Type.String({ description: 'A file to send. Absolute, or relative to the app data root. The file type decides how it appears (inline image/video/audio, else document).' })),
      caption: Type.Optional(Type.String({ description: 'Caption for the file. Ignored without file_path.' })),
      confirm: Type.Optional(Type.Boolean({
        description: 'Set true ONLY when the user has approved this specific message to this specific person. Defaults to false.',
      })),
    }),
    execute: async (_toolCallId, params) => {
      const url = `${dashboardBaseUrl}/api/channels/whatsapp/send`;
      const notSent = (text, reason) => ({
        content: [{ type: 'text', text }],
        details: { sent: false, reason },
      });
      if (!params.text && !params.file_path) {
        return notSent('NOT SENT. Give text or file_path (or both).', 'invalid_arguments');
      }
      let init;
      if (params.file_path) {
        const filePath = path.resolve(projectRoot, params.file_path);
        let bytes;
        try {
          bytes = fs.readFileSync(filePath);
        } catch (err) {
          return notSent(`NOT SENT. Could not read ${filePath}: ${err.message}.`, 'file_unreadable');
        }
        // fetch sets the multipart boundary itself, so no Content-Type here.
        const form = new FormData();
        form.append('recipient', params.recipient);
        if (params.text) form.append('text', params.text);
        if (params.caption) form.append('caption', params.caption);
        form.append('confirm', params.confirm === true ? 'true' : 'false');
        form.append('files', new Blob([bytes]), path.basename(filePath));
        init = { method: 'POST', body: form };
      } else {
        init = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // An omitted confirm must never read as approval.
          body: JSON.stringify({ recipient: params.recipient, text: params.text, confirm: params.confirm === true }),
        };
      }
      let res;
      try {
        res = await dashboardFetch(url, init);
      } catch (err) {
        return notSent(`Could not reach the dashboard at ${url} -- ${err.message}. Nothing was sent.`, 'unreachable');
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) {
        const who = body.name || body.jid || params.recipient;
        const explain = {
          confirmation_required: `NOT SENT. This would be the first message to ${who} this session. Ask the user to confirm, then call again with confirm: true.`,
          ambiguous_recipient: `NOT SENT. "${params.recipient}" matches several contacts: `
            + (body.candidates || []).map((c) => c.name || c.jid).join(', ') + '. Ask which one.',
          unknown_recipient: `NOT SENT. "${params.recipient}" is not in the user's WhatsApp contacts.`,
          send_disabled: 'NOT SENT. WhatsApp sending is switched off in Settings.',
          rate_limited: `NOT SENT. The send rate limit (${body.limit || 'configured'}/minute) was reached.`,
          send_failed: `NOT SENT. WhatsApp rejected it: ${body.error || 'unknown error'}.`,
        }[body.reason] || `NOT SENT (${res.status}): ${body.error || body.reason || 'unknown error'}.`;
        return { content: [{ type: 'text', text: explain }], details: { sent: false, reason: body.reason || null } };
      }
      return {
        content: [{ type: 'text', text: `Sent to ${body.name || body.jid}.` }],
        details: { sent: true, jid: body.jid },
      };
    },
  };

  // @ts-ignore - tool shape matches Pi SDK expectations
  if (waReadEnabled) tools.push(whatsappListChatsTool, whatsappReadChatTool, whatsappSearchTool, whatsappListContactsTool);
  // Sending is gated SEPARATELY from reading: reading is passive, sending acts
  // on the world from the owner's real number, and one switch for both would
  // mean asking for a chat summary hands over the ability to message anyone.
  // @ts-ignore - tool shape matches Pi SDK expectations
  if (advSettings.whatsapp_tools?.send_enabled === true) tools.push(whatsappSendTool);
  // @ts-ignore - tool shape matches Pi SDK expectations
  if (seEnabled) tools.push(insightFeedbackTool);

  // spawn_subagent: gated by settings + per-environment flag
  if (spawnSubagentFn && env) {
    const shouldInclude = resolveSubagentGate(advSettings, env, subagentsOverride);
    if (shouldInclude) {
      const maxSubagents = taskMaxSubagents || advSettings.subagents_max || 3;
      const maxSteps = advSettings.subagents_max_steps || 15;
      let subagentCount = 0;

      // @ts-ignore - tool shape matches Pi SDK expectations
      tools.push({
        name: 'spawn_subagent',
        label: 'Spawn Sub-agent',
        description: 'Spawns a sub-agent to perform a specific sub-task autonomously.',
        // @ts-ignore - spawn_subagent schema differs from task tool schema
        parameters: Type.Object({
          goal: Type.String({ description: 'The specific goal for the sub-agent.' }),
          context: Type.String({ description: 'Relevant context or information for the sub-agent.' }),
          model: Type.Optional(Type.String({ description: "Optional model spec (e.g. 'anthropic/claude-sonnet-4-20250514'). Uses default if omitted." })),
        }),
        execute: async (toolCallId, params) => {
          if (subagentCount >= maxSubagents) {
            logFn(`${sourceLabel} Denied spawn_subagent: Limit of ${maxSubagents} reached.`);
            return {
              content: [{ type: 'text', text: `Error: Maximum number of sub-agents (${maxSubagents}) for this session has been reached.` }],
              details: {},
            };
          }
          subagentCount++;
          const result = await spawnSubagentFn(params.goal, params.context, maxSteps, params.model || null, getParentModel ? getParentModel() : null);
          return {
            content: [{ type: 'text', text: result }],
            details: {},
          };
        },
      });
    }
  }

  // App capabilities (council, task, ralph, workflow, prompt, recording, live_assist),
  // generated from the registry, plus show_ui -- chat surfaces only (see the option's doc above).
  if (options.capabilityTools === true) {
    tools.push(...createCapabilityTools({
      modules: CAPABILITY_MODULES,
      dashboardFetch,
      dashboardBaseUrl,
      // The chat these tools serve (the same identity chat_control gets), so a
      // capability knows its caller: the fleet leaves the General Manager's own chat out.
      caller: typeof options.chatId === 'string' && options.chatId
        ? chatKey(options.workspaceId || GENERAL_PROJECT_ID, options.chatId)
        : null,
    }));
    tools.push(createShowUiTool());
  }

  return tools;
}

function resolveSubagentGate(settings, env, override) {
  // Task frontmatter override: 'true' forces on, 'false' forces off
  if (override === 'true') return true;
  if (override === 'false') return false;
  // Settings gate: master + per-environment
  if (!settings.subagents_enabled) return false;
  return settings[`subagents_in_${env}`] !== false;
}
