import fs from 'fs';
import path from 'path';
import { ensureDir } from '../../../core/file-ops.js';
import { agentFile, isPackFolder } from '../../../core/agent-pack.js';
import { FileService } from './file-service.js';
import { RalphLoopService } from './ralph-loop-service.js';
import { loadWorkflow, loadOrCreateState } from '../../../supervisor/workflow-state.js';
import { startBranch } from '../../../supervisor/workflow-branch-launcher.js';

/**
 * The graph engine is loaded ON DEMAND, and that is a correction.
 *
 * It was imported at the top of this file, which put the TypeScript automation
 * subtree in the SERVER'S BOOT PATH. `run_dashboard.bat` passes
 * `--import tsx/esm` so the real dashboard was fine -- but four test suites
 * spawn `node scripts/dashboard/server/index.js` with no loader, and every one
 * of them died at boot with a raw `ERR_UNKNOWN_FILE_EXTENSION ".ts"` stack out
 * of `node:internal/modules/esm/get_format`. That was argued at the time as the
 * fail-fast choice. It is not: it fails EARLY but it fails OBSCURELY, in a
 * process that was never going to run a graph workflow, and it makes every
 * future spawner of this server a landmine.
 *
 * Deferred, the blast radius is the feature rather than the process: a server
 * without the loader boots and serves everything as before, and only STARTING a
 * workflow needs TypeScript -- where the failure is one sentence naming the
 * loader instead of a module-resolution stack.
 *
 * Since the stage 6 delete gate passed there is no second engine to fall back
 * to, so this is now the only way a workflow runs. The lazy import still earns
 * its keep: a server spawned without the loader boots and serves the whole
 * dashboard, and only a workflow START reports the problem.
 */
async function loadGraphRunner() {
  try {
    return (await import('../../../supervisor/workflow-graph-runner.js')).runGraphWorkflow;
  } catch (err) {
    throw new Error(
      'Running a workflow needs the automation engine (TypeScript). ' +
      'Start the server with `node --import tsx/esm ' +
      'scripts/dashboard/server/index.js`, as run_dashboard.bat does. ' +
      `Underlying error: ${err.message}`,
      { cause: err },
    );
  }
}
import { transition, BRANCH_TRANSITIONS, WORKFLOW_TRANSITIONS } from '../../../supervisor/workflow-fsm.js';
import { parseProjectBrief, generateWorkflow, generateWorkflowFromBrief } from '../../../supervisor/workflow-generator.js';
import { saveState, appendLog, now, findBranch, WorkflowError } from '../../../supervisor/workflow-utils.js';
import * as branchCtrl from './workflow-branch-control.js';
import * as fileOps from './workflow-file-ops.js';
import { reconcileBranchStatuses, reconcileWorkflows as reconcileWorkflowsFn, resetWorkflow as resetWorkflowFn } from './workflow-lifecycle.js';

/**
 * WorkflowService -- thin service layer for workflow CRUD and execution.
 * Follows the same pattern as RalphLoopService.
 */

export { WorkflowError };

/**
 * A branch id is a path segment, so it is whitelisted rather than escaped:
 * must start alphanumeric, so '.' and '..' can never match.
 */
const BRANCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Generate a skeleton phases array for a given topology.
 * Each phase gets a default branch with standard PRD structure.
 */
export function createWorkflowSkeleton(topology) {
  const skeletons = {
    linear: [
      { id: 'phase-1', name: 'Phase 1', dependsOn: [] },
      { id: 'phase-2', name: 'Phase 2', dependsOn: ['phase-1'] },
      { id: 'phase-3', name: 'Phase 3', dependsOn: ['phase-2'] },
    ],
    diamond: [
      { id: 'phase-1', name: 'Discovery', dependsOn: [] },
      { id: 'phase-2', name: 'Track A', dependsOn: ['phase-1'] },
      { id: 'phase-3', name: 'Track B', dependsOn: ['phase-1'] },
      { id: 'phase-4', name: 'Synthesis', dependsOn: ['phase-2', 'phase-3'] },
    ],
    'parallel-start': [
      { id: 'phase-1', name: 'Track A', dependsOn: [] },
      { id: 'phase-2', name: 'Track B', dependsOn: [] },
      { id: 'phase-3', name: 'Track C', dependsOn: [] },
      { id: 'phase-4', name: 'Synthesis', dependsOn: ['phase-1', 'phase-2', 'phase-3'] },
    ],
    'multi-track': [
      { id: 'phase-1', name: 'Discovery', dependsOn: [] },
      { id: 'phase-2', name: 'Pipeline A', dependsOn: ['phase-1'] },
      { id: 'phase-3', name: 'Pipeline B', dependsOn: ['phase-1'] },
      { id: 'phase-4', name: 'Pipeline A - Step 2', dependsOn: ['phase-2'] },
      { id: 'phase-5', name: 'Pipeline B - Step 2', dependsOn: ['phase-3'] },
      { id: 'phase-6', name: 'Integration', dependsOn: ['phase-4', 'phase-5'] },
    ],
  };
  return skeletons[topology] || skeletons.linear;
}

