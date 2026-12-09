// A dashboard boot spawns a DETACHED terminal host (by design: terminals survive
// a dashboard restart), so a smoke that boots a throwaway dashboard leaves one
// running per boot -- eight were found after the pocket smokes on 2026-10-30.
// Kill every process whose command line names the smoke's own throwaway data
// root, by pid. Never by image name, and never anything outside that root.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** @param {string} dataRoot - an absolute throwaway path (must contain "Temp" or "tmp") */
export async function killDataRootProcesses(dataRoot) {
  if (!/temp|tmp/i.test(dataRoot)) throw new Error(`refusing: ${dataRoot} does not look like a throwaway root`);
  const needle = dataRoot.replace(/'/g, "''");
  const { stdout } = await run('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | ForEach-Object { $_.ProcessId }`],
  { windowsHide: true });
  const pids = stdout.split(/\s+/).map(Number).filter((n) => n > 0 && n !== process.pid);
  for (const pid of pids) {
    try { process.kill(pid); } catch { /* already gone */ }
  }
  return pids;
}
