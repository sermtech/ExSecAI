import { execSync } from 'child_process';
import { killTree } from '../../../core/kill-tree.js';

/**
 * ProcessManager: tracks running child processes by task name.
 * Instantiable for multi-workspace isolation.
 */
export class ProcessManager {
  /** @param {{ graceMs?: number }} [opts] - how long a stopping task has to exit before it is killed */
  constructor({ graceMs } = {}) {
    this._registry = new Map();
    this._graceMs = graceMs;
  }

  register(taskName, child) {
    this._registry.set(taskName, child);
    child.on('close', () => this._registry.delete(taskName));
    child.on('error', () => this._registry.delete(taskName));
  }

  has(taskName) {
    return this._registry.has(taskName);
  }

  kill(taskName) {
    const child = this._registry.get(taskName);
    if (!child || !child.pid) return false;
    if (process.platform === 'win32') {
      try {
        // Windows: taskkill /T kills entire process tree (supervisor + agent subprocesses)
        execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore', windowsHide: true });
      } catch {
        try { child.kill(); } catch { /* already dead */ }
      }
    } else {
      // SIGTERM the whole tree, SIGKILL what outlasts the grace period. It finishes in the
      // background (no sync I/O on this request path); a failure is logged, not lost.
      const pid = child.pid;
      killTree(pid, { graceMs: this._graceMs }).catch((err) => {
        console.error(`[ProcessManager] stopping the process tree of '${taskName}' (pid ${pid}) failed: ${err.message}`);
      });
    }
    this._registry.delete(taskName);
    return true;
  }

  getAllNames() {
    return Array.from(this._registry.keys());
  }
}

// Default instance -- backwards compatible with existing imports
const defaultManager = new ProcessManager();

export function registerProcess(taskName, childProcess) {
  defaultManager.register(taskName, childProcess);
}

export function killProcess(taskName) {
  return defaultManager.kill(taskName);
}

export function hasProcess(taskName) {
  return defaultManager.has(taskName);
}

export function getAllProcessNames() {
  return defaultManager.getAllNames();
}

/**
 * Check if a PID is alive via the OS (cross-platform).
 * Signal 0 is a no-op that just checks process existence.
 */
export function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means process exists but we lack permission to signal it
    return e.code === 'EPERM';
  }
}
