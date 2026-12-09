import fs from 'fs';
import path from 'path';
import { parseTaskField } from '../core/parse-task.js';
import { atomicWrite } from '../core/file-ops.js';
import { AGENT_SPECIALIZATION } from './multi-agent.js';

export const PLANNING_LEVELS = {
    STRATEGIC: 'strategic',
    TACTICAL: 'tactical',
    OPERATIONAL: 'operational',
};

/**
 * Plan a task hierarchically (strategic + tactical decomposition).
 * @param {object} task
 * @param {object} options
 * @param {string} tasksDir
 * @param {function} spawnSubagent
 * @param {function} loadGuardrails
 * @param {function} getDailyCost
 * @param {object} [subagentRegistry]
 */
export async function planTaskHierarchically(task, options, tasksDir, spawnSubagent, loadGuardrails, getDailyCost, subagentRegistry = null) {
    const { includeStrategic = true, includeTactical = true } = options || {};

    console.log(`[Planning] Starting hierarchical planning for: ${task.name}`);

    const guardrails = loadGuardrails();
    if (guardrails.daily_cost_budget_enabled !== false) {
        const dailyCost = getDailyCost();
        const remainingBudget = guardrails.daily_cost_budget_usd - dailyCost.total_usd;

        const estimatedCost = (includeStrategic ? 0.015 : 0) + (includeTactical ? 0.015 : 0);

        if (estimatedCost > remainingBudget) {
            console.log(`[Planning] Budget insufficient for hierarchical planning. Required: $${estimatedCost.toFixed(4)}, Remaining: $${remainingBudget.toFixed(4)}`);
            return null;
        }
    }

    const taskGoal = parseTaskField(task.content, 'Description') || task.name;
    const outputDir = path.join(tasksDir, task.name.replace('.md', '') + '_planning');
    fs.mkdirSync(outputDir, { recursive: true });

    const plan = {
        task: task.name,
        goal: taskGoal,
        levels: {},
        createdAt: new Date().toISOString(),
    };

    // Level 1: Strategic Planning
    if (includeStrategic) {
        console.log(`[Planning] Level 1: STRATEGIC decomposition`);

        const strategicGoal = `Break down this task into major phases:

Task: ${taskGoal}

Provide:
1. Phases (2-4 phases)
2. Success criteria for each phase
3. Major risks and mitigation`;

        const stratPlan = await spawnSubagent(
            strategicGoal,
            parseTaskField(task.content, 'Context') || '',
            outputDir,
            task.name,
            10,
            subagentRegistry
        );

        plan.levels.strategic = {
            output: stratPlan,
            subagentRole: AGENT_SPECIALIZATION.PLANNER,
            completedAt: new Date().toISOString(),
        };
    }

    // Level 2: Tactical Planning
    if (includeTactical) {
        console.log(`[Planning] Level 2: TACTICAL step decomposition`);

        const tacticalGoal = `Given the strategic plan above, create step-by-step instructions:

For each phase, provide:
1. Detailed steps (5-10 per phase)
2. Dependencies between steps
3. Estimated effort per step`;

        const tactPlan = await spawnSubagent(
            tacticalGoal,
            plan.levels.strategic?.output || taskGoal,
            outputDir,
            task.name,
            15,
            subagentRegistry
        );

        plan.levels.tactical = {
            output: tactPlan,
            subagentRole: AGENT_SPECIALIZATION.PLANNER,
            completedAt: new Date().toISOString(),
        };
    }

    // Save hierarchical plan
    const planPath = path.join(outputDir, 'hierarchical-plan.json');
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
    console.log(`[Planning] Hierarchical plan saved to: ${planPath}`);

    return plan;
}

/**
 * Materialize a hierarchical plan into child task files.
 * Parses plan output for numbered steps or "## Phase N" headings.
 * @param {object} parentTask - Parent task object
 * @param {object} planOutput - Output from planTaskHierarchically
 * @param {string} project - Project folder name (e.g. 'GENERAL')
 * @param {string} tasksDir - Root TASKS directory
 * @param {function} [log] - Optional logging function
 * @returns {{ steps: Array<{ name: string; file: string }> }} manifest
 */
export function materializePlan(parentTask, planOutput, project, tasksDir, log = console.log) {
    const parentName = parentTask.name.replace(/\.md$/, '');
    const priority = parseTaskField(parentTask.content, 'Priority') || 'Medium';
    const agent = parseTaskField(parentTask.content, 'Agent') || '';

    // Extract steps from tactical plan (or strategic if tactical unavailable)
    const planText = planOutput.levels?.tactical?.output || planOutput.levels?.strategic?.output || '';
    if (!planText) {
        log(`[Decompose] No plan text found, skipping materialization.`);
        return { steps: [] };
    }

    // Parse numbered steps (e.g. "1. ...", "- Step 1: ...") or "## Phase N" headings
    const steps = [];
    const lines = planText.split('\n');
    let currentStep = '';
    let stepNum = 0;

    for (const line of lines) {
        // Match "## Phase N" or "### Step N" headings
        const phaseMatch = line.match(/^#{2,3}\s+(?:Phase|Step|Milestone)\s*(\d+)[:\s]*(.*)/i);
        // Match numbered list items "1. ...", "1) ..."
        const numberedMatch = line.match(/^\s*(\d+)[.)]\s+(.+)/);

        if (phaseMatch || numberedMatch) {
            if (currentStep && stepNum > 0) {
                steps.push({ num: stepNum, text: currentStep.trim() });
            }
            stepNum++;
            currentStep = (phaseMatch ? phaseMatch[2] : (numberedMatch && numberedMatch[2])) || '';
        } else if (stepNum > 0 && line.trim()) {
            currentStep += ' ' + line.trim();
        }
    }
    if (currentStep && stepNum > 0) {
        steps.push({ num: stepNum, text: currentStep.trim() });
    }

    if (steps.length === 0) {
        log(`[Decompose] Could not extract steps from plan text.`);
        return { steps: [] };
    }

    const parentDir = path.dirname(parentTask.path);
    const manifest = { parent: parentTask.name, steps: [] };
    let prevStepName = null;

    for (const step of steps) {
        const stepName = `mission-${parentName}-step-${step.num}.md`;
        const stepPath = path.join(parentDir, stepName);

        const dependsOn = prevStepName ? `\nDepends On: ${prevStepName}` : '';
        const content = `# Task: ${parentName} - Step ${step.num}
Status: Pending
Priority: ${priority}${dependsOn}
Parent Mission: ${parentTask.name}
${agent ? `Agent: ${agent}` : ''}

## Description
${step.text}
`;
        atomicWrite(stepPath, content);
        manifest.steps.push({ name: stepName, file: stepPath });
        prevStepName = stepName;
        log(`[Decompose] Created child task: ${stepName}`);
    }

    // Write manifest to parent output directory
    const outputDir = path.join(tasksDir, parentName + '_output');
    fs.mkdirSync(outputDir, { recursive: true });
    const manifestPath = path.join(outputDir, 'mission-manifest.json');
    atomicWrite(manifestPath, JSON.stringify(manifest, null, 2));
    log(`[Decompose] Manifest written: ${manifestPath}`);

    return manifest;
}
