/**
 * `show_ui` -- the agent shows the user a visual block (table, chart, figures,
 * panels) beside its text reply (docs/plans/2026-10-08-generative-ui.md 4.3).
 *
 * The source is OpenUI Lang over the ONE component library in `core/ui-library.js`. It is
 * validated here, and anything the renderer would not draw exactly as written is REFUSED
 * with the parser's own message, so the model fixes it and calls again. A refusal is a
 * thrown error, which both lanes deliver as an error tool result.
 *
 * The block reaches the screen through the tool result text (`uiEnvelope`), which
 * `core/agent-activity.js` folds into `record.ui` -- the same route capability cards take.
 *
 * Offered to chat surfaces (createSharedAgentTools `capabilityTools`) and Live Assist only.
 */
import { z } from 'zod';
import { defineComponent, createLibrary, createParser } from '@openuidev/lang-core';
import { buildUiLibrary, UI_ROOT } from '../../../core/ui-library.js';
import { uiEnvelope, ACTIVITY_CAPS } from '../../../core/agent-activity.js';

export const SHOW_UI_TITLE_MAX = 120;

const library = buildUiLibrary({ z, defineComponent, createLibrary });
const parser = createParser(library.toJSONSchema(), UI_ROOT);

const PREAMBLE = [
  'Show the user a visual block -- a table, a chart, headline figures, or titled panels --',
  'inside the chat, beside your text reply. Call it ONLY when a RICH UI block is in effect',
  'for the message you are answering (it rides that message, or your system prompt); without',
  'one, never call it -- it is left out on purpose in fast mode and for Telegram and WhatsApp.',
  'Your text reply must still stand on its own, in one or two sentences: Telegram, WhatsApp',
  'and speech never see this block. Do not repeat the block\'s contents in prose.',
  '`source` is a program in openui-lang, described below.',
].join('\n');

const DESCRIPTION = library.prompt({ preamble: PREAMBLE, toolCalls: false, bindings: false });

/** Every reason `source` would not render exactly as written; empty when it would. */
export function uiSourceProblems(source) {
  const { root, meta } = parser.parse(source);
  const problems = meta.errors.map((e) => e.message);
  if (meta.incomplete) problems.push('the program is incomplete (an unclosed string, bracket or call)');
  if (meta.unresolved.length) problems.push(`referenced but never defined: ${meta.unresolved.join(', ')}`);
  if (meta.orphaned.length) problems.push(`defined but not reachable from root: ${meta.orphaned.join(', ')}`);
  if (!root) problems.push(`no root: the first line must be root = ${UI_ROOT}(...)`);
  else if (root.typeName !== UI_ROOT) problems.push(`root must be a ${UI_ROOT}, not a ${root.typeName}`);
  return problems;
}

/** @returns {any} a Pi SDK custom tool definition (plain JSON-Schema parameters, as capabilities/tools.js) */
export function createShowUiTool() {
  return {
    name: 'show_ui',
    label: 'Show UI',
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: `What the block shows, under ${SHOW_UI_TITLE_MAX} characters.` },
        source: { type: 'string', description: 'The openui-lang program.' },
      },
      required: ['title', 'source'],
      additionalProperties: false,
    },
    execute: async (toolCallId, input) => {
      const title = typeof input?.title === 'string' ? input.title.trim() : '';
      const source = typeof input?.source === 'string' ? input.source : '';
      if (!title) throw new Error('show_ui needs a non-empty title.');
      if (title.length > SHOW_UI_TITLE_MAX) {
        throw new Error(`show_ui title is ${title.length} characters; the limit is ${SHOW_UI_TITLE_MAX}.`);
      }
      const problems = uiSourceProblems(source);
      if (problems.length) {
        throw new Error(`show_ui refused the program, nothing was shown. Fix and call again:\n- ${problems.join('\n- ')}`);
      }
      const text = `Shown to the user as a block titled "${title}". Do not repeat its contents; `
        + 'your text reply must stand on its own.\n'
        + uiEnvelope({ id: `ui-${toolCallId}`, title, source });
      // A longer result is cut by capActivityEvent, which breaks the envelope and the block
      // would vanish without a word -- so it is refused here instead.
      if (text.length > ACTIVITY_CAPS.outputChars) {
        throw new Error(`show_ui block is ${text.length} characters once encoded; the limit is `
          + `${ACTIVITY_CAPS.outputChars}. Show fewer rows, or split it into two show_ui calls.`);
      }
      return { content: [{ type: 'text', text }] };
    },
  };
}
