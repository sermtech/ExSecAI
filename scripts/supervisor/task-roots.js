/**
 * Where a task's agent works. A task with a `Workspace:` line works in that
 * workspace's folder; one without works in the data root, as it always has.
 * The data root stays the root for settings, memory and `_output` either way.
 *
 * `Access: read-only|full` is REQUIRED beside `Workspace:`. A scheduled task runs
 * unattended, and a full-access agent in a real repository is a decision the
 * task's author makes in writing, never a default. The two tiers and their
 * meaning are core/agent-access.js's, the same ones an automation agent step uses.
 */
import { parseTaskField, parseHeaderField } from '../core/parse-task.js';
import { resolveWorkspaceDir } from '../core/workspace-registry.js';
import { AGENT_ACCESS } from '../core/agent-access.js';

/**
 * A setting from the header only. The same key anywhere else in the file is a
 * mistake or an injection (a task body an agent wrote), and is refused rather
 * than ignored: ignoring `Workspace:` would quietly run the task in the data root.
 */
function headerSetting(content, key) {
  const value = parseHeaderField(content, key);
  if (!value && parseTaskField(content, key)) {
    throw new Error(`"${key}:" appears outside the header (the Key: value lines at the top of the file); move it up or remove it`);
  }
  return value;
}

/**
 * @param {string} content  the task file's text
 * @param {{dataRoot: string, configDir: string}} roots
 * @returns {Promise<{workDir: string, dataRoot: string, workspace: string|null, access: 'read-only'|'full'}>}
 */
export async function resolveTaskRoots(content, { dataRoot, configDir }) {
  const workspace = headerSetting(content, 'Workspace');
  if (!workspace) return { workDir: dataRoot, dataRoot, workspace: null, access: 'full' };

  const access = headerSetting(content, 'Access');
  if (!access) {
    throw new Error(`Workspace "${workspace}" needs an "Access:" line: ${AGENT_ACCESS.join(' or ')}`);
  }
  if (!AGENT_ACCESS.includes(access)) {
    throw new Error(`Access "${access}" is not valid: use ${AGENT_ACCESS.join(' or ')}`);
  }
  return { workDir: await resolveWorkspaceDir(configDir, workspace), dataRoot, workspace, access };
}
