/**
 * The user prompt a task's agent session receives (supervisor.js#runTask). The system
 * prompt -- bootstrap context, agent role, skills -- is built separately; this is only
 * the task instruction plus whatever earlier steps found. The factory sections come from
 * factory-pipeline.js, the one wording shared with chat.
 */
import { multiAgentSection, planSection, checkpointSection } from './factory-pipeline.js';

/** A section wrapped the way a task prompt has always spaced it; '' when absent. */
const block = (text) => `\n\n${text}\n\n`;

/** Where the agent puts its files: one output directory, or the project plus a hidden output folder in it. */
function filesSection(workspace, outputDir) {
  if (!workspace) {
    return `All files generated or related to this task MUST be placed in the output directory: ${outputDir}.
This includes reports, temporary scripts, and any data files.`;
  }
  const head = `You are working inside a project: ${workspace.workDir}. Read its AGENTS.md or CLAUDE.md first and follow it.`;
  if (workspace.access === 'read-only') {
    return `${head}
You have read-only access: you can read and search, but you cannot write or change any file.
Do not try to save reports; write your findings as your reply. It is saved for the owner as response.md in ${workspace.deliverablesDir}.`;
  }
  return `${head} Change project files only when the task asks you to.
Reports and any other files this task produces MUST be placed in: ${workspace.deliverablesDir}
Temporary scripts and scratch files go in: ${outputDir}.`;
}

/**
 * @param {object} p
 * @param {string} p.depOutput      chained task output (loadDependencyOutput), or ''
 * @param {string} p.triggerPayload trigger event block (loadTriggerPayload), or ''
 * @param {string} p.stateContext   cross-run state (loadTaskState), or ''
 * @param {object|null} p.checkpoint        loadCheckpoint result, when checkpoints are on
 * @param {unknown} p.multiAgentContext     specialist context, when injection is on
 * @param {object|null} p.plan              pre-execution plan
 * @param {string} p.taskName
 * @param {string} p.outputDir
 * @param {string} p.content        the task file's text
 * @param {{workDir: string, deliverablesDir: string, access: string}|null} [p.workspace]  set when the task runs in a project
 * @param {string|null} [p.projectMemory]  the project's MEMORY.md block (core/agent-memory.js#loadProjectMemoryBlock), or null
 */
export function buildTaskPrompt({
  depOutput, triggerPayload, stateContext, checkpoint, multiAgentContext, plan, taskName, outputDir, content, workspace = null, projectMemory = null,
}) {
  const checkpointContext = checkpoint ? block(checkpointSection(checkpoint)) : '';
  const maContext = multiAgentContext ? block(multiAgentSection(multiAgentContext)) : '';
  const planContext = plan ? block(planSection(plan)) : '';
  return `${depOutput}${triggerPayload}${stateContext}${checkpointContext}${maContext}${planContext}You are an autonomous AI executive secretary agent. Complete the task described in TASKS/${taskName}.
${filesSection(workspace, outputDir)}${projectMemory ?? ''}

Task Content:
${content}`;
}
