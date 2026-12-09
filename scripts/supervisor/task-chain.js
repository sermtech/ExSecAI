import fs from 'fs';
import path from 'path';
import { parseTaskField } from '../core/parse-task.js';
import { atomicWrite } from '../core/file-ops.js';
import { getDatedSubdirs } from '../core/jsonl.js';

/**
 * Task Chain orchestration.
 *
 * Chains are defined via a "Chain" field in task frontmatter:
 *   Chain: research-topic.md -> draft-article.md -> review-article.md
 *
 * Each step in the chain:
 *   - Must exist as a task .md file in TASKS/, OR will be created from TASKS-EXAMPLES/ templates
 *   - Receives "Depends On" pointing to the previous step
 *   - Receives "Uses Output: true" to get the previous step's output injected
 *   - Receives "Chain ID" for tracking
 *
 * Chain state is tracked in CONFIG/chains/{chainId}.json
 */

/**
 * Parse the Chain field from task content.
 * @param {string} content - Task file content
 * @returns {string[]|null} Array of task filenames or null
 */
export function parseChain(content) {
    const chainStr = parseTaskField(content, 'Chain');
    if (!chainStr) return null;
    return chainStr.split('->').map(s => s.trim()).filter(Boolean);
}

/**
 * Find a template in TASKS-EXAMPLES/ matching a task name.
 * Resolution: exact filename > case-insensitive match > null
 * @param {string} taskName - Task filename to find
 * @param {string} templatesDir - Path to TASKS-EXAMPLES/
 * @returns {string|null} Path to template file or null
 */
function findTemplate(taskName, templatesDir) {
    if (!fs.existsSync(templatesDir)) return null;

    // Search recursively in TASKS-EXAMPLES/ subdirectories
    const searchDir = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isFile() && entry.name === taskName) {
                return path.join(dir, entry.name);
            }
            if (entry.isDirectory()) {
                const found = searchDir(path.join(dir, entry.name));
                if (found) return found;
            }
        }
        return null;
    };

    // Exact match
    const exact = searchDir(templatesDir);
    if (exact) return exact;

    // Case-insensitive match
    const lowerName = taskName.toLowerCase();
    const searchDirCI = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isFile() && entry.name.toLowerCase() === lowerName) {
                return path.join(dir, entry.name);
            }
            if (entry.isDirectory()) {
                const found = searchDirCI(path.join(dir, entry.name));
                if (found) return found;
            }
        }
        return null;
    };

    return searchDirCI(templatesDir);
}

/**
 * Materialize a chain: ensure all step tasks exist and have proper frontmatter.
 * @param {object} options
 * @param {string} options.chainId - Unique chain identifier
 * @param {string[]} options.steps - Array of task filenames
 * @param {string} options.sourceTaskPath - Path to the chain definition task
 * @param {string} options.tasksDir - Path to TASKS/
 * @param {string} options.templatesDir - Path to TASKS-EXAMPLES/
 * @param {string} options.project - Project subdirectory (e.g., "Work")
 * @param {string} options.configDir - Path to CONFIG/
 * @returns {{ success: boolean, steps: object[], errors: string[] }}
 */
