// Headless one-shot agent turn. Runs a single prompt through the shared
// AgentBackend contract (scripts/core/agent-backend.js) and resolves with the
// final assistant text. Reuses defaultBackendFactory so it honors the exact
// same Pi-vs-Claude-Code selection and `model` passthrough as the persistent
// workspace agent -- "either Pi or Claude Code with any model".
//
// Used by Lesson block generation (lesson-generator.makeBlockGenerator) to turn
// a user request into a fenced ```json {blocks:[...]}``` block.
import { defaultBackendFactory } from './workspace-agent-manager.js';

const DEFAULT_TIMEOUT_MS = 180000;

/**
 * @param {Object} [opts]
 * @param {Function} [opts.backendFactory] (workspace, chat, ctx) -> AgentBackend (injectable for tests)
 * @param {string}   [opts.projectRoot]    root for local-CLI resolution / SDK infra
 * @param {number}   [opts.timeoutMs]      hard ceiling on a single turn
 * @returns {(args: {workspaceDir:string, prompt:string, model?:string|null, agent?:string|null}) => Promise<string>}
 */
export function makeRunAgentTurn({ backendFactory = defaultBackendFactory, projectRoot = process.cwd(), timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return function runAgentTurn({ workspaceDir, prompt, model = null, agent = null }) {
    // `agent` is the backend selector, matching the workspace agent runtime.
    // Anything that is not explicitly Claude Code runs on Pi (the default).
    const backend = backendFactory(
      { id: 'space-gen', directory: workspaceDir },
      { backend: (agent === 'claude-code' || agent === 'claude') ? 'claude-code' : 'pi', model: model || null },
      { projectRoot },
    );

    return new Promise((resolve, reject) => {
      let acc = '';
      let settled = false;
      const timer = setTimeout(() => finish(() => reject(new Error('agent turn timed out'))), timeoutMs);
      const unsub = backend.subscribe((ev) => {
        if (ev.type === 'text_delta') acc += ev.delta || '';
        else if (ev.type === 'turn_end') finish(() => resolve(ev.text && ev.text.trim() ? ev.text : acc));
        else if (ev.type === 'error') finish(() => reject(new Error(ev.error || 'agent turn failed')));
      });

      function finish(action) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { unsub(); } catch { /* already unsubscribed */ }
        Promise.resolve().then(() => backend.dispose()).catch(() => {});
        action();
      }

      Promise.resolve(backend.prompt({ text: prompt })).catch((e) => finish(() => reject(e)));
    });
  };
}
