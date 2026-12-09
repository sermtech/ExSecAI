/**
 * Stand up the REAL dashboard on a spare port against a THROWAWAY data root,
 * so server changes can be exercised without restarting the owner's instance
 * and without ever writing into their DATA_ROOT (see the 2026-07-27 data-loss
 * record: a live retention sweep destroyed ~662MB of user downloads).
 *
 * Usage:  node test/manual/stream-hub-server.mjs [--port 3994] [--keep]
 * Prints the port and data root, then stays up until killed (Ctrl-C).
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3994;

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-streamhub-data-'));

// DEFAULT_SETTINGS hides /analytics, /agents AND /skills, so a fresh data root
// renders no sidebar link for two of the three routes the connection-budget
// gate navigates to. Seed the owner's actual visibility (only /analytics
// hidden) so the gate exercises the same nav this app really shows.
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.writeFileSync(
  path.join(dataRoot, 'CONFIG', 'advanced-settings.json'),
  JSON.stringify({ hidden_pages: ['/analytics'] }, null, 2),
);

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'inherit', 'inherit'],
});

function cleanup() {
  try { child.kill(); } catch { /* already gone */ }
  fs.rmSync(dataRoot, { recursive: true, force: true });
}
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
child.on('exit', (code) => { cleanup(); process.exit(code ?? 0); });

console.log(`[stream-hub-server] port ${PORT}, data root ${dataRoot}`);