export function materializeChain({ chainId, steps, sourceTaskPath, tasksDir, templatesDir, project, configDir }) {
    const errors = [];
    const stepDetails = [];
    const projectDir = project && project !== 'General'
        ? path.join(tasksDir, project)
        : tasksDir;

    fs.mkdirSync(projectDir, { recursive: true });

    for (let i = 0; i < steps.length; i++) {
        const stepName = steps[i].endsWith('.md') ? steps[i] : steps[i] + '.md';
        const stepPath = path.join(projectDir, stepName);
        const prevStep = i > 0 ? steps[i - 1] : null;
        const prevStepName = prevStep ? (prevStep.endsWith('.md') ? prevStep : prevStep + '.md') : null;

        if (fs.existsSync(stepPath)) {
            // Task exists -- inject chain metadata if not already present
            let content = fs.readFileSync(stepPath, 'utf8');
            let modified = false;

            if (!parseTaskField(content, 'Chain ID')) {
                content = content.replace(/^(Status:\s*.+)$/mi, `$1\nChain ID: ${chainId}`);
                modified = true;
            }
            if (prevStepName && !parseTaskField(content, 'Depends On')) {
                content = content.replace(/^(Status:\s*.+)$/mi, `$1\nDepends On: ${prevStepName}`);
                modified = true;
            }
            if (prevStepName && !parseTaskField(content, 'Uses Output')) {
                content = content.replace(/^(Status:\s*.+)$/mi, `$1\nUses Output: true`);
                modified = true;
            }

            if (modified) atomicWrite(stepPath, content);
            stepDetails.push({ task: stepName, status: parseTaskField(content, 'Status') || 'Pending', source: 'existing' });
        } else {
            // Task does not exist -- try to create from template
            const templatePath = findTemplate(stepName, templatesDir);
            if (templatePath) {
                let content = fs.readFileSync(templatePath, 'utf8');

                // Inject chain metadata
                if (content.includes('Status:')) {
                    content = content.replace(/^(Status:\s*.+)$/mi, `$1\nChain ID: ${chainId}`);
                    if (prevStepName) {
                        content = content.replace(/^(Status:\s*.+)$/mi, `$1\nDepends On: ${prevStepName}\nUses Output: true`);
                    }
                } else {
                    // Add frontmatter if missing
                    const frontmatter = [
                        `Status: Pending`,
                        `Chain ID: ${chainId}`,
                    ];
                    if (prevStepName) {
                        frontmatter.push(`Depends On: ${prevStepName}`);
                        frontmatter.push(`Uses Output: true`);
                    }
                    content = frontmatter.join('\n') + '\n\n' + content;
                }

                atomicWrite(stepPath, content);
                stepDetails.push({ task: stepName, status: 'Pending', source: 'template' });
            } else {
                errors.push(`Step "${stepName}" not found and no matching template in TASKS-EXAMPLES/`);
                stepDetails.push({ task: stepName, status: 'Missing', source: 'none' });
            }
        }
    }

    // Save chain tracking state
    const chainsDir = path.join(configDir, 'chains');
    fs.mkdirSync(chainsDir, { recursive: true });
    const chainState = {
        id: chainId,
        sourceTask: path.basename(sourceTaskPath),
        project: project || 'General',
        steps: stepDetails,
        createdAt: new Date().toISOString(),
        overallStatus: errors.length > 0 ? 'Error' : 'Pending',
    };
    atomicWrite(path.join(chainsDir, `${chainId}.json`), JSON.stringify(chainState, null, 2));

    return { success: errors.length === 0, steps: stepDetails, errors };
}

/**
 * Load chain state from CONFIG/chains/.
 * @param {string} chainId
 * @param {string} configDir
 * @returns {object|null}
 */
export function loadChainState(chainId, configDir) {
    const chainPath = path.join(configDir, 'chains', `${chainId}.json`);
    if (!fs.existsSync(chainPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(chainPath, 'utf8'));
    } catch {
        return null;
    }
}

/**
 * Update chain state by scanning actual task statuses.
 * @param {string} chainId
 * @param {string} configDir
 * @param {string} tasksDir
 * @returns {object|null} Updated chain state
 */
export function updateChainStatus(chainId, configDir, tasksDir) {
    const state = loadChainState(chainId, configDir);
    if (!state) return null;

    const projectDir = state.project && state.project !== 'General'
        ? path.join(tasksDir, state.project)
        : tasksDir;

    let allCompleted = true;
    let anyFailed = false;
    let anyInProgress = false;

    for (const step of state.steps) {
        const stepPath = path.join(projectDir, step.task);
        if (fs.existsSync(stepPath)) {
            const content = fs.readFileSync(stepPath, 'utf8');
            step.status = parseTaskField(content, 'Status') || step.status;
        }
        if (step.status === 'Failed') anyFailed = true;
        else if (step.status === 'In Progress') anyInProgress = true;
        else if (step.status !== 'Completed') allCompleted = false;
    }

    if (anyFailed) state.overallStatus = 'Failed';
    else if (anyInProgress) state.overallStatus = 'In Progress';
    else if (allCompleted) state.overallStatus = 'Completed';
    else state.overallStatus = 'Pending';

    const chainsDir = path.join(configDir, 'chains');
    atomicWrite(path.join(chainsDir, `${chainId}.json`), JSON.stringify(state, null, 2));
    return state;
}

