/**
 * One wording for the factory's prompt sections (2026-10-30). Tasks (supervisor.js#runTask)
 * and chat (factory-pipeline.js#runPrePromptPipeline) built the same three sections --
 * specialist pre-analysis, execution plan, recovered checkpoint -- with different text:
 * chat dropped "do not repeat completed work", merged the plan levels without headings,
 * and pasted an object context as "[object Object]". The owner chose the task wording;
 * the builders in factory-pipeline.js are now the one definition and both paths use them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  multiAgentSection, planSection, checkpointSection, runPrePromptPipeline,
} from '../scripts/supervisor/factory-pipeline.js';
import { buildTaskPrompt } from '../scripts/supervisor/task-prompt.js';
import { runTaskFactorySteps } from '../scripts/supervisor/task-factory-steps.js';

const PLAN = { levels: { strategic: { output: 'S-out' }, tactical: { output: 'T-out' } } };
const CHECKPOINT = { step: 3, summary: 'did a and b', savedAt: '2026-10-30T10:00:00Z' };

test('section builders: the task wording, unchanged', () => {
  assert.equal(multiAgentSection('ctx text'), '## Pre-Analysis from Specialist Agents\nctx text');
  assert.equal(multiAgentSection({ a: 1 }), '## Pre-Analysis from Specialist Agents\n{"a":1}');
  assert.equal(planSection(PLAN), '## Execution Plan\n### Strategic\nS-out\n### Tactical\nT-out');
  assert.equal(planSection({}), '## Execution Plan\n### Strategic\n\n### Tactical\n');
  assert.equal(checkpointSection(CHECKPOINT),
    '## Previous Checkpoint (recovered)\nStep: 3\nSummary: did a and b\nSaved at: 2026-10-30T10:00:00Z\n'
    + 'Resume from this point -- do not repeat completed work.');
});

test('buildTaskPrompt reproduces the task prompt byte for byte', () => {
  const prompt = buildTaskPrompt({
    depOutput: 'DEP',
    triggerPayload: 'TRIG',
    stateContext: 'STATE',
    checkpoint: CHECKPOINT,
    multiAgentContext: { a: 1 },
    plan: PLAN,
    taskName: 'GENERAL/t.md',
    outputDir: 'E:/out',
    content: '# Task: T',
  });
  const expected = 'DEPTRIGSTATE'
    + '\n\n## Previous Checkpoint (recovered)\nStep: 3\nSummary: did a and b\nSaved at: 2026-10-30T10:00:00Z\nResume from this point -- do not repeat completed work.\n\n'
    + '\n\n## Pre-Analysis from Specialist Agents\n{"a":1}\n\n'
    + '\n\n## Execution Plan\n### Strategic\nS-out\n### Tactical\nT-out\n\n'
    + 'You are an autonomous AI executive secretary agent. Complete the task described in TASKS/GENERAL/t.md.\n'
    + 'All files generated or related to this task MUST be placed in the output directory: E:/out.\n'
    + 'This includes reports, temporary scripts, and any data files.\n\nTask Content:\n# Task: T';
  assert.equal(prompt, expected);
});

test('buildTaskPrompt with nothing optional is the bare instruction', () => {
  const prompt = buildTaskPrompt({
    depOutput: '', triggerPayload: '', stateContext: '', checkpoint: null, multiAgentContext: null, plan: null,
    taskName: 'a.md', outputDir: 'o', content: 'c',
  });
  assert.ok(prompt.startsWith('You are an autonomous AI executive secretary agent.'));
});

function fakeCtx({ multi, plan, checkpoint } = {}) {
  const events = [];
  return {
    events,
    emitEvent: (e) => events.push(e),
    multiAgent: async () => multi,
    plan: async () => plan,
    loadCheckpoint: () => checkpoint,
  };
}

test('chat pre-prompt pipeline now uses the same sections', async () => {
  const ctx = fakeCtx({ multi: { context: { a: 1 }, agents: [1] }, plan: PLAN, checkpoint: CHECKPOINT });
  const text = await runPrePromptPipeline('hi', { multiagent: true, planning: true, checkpoints: true }, ctx, null, 'out');
  assert.equal(text, [multiAgentSection({ a: 1 }), planSection(PLAN), checkpointSection(CHECKPOINT)].join('\n\n'));
  assert.doesNotMatch(text, /\[object Object\]/);
  assert.match(text, /do not repeat completed work/);
});

test('chat pipeline still skips a plan with no levels and a missing checkpoint', async () => {
  const ctx = fakeCtx({ multi: null, plan: {}, checkpoint: null });
  assert.equal(await runPrePromptPipeline('hi', { multiagent: true, planning: true, checkpoints: true }, ctx, null, 'out'), '');
});

/** Fakes for runTaskFactorySteps: records what ran. */
function stepDeps(over = {}) {
  const calls = [];
  const trace = { events: [], logEvent(type, data) { this.events.push({ type, data }); } };
  const settings = {};
  const deps = {
    settings,
    getAdvancedSetting: (key, d) => (key in settings ? settings[key] : d),
    orchestrateMultiAgentWorkflow: async () => { calls.push('multi'); return null; },
    planTaskHierarchically: async () => { calls.push('plan'); return PLAN; },
    materializePlan: () => { calls.push('materialize'); return { steps: [1, 2] }; },
    onDecomposed: (n) => { calls.push(`decomposed:${n}`); },
    spawnSubagent: () => {},
    factoryRoleModel: () => null,
    subagentRegistry: null,
    trace,
    log: () => {},
    ...over,
  };
  return { deps, calls, trace };
}

