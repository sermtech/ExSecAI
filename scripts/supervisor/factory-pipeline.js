import fs from 'fs';

// The factory's prompt sections, ONE wording for tasks (supervisor.js via task-prompt.js)
// and chat (runPrePromptPipeline below). The two had drifted -- chat lost "do not repeat
// completed work", merged the plan levels and pasted an object context as
// "[object Object]" -- and the owner chose the task wording (2026-10-30).

/** Specialist pre-analysis; a non-string context is JSON. */
export function multiAgentSection(context) {
  const text = typeof context === 'string' ? context : JSON.stringify(context);
  return `## Pre-Analysis from Specialist Agents\n${text}`;
}

/** The strategic and tactical levels of a hierarchical plan. */
export function planSection(plan) {
  const strategic = plan.levels?.strategic?.output || '';
  const tactical = plan.levels?.tactical?.output || '';
  return `## Execution Plan\n### Strategic\n${strategic}\n### Tactical\n${tactical}`;
}

/** A recovered checkpoint (checkpoint.js#loadCheckpoint). */
export function checkpointSection(checkpoint) {
  return `## Previous Checkpoint (recovered)\nStep: ${checkpoint.step}\nSummary: ${checkpoint.summary}\n`
    + `Saved at: ${checkpoint.savedAt}\nResume from this point -- do not repeat completed work.`;
}

export async function runPrePromptPipeline(promptText, config, ctx, abortHandle, outputDir) {
  const parts = [];
  const task = { name: 'chat-prompt', content: promptText };

  if (config.multiagent) {
    ctx.emitEvent({ type: 'factory_stage_start', stage: 'multiagent' });
    try {
      const result = await ctx.multiAgent(task, promptText, '', null);
      if (result && result.context) {
        parts.push(multiAgentSection(result.context));
      }
      ctx.emitEvent({
        type: 'factory_stage_complete',
        stage: 'multiagent',
        agents: result?.agents?.length || 0,
        pattern: result?.pattern || '',
      });
    } catch (e) {
      ctx.emitEvent({ type: 'factory_stage_error', stage: 'multiagent', error: e.message });
    }
    if (abortHandle && abortHandle.isAborted()) return parts.join('\n\n');
  }

  if (config.planning) {
    ctx.emitEvent({ type: 'factory_stage_start', stage: 'planning' });
    try {
      const plan = await ctx.plan(task, { includeStrategic: true, includeTactical: true }, null);
      // Chat skips a plan with nothing in it; a task keeps the section (task-prompt.js).
      if (plan?.levels?.strategic?.output || plan?.levels?.tactical?.output) {
        parts.push(planSection(plan));
      }
      ctx.emitEvent({
        type: 'factory_stage_complete',
        stage: 'planning',
        phases: plan?.levels ? Object.keys(plan.levels).length : 0,
      });
    } catch (e) {
      ctx.emitEvent({ type: 'factory_stage_error', stage: 'planning', error: e.message });
    }
    if (abortHandle && abortHandle.isAborted()) return parts.join('\n\n');
  }

  if (config.checkpoints && outputDir) {
    try {
      const checkpoint = ctx.loadCheckpoint(outputDir);
      if (checkpoint) {
        parts.push(checkpointSection(checkpoint));
        ctx.emitEvent({ type: 'factory_stage_complete', stage: 'checkpoint', step: checkpoint.step });
      }
    } catch {
      // No checkpoint -- not an error
    }
  }

  return parts.join('\n\n');
}

export async function runPostResponsePipeline(responseText, promptText, config, ctx, outputDir) {
  if (!config.evaluation) return null;

  ctx.emitEvent({ type: 'factory_stage_start', stage: 'evaluation' });
  try {
    const task = { name: 'chat-prompt', content: promptText };
    const syntheticResult = { summary: { findings: [responseText.slice(0, 500)] } };

    if (outputDir) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const evalResult = await ctx.evaluate(task, syntheticResult, outputDir || '', null);
    ctx.emitEvent({
      type: 'factory_stage_complete',
      stage: 'evaluation',
      passed: evalResult?.passed,
    });
    return { evaluation: evalResult };
  } catch (e) {
    ctx.emitEvent({ type: 'factory_stage_error', stage: 'evaluation', error: e.message });
    return null;
  }
}

export function createAbortHandle() {
  let aborted = false;
  return {
    abort: () => { aborted = true; },
    isAborted: () => aborted,
  };
}

export function mergeFactoryConfig(sessionConfig, getAdvSetting, settings) {
  const defaults = {
    // ALL FOUR DEFAULT OFF (changed 2026-08-02). They defaulted ON, and since
    // `mergeFactoryConfig` is called only from chat (`chat.js:263`, `:561`) that meant
    // every chat prompt on a root that never mentions these keys ran four extra
    // stages. Measured: "reply with the word PONG" triggered `[Planning] Level 2:
    // TACTICAL step decomposition` plus a subagent spawn, and real turns ran 72-300s.
    // A spoken conversation needs seconds, so ON was the wrong default for the only
    // caller. Each stage is still one explicit `true` away, per session or per config.
    multiagent: getAdvSetting('factory_enable_multiagent_injection', false, settings),
    planning: getAdvSetting('factory_enable_pre_execution_planning', false, settings),
    evaluation: getAdvSetting('factory_enable_evaluation', false, settings),
    checkpoints: getAdvSetting('factory_enable_checkpoints', false, settings),
    skill_extraction: getAdvSetting('factory_enable_skill_extraction', true, settings),
    model_per_role: getAdvSetting('factory_enable_model_per_role', false, settings),
  };

  if (!sessionConfig) return defaults;

  const merged = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (sessionConfig[key] !== undefined) {
      merged[key] = sessionConfig[key];
    }
  }
  return merged;
}

export function hasAnyFactoryStage(config) {
  return config.multiagent || config.planning || config.evaluation || config.checkpoints || config.skill_extraction;
}

export function hasPrePromptStages(config) {
  return config.multiagent || config.planning || config.checkpoints;
}