/**
 * List all chains.
 * @param {string} configDir
 * @returns {object[]}
 */
export function listChains(configDir) {
    const chainsDir = path.join(configDir, 'chains');
    if (!fs.existsSync(chainsDir)) return [];
    return fs.readdirSync(chainsDir)
        .filter(f => f.endsWith('.json'))
        .map(f => {
            try {
                return JSON.parse(fs.readFileSync(path.join(chainsDir, f), 'utf8'));
            } catch {
                return null;
            }
        })
        .filter(Boolean);
}

/**
 * Find the directory holding a dependency's result.json.
 *
 * An unscheduled task writes result.json into `<base>_output/` itself, but a
 * SCHEDULED one writes into `<base>_output/<YYYY-MM-DD>/` (supervisor.js
 * processTask), so both layouts must be searched or a scheduled dependency
 * injects nothing while still reporting success. Flat wins when both exist --
 * a one-shot result is the more specific statement -- then the newest dated run.
 *
 * @param {string} outputDir  the flat `<base>_output` directory
 * @returns {string|null} directory containing result.json, or null
 */
function resolveResultDir(outputDir) {
    if (fs.existsSync(path.join(outputDir, 'result.json'))) return outputDir;
    for (const entry of getDatedSubdirs(outputDir)) {
        const candidate = path.join(outputDir, entry.name);
        if (fs.existsSync(path.join(candidate, 'result.json'))) return candidate;
    }
    return null;
}

/**
 * Load dependency output for a task that has "Uses Output: true".
 * @param {string} taskContent - Task content to check for Uses Output
 * @param {string} tasksDir - TASKS/ directory
 * @returns {string} Formatted dependency output to inject into prompt, or empty string
 */
export function loadDependencyOutput(taskContent, tasksDir) {
    const usesOutput = parseTaskField(taskContent, 'Uses Output') === 'true';
    if (!usesOutput) return '';

    const depsStr = parseTaskField(taskContent, 'Depends On');
    if (!depsStr) return '';

    const deps = depsStr.split(',').map(s => s.trim()).filter(Boolean);
    const sections = [];

    for (const dep of deps) {
        const depBaseName = dep.replace('.md', '');
        // Search for the output dir in all projects
        const outputDirs = [
            path.join(tasksDir, `${depBaseName}_output`),
        ];

        // Also check project subdirectories
        try {
            const entries = fs.readdirSync(tasksDir, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    outputDirs.push(path.join(tasksDir, entry.name, `${depBaseName}_output`));
                }
            }
        } catch { /* ignore */ }

        for (const outputDir of outputDirs) {
            const resultDir = resolveResultDir(outputDir);
            if (resultDir) {
                const resultPath = path.join(resultDir, 'result.json');
                try {
                    const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
                    let section = `## Output from: ${dep}\n`;
                    section += `Status: ${result.status || 'Unknown'}\n`;
                    if (result.summary && Array.isArray(result.summary)) {
                        section += `Summary:\n${result.summary.slice(0, 10).map(s => `- ${s}`).join('\n')}\n`;
                    }
                    if (result.deliverables && result.deliverables.length > 0) {
                        section += `Deliverables: ${result.deliverables.join(', ')}\n`;

                        // Load first 2000 chars of the first deliverable for context
                        for (const del of result.deliverables.slice(0, 3)) {
                            const delPath = path.join(resultDir, del);
                            if (fs.existsSync(delPath)) {
                                try {
                                    const content = fs.readFileSync(delPath, 'utf8').slice(0, 2000);
                                    section += `\n### ${del} (preview):\n${content}\n`;
                                } catch { /* skip binary files */ }
                            }
                        }
                    }
                    sections.push(section);
                } catch { /* skip malformed result */ }
                break; // Found the output dir
            }
        }
    }

    if (sections.length === 0) return '';
    return '\n--- Dependency Output ---\n' + sections.join('\n---\n') + '\n--- End Dependency Output ---\n';
}
