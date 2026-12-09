/**
 * Shared task-fire mechanism: write an event payload to the task's canonical
 * output dir, re-arm the task (Status -> Pending, Last Run -> now), and spawn
 * the supervisor. Extracted from the trigger daemon so the supervisor can
 * also fire tasks (On Error / On Timeout branches) without importing from
 * dashboard/server/lib.
 */
import fs from 'fs';
import path from 'path';
import { parseTaskField, updateFieldInContent } from './parse-task.js';
import { atomicWrite } from './file-ops.js';
import { getTaskOutputDir } from './task-scanner.js';
import { triggerInputPath } from './trigger-parser.js';

/**
 * The shared fire mechanism: write the event payload to the task's canonical
 * output dir, re-arm the task (Status -> Pending, Last Run -> now), and spawn
 * the supervisor. Skips if the task is currently In Progress.
 *
 * @returns {{ skipped?:string, eventPath?:string, outputDir?:string }}
 */
export function fireTriggerTask({ taskName, taskPath, tasksDir, payload, spawnFn, now }) {
  const content = fs.readFileSync(taskPath, 'utf8');
  if (parseTaskField(content, 'Status') === 'In Progress') {
    return { skipped: 'in-progress' };
  }

  // 1. Write the event payload where the supervisor will read it.
  const outputDir = getTaskOutputDir(tasksDir, taskName);
  const eventPath = triggerInputPath(outputDir);
  fs.mkdirSync(path.dirname(eventPath), { recursive: true });
  atomicWrite(eventPath, JSON.stringify(payload, null, 2));

  // 2. Re-arm the task (combined into one atomic write, like the scheduler).
  let updated = updateFieldInContent(content, 'Status', 'Pending');
  updated = updateFieldInContent(updated, 'Last Run', now);
  atomicWrite(taskPath, updated);

  // 3. Spawn the supervisor for this task.
  const child = spawnFn(taskName);
  return { eventPath, outputDir, child };
}

/** Payload for an On Error branch task -- same envelope shape as buildEventPayload. */
export function buildFailurePayload({ sourceTask, error, attempts, firedAt }) {
  return { type: 'error', firedAt, count: 1, messages: [{ sourceTask, error, attempts }] };
}
