/**
 * WorkspaceBusyRegistry -- a tiny per-workspace coordination point shared by the
 * ThreadManager (which squash-merges spin-off worktrees INTO the workspace) and
 * the WorkspaceAgentManager (whose live agent chats -- possibly several at once --
 * edit files in that SAME workspace).
 *
 * Without coordination the two collide: a squash-merge checks out / resets the
 * workspace working tree, and if the live agent is mid-edit (or starts an edit
 * mid-merge) the tree is dirty and git errors or produces a mangled result.
 *
 * Two pieces of state per workspace, each a counter (re-entrant + balance-safe):
 *  - merging:    in-flight squash-merges. While > 0 the live agent must NOT start
 *                a turn; the agent manager QUEUES prompts and drains them when it
 *                clears (user choice: queue + auto-run, not block).
 *  - turnActive: in-flight live-agent turns, one per running chat. A merge WAITS (bounded) for this to
 *                reach 0 before it runs, so it never lands on half-written files.
 *
 * State changes notify subscribers so the WS layer can surface a "workspace busy,
 * merging" banner. This module is pure (no I/O) and unit-tested in isolation.
 */
export class WorkspaceBusyRegistry {
  constructor() {
    /** @type {Map<string, {merging:number, turnActive:number}>} */
    this._state = new Map();
    /** @type {Set<(wsId:string, state:{merging:boolean, turnActive:boolean})=>void>} */
    this._listeners = new Set();
    /** wsId -> Set<resolve> waiters released when turnActive reaches 0. */
    this._idleWaiters = new Map();
  }

  _get(wsId) {
    let s = this._state.get(wsId);
    if (!s) {
      s = { merging: 0, turnActive: 0 };
      this._state.set(wsId, s);
    }
    return s;
  }

  isMerging(wsId) { return this._get(wsId).merging > 0; }
  isTurnActive(wsId) { return this._get(wsId).turnActive > 0; }

  /**
   * Subscribe to busy-state changes. The handler receives (wsId, snapshot) where
   * snapshot is { merging, turnActive } booleans. Returns an unsubscribe fn.
   */
  onChange(handler) {
    this._listeners.add(handler);
    return () => this._listeners.delete(handler);
  }

  _notify(wsId) {
    const s = this._get(wsId);
    const snapshot = { merging: s.merging > 0, turnActive: s.turnActive > 0 };
    for (const handler of this._listeners) {
      // A listener error must never break coordination (merge/queue logic).
      try { handler(wsId, snapshot); } catch { /* swallow per-listener */ }
    }
  }

  beginMerge(wsId) {
    this._get(wsId).merging += 1;
    this._notify(wsId);
  }

  endMerge(wsId) {
    const s = this._get(wsId);
    if (s.merging > 0) s.merging -= 1;
    this._notify(wsId);
  }

  beginTurn(wsId) {
    this._get(wsId).turnActive += 1;
    this._notify(wsId);
  }

  endTurn(wsId) {
    const s = this._get(wsId);
    if (s.turnActive > 0) s.turnActive -= 1;
    if (s.turnActive === 0) this._releaseIdleWaiters(wsId);
    this._notify(wsId);
  }

  _releaseIdleWaiters(wsId) {
    const set = this._idleWaiters.get(wsId);
    if (!set) return;
    this._idleWaiters.delete(wsId);
    for (const resolve of set) resolve();
  }

  /**
   * Resolve when the workspace has no in-flight live-agent turn, or after
   * timeoutMs (whichever comes first). Resolves true if the workspace became
   * idle, false on timeout. A merge calls this before squash-merging so it
   * never lands on half-written files; on timeout it proceeds anyway (the user
   * explicitly asked to merge -- bounded wait, not an indefinite block).
   * @param {string} wsId
   * @param {number} [timeoutMs]
   * @returns {Promise<boolean>}
   */
  waitForAgentIdle(wsId, timeoutMs = 60000) {
    if (!this.isTurnActive(wsId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const set = this._idleWaiters.get(wsId);
        if (set) {
          set.delete(onIdle);
          if (set.size === 0) this._idleWaiters.delete(wsId);
        }
        resolve(val);
      };
      const onIdle = () => finish(true);
      let set = this._idleWaiters.get(wsId);
      if (!set) {
        set = new Set();
        this._idleWaiters.set(wsId, set);
      }
      set.add(onIdle);
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }
}
