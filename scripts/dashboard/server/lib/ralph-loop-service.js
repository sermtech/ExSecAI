import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync, execFileSync } from 'child_process';
import { atomicWrite, safeReadFile, ensureDir, readAdvancedSettings } from '../../../core/file-ops.js';
import { safeSpawn } from '../../../core/spawn-utils.js';
import { registerProcess, killProcess, hasProcess, isPidAlive } from './process-registry.js';
import { FileService } from './file-service.js';
import { ServiceError } from '../../../core/service-error.js';
import { generateId as _generateId } from '../../../core/utils.js';
import { migrateToSelfContained } from './ralph-migration.js';
import { logError } from './log-error.js';
import { emitWorkerFinished } from './worker-events.js';
import { parsePrd, parseMarkdownSections, countStories } from './prd-parser.js';

// lib/ -> server/ -> dashboard/ -> scripts/ -> repo root. ralph.ts + node_modules
// (tsx) live in CODE_ROOT; the loop's data/config comes from this.projectRoot.
const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

export class RalphLoopError extends ServiceError {};

// ---------------------------------------------------------------------------
// Private helpers (module-level)
// ---------------------------------------------------------------------------

function generateId() {
  return _generateId();
}

/**
 * Where the loop-listing methods read from. DISK is the sync path (getLoop,
 * create, start...). `listLoopsAsync` runs the SAME methods against a memory
 * source it fills asynchronously (2026-10-07: 159 loops, ~1,000 sync reads per
 * listing, stalls up to 31 s) -- so no enrichment rule exists twice.
 */
const DISK = Object.freeze({
  read: (p) => safeReadFile(p),
  exists: (p) => fs.existsSync(p),
});

/**
 * A source over `files` (path -> content, '' for a directory, null for
 * missing). A path not loaded yet is recorded in `misses` and reads as
 * missing; that pass's result is discarded and the listing runs again.
 */
function memorySource(files, misses) {
  return {
    read(p) { if (files.has(p)) return files.get(p); misses.add(p); return null; },
    exists(p) { if (files.has(p)) return files.get(p) !== null; misses.add(p); return false; },
  };
}

/**
 * One path, with safeReadFile's meaning: content, '' for a directory, null if
 * missing. ONE fs operation: read, and let EISDIR say "directory" -- a stat
 * before every read made a listing 1,255 operations instead of ~720 (BUILD-26).
 */
