/**
 * pi-translate -- the ONE translation of Pi SDK session events into normalized
 * AgentBackendEvents (contract: scripts/core/agent-backend.js; frozen shapes in
 * docs/plans/2026-09-28-agent-activity.md section 10).
 *
 * Used by backends/pi-backend.js (workspace chats) AND channel-router.js (main
 * chat), which maps the result back onto its own wire shapes. thread-manager.js
 * still keeps its own copy and is the next adopter.
 *
 * Pure and stateless: stepId is the SDK's own toolCallId, so parallel tools in
 * one turn (measured: bash + ls started 1ms apart) keep distinct ids.
 * turn_end / agent_end are NOT translated here -- each caller owns its own
 * turn-text, cost and flush logic for those.
 */

/** What a Pi session reports, measured in P0 (2026-09-28). */
export const PI_ACTIVITY_CAPABILITIES = Object.freeze({
  thinking: 'text',
  toolInput: true,
  toolOutput: true,
  toolProgress: true,
});

/**
 * Tool output text rule: a string is used as is; an array joins its `text`
 * parts with '' and each non-text part contributes `[<type>]`; null/undefined
 * yields ''.
 * @param {unknown} content
 * @returns {string}
 */
export function toolOutputText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (part && part.type === 'text') out += typeof part.text === 'string' ? part.text : '';
    else out += `[${part?.type}]`;
  }
  return out;
}

/**
 * @param {any} event  a raw Pi SDK session event
 * @returns {Array<import('../../../../core/agent-backend.js').AgentBackendEvent>}
 */
export function translatePiEvent(event) {
  if (!event) return [];
  if (event.type === 'message_update' && event.assistantMessageEvent) {
    const ame = event.assistantMessageEvent;
    switch (ame.type) {
      case 'text_delta': {
        const delta = ame.textDelta || ame.delta || '';
        return delta ? [{ type: 'text_delta', delta }] : [];
      }
      case 'thinking_start':
        return [{ type: 'thinking_start' }];
      case 'thinking_delta': {
        const delta = ame.delta || '';
        return delta ? [{ type: 'thinking_delta', delta }] : [];
      }
      case 'thinking_end':
        return [{ type: 'thinking_end' }];
      default:
        return [];
    }
  }
  if (event.type === 'tool_execution_start') {
    return [{
      type: 'tool_start',
      stepId: event.toolCallId,
      tool: event.toolName || 'unknown',
      input: event.args ?? event.input ?? null,
    }];
  }
  if (event.type === 'tool_execution_update') {
    return [{ type: 'tool_update', stepId: event.toolCallId, output: toolOutputText(event.partialResult?.content) }];
  }
  if (event.type === 'tool_execution_end') {
    return [{
      type: 'tool_end',
      stepId: event.toolCallId,
      outcome: event.isError ? 'error' : 'ok',
      output: toolOutputText(event.result?.content),
    }];
  }
  return [];
}
