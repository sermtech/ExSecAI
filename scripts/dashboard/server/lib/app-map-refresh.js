/**
 * app-map-refresh.js -- regenerate <DATA_ROOT>/MEMORY/APP-MAP.md (and the data root's
 * CLAUDE.md block) once per server start, so the map every agent is given is at most one
 * restart old (docs/plans/2026-11-04-gm-workspaces-terminals.md, phase 3). Before this it was
 * regenerated only by hand and had been stale since 2026-09-17.
 *
 * The generator (scripts/gen-app-map.mjs) is the ONE definition of the map; this only runs it,
 * as a child process so boot never waits on it. A failure is logged with the child's stderr and
 * never thrown: a stale map is a degraded answer, not a reason to refuse to boot.
 */
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveTsxLoaderUrl } from '../../../supervisor/roots.js';

const GENERATOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'gen-app-map.mjs');

/**
 * @param {{ dataRoot: string, log?: { info: (m: string) => void, error: (m: string) => void } }} opts
 * @returns {Promise<{ ok: boolean }>} settles when the generator exits; never rejects
 */
export function refreshAppMap({ dataRoot, log = { info: console.log, error: console.error } }) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = spawn(process.execPath, ['--import', resolveTsxLoaderUrl(), GENERATOR, `--data-root=${dataRoot}`], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      log.error(`[APP-MAP] could not start the generator: ${err.message}`);
      resolve({ ok: false });
    });
    child.on('close', (code) => {
      if (code === 0) {
        log.info(`[APP-MAP] regenerated: ${stdout.trim().split('\n')[0]}`);
        resolve({ ok: true });
      } else {
        log.error(`[APP-MAP] generator failed (exit ${code}); the map agents read is stale: ${stderr.trim().slice(-800)}`);
        resolve({ ok: false });
      }
    });
  });
}
