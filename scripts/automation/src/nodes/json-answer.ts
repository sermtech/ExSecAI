/**
 * Reading a model's JSON answer, and checking it before anything acts on it.
 *
 * PURE: no I/O, no model call. The caller owns "prompt, validate, one retry,
 * throw" (see `scripts/supervisor/automation-llm.js#choose`); this is the
 * parse-and-check half, so the same half serves a load-time schema check and a
 * run-time answer check.
 *
 * WHY A SUBSET AND NOT ajv: it is only a transitive dependency here, and a
 * dependency nobody declared can vanish on an upgrade. The subset is what a
 * calendar-event-shaped answer needs: type (one, or a list such as
 * ["object","null"]), properties, required, items, enum, additionalProperties. Anything else is REFUSED by `schemaProblems`, never
 * ignored -- a `minimum` that silently checks nothing reads as a guarantee.
 *
 * WHY NO REPAIR: single quotes, trailing commas and unquoted keys are refused.
 * A "fixed" answer is one the model did not give, and it is about to drive a
 * start time.
 */

import { isDeepStrictEqual } from 'node:util';

export type JsonSchemaType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

export type JsonSchema = {
  /** One type, or a list where any one may match (`['object','null']`). */
  type?: JsonSchemaType | JsonSchemaType[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  description?: string;
  additionalProperties?: boolean;
};

const TYPES: readonly JsonSchemaType[] = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
const KEYWORDS: readonly string[] = ['type', 'properties', 'required', 'items', 'enum', 'description', 'additionalProperties'];

/** Long enough to recognise the answer, short enough to keep an error readable. */
const EXCERPT_CHARS = 120;

const excerpt = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}...` : flat;
};

/** The JSON name of a value's type; `typeof` calls null and arrays "object". */
const jsonTypeOf = (v: unknown): string => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => jsonTypeOf(v) === 'object';

/**
 * Index of the bracket that closes the one at `start`, or -1. Brackets inside
 * strings do not count, and a backslash escapes the next character (so `\"`
 * does not end a string and `\\` does not escape the quote after it).
 */
const matchingClose = (text: string, start: number): number => {
  const closers: string[] = [];
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') closers.push('}');
    else if (c === '[') closers.push(']');
    else if (c === '}' || c === ']') {
      // A mismatched closer ends the scan too: JSON.parse then names the fault.
      if (closers.pop() !== c || closers.length === 0) return i;
    }
  }
  return -1;
};

const parseOrThrow = (candidate: string, whole: string): unknown => {
  try {
    return JSON.parse(candidate);
  } catch (e) {
    throw new Error(`model answer does not parse as JSON (${(e as Error).message}): ${excerpt(whole)}`);
  }
};

/**
 * One JSON value out of a model's text answer: the whole text if it is JSON, else
 * the first fenced block, else the first top-level object or array in the prose.
 *
 * Only the FIRST candidate is tried. Skipping past one that fails to parse would
 * pick up whatever brace-shaped thing came next in the prose, and a wrong value
 * that parses is worse than a refusal.
 */
