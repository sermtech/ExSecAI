/**
 * task-claim.js -- may the supervisor run the task it picked? Asked ONCE THE TASK'S LOCK IS HELD
 * (scripts/supervisor.js#processTasksLayerAsync), with the file re-read under the lock.
 *
 * Why: a task is picked by reading its Status, and marked `In Progress` much later. Two
 * supervisors started for one task both read the same Status, and `acquireTaskLock` gives up
 * after five tries and PROCEEDS WITHOUT THE LOCK -- so both used to run it (two paid runs of one
 * "Run now"). The claim closes that:
 *  - the Status on disk must still be the Status that was picked (the first supervisor has
 *    already written `In Progress`, or finished, by the time the second gets here);
 *  - an agent wake (`Agent Wake:`, scheduled or Run now) NEVER runs without its lock;
 *  - a "Run now" task runs only from `Queued` (core/agent-wake.js#RUN_NOW_STATUS), the status
 *    only the agent's Run now writes. One found in any other status -- a hand edit, the Tasks
 *    page -- is refused and cancelled, so it cannot be run without Run now's checks.
 *
 * Pure: no file system, no clock.
 */
import { parseTaskField } from './parse-task.js';
import { isRunNowTask, RUN_NOW_STATUS } from './agent-wake.js';

/**
 * @param {{ pickedContent: string, freshContent: string | null, lockAcquired: boolean }} o
 *   pickedContent: the task text when it was selected; freshContent: the text on disk now, under
 *   the lock (null = the file is gone); lockAcquired: `release.acquired` of acquireTaskLock.
 * @returns {{ reason: string, cancelRunNow: boolean } | null} null = run it. `cancelRunNow`: the
 *   caller must write the task Cancelled (it is a Run now task nobody is running).
 */
export function claimProblem({ pickedContent, freshContent, lockAcquired }) {
  if (freshContent === null) return { reason: 'the task file no longer exists', cancelRunNow: false };
  const isWake = !!parseTaskField(freshContent, 'Agent Wake');
  if (isWake && !lockAcquired) {
    return { reason: 'its lock is held by another live process, and an agent wake-up never runs without its lock', cancelRunNow: false };
  }
  const picked = parseTaskField(pickedContent, 'Status');
  const fresh = parseTaskField(freshContent, 'Status');
  if (fresh !== picked) {
    return { reason: `its Status is "${fresh}", not "${picked}" as when it was picked (another run took it)`, cancelRunNow: false };
  }
  if (isRunNowTask(freshContent) && fresh !== RUN_NOW_STATUS) {
    return { reason: `a Run now task runs only when queued by the agent's Run now (Status "${RUN_NOW_STATUS}"), not from "${fresh}"`, cancelRunNow: true };
  }
  return null;
}
