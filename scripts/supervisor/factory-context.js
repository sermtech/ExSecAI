import path from 'path';
import { spawnSubagent as _spawnSubagent } from './subagent.js';
import { orchestrateMultiAgentWorkflow as _orchestrate } from './multi-agent.js';
import { planTaskHierarchically as _plan } from './task-planning.js';
import { evaluateTaskResult as _evaluate } from './task-evaluation.js';
import { loadCheckpoint, saveCheckpoint } from './checkpoint.js';
import { initSDKInfra } from '../core/pi-sdk-adapter.js';
import { readAdvancedSettings, readAdvancedSettingsAsync } from '../core/file-ops.js';
import { getDailyCost, loadGuardrails } from '../core/cost-tracking.js';
import { resolveConfiguredModel } from '../core/model-catalog.js';

export function createFactoryContext(projectRoot, emitEvent = () => {}) {
  const memoryDir = path.join(projectRoot, 'MEMORY');
  const tasksDir  = path.join(projectRoot, 'TASKS');
  const configDir = path.join(projectRoot, 'CONFIG');

  // `settings`: an already-read object (a request path reads it async); absent, read now.
  const getAdvSetting = (key, defaultValue, settings = readAdvancedSettings(projectRoot)) => {
    return settings[key] !== undefined ? settings[key] : defaultValue;
  };

  // The one cascade (core/model-catalog.js#resolveConfiguredModel): the
  // caller's tiers (a subagent's own model), then the Settings default, then
  // pi's. A missing set model throws.
  async function resolveDefaultModel(overrides = []) {
    const infra = await initSDKInfra(projectRoot, { logPrefix: '[Factory]' });
    const { model } = resolveConfiguredModel({
      overrides,
      advSettings: readAdvancedSettings(projectRoot),
      settingsManager: infra.settingsManager,
      modelRegistry: infra.modelRegistry,
    });
    return { model, ...infra };
  }

  // Bound spawnSubagent
  const spawnSubagent = (goal, ctx, outDir, parent, maxSteps = 15, registry = null, trace = null, modelOvr = null) =>
    _spawnSubagent(goal, ctx, outDir, parent, maxSteps,
      resolveDefaultModel, memoryDir,
      registry, getAdvSetting, trace, modelOvr,
      0, { workDir: projectRoot, dataRoot: projectRoot });

  // Bound high-level pipeline functions
  return {
    spawnSubagent,
    multiAgent:  (task, goal, ctx, reg) => _orchestrate(task, goal, ctx, tasksDir, spawnSubagent, reg),
    plan:        (task, opts, reg) => _plan(task, opts, tasksDir, spawnSubagent, () => loadGuardrails(configDir), () => getDailyCost(memoryDir), reg),
    evaluate:    (task, result, outDir, reg) => _evaluate(task, result, outDir, spawnSubagent, reg),
    loadCheckpoint,
    saveCheckpoint,
    getAdvSetting,
    // The same file getAdvSetting reads, without blocking: a request path reads it
    // once and hands it to getAdvSetting's `settings` argument.
    readAdvSettingsAsync: () => readAdvancedSettingsAsync(projectRoot),
    emitEvent,
  };
}
