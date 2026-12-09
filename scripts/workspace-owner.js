/**
 * workspace-owner -- show or set which agent owns a workspace (CONFIG/workspaces.json
 * `owner`, `private`). Writes through WorkspaceManager, the same validation and the same
 * owners block in MEMORY/routing.md as PUT /api/workspaces/:id. Rules and the meaning of
 * "no owner": scripts/core/workspace-owners.js.
 *
 * The dashboard keeps no copy of the registry (WorkspaceManager reads the file on every
 * call and writes it atomically), so this CLI may run while the dashboard is up.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';
import { resolveDataRoot } from './core/data-root.js';
import { routingFilePath } from './core/workspace-owners.js';
import { WorkspaceManager } from './dashboard/server/lib/workspace-manager.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';

const USAGE = `usage: node scripts/workspace-owner.js [<workspace-id> <owner-slug|none>] [--private=true|false] [--data-root=<dir>]
  No arguments: print every workspace as "<id>  <name>  <owner or (none)>".
  With an id and an owner: set that workspace's owner (an existing pack under <DATA_ROOT>/AGENTS)
  or clear it with "none", then rewrite the owners block of <DATA_ROOT>/MEMORY/routing.md.
  --private=true|false also sets the workspace's private flag (needs the id and owner arguments).
  Exit 0: done. Exit 1: refused (unknown workspace, unknown pack, bad slug). Exit 2: usage mistake.`;

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);

const usageError = (msg) => {
  process.stderr.write(`${msg ? `${msg}\n` : ''}${USAGE}\n`);
  process.exit(2);
};

const flags = args.filter((a) => a.startsWith('-'));
const positional = args.filter((a) => !a.startsWith('-'));
let priv;
for (const f of flags) {
  if (f.startsWith('--data-root=')) continue;
  if (f === '--private=true' || f === '--private=false') { priv = f.endsWith('true'); continue; }
  usageError(`unknown option: ${f}`);
}
if (positional.length === 1 || positional.length > 2) usageError('give both a workspace id and an owner (or none)');
if (priv !== undefined && positional.length === 0) usageError('--private needs a workspace id and an owner (or none)');

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dataRoot;
try {
  dataRoot = resolveDataRoot({ codeRoot });
} catch (e) {
  usageError(/** @type {Error} */ (e).message);
}
const ctx = createWorkspaceContext(dataRoot, { codeRoot });
const manager = new WorkspaceManager(path.join(ctx.configDir, 'workspaces.json'), {
  agentsDir: ctx.agentsDir,
  routingFile: routingFilePath(ctx.memoryDir),
});

if (positional.length === 0) {
  for (const w of await manager.listWithOwnerError()) {
    const owner = w.owner ? `${w.owner}${w.private === true ? ' (private)' : ''}${w.ownerError ? `  ERROR: ${w.ownerError}` : ''}` : '(none)';
    process.stdout.write(`${w.id}  ${w.name}  ${owner}\n`);
  }
  process.exit(0);
}

const [id, owner] = positional;
const data = { owner: owner === 'none' ? null : owner };
if (priv !== undefined) data.private = priv;
try {
  const ws = await manager.update(id, data);
  process.stdout.write(`${ws.id}  ${ws.name}  ${ws.owner || '(none)'}\n`);
} catch (e) {
  process.stderr.write(`refused: ${/** @type {Error} */ (e).message}\n`);
  process.exit(1);
}
