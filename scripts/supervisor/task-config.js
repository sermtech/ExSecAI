/**
 * Task configuration resolution: skill usage, timeouts, agent role injection,
 * and skill documentation loading. Extracted from supervisor.js. Directories
 * and the advanced-settings accessor are passed in as explicit params so this
 * module never imports from supervisor.js (no circular deps).
 */
import fs from 'fs';
import path from 'path';
import { parseTaskField } from '../core/parse-task.js';
import { isPlainSegment } from '../core/expert-profile.js';
import { loadSkillDocs } from './bootstrap-context.js';

/**
 * Check if a task uses a specific skill.
 * @param {object} task - Task object with content property
 * @param {string} skillName - Skill name to check for
 * @returns {boolean}
 */
export function taskUsesSkill(task, skillName) {
    const skillsStr = parseTaskField(task.content, 'Skills');
    if (!skillsStr) return false;
    return skillsStr.split(',').map(s => s.trim().toLowerCase()).includes(skillName.toLowerCase());
}

/**
 * Get the timeout (in minutes) for a task based on:
 * 1. Per-task Timeout field in task markdown
 * 2. Skill-based default (agent-browser/smart-crawler = browser_task_timeout_minutes)
 * 3. Global default from advanced-settings.json
 * @param {object} task - Task object with content property
 * @param {(key: string, defaultValue: any) => any} getAdvancedSetting
 * @returns {number} Timeout in minutes
 */
export function getTaskTimeout(task, getAdvancedSetting) {
    // 1. Per-task override
    const perTask = parseTaskField(task.content, 'Timeout');
    if (perTask) {
        const parsed = parseInt(perTask, 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    // 2. Skill-based default for browser tasks
    if (taskUsesSkill(task, 'agent-browser') || taskUsesSkill(task, 'smart-crawler')) {
        return getAdvancedSetting('browser_task_timeout_minutes', 20);
    }
    // 3. Global default
    return getAdvancedSetting('default_task_timeout_minutes', 30);
}

// Agent role loading moved to `scripts/core/agent-role.js#loadAgentRole` so the
// supervisor and Live Assist read these files by the same rule. The two copies
// that used to live here and in `ws/live-assist-handler.js` disagreed about both
// a missing file and a long one.

/**
 * Load skill documentation for injection into task prompts.
 * Delegates to shared loadSkillDocs but validates dirs exist first
 * (fail-fast for supervisor tasks).
 * @param {string} skillsStr - comma-separated skill names
 * @param {string} cwd - project root
 * @returns {string} concatenated skill docs, or '' if no skills
 */
export function getSkillDocs(skillsStr, cwd) {
    if (!skillsStr) return '';
    const skillNames = skillsStr.split(',').map(s => s.trim()).filter(Boolean);
    for (const name of skillNames) {
        const skillDir = path.join(cwd, '.pi', 'skills', name);
        if (!fs.existsSync(skillDir)) {
            throw new Error(`Skill directory not found: .pi/skills/${name} -- check the Skills: field in your task file`);
        }
    }
    return loadSkillDocs(skillNames, cwd, 2000);
}

/**
 * Resolve a task's knowledge DOMAIN and return its playbook as a prompt block.
 *
 * The field is `Domain:`, NOT `Context:` -- that name is already the bootstrap
 * context profile (full/light/none), parsed a few lines above the caller.
 *
 * The task's `Domain:` names the playbook. Agents carry no `domain:` since agents
 * became packs (2026-11-17; the pack validator refuses the key), so there is no
 * agent tier. Absence is today's behaviour exactly: no block.
 *
 * A domain that resolves but has no `MEMORY/knowledge/<domain>/playbook.md` is
 * NOT an error -- zero of the eleven live domains have one. Inject nothing.
 * A domain that is not a single plain name IS an error, because the value
 * reaches the filesystem; `isPlainSegment` is the one definition of that rule,
 * shared with `GET /api/memory/knowledge/:domain`.
 *
 * @param {string} taskContent - raw task markdown
 * @param {string} memoryDir - absolute path to MEMORY/
 * @returns {string} the prompt block, or '' when nothing resolves
 * @throws when a declared domain is a path rather than a plain name
 */
export function getDomainPlaybookSection(taskContent, memoryDir) {
    const raw = parseTaskField(taskContent, 'Domain') || '';
    if (!raw) return '';
    if (!isPlainSegment(raw)) {
        throw new Error(
            `Domain "${raw}" must be a single plain folder name under MEMORY/knowledge ` +
            '(letters, digits, dot, dash, underscore), not a path'
        );
    }
    const playbookPath = path.join(memoryDir, 'knowledge', raw, 'playbook.md');
    if (!fs.existsSync(playbookPath)) return '';
    return `\nDomain Playbook (${raw}):\n${fs.readFileSync(playbookPath, 'utf8')}`;
}

/**
 * Append the supervisor's context blocks to the SDK's base system prompt.
 *
 * Falsy blocks are dropped and the survivors are joined into ONE extra entry,
 * which is the pre-P6 behaviour exactly -- so a run with no blocks at all gets
 * `base` back untouched. Extracted from supervisor.js only so that byte-identity
 * is assertable (test/task-config.test.js checks it against output captured from
 * the pre-P6 source).
 *
 * @param {string[]} base - the SDK's own system prompt entries
 * @param {Array<string>} blocks - context blocks in injection order
 * @returns {string[]}
 */
export function appendContextBlocks(base, blocks) {
    const extra = blocks.filter(Boolean);
    return extra.length > 0 ? [...base, extra.join('\n')] : base;
}
