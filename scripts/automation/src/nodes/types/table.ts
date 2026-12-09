/**
 * `table` -- read, look up, append to or upsert a row of one of the automation's
 * CSV tables (`data/<table>.csv`, a file the owner can open in Excel). Action
 * `table:<name>`, one entry per table; read and write share it.
 *
 *   read    -> the array of row objects
 *   lookup  -> the FIRST row whose `key` column equals `match`, or null
 *   append  -> the row as written (every column, text)
 *   upsert  -> { row, created }: the row with `key` = `match` is updated in place
 *              (only the named columns change) or, when there is none, appended
 *
 * A missing table THROWS for read and lookup (a typo must not read as an empty
 * table, and an empty client list makes every sender look new); append and upsert
 * create it with the row's columns as the header. A column the header lacks is
 * added. Values are text: numbers and booleans are printed, structures are JSON.
 * Matching is exact (case and spacing count).
 *
 * The table name is a literal (`text`, never resolved), so the action it needs is
 * known at load and lands in the plan; the host refuses any other table.
 */

import { TABLE_NAME_RE } from '../../graph/define.ts';
import { isRecord, scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate, resolveValue } from '../template.ts';

const OPS = ['read', 'lookup', 'append', 'upsert'] as const;
type Op = (typeof OPS)[number];

/** Which of the optional settings each operation takes, and which it requires. */
const SHAPE: Readonly<Record<Op, { readonly requires: readonly string[]; readonly allows: readonly string[] }>> = {
  read: { requires: [], allows: [] },
  lookup: { requires: ['key', 'match'], allows: ['key', 'match'] },
  append: { requires: ['row'], allows: ['row'] },
  upsert: { requires: ['key', 'match', 'row'], allows: ['key', 'match', 'row'] },
};
const OPTIONAL = ['key', 'match', 'row'] as const;

export const tableNode: NodeType = {
  type: 'table',
  kinds: ['step'],
  group: 'read',
  label: 'Table',
  description: 'Keep a table (a CSV file in this automation\'s data folder, openable in Excel): read it, look a row up, add a row, or add-or-update a row by key.',
  settings: {
    table: {
      kind: 'text',
      required: true,
      label: 'Table',
      description: 'The table name: lower case letters, digits and "-". Its file is data/<name>.csv in this automation\'s folder.',
    },
    op: {
      kind: 'choice',
      required: true,
      label: 'Operation',
      description: 'read returns every row; lookup returns the first row where the key column equals the match, or nothing; append adds a row; upsert updates the row with that key or adds one.',
      choices: OPS,
    },
    key: {
      kind: 'text',
      required: false,
      label: 'Key column',
      description: 'The column to match on (lookup and upsert).',
    },
    match: {
      kind: 'template',
      required: false,
      label: 'Match value',
      description: 'The value to find in the key column (lookup and upsert), e.g. {{ extract.email }}. Compared exactly; an empty value is refused.',
    },
    row: {
      kind: 'fields',
      required: false,
      label: 'Row',
      description: 'Column -> value for the row to write (append and upsert). Values may use {{ references }}. An upsert row must include the key column, equal to the match value.',
    },
  },
  // Only the table name is empty: the canvas asks for it.
  starter: () => ({ kind: 'step', config: { table: '', op: 'read' } }),
  summary: (node) => `table ${String(node.config?.['op'])} ${String(node.config?.['table'])}`,
  validate(node) {
    const problems: string[] = [];
    const at = `node "${node.id}" (type table)`;
    const config = node.config ?? {};
    const table = config['table'];
    // An empty name is the canvas's ask, already reported as "must not be empty".
    if (typeof table === 'string' && table !== '' && !TABLE_NAME_RE.test(table)) {
      problems.push(`${at} setting "table" ${JSON.stringify(table)} must be lower case letters, digits and "-", starting with a letter or digit (it names data/<table>.csv)`);
    }
    const op = config['op'];
    if (typeof op !== 'string' || !(OPS as readonly string[]).includes(op)) return problems;
    const shape = SHAPE[op as Op];
    for (const key of shape.requires) {
      if (!Object.hasOwn(config, key)) problems.push(`${at} setting "${key}" is required when op is ${op}`);
    }
    for (const key of OPTIONAL) {
      if (Object.hasOwn(config, key) && !shape.allows.includes(key)) problems.push(`${at} setting "${key}" does not apply to op ${op}`);
    }
    const key = config['key'];
    if (typeof key === 'string' && key.trim() === '') problems.push(`${at} setting "key" must not be empty`);
    const row = config['row'];
    if (op === 'upsert' && typeof key === 'string' && isRecord(row) && !Object.hasOwn(row, key)) {
      problems.push(`${at} setting "row" must include the key column "${key}": a row written without it could never be found again`);
    }
    return problems;
  },
  actions: (node) => [`table:${String(node.config?.['table'])}`],
  build(node, _graph, env) {
    const config = node.config ?? {};
    const table = config['table'] as string;
    const op = config['op'] as Op;
    const key = config['key'] as string | undefined;
    const matchSpec = config['match'] as string | undefined;
    const rowSpec = config['row'];

    return async (ctx) => {
      if (op === 'read') return env.caps.table.read(table);
      const scope = await scopeWith(ctx, env, matchSpec, rowSpec);
      const match = matchSpec === undefined ? undefined : resolveTemplate(matchSpec, scope);
      const row = rowSpec === undefined ? undefined : (resolveValue(rowSpec, scope) as Record<string, unknown>);
      const what = `table "${node.id}" (${op} ${table})`;
      if (op !== 'append' && typeof match !== 'string' && typeof match !== 'number') {
        throw new Error(`${what}: the match value resolved to ${match === null ? 'null' : typeof match}, not text or a number`);
      }
      if (op === 'lookup') return env.caps.table.lookup(table, key as string, match as string | number);
      if (op === 'append') return env.caps.table.append(table, row as Record<string, unknown>);
      return env.caps.table.upsert(table, key as string, match as string | number, row as Record<string, unknown>);
    };
  },
};
