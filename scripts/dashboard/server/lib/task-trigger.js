/**
 * Shared supervisor spawn helper -- single place to spawn supervisor for a task.
 * Used by: hooks routes, tasks routes, scheduler.
 */
import { spawn } from 'child_process';
import { registerProcess } from './process-registry.js';
import { supervisorArgv } from '../../../supervisor/roots.js';

/**
 * Spawn the supervisor for a specific task.
 * @param {string} taskName - Relative task path (e.g. "SELF/heartbeat.md", "GENERAL/hook-agent-123.md")
 * @param {string} projectRoot - Project root directory
 * @param {object} [opts]
 * @param {string} [opts.stdio] - stdio option for spawn (default: 'ignore')
 * @param {(exitCode: number) => void} [opts.onClose] - optional close callback
 * @param {(err: Error) => void} [opts.onError] - optional error callback
 * @returns {import('child_process').ChildProcess}
 */
export function spawnSupervisorForTask(taskName, projectRoot, opts = {}) {
  const child = spawn('node', supervisorArgv([`--task=${taskName}`]), {
    cwd: projectRoot,
    stdio: /** @type {any} */ (opts.stdio || 'ignore'),
    detached: true,
    windowsHide: true,
    env: /** @type {Record<string, string>} */ ({ ...process.env, EXSECAI_DATA_DIR: projectRoot }),
  });

  child.unref();
  registerProcess(taskName, child);

  if (opts.onClose) child.on('close', opts.onClose);
  if (opts.onError) child.on('error', opts.onError);

  return child;
}