export function parseJsonAnswer(text: string): unknown {
  const fenced = /```[A-Za-z0-9_-]*[ \t]*\r?\n?([\s\S]*?)```/.exec(text);
  const body = (fenced ? (fenced[1] ?? '') : text).trim();
  if (body === '') throw new Error(`model answer contains no JSON: ${excerpt(text)}`);

  try {
    return JSON.parse(body);
  } catch {
    // Not bare JSON; look for an embedded object or array below.
  }

  const start = body.search(/[{[]/);
  if (start === -1) throw new Error(`model answer contains no JSON: ${excerpt(text)}`);
  const end = matchingClose(body, start);
  if (end === -1) throw new Error(`model answer has an unterminated JSON value: ${excerpt(text)}`);
  return parseOrThrow(body.slice(start, end + 1), text);
}

const keyPath = (path: string, key: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

/**
 * Every way `value` breaks `schema`; `[]` means valid. Problems are collected,
 * not thrown on the first, so a retry prompt can quote all of them at once.
 * Assumes `schemaProblems(schema)` is empty -- that check belongs at load.
 */
export function validateAgainst(value: unknown, schema: JsonSchema, path = '$'): string[] {
  const problems: string[] = [];
  const actual = jsonTypeOf(value);

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = allowed.some((t) => (t === 'integer' ? typeof value === 'number' && Number.isInteger(value) : actual === t));
    if (!ok) {
      // A number that is not whole says "number": "expected integer, got number" names the difference.
      problems.push(`${path}: expected ${allowed.join(' or ')}, got ${actual}`);
      // Descending into a value of the wrong shape only adds noise about the same fault.
      return problems;
    }
  }

  if (schema.enum !== undefined && !schema.enum.some((e) => isDeepStrictEqual(e, value))) {
    problems.push(`${path}: expected one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`);
  }

  if (isPlainObject(value)) {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) problems.push(`${path}: missing required property ${JSON.stringify(name)}`);
    }
    for (const [name, sub] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, name)) problems.push(...validateAgainst(value[name], sub, keyPath(path, name)));
    }
    if (schema.additionalProperties === false) {
      for (const name of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, name)) {
          problems.push(`${path}: unexpected property ${JSON.stringify(name)}`);
        }
      }
    }
  }

  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, i) => problems.push(...validateAgainst(item, schema.items as JsonSchema, `${path}[${i}]`)));
  }

  return problems;
}

/**
 * Whether the SCHEMA is usable, so a bad one in graph.json fails at load and not
 * at 04:00 when the first answer arrives. `required` may only name declared
 * properties: a typo there would make every answer fail (or, worse, be
 * unreachable) with a message about the model instead of the schema.
 */
export function schemaProblems(schema: unknown, path = '$'): string[] {
  if (!isPlainObject(schema)) return [`${path}: schema must be an object, got ${jsonTypeOf(schema)}`];
  const problems: string[] = [];

  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.includes(key)) problems.push(`${path}: unknown keyword ${JSON.stringify(key)}`);
  }

  if ('type' in schema) {
    const t = schema.type;
    const known = (x: unknown): boolean => typeof x === 'string' && (TYPES as readonly string[]).includes(x);
    if (Array.isArray(t)) {
      if (t.length === 0) problems.push(`${path}.type: must not be empty`);
      for (const [i, member] of t.entries()) {
        if (!known(member)) problems.push(`${path}.type: unknown type ${JSON.stringify(member)} (known: ${TYPES.join(', ')})`);
        else if (t.indexOf(member) !== i) problems.push(`${path}.type: ${JSON.stringify(member)} is listed twice`);
      }
    } else if (!known(t)) {
      problems.push(`${path}.type: unknown type ${JSON.stringify(t)} (known: ${TYPES.join(', ')})`);
    }
  }

  if ('description' in schema && typeof schema.description !== 'string') {
    problems.push(`${path}.description: must be a string`);
  }

  if ('additionalProperties' in schema && typeof schema.additionalProperties !== 'boolean') {
    problems.push(`${path}.additionalProperties: must be a boolean`);
  }

  if ('enum' in schema) {
    if (!Array.isArray(schema.enum)) problems.push(`${path}.enum: must be an array`);
    else if (schema.enum.length === 0) problems.push(`${path}.enum: must not be empty`);
  }

  let declared: Record<string, unknown> = {};
  if ('properties' in schema) {
    if (!isPlainObject(schema.properties)) problems.push(`${path}.properties: must be an object`);
    else {
      declared = schema.properties;
      for (const [name, sub] of Object.entries(declared)) {
        problems.push(...schemaProblems(sub, keyPath(`${path}.properties`, name)));
      }
    }
  }

  if ('required' in schema) {
    const req = schema.required;
    if (!Array.isArray(req) || !req.every((r) => typeof r === 'string')) {
      problems.push(`${path}.required: must be an array of strings`);
    } else {
      for (const name of req as string[]) {
        if (!Object.hasOwn(declared, name)) problems.push(`${path}.required: ${JSON.stringify(name)} is not declared in properties`);
      }
    }
  }

  if ('items' in schema) problems.push(...schemaProblems(schema.items, `${path}.items`));

  return problems;
}