const task = (content) => ({ name: 'GENERAL/t.md', path: 'E:/TASKS/GENERAL/t.md', content });

test('factory steps: a plain task runs multi-agent detection only', async () => {
  const { deps, calls } = stepDeps();
  const out = await runTaskFactorySteps(task('# Task: plain'), deps);
  assert.deepEqual(calls, ['multi']);
  assert.deepEqual(out, { multiAgentResult: null, preExecutionPlan: null, shouldPlanHierarchically: false, decomposedInto: null });
});

test('factory steps: a Major Task is planned; Auto Decompose materializes it', async () => {
  const { deps, calls } = stepDeps();
  const planned = await runTaskFactorySteps(task('## Major Task'), deps);
  assert.deepEqual(calls, ['multi', 'plan']);
  assert.equal(planned.preExecutionPlan, PLAN);
  assert.equal(planned.decomposedInto, null);

  const d2 = stepDeps();
  const decomposed = await runTaskFactorySteps(task('## Major Task\nAuto Decompose: true'), d2.deps);
  assert.deepEqual(d2.calls, ['multi', 'plan', 'materialize', 'decomposed:2']);
  assert.equal(decomposed.decomposedInto, 2);
});

test('factory steps: settings switch planning and decomposition off', async () => {
  const { deps, calls } = stepDeps();
  deps.settings.factory_enable_pre_execution_planning = false;
  const out = await runTaskFactorySteps(task('## Major Task\nAuto Decompose: true'), deps);
  assert.deepEqual(calls, ['multi']);
  assert.equal(out.shouldPlanHierarchically, true);
  assert.equal(out.preExecutionPlan, null);
});

test('factory steps: a failing step is logged and the task proceeds', async () => {
  const { deps, trace } = stepDeps({
    orchestrateMultiAgentWorkflow: async () => { throw new Error('multi boom'); },
    planTaskHierarchically: async () => { throw new Error('plan boom'); },
  });
  const out = await runTaskFactorySteps(task('## Major Task'), deps);
  assert.equal(out.multiAgentResult, null);
  assert.equal(out.preExecutionPlan, null);
  assert.ok(trace.events.some((e) => e.type === 'factory_multiagent_complete' && e.data.error === 'multi boom'));
  assert.ok(trace.events.some((e) => e.type === 'factory_planning_complete' && e.data.error === 'plan boom'));
});

