import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { resolveDataRoot } from '../core/data-root.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/supervisor -> scripts -> repo root (2 up)
const CODE_ROOT = path.resolve(__dirname, '..', '..');

// Absolute path to the supervisor CLI. Always code-root-anchored (scripts/ ships
// with the repo, not the data dir) so spawns work when DATA_ROOT is separate.
export const SUPERVISOR_SCRIPT = path.join(CODE_ROOT, 'scripts', 'supervisor.js');

let tsxLoaderUrl = null;

/**
 * Absolute file:// URL of the tsx ESM loader, resolved against THIS file.
 *
 * It must be absolute, not the bare specifier `tsx/esm`: node resolves an
 * `--import` specifier relative to the child's CWD, and every supervisor spawn
 * sets `cwd: projectRoot` (the DATA root). When DATA_ROOT is separate from
 * CODE_ROOT there is no node_modules there, and the child dies with
 * ERR_MODULE_NOT_FOUND "Cannot find package 'tsx'" before it runs a line.
 * Resolving from `import.meta.url` anchors it in CODE_ROOT, where tsx is a
 * declared dependency. Fails fast if tsx is missing.
 */
export function resolveTsxLoaderUrl() {
  if (tsxLoaderUrl) return tsxLoaderUrl;
  const require = createRequire(import.meta.url);
  tsxLoaderUrl = pathToFileURL(require.resolve('tsx/esm')).href;
  return tsxLoaderUrl;
}

/**
 * The single definition of how the supervisor is launched.
 *
 * Returns the argv array for `spawn('node', supervisorArgv([...]))`. Every
 * caller must use this rather than assembling `[SUPERVISOR_SCRIPT, ...]` by
 * hand -- four hand-written copies of this argv is what let the dashboard's
 * loader problem hide.
 *
 * WHY the tsx loader: the supervisor can now run an automation graph, and the
 * automation engine in `scripts/automation/` is strict TypeScript with `.ts`
 * import specifiers. Plain node dies on it with ERR_UNKNOWN_FILE_EXTENSION
 * ".ts". Cost is real but irrelevant here -- measured on this machine, 3 runs
 * each: plain node spawn avg 49ms, with the loader avg 175ms, so about 130ms
 * added per spawn. A supervisor run lasts minutes, so this is noise; do not
 * re-litigate it by making the loader conditional.
 *
 * @param {string[]} [extraArgs=[]] - supervisor CLI args, e.g. ['--task=X.md'].
 *   Omit for the bare sweep.
 * @returns {string[]}
 */
export function supervisorArgv(extraArgs = []) {
  return ['--import', resolveTsxLoaderUrl(), SUPERVISOR_SCRIPT, ...extraArgs];
}

/**
 * Resolve the supervisor's code and data roots.
 * codeRoot is the repo (where scripts/ and .pi/ live); dataRoot is user data,
 * resolved via core/data-root.js (--data-root flag > EXSECAI_DATA_DIR > codeRoot).
 *
 * @param {object} [opts]
 * @param {NodeJS.ProcessEnv} [opts.env=process.env]
 * @param {string[]} [opts.argv=process.argv]
 * @returns {{ codeRoot: string, dataRoot: string }}
 */
export function resolveSupervisorRoots({ env = process.env, argv = process.argv } = {}) {
  const codeRoot = CODE_ROOT;
  const dataRoot = resolveDataRoot({ argv, env, codeRoot });
  return { codeRoot, dataRoot };
}