async function fetchPath(p) {
  try {
    return await fs.promises.readFile(p, 'utf8');
  } catch (err) {
    if (err.code === 'EISDIR') return '';
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** Discovery passes before listLoopsAsync gives up (pointer, config, mode files, workflow = 4). */
const MAX_LISTING_PASSES = 8;

/** Newest first: the one ordering for both listings. */
const byNewest = (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();

/** Read + JSON.parse a file, returning null on missing/corrupt. */
function safeParseJsonFile(filePath, src = DISK) {
  const raw = src.read(filePath);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

// ---------------------------------------------------------------------------
// RalphLoopService
// ---------------------------------------------------------------------------

/**
 * RalphLoopService encapsulates filesystem/business logic for ralph loop CRUD.
 * It is decoupled from Express req/res -- returns data or throws RalphLoopError.
 *
 * The Ralph engine (`scripts/ralph/ralph.ts`) supports these resilience features:
 * - Runtime steering via `steering.md` (human-created, read each iteration)
 * - Guardrails accumulation via `guardrails.md` (human-seeded + agent-appended)
 * - Per-story 3-strike blocking via `ralph-state.json` (replaces global circuit breaker)
 * - Stale story detection on startup (warns about partially-checked stories)
 * - LLM-as-judge review for stories with `Review: llm-judge` in the PRD
 * - Codebase patterns consolidation in `progress.md`
 */
/**
 * Optional ralph flags that carry workflow-branch identity into the loop.
 *
 * Pure so the contract is testable: `startLoop` assembles argv inline, and these
 * three fields (a branch's prompt template, its persona and its context dir)
 * were authored in workflow.json and displayed in the UI while reaching the
 * agent through nothing at all. Empty strings are dropped deliberately -- ralph's
 * parser treats any following arg that does not start with '--' as the value, so
 * a flag with an empty value would swallow the next flag.
 *
 * @param {{promptPath?: string, personaPath?: string, contextDir?: string}} config
 * @returns {string[]}
 */
export function workflowFlagsFor(config) {
  const args = [];
  if (config.promptPath) args.push('--prompt', config.promptPath);
  if (config.personaPath) args.push('--persona', config.personaPath);
  if (config.contextDir) args.push('--context-dir', config.contextDir);
  return args;
}

/**
 * Memory (transcripts + index + runner record, scripts/ralph/devin-memory.ts) is
 * ralph's DEFAULT for prd and goal loops, so only turning it OFF needs a flag:
 * `devin: false` -> `--classic`. Absent or true -> nothing (the default applies).
 * Other modes are always classic and get nothing.
 *
 * @param {{mode?: string, devin?: boolean}} config
 * @returns {string[]}
 */
export function classicFlagFor(config) {
  return config.devin === false && (config.mode === 'prd' || config.mode === 'goal') ? ['--classic'] : [];
}

/**
 * Workflow-branch identity, spread into a loop config only where present.
 *
 * ONE copy, shared by all four mode creators. Until 2026-08-06 only
 * `_createPrdLoop` accepted these, so a goal/evolve/gan workflow branch would
 * have silently lost its persona, its context dir and its timeout -- shipping a
 * mode that drops the branch's identity is worse than not shipping it.
 *
 * Absent for ordinary loops, in which case `_buildBaseConfig`'s own
 * timeout/delay defaults apply and `workflowFlagsFor()` emits nothing.
 * `delay` is tested against undefined/null rather than truthiness because 0 is a
 * legitimate value.
 */
export function branchIdentityFields({ timeout, delay, promptPath, personaPath, contextDir } = {}) {
  return {
    ...(timeout ? { timeout } : {}),
    ...(delay !== undefined && delay !== null ? { delay } : {}),
    ...(promptPath ? { promptPath } : {}),
    ...(personaPath ? { personaPath } : {}),
    ...(contextDir ? { contextDir } : {}),
  };
}

/**
 * How a loop child's exit is recorded: exit 0 is `complete`, any other is `failed` --
 * unless the saved status is already `idle`, which only `stopLoop` writes while a child
 * runs: the owner stopped it (killing the child is what made the exit non-zero), so it
 * is `stopped` and stays `idle` on disk. Read from disk because the stop may come
 * through another instance (this service is built per router and per capability call).
 * @param {number|null} code @param {string|undefined} savedStatus
 * @returns {'complete'|'failed'|'stopped'}
 */
export function loopEndStatus(code, savedStatus) {
  if (code === 0) return 'complete';
  return savedStatus === 'idle' ? 'stopped' : 'failed';
}

export class RalphLoopService {
  /**
   * @param {string} configDir - Absolute path to the CONFIG directory
   * @param {string} projectRoot - Absolute path to the project root
   */
  constructor(configDir, projectRoot) {
    if (!configDir) throw new Error('configDir is required');
    if (!projectRoot) throw new Error('projectRoot is required');
    this.configDir = configDir;
    this.projectRoot = projectRoot;
    this.loopsDir = path.join(configDir, 'ralph-loops');
    this._broadcastStateChange = null;
    // listLoopsAsync: the listing running now, and the one follow-up late callers share.
    this._listingInFlight = null;
    this._listingFollowUp = null;
    ensureDir(this.loopsDir);
  }

  setBroadcast(fn) {
    this._broadcastStateChange = fn;
  }

  // --- Storage helpers ---

  /** Read the thin pointer file from CONFIG/ralph-loops/{id}.json */
  _loadPointer(id, src = DISK) {
    return safeParseJsonFile(path.join(this.loopsDir, `${id}.json`), src);
  }

  /** Save a thin pointer to CONFIG/ralph-loops/{id}.json */
  _savePointer(id, directory) {
    atomicWrite(path.join(this.loopsDir, `${id}.json`), JSON.stringify({ id, directory }, null, 2));
  }

  /** Read the full config from {directory}/ralph-loop.json */
  _loadFullConfig(directory, src = DISK) {
    return safeParseJsonFile(path.join(directory, 'ralph-loop.json'), src);
  }

  /** Write full config to {directory}/ralph-loop.json */
  _saveFullConfig(directory, config) {
    atomicWrite(path.join(directory, 'ralph-loop.json'), JSON.stringify(config, null, 2));
  }

  /** Resolve a directory that may be relative (to projectRoot) or absolute. */
  _resolveDir(dir) {
    if (!dir) return null;
    return path.resolve(this.projectRoot, dir);
  }

  /**
   * Load config via pointer -> full config. Returns null on missing/corrupt.
   */
  _loadConfig(id, src = DISK) {
    const pointer = this._loadPointer(id, src);
    if (!pointer || !pointer.directory) return null;
    const dir = this._resolveDir(pointer.directory);
    if (!src.exists(dir)) return null;
    const config = this._loadFullConfig(dir, src);
    if (!config) return null;
    // Ensure required fields have defaults (handles legacy/manually-created configs)
    if (!config.prdFile && config.mode !== 'evolve' && config.mode !== 'goal') config.prdFile = 'prd.md';
    if (!config.progressFile) config.progressFile = 'progress.md';
    if (!config.maxIterations || isNaN(config.maxIterations)) config.maxIterations = 50;
    if (!config.timeout) config.timeout = 3600000;
    if (!config.delay) config.delay = 2000;
    if (!config.stuckThreshold) config.stuckThreshold = 3;
    return config;
  }

  /**
   * Save config to both the project dir and keep the pointer in sync.
   */
  _saveConfig(id, config) {
    this._saveFullConfig(config.directory, config);
    this._savePointer(id, config.directory);
  }

  /**
   * Throw if a ralph-loop.json already exists in the target directory,
   * or if an existing pointer already references it.
   */
  _assertDirectoryNotRegistered(directory) {
    const resolved = this._resolveDir(directory);
    if (!resolved) return;

    // Check if directory already has a ralph-loop.json
    const existing = path.join(resolved, 'ralph-loop.json');
    if (fs.existsSync(existing)) {
      throw new RalphLoopError(
        `Directory already has a Ralph loop (ralph-loop.json exists). Use the existing loop or delete ralph-loop.json first.`,
        409
      );
    }

    // Check if another pointer references the same normalized directory
    const normalizedTarget = resolved.replace(/\\/g, '/').toLowerCase();
    const pointerFiles = fs.readdirSync(this.loopsDir).filter(f => f.endsWith('.json'));
    for (const pf of pointerFiles) {
      const pointer = safeParseJsonFile(path.join(this.loopsDir, pf));
      if (!pointer || !pointer.directory) continue;
      const normalizedPointer = this._resolveDir(pointer.directory).replace(/\\/g, '/').toLowerCase();
      if (normalizedPointer === normalizedTarget) {
        throw new RalphLoopError(
          `Directory is already registered as loop "${pointer.id}". Delete the existing loop first.`,
          409
        );
      }
    }
  }

  /**
   * Read a loop config and enrich with process status + PRD progress.
   */
  _readLoopConfig(id, src = DISK) {
    const config = this._loadConfig(id, src);
    if (!config) return null;

    this._enrichProcessStatus(config);
    if (!config.mode) config.mode = 'prd';
    this._enrichModeState(config, src);
    this._enrichIteration(config, src);
    this._enrichWithWorkflowContext(config, src);

    return config;
  }

  /** Set isProcessAlive from in-memory registry or OS PID check. */
  _enrichProcessStatus(config) {
    const inRegistry = hasProcess(`ralph-${config.id}`);
    const pidAlive = !inRegistry && config.pid ? isPidAlive(config.pid) : false;
    config.isProcessAlive = inRegistry || pidAlive;
  }

  /** Dispatch to mode-specific enrichment. */
  _enrichModeState(config, src = DISK) {
    if (config.mode === 'evolve') this._enrichEvolve(config, src);
    else if (config.mode === 'goal') this._enrichGoal(config, src);
    else if (config.mode === 'gan') this._enrichGan(config, src);
    else this._enrichPrd(config, src);
  }

  _enrichGoal(config, src = DISK) {
    try {
      const raw = src.read(path.join(config.directory, 'goal-state.json'));
      if (raw) {
        const gs = JSON.parse(raw);
        config.iterationsCompleted = gs.iterations ?? 0;
        config.bestScore = gs.bestScore ?? null;
        config.goalHistory = gs.history ?? [];
        const last = Array.isArray(gs.history) && gs.history.length > 0 ? gs.history[gs.history.length - 1] : null;
        config.goalDone = last ? last.done === true : false;
        config.goalStuck = src.exists(path.join(config.directory, 'STUCK'));
      }
    } catch { /* ignore */ }
  }

  _enrichGan(config, src = DISK) {
    // PRD progress (same as PRD mode -- GAN is story-driven)
    try {
      const prdContent = src.read(path.join(config.directory, config.prdFile || 'prd.md'));
      if (prdContent) {
        const { storiesTotal, storiesDone } = countStories(prdContent);
        config.storiesTotal = storiesTotal;
        config.storiesDone = storiesDone;
      }
    } catch { /* ignore */ }

    // Critic state from .last-critique.md and critic-state.json
    try {
      const stuckCriticPath = path.join(config.directory, 'STUCK-CRITIC.md');
      const lastCritiquePath = path.join(config.directory, '.last-critique.md');
      const criticStatePath = path.join(config.directory, 'critic-state.json');

      const stuckCritic = src.exists(stuckCriticPath);
      let lastVerdict = null;
      let lastScore = null;
      let lastSummary = null;
      let findings = [];
      let lastStoryId = null;

      if (src.exists(lastCritiquePath)) {
        const content = src.read(lastCritiquePath);
        const storyMatch = content.match(/# Critic Feedback for (US-[\w-]+)/);
        if (storyMatch) lastStoryId = storyMatch[1];
        const scoreMatch = content.match(/Score: (\d+)\/100/);
        if (scoreMatch) lastScore = parseInt(scoreMatch[1], 10);
        const summaryMatch = content.match(/## Summary\s*\n([^\n]+)/);
        if (summaryMatch) lastSummary = summaryMatch[1];

        // Determine verdict from the Verdict: line written by persistCritique/persistPassedVerdict
        const verdictMatch = content.match(/^Verdict:\s*(passed|failed|uncertain)\s*$/m);
        if (verdictMatch) lastVerdict = verdictMatch[1];

        // Parse findings
        const findingsSection = content.match(/## Findings\s*\n([\s\S]*?)(?=\n##|$)/);
        if (findingsSection) {
          for (const line of findingsSection[1].split('\n')) {
            const m = line.match(/^-\s+\[(\w+)\](?:\s+`([^`]+)`)?\s+(.+)$/);
            if (m) findings.push({ severity: m[1].toLowerCase(), file: m[2] || undefined, msg: m[3] });
          }
        }
      }

      config.criticState = { lastStoryId, lastVerdict, lastScore, lastSummary, findings, stuckCritic };
    } catch { /* ignore */ }
  }

  _enrichEvolve(config, src = DISK) {
    try {
      const raw = src.read(path.join(config.directory, 'evolve-state.json'));
      if (raw) {
        const es = JSON.parse(raw);
        config.bestScore = es.bestScore ?? 0;
        config.iterationsCompleted = es.iterations ?? 0;
        config.evolveHistory = es.history ?? [];
      }
    } catch { /* ignore */ }
  }

  _enrichPrd(config, src = DISK) {
    try {
      const prdContent = src.read(path.join(config.directory, config.prdFile));
      if (prdContent) {
        const { storiesTotal, storiesDone } = countStories(prdContent);
        config.storiesTotal = storiesTotal;
        config.storiesDone = storiesDone;
      }
    } catch { /* ignore */ }
  }

  /** Parse current iteration from log file. */
  _enrichIteration(config, src = DISK) {
    try {
      const logPath = path.join(config.directory, 'ralph-loop.log');
      if (src.exists(logPath)) {
        const logContent = src.read(logPath);
        const iterMatch = logContent.match(/Iteration (\d+) of (\d+)/g);
        if (iterMatch) {
          const last = iterMatch[iterMatch.length - 1];
          const nums = last.match(/(\d+) of (\d+)/);
          if (nums) config.currentIteration = parseInt(nums[1], 10);
        }
      }
    } catch { /* ignore */ }
  }

  /**
   * Detect if a loop directory is under WORKFLOWS/ and enrich config with
   * workflowFolder, workflowName, phaseId, phaseName, branchId, branchName.
   */
  _enrichWithWorkflowContext(config, src = DISK) {
    const workflowsDir = path.join(this.projectRoot, 'WORKFLOWS');
    const normalizedDir = config.directory.replace(/\\/g, '/');
    const normalizedWfDir = workflowsDir.replace(/\\/g, '/');

    if (!normalizedDir.startsWith(normalizedWfDir)) return;

    // Extract the workflow folder name and branch folder from the path
    // Expected pattern: WORKFLOWS/<folder>/branches/<branchId>/...
    const relative = normalizedDir.slice(normalizedWfDir.length + 1);
    const parts = relative.split('/');
    if (parts.length < 3 || parts[1] !== 'branches') return;

    const workflowFolder = parts[0];
    const branchDir = parts[2]; // e.g. "branch-1a"

    try {
      const wfJsonPath = path.join(workflowsDir, workflowFolder, 'workflow.json');
      if (!src.exists(wfJsonPath)) return;
      const wf = JSON.parse(src.read(wfJsonPath));

      config.workflowFolder = workflowFolder;
      config.workflowName = wf.name || workflowFolder;

      // Find which phase contains this branch
      if (wf.phases) {
        for (const phase of wf.phases) {
          if (!phase.branches) continue;
          const branch = phase.branches.find(b => b.id === branchDir);
          if (branch) {
            config.phaseId = phase.id;
            config.phaseName = phase.name;
            config.branchId = branch.id;
            config.branchName = branch.name;
            break;
          }
        }
      }
    } catch { /* ignore malformed workflow */ }
  }

  /**
   * One-time migration: move full configs from CONFIG/ralph-loops/{id}.json
   * into {directory}/ralph-loop.json, leaving thin pointers behind.
   */
  migrateToSelfContained() {
    migrateToSelfContained(this.loopsDir);
  }

  // --- Public service methods ---

  /**
   * List all loops with enriched config (process status, PRD progress).
   * @returns {Array} Sorted by createdAt descending
   */
  listLoops() {
    const files = fs.readdirSync(this.loopsDir).filter(f => f.endsWith('.json'));
    const loops = files
      .map(f => this._readLoopConfig(f.replace('.json', '')))
      .filter(Boolean);

    loops.sort(byNewest);
    return loops;
  }

  /**
   * `listLoops`, without one synchronous filesystem call: the identical list
   * (test/ralph-list-loops-async.test.js). Each pass runs the ordinary listing
   * against memory; every path a pass asked for and did not have is fetched
   * asynchronously, and the pass runs again. A pass with no misses read only
   * loaded files, so its result is exact -- the methods themselves say what they
   * read, and no file list exists to drift from them.
   * @returns {Promise<Array>} Sorted by createdAt descending
   */
  async listLoopsAsync() {
    // ONE LISTING IN FLIGHT (BUILD-26). A page load starts four at once (both
    // list topics, GET / and GET /grouped), each a full walk of every loop's
    // files. A caller that arrives while one runs does NOT take its result --
    // that walk may have read a file before the caller's write -- it shares ONE
    // follow-up listing that starts after the running one ends. Every caller
    // gets its own copy, so one caller's edits cannot leak into another's.
    if (this._listingInFlight) {
      if (!this._listingFollowUp) {
        this._listingFollowUp = this._listingInFlight.catch(() => {}).then(() => {
          this._listingFollowUp = null;
          return this._startListing();
        });
      }
      return structuredClone(await this._listingFollowUp);
    }
    return structuredClone(await this._startListing());
  }

  /** Start one listing and mark it in flight until it settles. */
  _startListing() {
    const p = this._listLoopsOnce().finally(() => {
      if (this._listingInFlight === p) this._listingInFlight = null;
    });
    this._listingInFlight = p;
    return p;
  }

  /** The listing itself; see listLoopsAsync. */
  async _listLoopsOnce() {
    const ids = (await fs.promises.readdir(this.loopsDir))
      .filter(f => f.endsWith('.json'))
      .map(f => f.replace('.json', ''));
    const files = new Map();
    for (let pass = 1; pass <= MAX_LISTING_PASSES; pass++) {
      const misses = new Set();
      const src = memorySource(files, misses);
      const loops = ids.map(id => this._readLoopConfig(id, src)).filter(Boolean);
      if (misses.size === 0) {
        loops.sort(byNewest);
        return loops;
      }
      await Promise.all([...misses].map(async (p) => { files.set(p, await fetchPath(p)); }));
    }
    throw new Error(`listLoopsAsync did not settle in ${MAX_LISTING_PASSES} passes over ${ids.length} loops`);
  }

  /**
   * Get a single loop by ID with progress and output.
   * @param {string} id
   * @returns {object} Loop config with progress and output fields
   * @throws {RalphLoopError} 404 if not found
   */
  getLoop(id) {
    const config = this._readLoopConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const progress = safeReadFile(path.join(config.directory, config.progressFile)) || '';
    const logContent = safeReadFile(path.join(config.directory, 'ralph-loop.log'));
    const output = logContent ? logContent.split('\n').slice(-200) : [];

    return { ...config, progress, output };
  }

  /**
   * Create a new ralph loop.
   * The created loop supports engine resilience features. Agents can optionally create
   * these files in the project directory before or during loop execution:
   * - `steering.md` -- runtime priority directives (read each iteration by the engine)
   * - `guardrails.md` -- project anti-patterns (agent appends, human seeds)
   * - `ralph-state.json` -- auto-created by engine for per-story failure tracking
   * Stories in the PRD can include `Review: llm-judge` for LLM evaluation.
   * @param {{ name: string, directory: string, agent?: string, maxIterations?: number, prdContent: string }} params
   * @returns {object} Created loop config
   * @throws {RalphLoopError} 400 if required fields missing
   */
  /** Build a base config with shared defaults, merging overrides. */
  /**
   * Decide what happens to `ralph-state.json` (per-story failure counts and
   * `blocked` flags) when a loop starts.
   *
   * BINDING: an ordinary restart must PRESERVE the counters. Ralph blocks a story
   * after 3 failures and declares STUCK once every incomplete story is blocked;
   * that is the only thing standing between a non-productive agent and its whole
   * iteration budget. Restarts are routine -- a workflow gate retry restarts the
   * branch, and so does resuming a halted workflow -- so wiping on start made the
   * net structurally incapable of firing. Measured cost: a branch produced ZERO
   * artifacts across 6 consecutive runs without ever reaching STUCK.
   *
   * The wipe still has a legitimate use, hence `reset`: without any way to clear,
   * a story blocked in an earlier run would stay blocked forever. So clearing is
   * now something a caller ASKS for (resetLoop) rather than a side effect of
   * starting.
   *
   * @param {string} directory - the loop directory
   * @param {{reset?: boolean, loopId?: string}} opts
   */
  prepareStateForStart(directory, { reset = false, loopId = '' } = {}) {
    const statePath = path.join(directory, 'ralph-state.json');
    if (!fs.existsSync(statePath)) return;

    if (reset) {
      fs.writeFileSync(statePath, '{}', 'utf-8');
      return;
    }

    // Not a reset: leave the counters alone, but SAY that blocked stories are
    // carried forward. Silence here is what made the old behaviour invisible.
    try {
      const state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
      const blocked = Object.entries(state).filter(([, v]) => v && v.blocked).map(([k]) => k);
      if (blocked.length > 0) {
        console.log(
          `[ralph-loop-service] Loop ${loopId} starts with ${blocked.length} story(ies) still BLOCKED ` +
          `from a previous run: ${blocked.join(', ')}. They keep their failure counts -- reset the loop to clear them.`,
        );
      }
    } catch { /* corrupt file: leave it, ralph recreates it */ }
  }

  _buildBaseConfig(overrides) {
    return {
      id: generateId(),
      status: 'idle',
      createdAt: new Date().toISOString(),
      lastRunAt: null,
      pid: null,
      timeout: 3600000,
      delay: 2000,
      progressFile: 'progress.md',
      ...overrides,
    };
  }

  createLoop({ name, directory, agent, maxIterations, prdContent, prdFile: explicitPrdFile, model, mode, evolveContent, goalContent, judge, guardrailsContent, stuckThreshold, category, runtime, criticEnabled, timeout, delay, promptPath, personaPath, contextDir, devin }) {
    const effectiveMode = mode || 'prd';
    if (devin === true && effectiveMode !== 'prd' && effectiveMode !== 'goal') {
      throw new RalphLoopError(`devin works with prd and goal loops only, not ${effectiveMode}`, 400);
    }

    if (!directory) throw new RalphLoopError('directory is required', 400);

    // Prevent duplicate registrations for the same directory
    this._assertDirectoryNotRegistered(directory);

    // Prevent creating a loop in a directory that contains other loops
    // (destructive stop/reset operations would damage sibling projects)
    if (this._isSharedParentDir(directory)) {
      throw new RalphLoopError('Cannot create a loop in a directory that contains other ralph loops', 400);
    }

    // Branch identity (timeout/delay/promptPath/personaPath/contextDir) is
    // forwarded to EVERY mode -- a workflow branch has an identity whatever
    // engine it runs on.
    const identity = { timeout, delay, promptPath, personaPath, contextDir };

    if (effectiveMode === 'evolve') return this._createEvolveLoop({ name, directory, agent, model, maxIterations, evolveContent, guardrailsContent, stuckThreshold, category, ...identity });
    if (effectiveMode === 'goal') return this._createGoalLoop({ name, directory, agent, model, maxIterations, goalContent, judge, guardrailsContent, stuckThreshold, category, devin, ...identity });
    if (effectiveMode === 'gan') return this._createGanLoop({ name, directory, agent, model, maxIterations, prdContent, prdFile: explicitPrdFile, category, runtime, criticEnabled, stuckThreshold, ...identity });
    return this._createPrdLoop({ name, directory, agent, model, maxIterations, prdContent, prdFile: explicitPrdFile, category, devin, ...identity });
  }

  _createGoalLoop({ name, directory, agent, model, maxIterations, goalContent, judge, guardrailsContent, stuckThreshold, category, devin, timeout, delay, promptPath, personaPath, contextDir }) {
    if (!name || !directory || !goalContent) {
      throw new RalphLoopError('name, directory, and goalContent are required for goal mode', 400);
    }
    if (!/^## Goal/m.test(goalContent)) {
      throw new RalphLoopError('Goal content must have a "## Goal" section', 400);
    }
    if (!/^## Success Criteria/m.test(goalContent)) {
      throw new RalphLoopError('Goal content must have a "## Success Criteria" section', 400);
    }

    ensureDir(directory);
    const config = this._buildBaseConfig({
      name, directory,
      agent: agent || 'pi',
      model: model || undefined,
      maxIterations: maxIterations || 50,
      mode: 'goal',
      goalFile: 'goal.md',
      judge: judge === true,
      stuckThreshold: stuckThreshold || 3,
      category: category || null,
      ...(typeof devin === 'boolean' ? { devin } : {}),
      ...branchIdentityFields({ timeout, delay, promptPath, personaPath, contextDir }),
    });

    this._saveFullConfig(directory, config);
    this._savePointer(config.id, directory);
    atomicWrite(path.join(directory, 'goal.md'), goalContent);
    if (guardrailsContent) {
      atomicWrite(path.join(directory, 'guardrails.md'), guardrailsContent);
    }
    return config;
  }

  _createGanLoop({ name, directory, agent, model, maxIterations, prdContent, prdFile, category, runtime, criticEnabled, stuckThreshold, timeout, delay, promptPath, personaPath, contextDir }) {
    if (!name || !directory) throw new RalphLoopError('name and directory are required', 400);
    if (prdContent !== undefined && !prdContent.trim()) throw new RalphLoopError('prdContent cannot be empty', 400);

    ensureDir(directory);
    const resolvedPrdFile = prdFile || 'prd.md';
    const config = this._buildBaseConfig({
      name, directory,
      agent: agent || 'pi',
      model: model || undefined,
      maxIterations: maxIterations || 50,
      mode: 'gan',
      prdFile: resolvedPrdFile,
      runtime: runtime || 'pi',
      criticEnabled: criticEnabled !== false,
      stuckThreshold: stuckThreshold || 3,
      category: category || null,
      ...branchIdentityFields({ timeout, delay, promptPath, personaPath, contextDir }),
    });

    this._saveFullConfig(directory, config);
    this._savePointer(config.id, directory);
    if (prdContent) {
      atomicWrite(path.join(directory, resolvedPrdFile), prdContent);
    }
    return config;
  }

  _createEvolveLoop({ name, directory, agent, model, maxIterations, evolveContent, guardrailsContent, stuckThreshold, category, timeout, delay, promptPath, personaPath, contextDir }) {
    if (!name || !directory || !evolveContent) {
      throw new RalphLoopError('name, directory, and evolveContent are required for evolve mode', 400);
    }
    if (!/^## Goal/m.test(evolveContent)) {
      throw new RalphLoopError('Evolve content must have a "## Goal" section', 400);
    }

    ensureDir(directory);
    const config = this._buildBaseConfig({
      name, directory,
      agent: agent || 'claude',
      model: model || undefined,
      maxIterations: maxIterations || 50,
      mode: 'evolve',
      evolveFile: 'evolve.md',
      stuckThreshold: stuckThreshold || 3,
      category: category || null,
      ...branchIdentityFields({ timeout, delay, promptPath, personaPath, contextDir }),
    });

    this._saveFullConfig(directory, config);
    this._savePointer(config.id, directory);
    atomicWrite(path.join(directory, 'evolve.md'), evolveContent);
    if (guardrailsContent) {
      atomicWrite(path.join(directory, 'guardrails.md'), guardrailsContent);
    }
    return config;
  }

  _createPrdLoop({ name, directory, agent, model, maxIterations, prdContent, prdFile: explicitPrdFile, category, devin, timeout, delay, promptPath, personaPath, contextDir }) {
    if (!name || !directory || !prdContent) {
      throw new RalphLoopError('name, directory, and prdContent are required', 400);
    }

    const stories = parsePrd(prdContent);
    const noCheckbox = stories.filter(s => s.checkboxes.length === 0);
    if (noCheckbox.length > 0) {
      throw new RalphLoopError(
        `PRD has ${noCheckbox.length} ${noCheckbox.length === 1 ? 'story' : 'stories'} with no checkboxes (${noCheckbox.map(s => s.id).join(', ')}). ` +
        `Each story needs at least one '- [ ]' checkbox for completion tracking.`,
        400
      );
    }

    // Warn about bare bullets (plain `- item` without checkboxes) inside story sections
    const lines = prdContent.split('\n');
    const bareBullets = [];
    let inStory = null;
    for (let i = 0; i < lines.length; i++) {
      const storyHdr = lines[i].match(/^###\s+(US-[\w-]+):/);
      if (storyHdr) { inStory = storyHdr[1]; continue; }
      if (lines[i].startsWith('## ')) { inStory = null; continue; }
      if (inStory && /^\s*-\s+[^\[]/.test(lines[i])) {
        bareBullets.push({ line: i + 1, text: lines[i].trim(), storyId: inStory });
      }
    }
    const bareBulletWarning = bareBullets.length > 0
      ? `${bareBullets.length} bare bullet(s) without checkboxes will not be tracked for completion.`
      : null;

    ensureDir(directory);
    const prdFile = explicitPrdFile || 'prd.md';
    const config = this._buildBaseConfig({
      name, directory,
      agent: agent || 'pi',
      model: model || undefined,
      maxIterations: maxIterations || 50,
      mode: 'prd',
      prdFile,
      category: category || null,
      ...(typeof devin === 'boolean' ? { devin } : {}),
      ...branchIdentityFields({ timeout, delay, promptPath, personaPath, contextDir }),
    });

    this._saveFullConfig(directory, config);
    this._savePointer(config.id, directory);
    atomicWrite(path.join(directory, prdFile), prdContent);
    return bareBulletWarning ? { ...config, bareBulletWarning } : config;
  }

  /**
   * Update editable fields on a loop.
   * @param {string} id
   * @param {object} fields - Subset of { name, agent, maxIterations, directory, timeout, delay }
   * @returns {object} Updated config
   * @throws {RalphLoopError} 404 if not found, 409 if running
   */
  updateLoop(id, fields) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    if (config.status === 'running' && hasProcess(`ralph-${id}`)) {
      throw new RalphLoopError('Cannot edit loop while running', 409);
    }

    // personaPath/contextDir/promptPath are here so a WORKFLOW BRANCH that has
    // already run can have its identity reapplied on restart (see
    // workflow-branch-launcher#resolveBranchIdentity). They are consumed by
    // `workflowFlagsFor`, which tests truthiness, so `null` clears one cleanly.
    const editableFields = ['name', 'agent', 'model', 'maxIterations', 'directory', 'timeout', 'delay', 'stuckThreshold', 'noGit', 'notifyOnItemComplete', 'category', 'personaPath', 'contextDir', 'promptPath', 'devin'];
    for (const field of editableFields) {
      if (fields[field] !== undefined) config[field] = fields[field];
    }

    // Save to (possibly new) directory and update pointer
    this._saveFullConfig(config.directory, config);
    this._savePointer(id, config.directory);
    return config;
  }

  /**
   * Delete a loop (config files only, preserves PRD/progress/code).
   * Also leaves resilience files intact: `steering.md`, `guardrails.md`, `ralph-state.json`.
   * @param {string} id
   * @returns {{ ok: true }}
   * @throws {RalphLoopError} 404 if not found
   */
  deleteLoop(id) {
    const pointerPath = path.join(this.loopsDir, `${id}.json`);
    if (!fs.existsSync(pointerPath)) {
      throw new RalphLoopError('Loop not found', 404);
    }

    // Load pointer to find project directory
    const pointer = this._loadPointer(id);
    const dir = pointer ? this._resolveDir(pointer.directory) : null;

    killProcess(`ralph-${id}`);

    // Remove ralph-loop.json and ralph-loop.log from project dir (leave PRD, progress, code)
    if (dir) {
      try { fs.unlinkSync(path.join(dir, 'ralph-loop.json')); } catch { /* ignore */ }
      try { fs.unlinkSync(path.join(dir, 'ralph-loop.log')); } catch { /* ignore */ }
    }

    // Remove pointer from CONFIG
    try { fs.unlinkSync(pointerPath); } catch { /* ignore */ }

    return { ok: true };
  }

  /**
   * Start the ralph process for a loop.
   * The engine uses per-story blocking (3 failures = BLOCKED) instead of a global circuit breaker.
   * On startup, stale stories (partially checked from crashed iterations) are detected and warned about.
   * Stories with `Review: llm-judge` in the PRD get a separate LLM evaluation pass after agent completion.
   * @param {string} id
   * @returns {{ ok: true, pid: number }}
   * @throws {RalphLoopError} 404 if not found, 409 if already running, 400 if PRD missing
   */
  startLoop(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    if (hasProcess(`ralph-${id}`)) {
      throw new RalphLoopError('Loop is already running', 409);
    }

    const ralphScript = path.join(CODE_ROOT, 'scripts', 'ralph', 'ralph.ts');

    // Validate mode-specific file and build the mode flag
    let modeFlag;
    if (config.mode === 'evolve') {
      const p = path.join(config.directory, config.evolveFile || 'evolve.md');
      if (!fs.existsSync(p)) throw new RalphLoopError('Evolve file not found: ' + p, 400);
      modeFlag = ['--evolve', p];
    } else if (config.mode === 'goal') {
      const p = path.join(config.directory, config.goalFile || 'goal.md');
      if (!fs.existsSync(p)) throw new RalphLoopError('Goal file not found: ' + p, 400);
      modeFlag = ['--goal', p];
    } else if (config.mode === 'gan') {
      const p = path.join(config.directory, config.prdFile || 'prd.md');
      if (!fs.existsSync(p)) throw new RalphLoopError('PRD file not found: ' + p, 400);
      modeFlag = ['--gan', p];
    } else {
      const p = path.join(config.directory, config.prdFile);
      if (!fs.existsSync(p)) throw new RalphLoopError('PRD file not found: ' + p, 400);
      this.prepareStateForStart(config.directory, { reset: false, loopId: id });
      modeFlag = ['--prd', p];
    }

    // safeSpawn('tsx', ...) bypasses npx + the cmd.exe wrapper (conhost leak).
    const spawnArgs = [
      ralphScript,
      ...modeFlag,
      '--agent', config.agent,
      '--max-iterations', String(config.maxIterations),
      '--timeout', String(config.timeout),
      '--delay', String(config.delay),
      '--verbose',
      ...workflowFlagsFor(config),
      ...classicFlagFor(config),
    ];
    if (config.mode === 'evolve') {
      spawnArgs.push('--stuck-threshold', String(config.stuckThreshold || 3));
    }
    if (config.mode === 'goal') {
      spawnArgs.push('--stuck-threshold', String(config.stuckThreshold || 3));
      if (config.judge === true) {
        spawnArgs.push('--judge');
      }
      if (config.verifyEdits) {
        spawnArgs.push('--verify-edits');
      }
    }
    if (config.mode === 'prd' && config.verifyEdits) {
      spawnArgs.push('--verify-edits');
    }
    if (config.mode === 'gan') {
      spawnArgs.push('--stuck-threshold', String(config.stuckThreshold || 3));
      if (config.runtime && config.runtime !== 'pi') {
        spawnArgs.push('--runtime', config.runtime);
      }
      if (config.criticEnabled === false) {
        spawnArgs.push('--no-critic');
      }
    }
    let effectiveModel = config.model || null;
    if (!effectiveModel) {
      const adv = readAdvancedSettings(this.projectRoot);
      if (config.agent === 'claude') {
        if (adv.claude_code_default_model) effectiveModel = adv.claude_code_default_model;
      } else if (adv.default_model) {
        effectiveModel = adv.default_model;
      }
    }
    if (effectiveModel) {
      spawnArgs.push('--model', effectiveModel);
    }

    // Persist the resolved model so the UI can display it
    config.effectiveModel = effectiveModel || '(pi-sdk default)';

    const child = safeSpawn('tsx', spawnArgs, {
      cwd: config.directory,
      projectRoot: CODE_ROOT, // resolve tsx/node_modules against the repo, not the data root
      env: { ...process.env, EXSECAI_DATA_DIR: this.projectRoot }, // ralph reads config from DATA_ROOT
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const logPath = path.join(config.directory, 'ralph-loop.log');
    const logStream = fs.createWriteStream(logPath, { flags: 'a' });
    logStream.write('\n' + '='.repeat(60) + '\n  Resumed: ' + new Date().toISOString() + '\n' + '='.repeat(60) + '\n\n');
    child.stdout.pipe(logStream);
    child.stderr.pipe(logStream);

    registerProcess(`ralph-${id}`, child);

    config.status = 'running';
    config.lastRunAt = new Date().toISOString();
    config.pid = child.pid;
    this._saveFullConfig(config.directory, config);
    this._broadcastStateChange?.('ralph_loop', id, 'running');

    child.on('error', (err) => {
      logError(`[Ralph] Failed to spawn ralph loop ${id}:`, err.message);
      config.status = 'failed';
      config.pid = null;
      try { this._saveFullConfig(config.directory, config); } catch { /* best effort */ }
      try { logStream.end(); } catch { /* ignore */ }
      this._broadcastStateChange?.('ralph_loop', id, 'failed');
      this._announceEnd(id, config, `could not start: ${err.message}`);
    });
    child.on('close', (code) => {
      const end = loopEndStatus(code, this._loadConfig(id)?.status);
      config.status = end === 'stopped' ? 'idle' : end;
      config.pid = null;
      try { this._saveFullConfig(config.directory, config); } catch { /* best effort */ }
      try { logStream.end(); } catch { /* ignore */ }
      this._broadcastStateChange?.('ralph_loop', id, config.status);
      this._announceEnd(id, { ...config, status: end }, end === 'failed' ? `exit code ${code}` : '');
    });

    return { ok: true, pid: child.pid };
  }

  /**
   * A loop ended complete, failed or stopped: tell the worker-events hub (a module-level hub,
   * because this service is built per router and per capability call, so no one
   * instance's callback would hear every loop).
   */
  _announceEnd(id, config, detail) {
    emitWorkerFinished({ kind: 'ralph', name: config.name || id, handle: `ralph/${id}`, status: config.status, detail });
  }

  /**
   * Check if a directory is a parent that contains other registered ralph loops.
   * Destructive git operations must NOT run on shared parent directories.
   * @param {string} directory
   * @returns {boolean}
   */
  _isSharedParentDir(directory) {
    const normalizedDir = path.resolve(directory);
    const loops = this.listLoops();
    for (const cfg of loops) {
      const cfgDir = path.resolve(cfg.directory);
      if (cfgDir !== normalizedDir && cfgDir.startsWith(normalizedDir + path.sep)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Revert uncommitted changes left by a killed iteration.
   * Uses git checkout + clean to restore the project to the last checkpoint.
   * SAFETY: Only operates if directory has its OWN .git and is not a parent of other loops.
   * @param {string} directory - the ralph project directory
   */
  _gitRevertUncommitted(directory) {
    // Directory must have its OWN .git (not inherited from parent)
    const localGit = path.join(directory, '.git');
    if (!fs.existsSync(localGit)) return;
    // Never run destructive ops on a directory that contains other loops
    if (this._isSharedParentDir(directory)) return;

    try {
      execSync('git checkout .', { cwd: directory, stdio: 'ignore', timeout: 10000, windowsHide: true });
      // Clean untracked files but protect definition and config files
      execSync(
        'git clean -fd -e ralph-loop.json -e ralph-loop.log -e trace.jsonl -e .ralph-pi-runner.mjs -e .ralph-gan-pi-runner.mjs -e .ckb -e "*.md"',
        { cwd: directory, stdio: 'ignore', timeout: 10000, windowsHide: true }
      );
    } catch { /* best-effort: git may not be initialized */ }
  }

  /**
   * Clean up orphaned temp files left by a killed process.
   * @param {string} directory - the ralph project directory
   */
  _cleanTempFiles(directory) {
    for (const name of ['.ralph-pi-runner.mjs', '.ralph-gan-pi-runner.mjs', 'trace.jsonl']) {
      const p = path.join(directory, name);
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }

  /**
   * Stop a running ralph loop process.
   * Reverts uncommitted changes from the killed iteration so the next
   * start begins cleanly from the last git checkpoint.
   * @param {string} id
   * @returns {{ ok: true, killed: boolean }}
   * @throws {RalphLoopError} 404 if not found
   */
  stopLoop(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const killed = killProcess(`ralph-${id}`);

    // Only revert if we actually killed a running process
    if (killed) {
      this._gitRevertUncommitted(config.directory);
    }
    // Clean up orphaned temp files (safe regardless)
    this._cleanTempFiles(config.directory);

    config.status = 'idle';
    config.pid = null;
    this._saveFullConfig(config.directory, config);
    this._broadcastStateChange?.('ralph_loop', id, 'idle');

    return { ok: true, killed };
  }

  /**
   * Reset a loop to idle, clearing ralph-state.json and log.
   * @param {string} id
   * @returns {{ ok: true }}
   * @throws {RalphLoopError} 404 if not found, 409 if running
   */
  resetLoop(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    if (hasProcess(`ralph-${id}`)) {
      throw new RalphLoopError('Cannot reset a running loop', 409);
    }

    // Reset status
    config.status = 'idle';
    config.pid = null;

    if (config.mode === 'evolve') {
      // Clear evolve-state.json
      const esPath = path.join(config.directory, 'evolve-state.json');
      if (fs.existsSync(esPath)) fs.unlinkSync(esPath);
      // Clear progress
      const progressPath = path.join(config.directory, config.progressFile || 'progress.md');
      if (fs.existsSync(progressPath)) fs.writeFileSync(progressPath, '', 'utf-8');
    } else if (config.mode === 'goal') {
      // Clear goal-state.json + STUCK + progress
      const gsPath = path.join(config.directory, 'goal-state.json');
      if (fs.existsSync(gsPath)) fs.unlinkSync(gsPath);
      const gStuck = path.join(config.directory, 'STUCK');
      if (fs.existsSync(gStuck)) fs.unlinkSync(gStuck);
      const progressPath = path.join(config.directory, config.progressFile || 'progress.md');
      if (fs.existsSync(progressPath)) fs.writeFileSync(progressPath, '', 'utf-8');
    } else if (config.mode === 'gan') {
      // GAN mode: PRD-like reset + critic state
      const statePath = path.join(config.directory, 'ralph-state.json');
      if (fs.existsSync(statePath)) fs.writeFileSync(statePath, '{}', 'utf-8');
      const progressPath = path.join(config.directory, config.progressFile || 'progress.md');
      if (fs.existsSync(progressPath)) fs.writeFileSync(progressPath, '', 'utf-8');
      const prdPath = path.join(config.directory, config.prdFile || 'prd.md');
      if (fs.existsSync(prdPath)) {
        let prd = fs.readFileSync(prdPath, 'utf-8');
        prd = prd.replace(/^(\s*- )\[x\]/gm, '$1[ ]');
        fs.writeFileSync(prdPath, prd, 'utf-8');
      }
      // Clear GAN-specific state so the loop doesn't immediately re-enter STUCK
      for (const name of ['critic-state.json', 'STUCK-CRITIC.md', '.last-critique.md']) {
        const p = path.join(config.directory, name);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    } else {
      // PRD mode: full context reset
      // Clear ralph-state.json (story progress)
      const statePath = path.join(config.directory, 'ralph-state.json');
      if (fs.existsSync(statePath)) {
        fs.writeFileSync(statePath, '{}', 'utf-8');
      }
      // Clear progress.md so the agent doesn't see previous iteration notes
      const progressPath = path.join(config.directory, config.progressFile || 'progress.md');
      if (fs.existsSync(progressPath)) fs.writeFileSync(progressPath, '', 'utf-8');
      // Uncheck all PRD checkboxes so the agent starts from the first story
      const prdPath = path.join(config.directory, config.prdFile);
      if (prdPath && fs.existsSync(prdPath)) {
        let prd = fs.readFileSync(prdPath, 'utf-8');
        prd = prd.replace(/^(\s*- )\[x\]/gm, '$1[ ]');
        fs.writeFileSync(prdPath, prd, 'utf-8');
      }
    }
    // Shared: clear STUCK for modes that use it
    if (config.mode === 'evolve') {
      const stuckPath = path.join(config.directory, 'STUCK');
      if (fs.existsSync(stuckPath)) fs.unlinkSync(stuckPath);
    }

    // Clear log file
    const logPath = path.join(config.directory, 'ralph-loop.log');
    if (fs.existsSync(logPath)) fs.writeFileSync(logPath, '', 'utf-8');

    // Clean temp files and trace
    this._cleanTempFiles(config.directory);

    // Git hard reset to initial commit to remove all agent-created files
    // SAFETY: Only if directory has its own .git and is not a shared parent
    const localGit = path.join(config.directory, '.git');
    if (fs.existsSync(localGit) && !this._isSharedParentDir(config.directory)) {
      try {
        // Preserve the PRD/evolve/goal file before reset (may not be in initial commit)
        const prdFile = config.prdFile || config.evolveFile || config.goalFile;
        let prdContent = null;
        if (prdFile) {
          const prdPath = path.join(config.directory, prdFile);
          if (fs.existsSync(prdPath)) {
            prdContent = fs.readFileSync(prdPath, 'utf-8');
          }
        }

        const firstCommit = execSync('git rev-list --max-parents=0 HEAD',
          { cwd: config.directory, encoding: 'utf-8', timeout: 10000, windowsHide: true }).trim().split('\n')[0];
        if (firstCommit) {
          execFileSync('git', ['reset', '--hard', firstCommit],
            { cwd: config.directory, stdio: 'ignore', timeout: 10000, windowsHide: true });
        }

        // Restore PRD/evolve file after reset
        if (prdContent && prdFile) {
          fs.writeFileSync(path.join(config.directory, prdFile), prdContent, 'utf-8');
        }
      } catch { /* best-effort: git may not be initialized */ }
    }

    this._saveFullConfig(config.directory, config);
    this._broadcastStateChange?.('ralph_loop', id, 'idle');
    return { ok: true };
  }

  /**
   * Duplicate a loop to a new directory with a new ID.
   * @param {string} id - source loop ID
   * @param {{ name: string, directory: string, copyMode?: 'content' | 'full' }} opts
   * @returns {object} new loop config
   */
  duplicateLoop(id, { name, directory, copyMode = 'content' }) {
    const source = this._loadConfig(id);
    if (!source) throw new RalphLoopError('Loop not found', 404);
    if (!name) throw new RalphLoopError('name is required', 400);
    if (!directory) throw new RalphLoopError('directory is required', 400);

    if (hasProcess(`ralph-${id}`)) {
      throw new RalphLoopError('Cannot duplicate a running loop', 409);
    }

    const resolvedDir = this._resolveDir(directory);
    const normalizedRoot = path.resolve(this.projectRoot);
    const rootWithSep = normalizedRoot + path.sep;
    if (!resolvedDir.startsWith(rootWithSep) && resolvedDir !== normalizedRoot) {
      throw new RalphLoopError('Directory must be within the project root', 400);
    }
    if (fs.existsSync(resolvedDir) && fs.readdirSync(resolvedDir).length > 0) {
      throw new RalphLoopError('Target directory already exists and is non-empty', 400);
    }
    ensureDir(resolvedDir);

    const newId = _generateId();

    // Helper: reset all checked checkboxes to unchecked so the duplicate starts fresh
    const resetCheckboxes = (filePath) => {
      if (!fs.existsSync(filePath)) return;
      const content = fs.readFileSync(filePath, 'utf-8');
      const reset = content.replace(/- \[[xX]\]/g, '- [ ]');
      if (reset !== content) fs.writeFileSync(filePath, reset, 'utf-8');
    };

    // Files whose checkboxes should be reset (PRD / evolve track completion state)
    const taskFiles = [source.prdFile, source.evolveFile, source.goalFile].filter(Boolean);

    if (copyMode === 'full') {
      const EXCLUDE = new Set(['ralph-loop.json', 'ralph-loop.log', '.git', 'STUCK', 'progress.md']);
      fs.cpSync(source.directory, resolvedDir, {
        recursive: true,
        filter: (src) => !EXCLUDE.has(path.basename(src)),
      });
      // Reset checkboxes in copied task files so the duplicate starts fresh
      for (const file of taskFiles) {
        resetCheckboxes(path.join(resolvedDir, file));
      }
    } else {
      // Content mode: copy only definition + guidance files
      const filesToCopy = [
        ...taskFiles,
        'steering.md',
        'guardrails.md',
      ];

      for (const file of filesToCopy) {
        const srcPath = path.join(source.directory, file);
        if (fs.existsSync(srcPath)) {
          fs.copyFileSync(srcPath, path.join(resolvedDir, file));
        }
      }
      // Reset checkboxes in copied task files
      for (const file of taskFiles) {
        resetCheckboxes(path.join(resolvedDir, file));
      }
    }

    // Build new config from source, resetting runtime state
    const newConfig = {
      ...source,
      id: newId,
      name,
      directory: resolvedDir,
      status: 'idle',
      createdAt: new Date().toISOString(),
      lastRunAt: null,
      pid: null,
      effectiveModel: undefined,
    };

    this._saveFullConfig(resolvedDir, newConfig);
    this._savePointer(newId, resolvedDir);
    return newConfig;
  }

  /**
   * Get the last 200 lines of log output.
   * @param {string} id
   * @returns {{ lines: string[] }}
   * @throws {RalphLoopError} 404 if not found
   */
  getOutput(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const content = safeReadFile(path.join(config.directory, 'ralph-loop.log'));
    const lines = content ? content.split('\n').slice(-200) : [];
    return { lines };
  }

  /**
   * Read and parse the PRD file.
   * @param {string} id
   * @returns {{ content: string, stories: Array }}
   * @throws {RalphLoopError} 404 if loop not found
   */
  getPrd(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const content = safeReadFile(path.join(config.directory, config.prdFile));
    if (!content) return { content: '', stories: [] };

    return { content, stories: parsePrd(content) };
  }

  /**
   * Update the PRD file content.
   * @param {string} id
   * @param {string} content
   * @returns {{ ok: true, stories: Array }}
   * @throws {RalphLoopError} 404 if loop not found, 400 if content missing
   */
  updatePrd(id, content) {
    if (content === undefined) {
      throw new RalphLoopError('content required', 400);
    }

    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    atomicWrite(path.join(config.directory, config.prdFile), content);
    return { ok: true, stories: parsePrd(content) };
  }

  /**
   * Scan for loops that claim running status with valid PIDs after server restart.
   * Logs reconciled orphans so operators know what survived the restart.
   */
  reconcileRunningLoops() {
    const loops = this.listLoops();
    let reconciled = 0;
    for (const loop of loops) {
      if (loop.status === 'running' && !loop.isProcessAlive) {
        // Process died between server sessions -- reset to idle
        const config = this._loadConfig(loop.id);
        if (config) {
          config.status = 'idle';
          config.pid = null;
          this._saveFullConfig(config.directory, config);
          console.log(`[Ralph] Reconciled dead loop: ${loop.id} (was running, PID gone)`);
          reconciled++;
        }
      }
    }
    if (reconciled > 0) {
      console.log(`[Ralph] Reconciled ${reconciled} dead loop(s) from previous session`);
    }
  }

  /**
   * Read progress.md content.
   * @param {string} id
   * @returns {{ content: string }}
   * @throws {RalphLoopError} 404 if loop not found
   */
  getProgress(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const content = safeReadFile(path.join(config.directory, config.progressFile)) || '';
    return { content };
  }

  /**
   * Get a FileService instance scoped to a loop's directory.
   * @param {string} id
   * @returns {FileService}
   * @throws {RalphLoopError} 404 if loop not found
   */
  getLoopFileService(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);
    return new FileService(config.directory);
  }

  // --- Evolve mode methods ---

  /**
   * Read and parse evolve-state.json for an evolve loop.
   * @param {string} id
   * @returns {object} Evolve state with bestScore, iterations count, history
   * @throws {RalphLoopError} 404 if loop not found
   */
  getEvolveState(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const esPath = path.join(config.directory, 'evolve-state.json');
    const raw = safeReadFile(esPath);
    if (!raw) return { bestScore: 0, iterations: 0, history: [] };

    try {
      const es = JSON.parse(raw);
      return {
        bestScore: es.bestScore ?? 0,
        iterations: es.iterations ?? 0,
        history: es.history ?? [],
      };
    } catch {
      return { bestScore: 0, iterations: 0, history: [] };
    }
  }

  /**
   * Read and parse goal-state.json for a goal loop. Mirrors getEvolveState:
   * missing/corrupt state file returns the empty-state shape.
   * @param {string} id
   * @returns {object} Goal state with bestScore, iterations count, history
   * @throws {RalphLoopError} 404 if loop not found
   */
  getGoalState(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const gsPath = path.join(config.directory, 'goal-state.json');
    const raw = safeReadFile(gsPath);
    if (!raw) return { bestScore: null, iterations: 0, history: [] };

    try {
      const gs = JSON.parse(raw);
      return {
        bestScore: gs.bestScore ?? null,
        iterations: gs.iterations ?? 0,
        history: gs.history ?? [],
      };
    } catch {
      return { bestScore: null, iterations: 0, history: [] };
    }
  }

  /**
   * Read and parse evolve.md for an evolve loop.
   * @param {string} id
   * @returns {object} Evolve content with parsed sections
   * @throws {RalphLoopError} 404 if loop not found
   */
  getEvolve(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const evolveFile = config.evolveFile || 'evolve.md';
    const content = safeReadFile(path.join(config.directory, evolveFile));
    if (!content) return { content: '', goal: '', verification: '', constraints: '', context: '' };

    const sections = parseMarkdownSections(content);

    return {
      content,
      goal: sections['Goal'] || '',
      verification: sections['Verification'] || '',
      constraints: sections['Constraints'] || '',
      context: sections['Context'] || '',
    };
  }

  /**
   * Update the evolve.md file content.
   * @param {string} id
   * @param {string} content
   * @returns {{ ok: true }}
   * @throws {RalphLoopError} 404 if loop not found, 400 if content invalid
   */
  updateEvolve(id, content) {
    if (content === undefined) {
      throw new RalphLoopError('content required', 400);
    }
    if (!/^## Goal/m.test(content)) {
      throw new RalphLoopError('Evolve content must have a "## Goal" section', 400);
    }

    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const evolveFile = config.evolveFile || 'evolve.md';
    atomicWrite(path.join(config.directory, evolveFile), content);
    return { ok: true };
  }

  /**
   * Read steering.md for a loop.
   * @param {string} id
   * @returns {{ content: string }}
   * @throws {RalphLoopError} 404 if loop not found
   */
  getSteering(id) {
    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    const content = safeReadFile(path.join(config.directory, 'steering.md')) || '';
    return { content };
  }

  /**
   * Update steering.md for a loop.
   * @param {string} id
   * @param {string} content
   * @returns {{ ok: true }}
   * @throws {RalphLoopError} 404 if loop not found
   */
  updateSteering(id, content) {
    if (content === undefined) {
      throw new RalphLoopError('content required', 400);
    }

    const config = this._loadConfig(id);
    if (!config) throw new RalphLoopError('Loop not found', 404);

    atomicWrite(path.join(config.directory, 'steering.md'), content);
    return { ok: true };
  }

}