export class WorkflowService {
  constructor(projectRoot, configDir) {
    if (!projectRoot) throw new Error('projectRoot is required');
    if (!configDir) throw new Error('configDir is required');
    this.projectRoot = projectRoot;
    this.configDir = configDir;
    this.workflowsDir = path.join(projectRoot, 'WORKFLOWS');
    this.templatesDir = path.join(this.workflowsDir, '.templates');
    this.loopService = new RalphLoopService(configDir, projectRoot);
    this.loopService.reconcileRunningLoops(); // Clean up stale loops from previous session
    this._runningWorkflows = new Map(); // id -> { promise, commands }
    this.reconcileWorkflows(); // Clean up zombie workflows from previous session
    this._notificationService = null;
    this._broadcastStateChange = null;
    ensureDir(this.workflowsDir);
  }

  setNotificationService(ns) {
    this._notificationService = ns;
  }

  setBroadcast(fn) {
    this._broadcastStateChange = fn;
  }

  async _sendNotification(message) {
    const ns = this._notificationService;
    if (!ns?.isEnabled()) return;
    for (const [, adapter] of ns._adapters) {
      if (!adapter.isEnabled()) continue;
      const chatId = adapter.getDefaultChatId();
      if (!chatId) continue;
      try { await adapter.sendMessage(chatId, message); }
      catch (err) { console.error('[Workflow] Notification error:', err.message); }
    }
  }

  // -----------------------------------------------------------------------
  // List
  // -----------------------------------------------------------------------

  listWorkflows() {
    if (!fs.existsSync(this.workflowsDir)) return [];

    const entries = fs.readdirSync(this.workflowsDir, { withFileTypes: true });
    const workflows = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(this.workflowsDir, entry.name);
      const wfPath = path.join(dir, 'workflow.json');
      if (!fs.existsSync(wfPath)) continue;

      try {
        const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
        const statePath = path.join(dir, 'workflow-state.json');
        const state = fs.existsSync(statePath)
          ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
          : null;

        workflows.push({
          id: wf.id,
          name: wf.name,
          folder: entry.name,
          status: state ? state.status : 'idle',
          currentPhase: state ? state.currentPhase : null,
          phaseCount: wf.phases ? wf.phases.length : 0,
          branchCount: wf.phases ? wf.phases.reduce((sum, p) => sum + (p.branches ? p.branches.length : 0), 0) : 0,
          createdAt: wf.createdAt,
          updatedAt: state ? state.updatedAt : wf.createdAt,
          cost: state ? (state.cost || { total: 0 }) : { total: 0 },
        });
      } catch {
        // Skip malformed workflows
      }
    }

