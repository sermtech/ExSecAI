import path from 'path';
import { fileURLToPath } from 'url';
import { resolveDataRoot } from '../../../core/data-root.js';
import { loadEnv } from '../../../core/env-loader.js';
import { ensureWorkspace } from '../../../core/ensure-workspace.js';
import { createWorkspaceContext } from './workspace-context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// server/lib -> server -> dashboard -> scripts -> repo root (4 up)
const CODE_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

/**
 * Resolve the dashboard's code and data roots, load the data-root .env,
 * seed the data workspace, and build the DataContext.
 *
 * @param {object} [opts]
 * @param {NodeJS.ProcessEnv} [opts.env=process.env]
 * @param {string[]} [opts.argv=process.argv]
 * @returns {{ codeRoot: string, dataRoot: string, ctx: import('./workspace-context.js').WorkspaceContext }}
 */
export function resolveServerRoots({ env = process.env, argv = process.argv } = {}) {
  const codeRoot = CODE_ROOT;
  const dataRoot = resolveDataRoot({ argv, env, codeRoot });
  loadEnv(dataRoot);
  ensureWorkspace(dataRoot);
  const ctx = createWorkspaceContext(dataRoot, { codeRoot });
  return { codeRoot, dataRoot, ctx };
}
