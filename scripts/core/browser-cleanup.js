import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Derives browser session name from task name, matching supervisor.js session naming logic.
 */
export function taskToBrowserSession(taskName) {
  return 'task-' + taskName.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 50);
}

/**
 * Gracefully closes a browser daemon session, falling back to PID-based kill.
 */
export async function cleanupBrowserDaemon(sessionName, log) {
  // Try graceful close via agent-browser CLI
  try {
    const closeCmd = sessionName
      ? `agent-browser --session ${sessionName} close`
      : 'agent-browser close';
    await execAsync(closeCmd, { timeout: 10000, windowsHide: true });
    log(`[Browser] Gracefully closed browser session: ${sessionName || 'default'}`);
    return;
  } catch (e) {
    log(`[Browser] Graceful close failed for session ${sessionName || 'default'}: ${e.message}`);
  }

  // Fallback: kill by PID file
  try {
    const homeDir = process.env.USERPROFILE || process.env.HOME || '';
    const pidFileName = sessionName ? `${sessionName}.pid` : 'default.pid';
    const pidPath = path.join(homeDir, '.agent-browser', pidFileName);
    if (fs.existsSync(pidPath)) {
      const pid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10);
      if (pid && !isNaN(pid)) {
        try {
          if (process.platform === 'win32') {
            await execAsync(`taskkill /PID ${pid} /F`, { timeout: 5000, windowsHide: true });
          } else {
            process.kill(pid, 'SIGKILL');
          }
          log(`[Browser] Killed browser daemon PID ${pid} for session: ${sessionName || 'default'}`);
        } catch (killErr) {
          log(`[Browser] Failed to kill PID ${pid}: ${killErr.message}`);
        }
      }
      // Remove stale PID file
      try { fs.unlinkSync(pidPath); } catch { /* ignore */ }
    }
  } catch (e) {
    log(`[Browser] PID-based cleanup failed for session ${sessionName || 'default'}: ${e.message}`);
  }
}

/**
 * Scans ~/.agent-browser/*.pid and cleans up all browser sessions.
 */
export async function cleanupAllBrowserSessions(log) {
  try {
    const homeDir = process.env.USERPROFILE || process.env.HOME || '';
    const browserDir = path.join(homeDir, '.agent-browser');
    if (!fs.existsSync(browserDir)) return;

    const pidFiles = fs.readdirSync(browserDir).filter(f => f.endsWith('.pid'));
    await Promise.all(pidFiles.map(async (pidFile) => {
      const sessionName = pidFile.replace(/\.pid$/, '');
      try {
        await cleanupBrowserDaemon(sessionName === 'default' ? null : sessionName, log);
      } catch (e) {
        log(`[Browser] Cleanup failed for ${sessionName}: ${e.message}`);
      }
    }));
  } catch (e) {
    log(`[Browser] Failed to scan browser sessions: ${e.message}`);
  }
}

// cleanupOrphanedChromium (a taskkill /IM chrome-headless-shell.exe sweep) is gone: it killed every
// chrome-headless-shell on the machine, including other tools' test browsers, and ExSecAI's own browser
// backend (agent-browser) is retired. A future backend must clean only processes it can prove it started.
