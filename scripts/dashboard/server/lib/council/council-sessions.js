/**
 * council-sessions.js -- builds one AgentBackend per seat. A Pi seat wraps a
 * fresh Pi SDK session (tool set scoped by seat.tools); a Claude seat is the
 * claude-code backend, with Pi tools bridged in via --mcp-config when the seat
 * has tools. Selection/tool/model logic is injectable for unit testing; the real
 * Pi/Claude wiring is integration code (verified live).
 *
 * Reuses: backends/claude-backend.js, backends/pi-mcp-config.js, the Pi SDK
 * adapter, and the capability->tools mapping from the retired council pool.
 */
import fs from 'fs';
import path from 'path';
import { neutralCwd as sharedNeutralCwd } from '../neutral-cwd.js';
import { createClaudeBackend } from '../backends/claude-backend.js';
import { writePiMcpConfig } from '../backends/pi-mcp-config.js';
import { writeAppendPromptFile } from '../backends/claude-seed.js';
import {
  createAgentSession, createCodingTools, createReadOnlyTools,
  createGrepTool, createFindTool, createLsTool,
  SessionManager, initSDKInfra, DefaultResourceLoader,
} from '../../../../core/pi-sdk-adapter.js';
import { parseModelSpec, resolveConfiguredModel } from '../../../../core/model-catalog.js';
import { readAdvancedSettings } from '../../../../core/file-ops.js';
import { loadSkillDocs } from '../../../../supervisor/bootstrap-context.js';
import { createSharedAgentTools } from '../../../../supervisor/shared-agent-tools.js';
import { buildDefaultChatContext, buildMemoryContext } from '../agent-bootstrap.js';

const defaultBuilders = {
  coding: createCodingTools, readOnly: createReadOnlyTools,
  grep: createGrepTool, find: createFindTool, ls: createLsTool,
};

/**
 * Map a seat's tool level to a Pi SDK tool set.
 * The light tier is [read, grep, find, ls] -- the Ask lane's allowlist. Without
 * the read tool a light seat could FIND a file but never open it.
 * @param {'none'|'read-only'|'full'} tools
 * @param {string} projectRoot
 * @param {object} [builders] injectable tool builders (tests)
 */
export function toolsFor(tools, projectRoot, builders = defaultBuilders) {
  const { coding, readOnly, grep, find, ls } = builders;
  switch (tools) {
    case 'full': return [...coding(projectRoot), grep(projectRoot), find(projectRoot), ls(projectRoot)];
    case 'read-only': return readOnly(projectRoot);
    default: return [];
  }
}

/**
 * The claude CLI's built-in read-only tools.
 *
 * NOT guessed: `claude -p ... --tools Read,Grep,Glob --strict-mcp-config` was
 * run against claude 2.1.219 on 2026-08-03 and the child listed exactly these
 * three and nothing else. Re-verify the same way if the CLI's built-in set ever
 * changes -- an unknown name here silently narrows a seat rather than erroring.
 */
export const CLAUDE_READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob'];

/**
 * The claude-harness counterpart of `toolsFor`: one seat tier -> the
 * `restrictTools` value for createClaudeBackend. `undefined` means "no
 * restriction flags at all", which is what keeps a full seat byte-identical to
 * how it spawned before.
 * @param {string} tools seat tier
 * @returns {'none'|string[]|undefined}
 */
export function claudeToolsFor(tools) {
  switch (tools) {
    case 'full': return undefined;
    case 'read-only': return CLAUDE_READ_ONLY_TOOLS;
    default: return 'none';
  }
}

/** Read the project's .pi/APPEND_SYSTEM.md (the standard project operating rules). */
function readAppendSystemMd(projectRoot) {
  try { return fs.readFileSync(path.join(projectRoot, '.pi', 'APPEND_SYSTEM.md'), 'utf8'); } catch { return ''; }
}

/**
 * cwd for a none-context Claude seat: a neutral empty dir OUTSIDE the project, so
 * the claude CLI does not auto-load the project CLAUDE.md (verified live -- no CLI
 * flag suppresses CLAUDE.md without breaking auth; only cwd does). Pi-bridged tools
 * still reach the project via --mcp-config (rooted at projectRoot).
 *
 * The mechanism moved to lib/neutral-cwd.js when the vision reader needed the
 * same thing; 'council' keeps this seat's directory exactly where it was.
 */
function neutralCwd() {
  return sharedNeutralCwd('council');
}

/**
 * The system-prompt extras for a seat, assembled from its context level + skills.
 * Orthogonal: skills inject at every level; context controls identity/project/memory.
 *   none     -> nothing (persona only)
 *   standard -> .pi/APPEND_SYSTEM.md (project operating rules)
 *   full     -> chat's bootstrap context + live memory
 * Builders are injectable for unit tests.
 * @returns {string[]} extra system-prompt segments
 */
