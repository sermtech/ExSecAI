/**
 * workspace-activity.js -- what is WORKING in each workspace, right now.
 *
 * Feeds the `workspace-activity` stream topic, which is what lets the Workspaces
 * page show a live badge instead of a static list. Two independent things count
 * as "working" and the page must not care which:
 *
 *  - the workspace's live chat agent is mid-turn (`busyRegistry.turnActive`), and
 *  - one or more delegated threads are planning/running.
 *
 * They are tracked in different places because they were built for different
 * reasons -- the busy registry exists to stop a squash-merge landing on
 * half-written files, and it is fed ONLY by WorkspaceAgentManager. ThreadManager
 * touches it for merges alone and never marks a turn, so a workspace running
 * three worktree threads reads as idle to the registry. Asking both here is the
 * whole point of this module; asking only one is the bug it exists to prevent.
 *
 * Pure: no I/O of its own, no timers. It reads through the three collaborators
 * it is handed, so it is unit-testable with plain fakes.
 */

/**
 * @param {object} deps
 * @param {{list: () => Array<{id:string}>}} deps.wsManager
 * @param {{isTurnActive:(id:string)=>boolean, isMerging:(id:string)=>boolean}} deps.busyRegistry
 * @param {{workingThreadCounts:()=>Map<string, number>}} deps.threadManager
 * @returns {Record<string, {agent:boolean, threads:number, merging:boolean}>}
 *   Keyed by workspace id, containing ONLY workspaces where something is
 *   happening. An absent id means idle -- so a snapshot that drops a workspace
 *   is what clears its badge, and the payload stays small on a quiet system
 *   (this rides a shared SSE connection with five other topics).
 */
export function computeWorkspaceActivity({ wsManager, busyRegistry, threadManager }) {
  const threadCounts = threadManager ? threadManager.workingThreadCounts() : new Map();
  const out = {};
  for (const ws of wsManager.list()) {
    const agent = busyRegistry ? busyRegistry.isTurnActive(ws.id) : false;
    const merging = busyRegistry ? busyRegistry.isMerging(ws.id) : false;
    const threads = threadCounts.get(ws.id) || 0;
    if (!agent && !merging && threads === 0) continue;
    out[ws.id] = { agent, threads, merging };
  }
  return out;
}