    workflows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return workflows;
  }

  // -----------------------------------------------------------------------
  // Get detail
  // -----------------------------------------------------------------------

  getWorkflow(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const wf = loadWorkflow(dir);
    const state = loadOrCreateState(dir, wf);

    // Read brief if exists
    const briefPath = path.join(dir, 'project-brief.md');
    const brief = fs.existsSync(briefPath) ? fs.readFileSync(briefPath, 'utf8') : null;

    // Read steering if exists
    const steeringPath = path.join(dir, 'steering.md');
    const steering = fs.existsSync(steeringPath) ? fs.readFileSync(steeringPath, 'utf8') : null;

    // Read guardrails if exists
    const guardrailsPath = path.join(dir, 'guardrails.md');
    const guardrails = fs.existsSync(guardrailsPath) ? fs.readFileSync(guardrailsPath, 'utf8') : null;

    return { ...wf, state, brief, steering, guardrails, directory: dir };
  }

  // -----------------------------------------------------------------------
  // Create
  // -----------------------------------------------------------------------

  createWorkflow({ name, briefContent, templateName, topology }) {
    if (!name) throw new WorkflowError('name is required', 400);

    const folder = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const dir = path.join(this.workflowsDir, folder);

    if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'workflow.json'))) {
      throw new WorkflowError('Workflow with this name already exists', 409);
    }

    ensureDir(dir);

    // If template, copy it
    if (templateName) {
      const templatePath = path.join(this.templatesDir, templateName);
      if (fs.existsSync(templatePath)) {
        briefContent = fs.readFileSync(templatePath, 'utf8');
      }
    }

    if (briefContent) {
      const briefPath = path.join(dir, 'project-brief.md');
      fs.writeFileSync(briefPath, briefContent, 'utf8');
    }

    // Generate a minimal workflow.json if no brief
    if (!briefContent) {
      // Use topology skeleton or default single-phase
      const skeletonPhases = topology
        ? createWorkflowSkeleton(topology)
        : null;

      const phases = skeletonPhases
        ? skeletonPhases.map((sp, i) => {
            const branchId = `branch-${sp.id.replace('phase-', '')}a`;
            return {
              ...sp,
              branches: [{
                id: branchId,
                name: 'Branch A',
                agent: 'pi',
                agentPersona: null,
                prdFile: `branches/${branchId}/prd.md`,
                contextDir: `branches/${branchId}/context/`,
                maxIterations: 10,
                timeout: 1800000,
                delay: 2000,
              }],
              gate: null,
            };
          })
        : [{
            id: 'phase-1',
            name: 'Phase 1',
            dependsOn: [],
            branches: [{
              id: 'branch-1a',
              name: 'Branch A',
              agent: 'pi',
              agentPersona: null,
              prdFile: 'branches/branch-1a/prd.md',
              contextDir: 'branches/branch-1a/context/',
              maxIterations: 10,
              timeout: 1800000,
              delay: 2000,
            }],
            gate: null,
          }];

      const wf = {
        id: 'wf_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        name,
        version: 1,
        createdAt: now(),
        briefPath: 'project-brief.md',
        context: { sharedDir: 'context/', skills: [] },
        phases,
      };

      ensureDir(path.join(dir, 'agents'));
      ensureDir(path.join(dir, 'context'));
      ensureDir(path.join(dir, 'output'));

      // Create branch directories and PRDs for each phase
      for (const phase of phases) {
        for (const branch of phase.branches) {
          const branchDir = path.join(dir, 'branches', branch.id);
          ensureDir(branchDir);
          ensureDir(path.join(branchDir, 'context'));
          fs.writeFileSync(path.join(branchDir, 'prd.md'), `# PRD: ${branch.name}\n\n## Overview\n\n## User Stories\n\n### US-001: Initial Story\nPriority: 1\n\n- [ ] Task 1\n- [ ] Task 2\n`, 'utf8');
        }
      }

      fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(wf, null, 2), 'utf8');

      return { ...wf, folder, directory: dir };
    }

    // Generate from brief
    return this.generateFromBrief(folder);
  }

  // -----------------------------------------------------------------------
  // Generate from brief
  // -----------------------------------------------------------------------

  generateFromBrief(idOrFolder, opts = {}) {
    const dir = this._resolveDir(idOrFolder) || path.join(this.workflowsDir, idOrFolder);
    const briefPath = path.join(dir, 'project-brief.md');
    if (!fs.existsSync(briefPath)) throw new WorkflowError('project-brief.md not found', 400);

    const wf = generateWorkflowFromBrief(briefPath, dir, { ...opts, projectRoot: this.projectRoot });
    return { ...wf, folder: path.basename(dir), directory: dir };
  }

  // -----------------------------------------------------------------------
  // Update workflow.json
  // -----------------------------------------------------------------------

  // `_assertEngineChangeable` lived here until 2026-09-10. It guarded a mid-run
  // engine SWAP -- handing one engine a `workflow-state.json` the other wrote.
  // With one engine there is nothing to swap to, so the guard went with the
  // second engine rather than being left as a check that can never fire.

  updateWorkflow(idOrFolder, data) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const wfPath = path.join(dir, 'workflow.json');
    const existing = JSON.parse(fs.readFileSync(wfPath, 'utf8'));

    // ENGINE. There is only one now, so `'graph'` is accepted and does nothing,
    // and `'legacy'` is REFUSED rather than ignored.
    //
    // Silently accepting a value that no longer changes anything is precisely
    // this codebase's most-repeated defect wearing the opposite face: the control
    // that used to reach the graph branch would become a control that reads as if
    // it could reach the legacy one. A 410 says what happened.
    if (data.engine !== undefined) {
      if (data.engine !== 'graph') {
        throw new WorkflowError(
          `engine "${data.engine}" no longer exists: the legacy orchestrator was removed once the ` +
          'stage 6 delete gate passed. Every workflow runs on the graph engine.', 410);
      }
    }

    // Merge only allowed fields
    if (data.name !== undefined) existing.name = data.name;
    if (data.phases !== undefined) existing.phases = data.phases;
    if (data.context !== undefined) existing.context = data.context;
    if (data.budget !== undefined) existing.budget = data.budget;
    if (data.budgetAction !== undefined) existing.budgetAction = data.budgetAction;
    if (data.maxParallelBranches !== undefined) existing.maxParallelBranches = data.maxParallelBranches;
    if (data.parallelPhases !== undefined) existing.parallelPhases = data.parallelPhases;
    if (data.model !== undefined) existing.model = data.model;
    existing.version = (existing.version || 0) + 1;

    fs.writeFileSync(wfPath, JSON.stringify(existing, null, 2), 'utf8');
    return existing;
  }

  // -----------------------------------------------------------------------
  // Duplicate
  // -----------------------------------------------------------------------

  duplicateWorkflow(sourceId, { name }) {
    if (!name) throw new WorkflowError('name is required', 400);

    const sourceDir = this._resolveDirOrThrow(sourceId);

    // Guard against duplicating a running workflow
    const sourceWf = loadWorkflow(sourceDir);
    if (this._runningWorkflows.has(sourceWf.id)) {
      throw new WorkflowError('Cannot duplicate a running workflow -- stop it first', 409);
    }

    const folder = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const targetDir = path.join(this.workflowsDir, folder);
    if (fs.existsSync(targetDir) && fs.existsSync(path.join(targetDir, 'workflow.json'))) {
      throw new WorkflowError('Workflow with this name already exists', 409);
    }

    // Copy entire directory tree
    fs.cpSync(sourceDir, targetDir, { recursive: true });

    // Regenerate workflow.json with new id/name/createdAt
    const wfPath = path.join(targetDir, 'workflow.json');
    const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
    wf.id = 'wf_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    wf.name = name;
    wf.createdAt = new Date().toISOString();
    wf.version = 1;
    fs.writeFileSync(wfPath, JSON.stringify(wf, null, 2), 'utf8');

    // Delete runtime artifacts
    for (const f of ['workflow-state.json', 'workflow-layout.json', 'workflow.log']) {
      try { fs.unlinkSync(path.join(targetDir, f)); } catch { /* ignore */ }
    }

    // Clean branch runtime artifacts (keep definition files)
    const branchesDir = path.join(targetDir, 'branches');
    if (fs.existsSync(branchesDir)) {
      for (const branch of fs.readdirSync(branchesDir)) {
        const branchPath = path.join(branchesDir, branch);
        if (!fs.statSync(branchPath).isDirectory()) continue;
        const KEEP = new Set(['prd.md', 'mission.md', 'evolve.md', 'PROMPT.md', 'context']);
        for (const item of fs.readdirSync(branchPath)) {
          if (!KEEP.has(item)) {
            fs.rmSync(path.join(branchPath, item), { recursive: true, force: true });
          }
        }
      }
    }

    return this.getWorkflow(folder);
  }

  // -----------------------------------------------------------------------
  // Delete
  // -----------------------------------------------------------------------

  deleteWorkflow(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    // Stop if running (best-effort; complete/idle/terminal workflows have nothing to stop)
    try { this.stopWorkflow(idOrFolder); } catch { /* ignore FSM errors for non-running states */ }

    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true };
  }

  // -----------------------------------------------------------------------
  // Start / Stop
  // -----------------------------------------------------------------------

  startWorkflow(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const wf = loadWorkflow(dir);
    const wfId = wf.id;

    if (this._runningWorkflows.has(wfId)) {
      throw new WorkflowError('Workflow is already running', 409);
    }

    // Check persisted state to prevent double-start after server restart
    const existingState = loadOrCreateState(dir, wf);
    if (existingState.status === 'running') {
      throw new WorkflowError('Workflow is already running (persisted state)', 409);
    }

    // Reset failed/paused/upstream_failed branches and gates when restarting a halted, complete, or failed workflow
    if (existingState.status === 'halted' || existingState.status === 'complete' || existingState.status === 'failed') {
      const previousHaltReason = existingState.haltReason;
      delete existingState.haltReason;
      delete existingState.haltDetails;

      for (const [phaseId, ps] of Object.entries(existingState.phases)) {
        if (ps.status === 'complete') continue;
        for (const [branchId, bs] of Object.entries(ps.branches)) {
          if (bs.status === 'failed' || bs.status === 'paused' || bs.status === 'upstream_failed') {
            bs.status = 'pending';
            bs.completedAt = null;
            bs.restarts = 0;
          }
        }
        if (ps.gate) {
          ps.gate.status = 'pending';
          // Do NOT reset retries -- preserve retry count across stop/resume cycles
          // so maxRetries enforcement works correctly
        }
        if (ps.status === 'upstream_failed') {
          ps.status = 'pending';
        } else if (ps.status !== 'complete') {
          ps.status = 'pending';
        }
      }

      if (!existingState.events) existingState.events = [];
      existingState.events.push({ type: 'resumed', previousHaltReason, at: now() });
      existingState.status = 'pending';
      saveState(dir, existingState);
    }

    const entry = { promise: null, commands: [], gateChild: null };

    // THE GRAPH ENGINE IS THE ONLY ENGINE. The `engine` flag defaulted to the
    // legacy orchestrator until the `INTEGRATION-PLAN.md` stage 6 delete gate
    // passed on 2026-09-10; `engine: "graph"` is now what every workflow gets,
    // set or not.
    //
    // What the gate actually required, and what it produced:
    //   - every legacy test with a passing twin -- 25 in
    //     `test/automation-equivalence.test.js`, which found FOUR live defects
    //     the twins alone would not have (the gate judge running on a different
    //     model across nineteen gates, a failed concurrent phase notifying
    //     "halted", and two more);
    //   - real workflows completed here -- five shapes on written-for-the-smoke
    //     workflows, then the owner's own `test` workflow resumed from its real
    //     August state: three branches driven to 12/12 acceptance criteria, 24
    //     source files, and two gates judged and passed by a real model. It
    //     stopped at phase 5 of 7 because a 9B judge answered in Markdown
    //     instead of JSON -- a model limit, not an engine one, and the engine
    //     handled it exactly as its outage contract says.
    //
    // `runGraphWorkflow` was always a DROP-IN -- same signature, same
    // `entry.commands` control plane, same `workflow-state.json`, same returned
    // state -- which is why removing the branch costs one line.
    entry.promise = (async () => {
      const run = await loadGraphRunner();
      return run(dir, this.loopService, {
        projectRoot: this.projectRoot,
        entry,
        onNotify: (type, name, state) => {
          let msg;
          if (type === 'halted') msg = `[Workflow HALTED] ${name}`;
          else if (type === 'failed') msg = `[Workflow FAILED] ${name}`;
          else msg = `[Workflow COMPLETE] ${name} (cost: $${(state.cost?.total || 0).toFixed(2)})`;
          this._sendNotification(msg);
          const broadcastStatus = type === 'halted' ? 'halted' : type === 'failed' ? 'failed' : 'complete';
          this._broadcastStateChange?.('workflow', wfId, broadcastStatus);
        },
      });
    })().catch(err => {
      console.error(`[Workflow] Error running ${wfId}:`, err.message);
      this._sendNotification(`[Workflow FAILED] ${wf.name}: ${err.message}`);
      // Update state to failed
      try {
        const state = loadOrCreateState(dir, wf);
        state.status = 'failed';
        saveState(dir, state);
      } catch { /* best effort */ }
      this._broadcastStateChange?.('workflow', wfId, 'failed');
    }).finally(() => {
      this._runningWorkflows.delete(wfId);
    });

    this._runningWorkflows.set(wfId, entry);
    this._broadcastStateChange?.('workflow', wfId, 'running');
    return { ok: true, workflowId: wfId };
  }

  stopWorkflow(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const wf = loadWorkflow(dir);
    const entry = this._runningWorkflows.get(wf.id);

    if (entry) {
      // Workflow IS running -- post command to orchestrator's queue
      return new Promise((resolve, reject) => {
        entry.commands.push({ type: 'stop_workflow', resolve, reject });
      });
    }

    // Workflow not running -- no competing writer, safe to mutate disk directly
    const state = loadOrCreateState(dir, wf);

    // Already halted or failed -- nothing to stop, return success silently
    if (state.status === 'halted' || state.status === 'failed') {
      return { ok: true };
    }

    transition(WORKFLOW_TRANSITIONS, state.status, 'halted', 'workflow');

    // Stop all running branches
    for (const phaseId of Object.keys(state.phases)) {
      const ps = state.phases[phaseId];
      for (const branchId of Object.keys(ps.branches)) {
        const bs = ps.branches[branchId];
        if (bs.status === 'running') {
          if (bs.ralphLoopId) {
            try { this.loopService.stopLoop(bs.ralphLoopId); } catch { /* best effort */ }
          }
          bs.status = transition(BRANCH_TRANSITIONS, bs.status, 'failed', 'branch');
          bs.pid = null;
        }
      }
    }

    state.status = 'halted';
    state.haltReason = 'user_stopped';
    state.haltDetails = {};
    saveState(dir, state);
    this._broadcastStateChange?.('workflow', wf.id, 'halted');
    return { ok: true };
  }

  // -----------------------------------------------------------------------
  // Steering
  // -----------------------------------------------------------------------

  updateSteering(idOrFolder, content) {
    const dir = this._resolveDirOrThrow(idOrFolder);
    fs.writeFileSync(path.join(dir, 'steering.md'), content, 'utf8');
    return { ok: true };
  }

  updateGuardrails(idOrFolder, content) {
    const dir = this._resolveDirOrThrow(idOrFolder);
    fs.writeFileSync(path.join(dir, 'guardrails.md'), content, 'utf8');
    return { ok: true };
  }

  // -----------------------------------------------------------------------
  // Branches (delegated to workflow-branch-control.js)
  // -----------------------------------------------------------------------

  listBranches(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const wf = loadWorkflow(dir);
    const state = loadOrCreateState(dir, wf);
    const branches = [];

    for (const phase of wf.phases) {
      for (const branch of phase.branches) {
        const bs = state.phases[phase.id]?.branches[branch.id] || {};
        let loopDetail = null;
        if (bs.ralphLoopId) {
          try { loopDetail = this.loopService.getLoop(bs.ralphLoopId); } catch { /* ignore */ }
        }
        branches.push({
          ...branch,
          phaseId: phase.id,
          phaseName: phase.name,
          status: bs.status || 'pending',
          ralphLoopId: bs.ralphLoopId,
          loop: loopDetail,
        });
      }
    }

    return branches;
  }

  pauseBranch(idOrFolder, branchId) { return branchCtrl.pauseBranch(this, idOrFolder, branchId); }
  stopBranch(idOrFolder, branchId) { return branchCtrl.stopBranch(this, idOrFolder, branchId); }
  playBranch(idOrFolder, branchId) { return branchCtrl.playBranch(this, idOrFolder, branchId); }
  skipBranch(idOrFolder, branchId) { return branchCtrl.skipBranch(this, idOrFolder, branchId); }
  resetBranch(idOrFolder, branchId, opts) { return branchCtrl.resetBranch(this, idOrFolder, branchId, opts); }

  // -----------------------------------------------------------------------
  // Agents
  // -----------------------------------------------------------------------

  listAgents(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const workflowAgentsDir = path.join(dir, 'agents');
    const agents = [];

    if (fs.existsSync(workflowAgentsDir)) {
      for (const file of fs.readdirSync(workflowAgentsDir).filter(f => f.endsWith('.md'))) {
        agents.push({
          name: file,
          path: `agents/${file}`,
          content: fs.readFileSync(path.join(workflowAgentsDir, file), 'utf8'),
        });
      }
    }

    // Also list global agents
    const globalAgentsDir = path.join(this.projectRoot, 'AGENTS');
    if (fs.existsSync(globalAgentsDir)) {
      const packs = fs.readdirSync(globalAgentsDir, { withFileTypes: true }).filter(isPackFolder);
      for (const { name: slug } of packs) {
        let content;
        try {
          content = fs.readFileSync(agentFile(globalAgentsDir, slug), 'utf8');
        } catch (e) {
          if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; // a folder that is not a pack
          throw e;
        }
        agents.push({
          name: `${slug}/agent.md`,
          path: `../../AGENTS/${slug}/agent.md`,
          content,
          global: true,
        });
      }
    }

    return agents;
  }

  updateAgent(idOrFolder, agentName, content) {
    const dir = this._resolveDirOrThrow(idOrFolder);
    const agentPath = path.join(dir, 'agents', agentName);
    ensureDir(path.dirname(agentPath));
    fs.writeFileSync(agentPath, content, 'utf8');
    return { ok: true };
  }

  // -----------------------------------------------------------------------
  // Context files
  // -----------------------------------------------------------------------

  /**
   * FileService rooted at a workflow's context directory -- the single seam for
   * ALL context I/O (list, upload, download, delete). Rooting the service at the
   * context dir is what makes traversal impossible and names sanitized +
   * collision-safe BY CONSTRUCTION: every path a caller supplies is resolved
   * against this root, so a hostile `../../../evil.js` cannot leave it.
   * Mirrors `RalphLoopService.getLoopFileService` (which likewise builds a fresh
   * instance per call -- a FileService holds no state beyond its resolved root).
   *
   * @param {string} idOrFolder - Workflow id or folder name
   * @param {string} [branch] - Branch id; targets `branches/<branch>/context`
   * @returns {FileService}
   */
  getContextFileService(idOrFolder, branch) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    let contextDir;
    if (branch === undefined || branch === null || branch === '') {
      contextDir = path.join(dir, 'context');
    } else {
      if (typeof branch !== 'string' || !BRANCH_ID_RE.test(branch)) {
        throw new WorkflowError('Invalid branch id', 400);
      }
      contextDir = path.join(dir, 'branches', branch, 'context');
    }

    ensureDir(contextDir);
    return new FileService(contextDir);
  }

  /**
   * List context files. Paths are relative to the context directory, so a
   * listing entry's `path` feeds straight back into download/delete.
   * @param {string} idOrFolder
   * @param {string} [branch]
   */
  listContext(idOrFolder, branch) {
    return this.getContextFileService(idOrFolder, branch).readDir('').children;
  }

  // -----------------------------------------------------------------------
  // Templates
  // -----------------------------------------------------------------------

  listTemplates() {
    if (!fs.existsSync(this.templatesDir)) return [];
    return fs.readdirSync(this.templatesDir)
      .filter(f => f.endsWith('.md'))
      .map(f => {
        const content = fs.readFileSync(path.join(this.templatesDir, f), 'utf8');
        const titleMatch = content.match(/^#\s+(?:Project:\s*)?(.+)/m);
        return {
          name: titleMatch ? titleMatch[1].trim() : f.replace('.md', ''),
          filename: f,
          description: content.split('\n').find(l => l.trim() && !l.startsWith('#'))?.trim() || '',
        };
      });
  }

  // -----------------------------------------------------------------------
  // Log
  // -----------------------------------------------------------------------

  getLog(idOrFolder) {
    const dir = this._resolveDirOrThrow(idOrFolder);
    const logPath = path.join(dir, 'workflow.log');
    if (!fs.existsSync(logPath)) return { lines: [] };
    const allLines = fs.readFileSync(logPath, 'utf8').split('\n');
    return { lines: allLines.slice(-200) };
  }

  getBranchLog(idOrFolder, branchId) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    const wf = loadWorkflow(dir);
    const state = loadOrCreateState(dir, wf);

    // Find the branch in state to get its ralph loop ID
    let bs = null;
    for (const phase of wf.phases) {
      const b = phase.branches.find(br => br.id === branchId);
      if (b) {
        bs = state.phases[phase.id]?.branches[branchId];
        break;
      }
    }

    if (!bs) throw new WorkflowError('Branch not found', 404);

    // Try ralph-loop.log in the branch directory
    const branchLogPath = path.join(dir, 'branches', branchId, 'ralph-loop.log');
    if (fs.existsSync(branchLogPath)) {
      const allLines = fs.readFileSync(branchLogPath, 'utf8').split('\n');
      return { lines: allLines.slice(-200) };
    }

    // Fallback: if branch has a ralph loop, try getting log from loop service
    if (bs.ralphLoopId) {
      try {
        const loopDetail = this.loopService.getLoop(bs.ralphLoopId);
        if (loopDetail?.directory) {
          const loopLogPath = path.join(loopDetail.directory, 'ralph-loop.log');
          if (fs.existsSync(loopLogPath)) {
            const allLines = fs.readFileSync(loopLogPath, 'utf8').split('\n');
            return { lines: allLines.slice(-200) };
          }
        }
      } catch { /* ignore */ }
    }

    return { lines: [] };
  }

  // -----------------------------------------------------------------------
  // Output files (delegated to workflow-file-ops.js)
  // -----------------------------------------------------------------------

  listOutput(idOrFolder) {
    return fileOps.listOutput(this._resolveDirOrThrow(idOrFolder));
  }

  resolveOutputFile(idOrFolder, filePath) {
    return fileOps.resolveOutputFile(this._resolveDirOrThrow(idOrFolder), filePath);
  }

  writeOutputFile(idOrFolder, filePath, content, options = {}) {
    return fileOps.writeOutputFile(this._resolveDirOrThrow(idOrFolder), filePath, content, options);
  }

  // -----------------------------------------------------------------------
  // Brief
  // -----------------------------------------------------------------------

  updateBrief(idOrFolder, content) {
    const dir = this._resolveDirOrThrow(idOrFolder);
    fs.writeFileSync(path.join(dir, 'project-brief.md'), content, 'utf8');
    return { ok: true };
  }

  getLayout(idOrFolder) {
    return fileOps.getLayout(this._resolveDirOrThrow(idOrFolder));
  }

  updateLayout(idOrFolder, data) {
    return fileOps.updateLayout(this._resolveDirOrThrow(idOrFolder), data);
  }

  // -----------------------------------------------------------------------
  // Lifecycle (delegated to workflow-lifecycle.js)
  // -----------------------------------------------------------------------

  _reconcileBranchStatuses(dir, state) {
    reconcileBranchStatuses(this.loopService, dir, state);
  }

  reconcileWorkflows() {
    reconcileWorkflowsFn(this.loopService, this.workflowsDir);
  }

  resetWorkflow(idOrFolder, opts) {
    return resetWorkflowFn(this, idOrFolder, opts);
  }

  // -----------------------------------------------------------------------
  // Rebuild from brief (destructive: cleans all artifacts, regenerates)
  // -----------------------------------------------------------------------

  rebuildWorkflow(idOrFolder, { preserveGuardrails = true } = {}) {
    const dir = this._resolveDirOrThrow(idOrFolder);

    // 1. Validate brief exists
    const briefPath = path.join(dir, 'project-brief.md');
    if (!fs.existsSync(briefPath)) {
      throw new WorkflowError('project-brief.md not found -- cannot rebuild without a brief', 400);
    }

    // 2. Refuse rebuild while running
    const wf = loadWorkflow(dir);
    if (this._runningWorkflows.has(wf.id)) {
      throw new WorkflowError('Cannot rebuild a running workflow -- stop it first', 409);
    }

    // 3. Collect ralph loop IDs from state before deleting
    const statePath = path.join(dir, 'workflow-state.json');
    const loopIds = [];
    if (fs.existsSync(statePath)) {
      try {
        const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        for (const ps of Object.values(state.phases || {})) {
          for (const bs of Object.values(ps.branches || {})) {
            if (bs.ralphLoopId) loopIds.push(bs.ralphLoopId);
          }
        }
      } catch { /* ignore corrupt state */ }
    }

    // 4. Delete ralph loop configs via loopService
    for (const loopId of loopIds) {
      try { this.loopService.deleteLoop(loopId); } catch { /* best effort */ }
    }

    // 5. Optionally preserve guardrails content
    let guardrailsContent = null;
    if (preserveGuardrails) {
      const guardrailsPath = path.join(dir, 'guardrails.md');
      if (fs.existsSync(guardrailsPath)) {
        try { guardrailsContent = fs.readFileSync(guardrailsPath, 'utf8'); } catch { /* ignore */ }
      }
    }

    // 6. Delete root engine files
    const rootFiles = ['workflow.json', 'workflow-state.json', 'workflow.log', 'workflow-layout.json', 'steering.md', 'guardrails.md'];
    for (const f of rootFiles) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore missing */ }
    }

    // 7. Delete agents/ directory
    const agentsDir = path.join(dir, 'agents');
    if (fs.existsSync(agentsDir)) {
      fs.rmSync(agentsDir, { recursive: true, force: true });
    }

    // 8. Delete output/ and synthesis/ directories
    for (const sub of ['output', 'synthesis']) {
      const subDir = path.join(dir, sub);
      if (fs.existsSync(subDir)) {
        fs.rmSync(subDir, { recursive: true, force: true });
      }
    }

    // 9. Clean branch directories: delete everything EXCEPT context/
    const branchesDir = path.join(dir, 'branches');
    if (fs.existsSync(branchesDir)) {
      for (const entry of fs.readdirSync(branchesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const branchDir = path.join(branchesDir, entry.name);
        for (const item of fs.readdirSync(branchDir, { withFileTypes: true })) {
          if (item.name === 'context') continue; // preserve context/
          const itemPath = path.join(branchDir, item.name);
          fs.rmSync(itemPath, { recursive: true, force: true });
        }
      }
    }

    // 10. Regenerate from brief
    const result = this.generateFromBrief(idOrFolder, { force: true });

    // 11. Clean up orphaned branch dirs not in the new workflow
    if (fs.existsSync(branchesDir) && result.phases) {
      const validBranchIds = new Set();
      for (const phase of result.phases) {
        for (const branch of (phase.branches || [])) {
          validBranchIds.add(branch.id);
        }
      }
      for (const entry of fs.readdirSync(branchesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (!validBranchIds.has(entry.name)) {
          // Orphaned branch dir -- only remove if context/ is empty or missing
          const contextDir = path.join(branchesDir, entry.name, 'context');
          const hasContext = fs.existsSync(contextDir) &&
            fs.readdirSync(contextDir).length > 0;
          if (!hasContext) {
            fs.rmSync(path.join(branchesDir, entry.name), { recursive: true, force: true });
          }
        }
      }
    }

    // 12. Restore guardrails if preserved
    if (guardrailsContent) {
      fs.writeFileSync(path.join(dir, 'guardrails.md'), guardrailsContent, 'utf8');
    }

    // 13. Broadcast state change
    if (result.id) {
      this._broadcastStateChange?.('workflow', result.id, 'idle');
    }

    // 14. Return regenerated workflow
    return result;
  }

  // -----------------------------------------------------------------------
  // Internal helpers
  // -----------------------------------------------------------------------

  _resolveDir(idOrFolder) {
    // Try as folder name
    const byFolder = path.join(this.workflowsDir, idOrFolder);
    if (fs.existsSync(path.join(byFolder, 'workflow.json'))) return byFolder;

    // Try scanning for matching workflow id
    if (fs.existsSync(this.workflowsDir)) {
      for (const entry of fs.readdirSync(this.workflowsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const wfPath = path.join(this.workflowsDir, entry.name, 'workflow.json');
        if (fs.existsSync(wfPath)) {
          try {
            const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
            if (wf.id === idOrFolder) return path.join(this.workflowsDir, entry.name);
          } catch { /* skip */ }
        }
      }
    }

    return null;
  }

  _resolveDirOrThrow(idOrFolder) {
    const dir = this._resolveDir(idOrFolder);
    if (!dir) throw new WorkflowError('Workflow not found', 404);
    return dir;
  }
}