test('factory steps: an orchestrator model override reaches the planner spawn', async () => {
  const spawned = [];
  const { deps } = stepDeps({
    factoryRoleModel: () => 'prov/orch-model',
    spawnSubagent: (...args) => { spawned.push(args); },
    planTaskHierarchically: async (t, opts, spawn) => { spawn('g', 'c', 'd', 'p', 5, null); return PLAN; },
  });
  await runTaskFactorySteps(task('## Major Task'), deps);
  assert.equal(spawned[0][7], 'prov/orch-model');
  assert.equal(spawned[0][6], deps.trace);
});

test('factory steps: a failing decompose write is caught and the task proceeds (as before the split)', async () => {
  const { deps, trace } = stepDeps({ onDecomposed: () => { throw new Error('EPERM rename'); } });
  const out = await runTaskFactorySteps(task('## Major Task\nAuto Decompose: true'), deps);
  assert.equal(out.decomposedInto, null);
  assert.ok(trace.events.some((e) => e.type === 'factory_decompose' && e.data.error === 'EPERM rename'));
});

test('a workspace task prompt names the project, the access tier and the two output folders', () => {
  const prompt = buildTaskPrompt({
    depOutput: '', triggerPayload: '', stateContext: '', checkpoint: null, multiAgentContext: null, plan: null,
    taskName: 'w.md', outputDir: 'D:/data/TASKS/w_output', content: 'Do it',
    workspace: { workDir: 'E:/PROJECTS/proj', deliverablesDir: 'E:/PROJECTS/proj/.exsecai/outputs/w/2026-11-02_0900', access: 'read-only' },
  });
  assert.match(prompt, /working inside a project: E:\/PROJECTS\/proj/);
  assert.match(prompt, /read-only access/);
  assert.match(prompt, /saved for the owner as response\.md in E:\/PROJECTS\/proj\/\.exsecai\/outputs\/w\/2026-11-02_0900/);
  assert.doesNotMatch(prompt, /MUST be placed/);

  const full = buildTaskPrompt({
    depOutput: '', triggerPayload: '', stateContext: '', checkpoint: null, multiAgentContext: null, plan: null,
    taskName: 'w.md', outputDir: 'D:/data/TASKS/w_output', content: 'Do it',
    workspace: { workDir: 'E:/PROJECTS/proj', deliverablesDir: 'E:/PROJECTS/proj/.exsecai/outputs/w/x', access: 'full' },
  });
  assert.match(full, /MUST be placed in: E:\/PROJECTS\/proj\/\.exsecai\/outputs\/w\/x/);
  assert.match(full, /scratch files go in: D:\/data\/TASKS\/w_output/);
});

test('a workspace task prompt carries the project MEMORY.md block when the project has one, nothing when not', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { loadProjectMemoryBlock } = await import('../scripts/core/agent-memory.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-proj-'));
  try {
    const base = {
      depOutput: '', triggerPayload: '', stateContext: '', checkpoint: null, multiAgentContext: null, plan: null,
      taskName: 'w.md', outputDir: 'D:/data/TASKS/w_output', content: 'Do it',
    };
    const workspace = { workDir: dir, deliverablesDir: path.join(dir, 'out'), access: 'full' };
    const without = buildTaskPrompt({ ...base, workspace, projectMemory: await loadProjectMemoryBlock(dir) });
    assert.doesNotMatch(without, /Your memory/);
    assert.equal(without, buildTaskPrompt({ ...base, workspace }), 'no MEMORY.md changes nothing');

    fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'PROJECT-FACT-42');
    const withMemory = buildTaskPrompt({ ...base, workspace, projectMemory: await loadProjectMemoryBlock(dir) });
    assert.match(withMemory, /--- Your memory \(project MEMORY\.md\) ---\nPROJECT-FACT-42\n--- End memory ---/);
    assert.ok(withMemory.indexOf('PROJECT-FACT-42') < withMemory.indexOf('Task Content:'), 'before the task');
    assert.ok(withMemory.indexOf('working inside a project') < withMemory.indexOf('PROJECT-FACT-42'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
