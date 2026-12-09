import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Turn a registered workspace id into its directory -- the ONE place a task or
 * prompt's `Workspace:` line becomes a folder.
 *
 * Fails fast on every miss: an unreadable registry, an unknown id and a folder
 * that no longer exists all throw. There is no fallback to the data root,
 * because a scheduled task that quietly ran somewhere else would read as a
 * success. Lives in core because the supervisor cannot import dashboard server
 * code (test/layer-boundaries.test.js).
 *
 * @param {string} configDir  the data root's CONFIG directory
 * @param {string} id         a key of workspaces.json
 * @returns {Promise<string>} absolute directory
 */
export async function resolveWorkspaceDir(configDir, id) {
  if (typeof id !== 'string' || !id.trim()) {
    throw new Error('workspace id is required (a key of CONFIG/workspaces.json)');
  }
  const registryPath = path.join(configDir, 'workspaces.json');
  let registry;
  try {
    registry = JSON.parse(await fs.readFile(registryPath, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read workspace registry ${registryPath}: ${err.message}`);
  }
  const workspace = registry?.workspaces?.[id.trim()];
  if (!workspace || typeof workspace.directory !== 'string' || !workspace.directory) {
    throw new Error(`unknown workspace "${id}" (not in ${registryPath})`);
  }
  const dir = path.resolve(workspace.directory);
  let stat;
  try {
    stat = await fs.stat(dir);
  } catch {
    throw new Error(`workspace "${id}" folder does not exist: ${dir}`);
  }
  if (!stat.isDirectory()) throw new Error(`workspace "${id}" folder is not a directory: ${dir}`);
  return dir;
}
