import fs from 'fs';
import path from 'path';
import { parseTaskField } from '../core/parse-task.js';
import { readAdvancedSettings } from '../core/file-ops.js';

/**
 * Load evaluation rules from CONFIG/evaluation-rules.json.
 * @param {string} configDir
 */
export function loadEvaluationRules(configDir) {
    const rulesPath = path.join(configDir, 'evaluation-rules.json');
    if (!fs.existsSync(rulesPath)) {
        return {
            enabled: true,
            evaluateByDefault: false,
            riskLevels: {
                High: { alwaysEvaluate: true, maxSteps: 5 },
                Medium: { evaluateOn: ['contains_decision', 'produces_deliverables'], maxSteps: 5 },
                Low: { evaluateOn: 'never' }
            }
        };
    }
    try {
        return JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    } catch (e) {
        console.log(`[Warning] Failed to load evaluation rules: ${e.message}`);
        return { enabled: false };
    }
}

export function shouldEvaluateTask(task, taskResult, guardrails, configDir) {
    // Factory AI Missions: master toggle for evaluation
    const advSettings = readAdvancedSettings(path.resolve(configDir, '..'));
    if (advSettings.factory_enable_evaluation === false) return false;

    const rules = loadEvaluationRules(configDir);
    if (!rules.enabled) return false;

    const skipEvaluation = parseTaskField(task.content, 'Skip Evaluation') === 'true';
    if (skipEvaluation) {
        console.log(`[Evaluation] Skipping evaluation (Skip Evaluation: true)`);
        return false;
    }

    const priority = parseTaskField(task.content, 'Priority') || 'Medium';
    const riskLevel = rules.riskLevels[priority];

    if (!riskLevel) return false;
    if (riskLevel.alwaysEvaluate) return true;
    if (riskLevel.evaluateOn === 'never') return false;

    const criteria = Array.isArray(riskLevel.evaluateOn) ? riskLevel.evaluateOn : [];

    for (const criterion of criteria) {
        if (evaluateCriterion(criterion, task, taskResult)) return true;
    }

    return false;
}

function evaluateCriterion(criterion, task, result) {
    const content = (task.content + ' ' + (result.summary?.findings || []).join(' ')).toLowerCase();

    switch (criterion) {
        case 'contains_decision':
            return /decide|choice|recommend|should we|which|select|pick/.test(content);
        case 'produces_deliverables':
            return result.deliverables && result.deliverables.length > 0;
        case 'involves_analysis':
            return /analyz|compar|evaluat|assess|review/.test(content);
        case 'expensive':
            return result.cost?.usd > 0.05;
        default:
            return false;
    }
}

/**
 * Evaluate a task result by spawning a reviewer subagent.
 * @param {object} task
 * @param {object} taskResult
 * @param {string} outputDir
 * @param {function} spawnSubagent
 * @param {object} [subagentRegistry]
 */
export async function evaluateTaskResult(task, taskResult, outputDir, spawnSubagent, subagentRegistry = null) {
    console.log(`[Evaluation] Starting evaluation for: ${task.name}`);

    const evaluationGoal = `Review and validate the following task completion:

Task: ${task.name}
Goal: ${taskResult.summary?.findings?.[0] || 'See output'}
Output Summary: ${taskResult.summary?.findings?.join('; ') || 'Task output available'}

Evaluate the task result:
1. Did it achieve the goal?
2. Are there any quality issues?
3. What are the top 2-3 recommendations?

Respond with:
PASS or FAIL (first word)
Then your assessment.`;

    const evaluationResult = await spawnSubagent(
        evaluationGoal,
        `Original task output directory: ${outputDir}`,
        outputDir,
        task.name,
        5,
        subagentRegistry
    );

    const isPassed = evaluationResult.toUpperCase().trim().startsWith('PASS');

    return {
        passed: isPassed,
        reviewerFeedback: evaluationResult,
        evaluatedAt: new Date().toISOString(),
    };
}

