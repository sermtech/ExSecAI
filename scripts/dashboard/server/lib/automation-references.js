/**
 * automation-references.js -- `POST /api/automations/:name/references`: which
 * node reads which other node's data, for the canvas's reference lines and chips.
 *
 * The PARSER stays on the server: the engine's `referencesIn` (via
 * `registry.ts#graphReferences`, which scans exactly the places the loader's
 * `graphProblems` scans and applies the same ancestry and `item` rules) does the
 * work; the client parses no `{{ }}` text. Nothing runs and nothing is written.
 *
 * The engine is TypeScript, so it is imported on demand, as `loadEngine` in
 * `automation-service.js` does: a static import would put the automation subtree
 * in the server's boot path.
 */

import { AutomationError } from './automation-error.js';

async function loadRegistry() {
  try {
    return await import('../../../automation/src/nodes/registry.ts');
  } catch (err) {
    throw new AutomationError(
      'Reading references needs the automation engine (TypeScript). Start the server with ' +
      '`node --import tsx/esm scripts/dashboard/server/index.js`, as run_dashboard.bat does. ' +
      `(${err.message})`, 503);
  }
}

/**
 * @param {string} name - the automation id (the graph's id)
 * @param {object} graph - an engine `Graph`
 * @returns {Promise<{references: object[], problems: string[]}>} `problems` holds
 *   syntax errors; a non-empty list means `references` is PARTIAL.
 */
export async function referencesOf(name, graph) {
  const { graphReferences } = await loadRegistry();
  return graphReferences(name, graph);
}
