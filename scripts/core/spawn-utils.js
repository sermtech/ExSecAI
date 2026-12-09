/**
 * Safe child_process spawning for Windows ghost-terminal prevention.
 *
 * `spawn(cmd, args, { shell: true, windowsHide: true })` is unreliable on
 * Windows -- windowsHide does not always reach the intermediate cmd.exe that
 * shell:true injects, so brief conhost frames flash. See nodejs/node#21825,
 * execa#346. Fix: never use shell:true. Resolve npm-shim CLIs (pi, tsx) to
 * their JS entry and invoke via process.execPath. Real .EXE binaries (git,
 * node, claude) spawn directly -- Windows CreateProcess walks PATH+PATHEXT.
 *
 * Mirrors the precedent set by the other core spawn helpers.
 */

import fs from 'fs';
import path from 'path';
import { spawn as nativeSpawn } from 'child_process';

/**
 * Known npm-shim CLIs that ship as JS and must NOT be invoked via their
 * .cmd/.bat shim on Windows (those would require shell:true). Add entries
 * here as new CLIs come into use.
 */
const LOCAL_CLI_ENTRIES = {
  pi: ['node_modules/@mariozechner/pi-coding-agent/dist/cli.js'],
  tsx: ['node_modules/tsx/dist/cli.mjs', 'node_modules/tsx/dist/cli.js'],
};

// Walk upward looking for the nearest package.json. Only invoked when a
// known shim was requested without an explicit projectRoot/cwd.
function findProjectRoot(startDir) {
  let dir = startDir || process.cwd();
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

function resolveLocalCliEntry(cmd, hintDir) {
  const rels = LOCAL_CLI_ENTRIES[cmd];
  if (!rels) return null;
  const root = findProjectRoot(hintDir);
  for (const rel of rels) {
    const abs = path.join(root, ...rel.split('/'));
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

/**
 * Resolve `cmd` into a concrete invocation that does not require shell:true.
 * For known npm-shim CLIs (pi, tsx), returns process.execPath + the JS entry.
 * For everything else, returns the cmd unchanged -- callers must not pass
 * .cmd/.bat shims (those need cmd.exe and shell:true).
 */
export function resolveCliCommand(cmd, projectRoot) {
  const localEntry = resolveLocalCliEntry(cmd, projectRoot);
  if (localEntry) {
    return { exec: process.execPath, prefixArgs: [localEntry] };
  }
  return { exec: cmd, prefixArgs: [] };
}

/**
 * Spawn a child process with shell:false + windowsHide:true.
 *
 * `projectRoot` (when set) overrides the lookup root for local npm shims;
 * decoupled from `cwd` so a child can run in a sub-project while resolving
 * binaries against the top-level package. Falls back to `cwd`, then to a
 * package.json walk from `process.cwd()`.
 *
 * `_spawn` is a unit-test seam -- production callers must not set it. It is
 * stripped before forwarding options to child_process.spawn.
 *
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {import('child_process').SpawnOptions & { _spawn?: typeof nativeSpawn, projectRoot?: string }} [opts]
 */
export function safeSpawn(cmd, args = [], opts = {}) {
  const { _spawn, projectRoot: callerRoot, ...rest } = opts;
  const spawnImpl = _spawn || nativeSpawn;
  const cwd = typeof rest.cwd === 'string' ? rest.cwd : undefined;
  const { exec, prefixArgs } = resolveCliCommand(cmd, callerRoot || cwd);
  return spawnImpl(exec, [...prefixArgs, ...args], {
    ...rest,
    shell: false,
    windowsHide: true,
  });
}
