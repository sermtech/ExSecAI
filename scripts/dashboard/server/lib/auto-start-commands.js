/**
 * Boot-time auto-start pass for managed services (Windows .bat launchers).
 *
 * Services flagged `autoStart: true` in CONFIG/commands.json are launched once,
 * right after the dashboard HTTP server begins listening -- the same lifecycle
 * slot the scheduler and trigger daemon already use in index.js. This is the
 * "start these apps when I run run_dashboard.bat" feature.
 *
 * Design notes:
 * - Fail-SOFT per service: one bad service (missing .bat, spawn error) logs a
 *   warning and MUST NOT abort the loop or take the dashboard down. This is
 *   process isolation, not a silent fallback -- the failure is surfaced loudly.
 * - Idempotent: an already-running service (our pidfile alive, or an adopted
 *   port already listening) is left alone. runner.start() also guards this, but
 *   we check computeStatus first purely for an accurate per-service log line.
 * - The runner is injected so the boot pass is unit-testable without spawning.
 */

/**
 * @param {object}   opts
 * @param {Array}    opts.commands - parsed commands.json entries
 * @param {object}   opts.runner   - a CommandRunner (or a compatible fake)
 * @param {function} [opts.log]    - line logger (defaults to console.log)
 * @returns {Promise<Array<{id:string, outcome:'started'|'already-running'|'failed', pid?:number, error?:string}>>}
 */
export async function autoStartCommands({ commands, runner, log = console.log }) {
  const results = [];
  for (const cmd of commands) {
    if (cmd.autoStart !== true) continue;
    try {
      const status = await runner.computeStatus(cmd);
      if (status.running) {
        log(`[Commands] '${cmd.name}' already running -- skipping auto-start`);
        results.push({ id: cmd.id, outcome: 'already-running' });
        continue;
      }
      const pid = await runner.start(cmd);
      log(`[Commands] auto-started '${cmd.name}' (pid ${pid})`);
      results.push({ id: cmd.id, outcome: 'started', pid });
    } catch (err) {
      log(`[Commands] auto-start FAILED for '${cmd.name}': ${err && err.message ? err.message : err}`);
      results.push({ id: cmd.id, outcome: 'failed', error: err && err.message ? err.message : String(err) });
    }
  }
  return results;
}
