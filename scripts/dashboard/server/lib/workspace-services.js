import { createWorkspaceContext } from './workspace-context.js';
import { ProcessManager } from './process-registry.js';

/**
 * @typedef {Object} WorkspaceServices
 * @property {import('./workspace-context.js').WorkspaceContext} ctx
 * @property {ProcessManager} processes
 */

/**
 * Create a complete set of services for a workspace.
 * Single-user mode creates one default container.
 * Multi-tenant creates one per authenticated workspace.
 *
 * @param {string} projectRoot
 * @param {object} [options]
 * @param {string} [options.workspaceId]
 * @returns {Readonly<WorkspaceServices>}
 */
export function createWorkspaceServices(projectRoot, options = {}) {
  const ctx = createWorkspaceContext(projectRoot, options);
  const services = {
    ctx,
    processes: new ProcessManager(),
    // Future services added here as they are extracted:
    // chat: new ChatSessionManager(projectRoot),
    // memory: new MemoryIndexManager(projectRoot),
    // streams: new TaskStreamManager(ctx.tasksDir),
  };
  return Object.freeze(services);
}
