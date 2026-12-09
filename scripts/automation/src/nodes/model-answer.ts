/**
 * The two things every model-backed node shares: turning a resolved template
 * into a prompt, and asking for JSON that must match a schema.
 *
 * `write` (one model turn) and a config-declared agent step (a whole session) both
 * follow the same rule, so it lives once: ask, parse, validate; on ANY problem ask
 * ONE more time with the problems and the rejected answer quoted; then throw.
 * The retry is a `run` call like the first, so what it costs is the caller's
 * business -- for an agent step it is a second session and real money.
 *
 * No repair of the answer and no third attempt, for the reason `json-answer.ts`
 * gives: an answer the model did not give is about to drive something.
 */

import { parseJsonAnswer, validateAgainst, type JsonSchema } from './json-answer.ts';

/** A resolved `{{ }}` template must be text to be a prompt; an object is a wiring mistake. */
export function promptText(resolved: unknown, at: string): string {
  if (typeof resolved !== 'string') {
    throw new Error(`${at}: the prompt resolved to ${Array.isArray(resolved) ? 'an array' : typeof resolved}, not text. Wrap the reference in text or add the "json" filter`);
  }
  if (resolved.trim() === '') throw new Error(`${at}: the prompt resolved to empty text`);
  return resolved;
}

/** Long enough to show what was wrong, bounded so a runaway answer cannot bloat the retry. */
const QUOTE_CHARS = 4000;

/** The instruction appended to a prompt that expects JSON. */
export function schemaInstruction(schema: JsonSchema): string {
  return (
    '\n\nAnswer with ONLY a JSON value that matches this JSON Schema. No commentary.\n' +
    JSON.stringify(schema, null, 2)
  );
}

function problemsOf(text: string, schema: JsonSchema): { value?: unknown; problems: string[] } {
  let value: unknown;
  try {
    value = parseJsonAnswer(text);
  } catch (err) {
    return { problems: [err instanceof Error ? err.message : String(err)] };
  }
  const problems = validateAgainst(value, schema);
  return problems.length === 0 ? { value, problems } : { problems };
}

/**
 * Ask for JSON matching `schema`. `run` performs one turn of the underlying
 * instrument (a model call, an agent session) and returns its final text.
 * `who` names the node for the error.
 */
export async function askForJson(
  run: (prompt: string) => Promise<string>,
  prompt: string,
  schema: JsonSchema,
  who: string,
): Promise<unknown> {
  const first = prompt + schemaInstruction(schema);
  const answer1 = await run(first);
  const r1 = problemsOf(answer1, schema);
  if (r1.problems.length === 0) return r1.value;

  const retry =
    `${first}\n\nYour previous answer was rejected:\n- ${r1.problems.join('\n- ')}\n\n` +
    `Previous answer:\n${answer1.length > QUOTE_CHARS ? `${answer1.slice(0, QUOTE_CHARS)}...` : answer1}\n\n` +
    'Answer again with ONLY corrected JSON.';
  const answer2 = await run(retry);
  const r2 = problemsOf(answer2, schema);
  if (r2.problems.length === 0) return r2.value;

  throw new Error(
    `${who}: the answer did not match the schema after one retry -- ${r2.problems.join('; ')}. ` +
    'Failing rather than repairing: a value the model did not give would flow into later nodes.',
  );
}