export async function buildSeatExtras(seat, projectRoot, deps = {}) {
  const {
    readAppendSystem = readAppendSystemMd,
    buildChatContext = buildDefaultChatContext,
    buildMemory = buildMemoryContext,
    loadSkills = loadSkillDocs,
  } = deps;
  const extras = [];
  if (seat.context === 'standard') extras.push(readAppendSystem(projectRoot));
  else if (seat.context === 'full') extras.push(...buildChatContext(projectRoot), await buildMemory(projectRoot, 'council_full'));
  if (seat.skills && seat.skills.length) extras.push(loadSkills(seat.skills, projectRoot));
  return extras.filter(Boolean);
}

/** Seat harness values that map onto the claude-code backend (both spellings). */
const CLAUDE_BACKENDS = ['claude', 'claude-code'];

/**
 * Resolve which harness runs a seat: per-seat -> council-level -> 'pi'.
 * There is no global harness setting, so 'pi' is the final tier.
 * @param {object} seat normalized seat (backend null = inherit)
 * @param {object|null} [council] the owning council (backend null = inherit)
 * @returns {string} 'pi' | 'claude' | 'claude-code'
 */
export function resolveBackend(seat, council = null) {
  return seat?.backend ?? council?.backend ?? 'pi';
}

/**
 * Where a seat's file tools are rooted. A council with no workspace attached
 * roots at projectRoot -- which under a split data root is the DATA root, so a
 * full-tools seat asked a code question reads MEMORY/ and TASKS/ rather than any
 * project. Attaching a workspace points the tools at the code instead.
 * @param {string} projectRoot
 * @param {object|null} [council]
 * @returns {string}
 */
export function seatToolRoot(projectRoot, council = null) {
  return council?.workspaceDir || projectRoot;
}

/**
 * Resolve a seat's model: per-seat spec -> council-level spec -> dashboard
 * default -> SDK default, through the one cascade
 * (core/model-catalog.js#resolveConfiguredModel). A set spec the registry lacks
 * THROWS (ModelNotFoundError) instead of seating a model nobody chose.
 * @param {object} seat
 * @param {object} sdk  from initCouncilSdk()
 * @param {(spec: string, registry: any) => any} [parse] injectable parseModelSpec (tests)
 * @param {object|null} [council] the owning council (model null = inherit)
 */
export function resolveModel(seat, sdk, parse = parseModelSpec, council = null) {
  const { model } = resolveConfiguredModel({
    overrides: [
      { spec: seat?.model, source: "this seat's model" },
      { spec: council?.model, source: "the council's model" },
    ],
    advSettings: { default_model: sdk.defaultModel },
    settingsManager: sdk.settingsManager,
    modelRegistry: sdk.modelRegistry,
    parse,
  });
  return { model };
}

/** Initialize shared SDK infra once per council run (reuses initSDKInfra). */
export async function initCouncilSdk(projectRoot) {
  const settings = readAdvancedSettings(projectRoot);
  const sdk = await initSDKInfra(projectRoot, { noSkills: true, logPrefix: '[Council]' });
  return { ...sdk, defaultModel: settings.default_model ?? null };
}

/**
 * Normalize a live Pi session into the AgentBackend contract. The Pi-event ->
 * normalized-event translation mirrors backends/pi-backend.js (text_delta +
 * turn_end); kept inline (~8 lines) to avoid coupling to ChatSessionManager.
 */
export function wrapPiSession(session) {
  const subscribers = new Set();
  let turnText = '';
  // Pi reports per-turn usage/cost on the completed assistant message
  // (message_update / assistantMessageEvent.type === 'done'); ride it along on
  // the normalized turn_end so the engine can accumulate per-seat cost.
  let turnUsage = null;
  const emit = (e) => { for (const h of subscribers) h(e); };
  const unsub = session.subscribe((event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent) {
      const ame = event.assistantMessageEvent;
      if (ame.type === 'text_delta') {
        const delta = ame.textDelta || ame.delta || '';
        if (delta) { turnText += delta; emit({ type: 'text_delta', delta }); }
      } else if (ame.type === 'done' && ame.message?.usage) {
        turnUsage = ame.message.usage;
      }
    } else if (event.type === 'turn_end') {
      const text = turnText.trim(); turnText = '';
      const usage = turnUsage; turnUsage = null;
      emit({ type: 'turn_end', text, usage });
    }
  });
  return {
    name: 'pi',
    capabilities: { images: false, toolStreaming: false, nativeResume: false },
    async getOrCreateSession() {},
    async prompt({ text }) { await session.prompt(text); },
    subscribe(h) { subscribers.add(h); return () => subscribers.delete(h); },
    abort() { try { session.abort?.(); } catch { /* best-effort */ } },
    async setModel() {},
    getMessageHistory() { return []; },
    seedTranscript() {},
    async resume() {},
    async dispose() {
      try { unsub(); } catch { /* best-effort */ }
      subscribers.clear();
      try { session.dispose?.(); } catch { /* best-effort */ }
    },
  };
}

