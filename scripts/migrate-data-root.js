/**
 * Migrate user DATA out of the repo (CODE_ROOT) into a separate DATA_ROOT so the
 * code can be updated/moved independently.
 *
 * Dry-run by default (prints the plan, touches nothing). Pass --execute to COPY
 * (never move) -- the repo copy becomes dead weight the user deletes manually
 * later, after weeks of confidence. Refuses a non-empty target (fail fast).
 *
 * Usage:
 *   node scripts/migrate-data-root.js --target=D:\ExSecAI-Data
 *   node scripts/migrate-data-root.js --target=D:\ExSecAI-Data --execute
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';

// The DATA items. Anything NOT in this list (scripts/, node_modules, docs,
// TASKS-EXAMPLES, .pi, .claude, package.json, ...) is CODE and never migrated.
//
// This is a MIRROR of the top-level names in `core/ensure-workspace.js`
// DATA_DIRS, plus the items a fresh root does not need seeded (`workspaces`,
// `ssl`, `.env`). It had drifted: UPLOADS, CAPTURES and WORKFLOWS were missing,
// so a migration silently left three data directories behind and the copy looked
// clean. `test/data-root-item-drift.test.js` now fails if the two disagree.
/** @type {{ name: string, type: 'dir'|'file' }[]} */
export const DATA_ITEMS = [
  { name: 'TASKS', type: 'dir' },
  { name: 'MEMORY', type: 'dir' },
  { name: '.index', type: 'dir' }, // the derived memory store, beside MEMORY/ (core/memory-index.js#memoryIndexDbPath)
  { name: 'AGENTS', type: 'dir' },
  { name: 'CONFIG', type: 'dir' },
  { name: 'CHAT-SESSIONS', type: 'dir' },
  { name: 'LIVE-ASSIST-SESSIONS', type: 'dir' },
  { name: 'RALPH', type: 'dir' },
  { name: 'DOWNLOADS', type: 'dir' },
  { name: 'UPLOADS', type: 'dir' },
  { name: 'COUNCILS', type: 'dir' },
  { name: 'ROOMS', type: 'dir' },
  { name: 'CAPTURES', type: 'dir' },
  { name: 'TERMINALS', type: 'dir' },
  { name: 'CAPABILITIES', type: 'dir' },
  { name: 'WORKFLOWS', type: 'dir' },
  { name: 'AUTOMATIONS', type: 'dir' },
  { name: 'workspaces', type: 'dir' },
  { name: 'ssl', type: 'dir' },
  { name: '.env', type: 'file' },
];

/**
 * Build the copy plan: one entry per DATA item that exists under codeRoot.
 * Throws if the target already exists and is non-empty.
 *
 * @param {string} codeRoot
 * @param {string} targetDir
 * @returns {{ name: string, type: 'dir'|'file', from: string, to: string }[]}
 */
export function planMigration(codeRoot, targetDir) {
  const resolvedTarget = path.resolve(targetDir);
  if (fs.existsSync(resolvedTarget) && fs.readdirSync(resolvedTarget).length > 0) {
    throw new Error(`Migration target is not empty: ${resolvedTarget}`);
  }
  const moves = [];
  for (const item of DATA_ITEMS) {
    const from = path.join(codeRoot, item.name);
    if (fs.existsSync(from)) {
      moves.push({ name: item.name, type: item.type, from, to: path.join(resolvedTarget, item.name) });
    }
  }
  return moves;
}

/**
 * Copy a directory tree, EXCLUDING junction/symlink reparse points. Real data
 * roots contain junction cycles (e.g. RALPH workspace links, doctoral-master
 * <-> OWNER), which fs.cpSync follows into an infinite recursion that crashes
 * the process natively. On Windows we use robocopy /XJ (excludes junctions --
 * their targets should never be deep-copied anyway); elsewhere cpSync with
 * dereference:false copies symlinks as links without following them.
 * @param {string} from
 * @param {string} to
 * @param {{ excludeDirs?: string[], excludeFiles?: string[] }} [skip] absolute paths left out
 */
function copyDirTree(from, to, skip = {}) {
  const excludeDirs = skip.excludeDirs || [];
  const excludeFiles = skip.excludeFiles || [];
  if (process.platform === 'win32') {
    const args = [from, to, '/E', '/XJ', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'];
    if (excludeDirs.length) args.push('/XD', ...excludeDirs);
    if (excludeFiles.length) args.push('/XF', ...excludeFiles);
    // robocopy success codes are 0-7 (bit flags); >=8 is a real failure.
    const r = spawnSync('robocopy', args, { stdio: 'ignore' });
    if (r.error) throw r.error;
    if (typeof r.status === 'number' && r.status >= 8) {
      throw new Error(`robocopy failed (exit ${r.status}) copying ${from}`);
    }
  } else {
    const skipped = new Set([...excludeDirs, ...excludeFiles].map((p) => path.resolve(p)));
    fs.cpSync(from, to, { recursive: true, errorOnExist: false, filter: (src) => !skipped.has(path.resolve(src)) });
  }
}

/**
 * COPY each planned item into the target. Never deletes the source. Junction
 * reparse points are excluded (see copyDirTree), and so are a dir item's
 * excludeDirs / excludeFiles (absolute paths under its `from`).
 * @param {{ from: string, to: string, type: 'dir'|'file', excludeDirs?: string[], excludeFiles?: string[] }[]} moves
 */
export function executeMigration(moves) {
  for (const m of moves) {
    fs.mkdirSync(path.dirname(m.to), { recursive: true });
    if (m.type === 'file') {
      fs.copyFileSync(m.from, m.to);
    } else {
      copyDirTree(m.from, m.to, m);
    }
  }
}

// --- CLI ---
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const USAGE = 'usage: node scripts/migrate-data-root.js --target=<dir> [--execute]';
  exitOnHelp(USAGE);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const codeRoot = path.resolve(__dirname, '..'); // scripts/ -> repo root
  const targetArg = process.argv.find((a) => a.startsWith('--target='));
  const execute = process.argv.includes('--execute');
  if (!targetArg) {
    console.error(USAGE);
    process.exit(2);
  }
  const target = targetArg.slice('--target='.length);
  const moves = planMigration(codeRoot, target);

  console.log(`Data-root migration plan (${execute ? 'EXECUTE' : 'DRY-RUN'})`);
  console.log(`  from CODE_ROOT: ${codeRoot}`);
  console.log(`  to   DATA_ROOT: ${path.resolve(target)}`);
  if (moves.length === 0) {
    console.log('  (no data items found to migrate)');
  } else {
    for (const m of moves) console.log(`  COPY ${m.type.padEnd(4)} ${m.name}`);
  }

  if (!execute) {
    console.log('\nDry-run only. Re-run with --execute to COPY (source is left intact).');
  } else {
    executeMigration(moves);
    console.log('\nCopy complete. The repo copies are left in place -- delete them manually');
    console.log('after you have confirmed the new data root works.');
    console.log('\nNow point ExSecAI at the new data root, e.g.:');
    console.log(`  set EXSECAI_DATA_DIR=${path.resolve(target)}`);
    console.log(`  (or pass --data-root=${path.resolve(target)} to supervisor.js)`);
  }
}
