/**
 * The factory steps a task runs BEFORE its agent session (supervisor.js#runTask):
 * specialist multi-agent pre-analysis, hierarchical pre-execution planning, and
 * auto-decomposition of that plan into child tasks. Each step is optional and a
 * failing one is logged and skipped -- the task proceeds with the standard agent.
 *
 * Every collaborator is passed in, already bound to the supervisor's roots, so the
 * steps can be tested with fakes and no model.
 */
import path from 'path';
import { parseTaskField } from '../core/parse-task.js';

/**
 * @param {{name: string, path: string, content: string}} task
 * @param {object} deps
 * @param {(key: string, def: unknown) => any} deps.getAdvancedSetting
 * @param {(task, goal, context, registry) => Promise<any>} deps.orchestrateMultiAgentWorkflow
 * @param {(task, options, spawn, registry) => Promise<any>} deps.planTaskHierarchically
 * @param {(task, plan, project, log) => {steps: unknown[]}|null} deps.materializePlan
 * @param {(childTasks: number) => void} deps.onDecomposed completes the parent (status,
 *   result.json, log close); a throw is caught like any other decompose failure
 * @param {Function} deps.spawnSubagent
 * @param {typeof import('./subagent.js').factoryRoleModel} deps.factoryRoleModel
 * @param {object|null} deps.subagentRegistry
 * @param {{logEvent: Function}} deps.trace
 * @param {(msg: string) => void} deps.log
 * @returns {Promise<{multiAgentResult: any, preExecutionPlan: any, shouldPlanHierarchically: boolean, decomposedInto: number|null}>}
 *   `decomposedInto` is the child-task count when the plan was materialized: the caller
 *   then completes the parent instead of starting a session.
 */
export async function runTaskFactorySteps(task, deps) {
  const { getAdvancedSetting, trace, log, subagentRegistry } = deps;

  // Multi-agent collaboration. orchestrateMultiAgentWorkflow returns null early for a
  // task that is not a multi-agent one.
  let multiAgentResult = null;
  try {
    const taskDescription = parseTaskField(task.content, 'Description') || task.name;
    multiAgentResult = await deps.orchestrateMultiAgentWorkflow(task, taskDescription, {}, subagentRegistry);
    if (multiAgentResult) {
      trace.logEvent('factory_multiagent_start', { agents: multiAgentResult.agents.length });
      trace.logEvent('factory_multiagent_complete', {
        agents: multiAgentResult.agents.length,
        pattern: multiAgentResult.pattern || 'unknown',
        durationMs_factory: multiAgentResult.durationMs || 0,
      });
      log(`[${task.name}] Multi-agent workflow completed: ${multiAgentResult.agents.length} agents, ${(multiAgentResult.durationMs / 1000).toFixed(1)}s`);
    }
  } catch (e) {
    trace.logEvent('factory_multiagent_start', { agents: 0 });
    trace.logEvent('factory_multiagent_complete', { agents: 0, error: e.message });
    log(`[${task.name}] Multi-agent workflow attempted but failed: ${e.message}. Proceeding with standard agent.`);
  }

  // Pre-execution hierarchical planning.
  let preExecutionPlan = null;
  const shouldPlanHierarchically =
    parseTaskField(task.content, 'Plan Hierarchically') === 'true' ||
    task.content.includes('## Complex Workflow') ||
    task.content.includes('## Major Task');
  if (getAdvancedSetting('factory_enable_pre_execution_planning', true) && shouldPlanHierarchically) {
    try {
      trace.logEvent('factory_planning_start', {});
      log(`[${task.name}] Running pre-execution hierarchical planning...`);
      // The orchestrator model override, when set, applies to the planning subagents.
      let plannerSpawn = deps.spawnSubagent;
      const orchModel = deps.factoryRoleModel('orchestrator', { getAdvancedSetting });
      if (orchModel) {
        plannerSpawn = (goal, ctx, dir, parent, steps, reg) =>
          deps.spawnSubagent(goal, ctx, dir, parent, steps, reg, trace, orchModel);
      }
      preExecutionPlan = await deps.planTaskHierarchically(task, {
        includeStrategic: true,
        includeTactical: true,
      }, plannerSpawn, subagentRegistry);
      if (preExecutionPlan) {
        const phaseCount = preExecutionPlan.levels ? Object.keys(preExecutionPlan.levels).length : 0;
        trace.logEvent('factory_planning_complete', { phases: phaseCount });
        log(`[${task.name}] Pre-execution plan generated.`);
      } else {
        trace.logEvent('factory_planning_complete', { phases: 0 });
      }
    } catch (e) {
      trace.logEvent('factory_planning_complete', { error: e.message });
      log(`[Warning] Pre-execution planning failed: ${e.message}`);
    }
  }

  // Auto-decompose: materialize the plan into child tasks.
  let decomposedInto = null;
  if (getAdvancedSetting('factory_enable_auto_decompose', true) && preExecutionPlan &&
      parseTaskField(task.content, 'Auto Decompose') === 'true') {
    try {
      const project = path.basename(path.dirname(task.path));
      const manifest = deps.materializePlan(task, preExecutionPlan, project, log);
      if (manifest && manifest.steps.length > 0) {
        trace.logEvent('factory_decompose', { childTasks: manifest.steps.length });
        log(`[${task.name}] Decomposed into ${manifest.steps.length} child tasks. Parent completed.`);
        // Inside the try, as it was in runTask: a failing status or result write is a
        // warning and the task runs normally, rather than a failed run whose retry
        // would materialize the child tasks a second time.
        deps.onDecomposed(manifest.steps.length);
        decomposedInto = manifest.steps.length;
      }
    } catch (e) {
      trace.logEvent('factory_decompose', { childTasks: 0, error: e.message });
      log(`[Warning] Auto-decompose failed: ${e.message}. Continuing with normal execution.`);
    }
  }

  return { multiAgentResult, preExecutionPlan, shouldPlanHierarchically, decomposedInto };
}
