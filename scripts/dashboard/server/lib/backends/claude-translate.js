/**
 * claude-translate -- the ONE translation from Claude Code CLI stream-json
 * lines to normalized AgentBackendEvents (see scripts/core/agent-backend.js).
 * Lifted out of claude-backend.js#handleLine (P2 of
 * docs/plans/2026-09-28-agent-activity.md) so the activity contract has a
 * single, fixture-tested source instead of being re-derived per caller.
 *
 * Measured against a real CLI run (test/fixtures/agent-activity/claude-code/
 * multi-tool-run.jsonl, claude-code 2.1.280):
 *   - Thinking is REDACTED: `content_block_start` announces a `thinking` block,
 *     every `thinking_delta` carries an EMPTY `thinking` string, and the token
 *     estimate arrives separately on `system` lines with
 *     `subtype: 'thinking_tokens'` (`estimated_tokens`, updated repeatedly
 *     while the block is open). There is no text to surface, only the fact
 *     that thinking happened and, if the last estimate arrived before the
 *     block closed, how many tokens.
 *   - A tool_use block starts with `input: {}` and its arguments arrive as
 *     `input_json_delta.partial_json` fragments; the COMPLETE input also
 *     shows up in a following `assistant` echo line, before the block's own
 *     `content_block_stop` (measured order: start -> deltas -> assistant echo
 *     -> content_block_stop). The echo is never read for activity data --
 *     everything needed is already in the accumulated partial_json -- so it
 *     produces no events here and cannot duplicate the one `tool_start`
 *     emitted at content_block_stop.
 *   - Tool results arrive on `user` lines as `tool_result` blocks:
 *     `content` is a string in every case measured; `is_error` is `true`,
 *     `false`, or absent (absent means ok).
 */

/** capabilities.activity for the Claude Code backend (measured 2026-09-28). */
export const CLAUDE_ACTIVITY_CAPABILITIES = Object.freeze({
  thinking: 'redacted',
  toolInput: true,
  toolOutput: true,
  toolProgress: false,
});

/**
 * The contract's output-text rule (frozen, section 10 of the plan): a string
 * `content` is used as is; an array joins its `text` parts with '' and each
 * non-text part contributes `[<type>]`; null/undefined -> ''.
 * @param {string|Array<Object>|null|undefined} content
 * @returns {string}
 */
export function toolOutputText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (part && part.type === 'text') return typeof part.text === 'string' ? part.text : '';
      return `[${part && part.type ? part.type : 'unknown'}]`;
    }).join('');
  }
  return '';
}

/**
 * Resolve a tool_use block's final input, never throwing. Preference order:
 * the accumulated partial_json (parsed), then the block's start input (the
 * `input` object `content_block_start` announced, normally `{}`), then null.
 */
function resolveToolInput(block) {
  if (block.partialJson) {
    try {
      return JSON.parse(block.partialJson);
    } catch {
      // fall through to the start input
    }
  }
  return block.startInput !== undefined ? block.startInput : null;
}

/**
 * @returns {{ translate: (line: Object) => Array<Object> }} a STATEFUL
 * translator for ONE child/stream. Tracks open content blocks by index
 * within the current message. Create a fresh instance per spawned child --
 * see backends/AGENTS.md on why a superseded child must never share this
 * state with its successor.
 */
export function createClaudeTranslator() {
  // index -> { kind:'thinking', tokens? } | { kind:'tool_use', id, tool, partialJson, startInput }
  const blocks = new Map();

  function translateStreamEvent(ev) {
    if (ev.type === 'content_block_start' && ev.content_block) {
      const cb = ev.content_block;
      if (cb.type === 'thinking') {
        blocks.set(ev.index, { kind: 'thinking' });
        return [{ type: 'thinking_start' }];
      }
      if (cb.type === 'tool_use') {
        blocks.set(ev.index, {
          kind: 'tool_use',
          id: cb.id,
          tool: cb.name || 'tool',
          partialJson: '',
          startInput: cb.input,
        });
        return [];
      }
      blocks.set(ev.index, { kind: cb.type });
      return [];
    }
    if (ev.type === 'content_block_delta' && ev.delta) {
      if (ev.delta.type === 'text_delta') {
        const delta = ev.delta.text || '';
        return delta ? [{ type: 'text_delta', delta }] : [];
      }
      if (ev.delta.type === 'input_json_delta') {
        const block = blocks.get(ev.index);
        if (block && block.kind === 'tool_use') block.partialJson += ev.delta.partial_json || '';
        return [];
      }
      // thinking_delta: content is always redacted (empty), nothing to stream.
      return [];
    }
    if (ev.type === 'content_block_stop') {
      const block = blocks.get(ev.index);
      if (!block) return [];
      blocks.delete(ev.index);
      if (block.kind === 'thinking') {
        const out = { type: 'thinking_end', redacted: true };
        if (block.tokens !== undefined) out.tokens = block.tokens;
        return [out];
      }
      if (block.kind === 'tool_use') {
        return [{
          type: 'tool_start',
          stepId: block.id,
          tool: block.tool,
          input: resolveToolInput(block),
        }];
      }
      return [];
    }
    return [];
  }

  function translate(line) {
    if (!line || typeof line !== 'object') return [];
    if (line.type === 'stream_event' && line.event) {
      return translateStreamEvent(line.event);
    }
    if (line.type === 'system' && line.subtype === 'thinking_tokens') {
      // Applies to whichever thinking block is currently open (there is at
      // most one at a time in every measured run).
      for (const block of blocks.values()) {
        if (block.kind === 'thinking') block.tokens = line.estimated_tokens;
      }
      return [];
    }
    if (line.type === 'user' && line.message && Array.isArray(line.message.content)) {
      const events = [];
      for (const block of line.message.content) {
        if (block && block.type === 'tool_result') {
          events.push({
            type: 'tool_end',
            stepId: block.tool_use_id,
            outcome: block.is_error === true ? 'error' : 'ok',
            output: toolOutputText(block.content),
          });
        }
      }
      return events;
    }
    // The `assistant` echo (complete tool_use input, whole thinking/text
    // blocks) is deliberately not read: content_block_stop already carries
    // everything needed, and reading the echo too would duplicate it.
    return [];
  }

  return { translate };
}