/**
 * The custom tools a Pi seat gets: `app_index` (read-only) rooted at the DATA root, so a seat
 * of a council attached to a workspace can still list and open the other workspaces
 * (docs/plans/2026-12-07-workspace-map.md). A `tools: 'none'` seat gets nothing.
 * @param {{ tools?: string }} seat
 * @param {string} projectRoot the data root
 * @returns {object[]}
 */
export function seatCustomTools(seat, projectRoot) {
  if (seat.tools === 'none') return [];
  return createSharedAgentTools(projectRoot).filter((t) => t.name === 'app_index');
}

/**
 * Real Pi seat: a fresh Pi SDK session with seat-scoped tools + resolved model.
 * `toolRoot` is where the seat's file tools are rooted (the attached workspace,
 * else projectRoot); everything else -- session store, resource loader, cwd --
 * stays on projectRoot, so an unattached council is unchanged.
 */
async function realMakePiSeat({ seat, projectRoot, sdk, council = null, toolRoot = seatToolRoot(projectRoot, council) }) {
  const { settingsManager, authStorage, modelRegistry, agentDir } = sdk;
  const { model } = resolveModel(seat, sdk, parseModelSpec, council);
  const sessionManager = SessionManager.create(projectRoot);
  const tools = toolsFor(seat.tools, toolRoot);
  // Per-seat system prompt: a fresh loader carrying ONLY this seat's context + skills
  // (noSkills so the SDK doesn't also bulk-load every skill). Model providers come from
  // the shared modelRegistry (registered once by initCouncilSdk).
  const extras = await buildSeatExtras(seat, projectRoot);
  const resourceLoader = new DefaultResourceLoader({
    cwd: projectRoot, agentDir, settingsManager, noSkills: true,
    appendSystemPromptOverride: (base) => [...base, ...extras].filter(Boolean),
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: projectRoot, agentDir, model, tools, customTools: seatCustomTools(seat, projectRoot),
    sessionManager, settingsManager, authStorage, modelRegistry, resourceLoader,
  });
  return wrapPiSession(session);
}

/**
 * Build the AgentBackend for one seat. Harness and model cascade
 * seat -> council -> global default; a seat that pins either one always wins.
 * @param {object} seat normalized seat
 * @param {object} ctx { projectRoot, sdk, council?, _makeClaude?, _makePiSeat?, _writeMcpConfig? }
 * @returns {Promise<import('../../../../core/agent-backend.js').AgentBackend>}
 */
export async function createSeatBackend(seat, ctx) {
  const {
    projectRoot, sdk, council = null,
    _makeClaude = createClaudeBackend,
    _makePiSeat = realMakePiSeat,
    _writeMcpConfig = writePiMcpConfig,
    _buildExtras = buildSeatExtras,
    _writeAppendFile = writeAppendPromptFile,
    _neutralCwd = neutralCwd,
  } = ctx;
  // Where this seat's file tools reach: the attached workspace, else projectRoot.
  const toolRoot = seatToolRoot(projectRoot, council);
  if (CLAUDE_BACKENDS.includes(resolveBackend(seat, council))) {
    // A claude seat has no separate tool builder -- its native tools are rooted
    // by cwd and the bridged Pi tools by the MCP config, so BOTH follow toolRoot.
    //
    // The TIER is enforced on both halves. It used to reach only the MCP bridge,
    // which meant `tools: 'none'` still carried built-in Write/Edit/Bash under
    // bypassPermissions, and `read-only` was strictly WORSE than none -- it kept
    // every built-in and additionally got the bridge, whose tools include
    // memory_write and create_task. A tier named read-only could write.
    const restrictTools = claudeToolsFor(seat.tools);
    // A read-only seat loses the bridge as well: the pi MCP surface has no
    // read-only subset today, so the honest choice is to drop it rather than
    // hand a read-only tier a set of writers. (Full keeps it, unchanged.)
    const mcpConfigPath = seat.tools === 'full' ? _writeMcpConfig({ projectRoot: toolRoot }) : null;
    const extras = await _buildExtras(seat, projectRoot);
    const appendSystemPromptFile = extras.length ? _writeAppendFile(extras.join('\n\n')) : null;
    // none context: run in a neutral cwd so claude doesn't auto-load the project CLAUDE.md.
    const cwd = seat.context === 'none' ? _neutralCwd() : toolRoot;
    const model = seat.model ?? council?.model ?? null;
    return _makeClaude({ cwd, projectRoot, model, mcpConfigPath, appendSystemPromptFile, restrictTools });
  }
  return _makePiSeat({ seat, projectRoot, sdk, council, toolRoot });
}
