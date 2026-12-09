/**
 * Agent tools GENERATED from the capability modules (plan 2026-09-28-chat-capabilities,
 * step 4): one tool per capability, `{ action, params }`, calling
 * POST /api/capabilities/invoke over loopback. The registry behind that endpoint decides
 * validation, risk, confirmation and cards -- this file keeps no second copy of any of
 * it. Both harnesses get the same array: the Pi lane in process, the Claude lane through
 * backends/pi-mcp-server.js. OPT-IN only (createSharedAgentTools `capabilityTools`).
 */
import { toolResultText } from './index.js';
import { withLocalAuth } from '../../../../core/local-token.js';

const RISK_NOTE = {
  read: 'read',
  write: 'write -- runs at once',
  spend: 'spend -- does NOT run from here: the user gets a confirm card and must tap Confirm',
};

/** One-line description of an action's params from its schema subset. */
function describeParams(schema) {
  const props = schema?.properties || {};
  const req = new Set(schema?.required || []);
  const parts = Object.entries(props).map(([k, p]) => {
    const type = p.enum ? p.enum.map((v) => JSON.stringify(v)).join('|') : (p.type === 'array' ? 'string[]' : p.type);
    return `${k}${req.has(k) ? '' : '?'}: ${type}${p.description ? ` (${p.description})` : ''}`;
  });
  return parts.length ? `{ ${parts.join(', ')} }` : '{}';
}

/**
 * @param {{ modules: object[], dashboardFetch?: Function, dashboardBaseUrl?: string,
 *   caller?: string|null }} opts `caller`: the chat key (`<projectId>/<chatId>`) of the
 *   chat these tools serve, posted with every invoke so an action knows who called
 *   (the fleet capability leaves the caller's own chat out); null when not a chat.
 * @returns {object[]} Pi SDK custom tool definitions
 */
export function createCapabilityTools({ modules, dashboardFetch = globalThis.fetch, dashboardBaseUrl, caller = null } = {}) {
  const authedFetch = withLocalAuth(dashboardFetch);
  const base = dashboardBaseUrl || `http://127.0.0.1:${process.env.PORT || 3001}`;
  return modules.map((mod) => {
    const names = Object.keys(mod.actions);
    const lines = names.map((name) => {
      const a = mod.actions[name];
      return `- ${name} (${RISK_NOTE[a.risk] || a.risk}): ${a.summary} params ${describeParams(a.params)}`;
    });
    return {
      name: mod.id,
      label: mod.title,
      description: `${mod.description}\nActions:\n${lines.join('\n')}\n`
        + 'A result may include a live card shown to the user in the chat; do not repeat what the card shows. '
        + 'Every spend call makes a NEW confirm card; a canceled or expired card cannot be confirmed, so when '
        + 'the user asks again, call the action again rather than pointing them at an old card.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: names, description: 'Which action to run.' },
          params: { type: 'object', description: 'The action\'s params, as listed in the description.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      execute: async (_toolCallId, input) => {
        const { action, params } = input || {};
        const url = `${base}/api/capabilities/invoke`;
        let res;
        try {
          res = await authedFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ capability: mod.id, action, params: params || {}, ...(caller ? { caller } : {}) }),
          });
        } catch (err) {
          return { content: [{ type: 'text', text: `failed: could not reach the dashboard at ${url} -- ${err.message}. Nothing was started.` }] };
        }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { content: [{ type: 'text', text: `rejected (${res.status}): ${body.error || 'unknown error'}. Nothing was started.` }] };
        }
        return { content: [{ type: 'text', text: toolResultText(body) }] };
      },
    };
  });
}
