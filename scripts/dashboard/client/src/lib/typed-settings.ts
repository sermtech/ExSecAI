/**
 * The settings form of a TYPED node, as data: the editor's shape for each
 * setting kind, and the pure conversion between that shape and the node's
 * `config`.
 *
 * ---------------------------------------------------------------------------
 * THE CATALOG IS THE ONLY DEFINITION
 * ---------------------------------------------------------------------------
 *
 * Which settings exist, which are required and what kind each is come from
 * `NodeCatalog` (`GET /api/automations/node-catalog`, exported from the engine's
 * registry). Nothing here names a node type. A new type therefore gets a form
 * the day it is registered, and the form cannot disagree with the engine about
 * what a type is -- which is the argument for generating it.
 *
 * ---------------------------------------------------------------------------
 * VALUES, AND NOW KEYS -- FOR TYPED NODES ONLY
 * ---------------------------------------------------------------------------
 *
 * An untyped node's config keys are read by a hand-written body as
 * `ctx.config.<key>`, so the inspector may only change values there. A typed
 * node's keys are fixed by its TYPE, not by the file: the host builds its body
 * from `settings`, so adding an OPTIONAL setting is exactly what the form is for
 * and the loader refuses any key the type does not have. The form therefore lets
 * an optional setting be added and removed, never a required one, and never a
 * key outside `type.settings`.
 *
 * ---------------------------------------------------------------------------
 * REFUSALS ARE PER FIELD AND BLOCK THE SAVE
 * ---------------------------------------------------------------------------
 *
 * `configFromForm` returns the config AND every problem keyed by setting, so the
 * form can put each message beside its field. It never repairs a value: an empty
 * required setting, a word in a number box, JSON that does not parse are all
 * problems, not defaults. The SERVER re-checks all of it on save (the loader);
 * this only spares the round trip and names the field.
 */

import type { CatalogType, ConditionOpInfo } from './types';

/** One `name -> value` row. `raw` keeps a non-text value (a bare flag `true`, a list) that the text box cannot express, for as long as the text is left alone. */
export interface FieldRow {
  name: string;
  value: string;
  raw?: unknown;
}

/** One condition row. `right` is the text of the operand; a list operand is comma separated. */
export interface ConditionRow {
  left: string;
  op: string;
  right: string;
}

export type FormValue = string | boolean | FieldRow[] | ConditionRow[];

/** The editor's value per PRESENT setting. An absent key is a setting that is not set. */
export type TypedForm = Record<string, FormValue>;

export type FormProblems = Record<string, string[]>;

/** A whole-number literal or a template -- what a numeric operand may be. */
const NUMBER_TEXT = /^-?\d+(\.\d+)?$/;

/** `template.ts`-style reference segment, and what `node-type.ts` requires of a `fields` name. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const asText = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? '');

/** A new, empty value for a setting the user just added. */
export function blankValue(setting: CatalogType['settings'][string]): FormValue {
  switch (setting.kind) {
    case 'boolean': return false;
    case 'fields': return [{ name: '', value: '' }];
    case 'conditions': return [{ left: '', op: '', right: '' }];
    case 'choice': return setting.choices?.[0] ?? '';
    case 'json-schema': return '{}';
    default: return '';
  }
}

/** The form for `config`: one entry per key the type knows. Unknown keys are not the form's to show. */
export function formFromConfig(type: CatalogType, config: Record<string, unknown> | undefined): TypedForm {
  const form: TypedForm = {};
  for (const [key, setting] of Object.entries(type.settings)) {
    if (!config || !Object.hasOwn(config, key)) continue;
    const v = config[key];
    switch (setting.kind) {
      case 'boolean':
        form[key] = v === true;
        break;
      case 'number':
        form[key] = String(v);
        break;
      case 'json-schema':
        form[key] = JSON.stringify(v, null, 2) ?? '';
        break;
      case 'fields':
        form[key] = isRecord(v)
          ? Object.entries(v).map(([name, value]): FieldRow => (
            typeof value === 'string' ? { name, value } : { name, value: asText(value), raw: value }
          ))
          : [];
        break;
      case 'conditions':
        form[key] = Array.isArray(v)
          ? v.map((c): ConditionRow => {
            const row = isRecord(c) ? c : {};
            const right = row['right'];
            return {
              left: asText(row['left']),
              op: typeof row['op'] === 'string' ? row['op'] : '',
              right: Array.isArray(right) ? right.join(', ') : right === undefined ? '' : asText(right),
            };
          })
          : [];
        break;
      default:
        form[key] = asText(v);
    }
  }
  return form;
}

/** The right-hand operand kind of `op`, or null for an operator the catalog does not know. */
export const operandOf = (ops: ConditionOpInfo[], op: string): ConditionOpInfo['operand'] | null =>
  ops.find((o) => o.op === op)?.operand ?? null;

function conditionsFrom(rows: ConditionRow[], ops: ConditionOpInfo[], problems: string[]): Record<string, unknown>[] {
  if (rows.length === 0) problems.push('Add at least one condition.');
  return rows.map((row, i) => {
    const at = `Condition ${i + 1}`;
    const out: Record<string, unknown> = { left: row.left, op: row.op };
    if (row.left.trim() === '') problems.push(`${at}: say what to test (the left side).`);
    const operand = operandOf(ops, row.op);
    if (operand === null) {
      problems.push(`${at}: pick an operator.`);
      return out;
    }
    const text = row.right.trim();
    switch (operand) {
      case 'none':
        break;
      case 'value':
        if (text === '') problems.push(`${at}: "${row.op}" needs a value to compare with.`);
        out['right'] = row.right;
        break;
      case 'number':
        if (NUMBER_TEXT.test(text)) out['right'] = Number(text);
        else if (text.includes('{{')) out['right'] = row.right;
        else problems.push(`${at}: "${row.op}" needs a number (or a {{ reference }}); ${JSON.stringify(row.right)} is neither.`);
        break;
      case 'numbers': {
        const parts = text === '' ? [] : text.split(',').map((p) => p.trim());
        const nums = parts.map(Number);
        if (parts.length === 0 || parts.some((p, k) => !/^\d+$/.test(p) || nums[k] < 1 || nums[k] > 5)) {
          problems.push(`${at}: "${row.op}" needs a comma separated list of numbers from 1 to 5, e.g. 2, 4.`);
        }
        out['right'] = nums;
        break;
      }
    }
    return out;
  });
}

function fieldsFrom(rows: FieldRow[], problems: string[]): Record<string, unknown> {
  if (rows.length === 0) problems.push('Add at least one field.');
  const out: Record<string, unknown> = {};
  rows.forEach((row, i) => {
    const name = row.name;
    if (!FIELD_NAME.test(name)) {
      problems.push(`Field ${i + 1}: "${name}" is not a usable name (letters, digits, "_" and "-", starting with a letter or "_").`);
      return;
    }
    if (Object.hasOwn(out, name)) {
      problems.push(`Field ${i + 1}: "${name}" is used twice.`);
      return;
    }
    out[name] = row.raw !== undefined && asText(row.raw) === row.value ? row.raw : row.value;
  });
  return out;
}

/**
 * The config a form produces, and every problem with it. `config` is meaningful
 * only when `problems` is empty -- a caller that saves anyway is sending a value
 * the engine will refuse.
 */
export function configFromForm(
  type: CatalogType,
  form: TypedForm,
  ops: ConditionOpInfo[],
): { config: Record<string, unknown>; problems: FormProblems } {
  const config: Record<string, unknown> = {};
  const problems: FormProblems = {};
  const fail = (key: string, message: string) => { (problems[key] ??= []).push(message); };

  for (const [key, setting] of Object.entries(type.settings)) {
    if (!Object.hasOwn(form, key)) {
      if (setting.required) fail(key, `${setting.label} is required.`);
      continue;
    }
    const value = form[key];
    switch (setting.kind) {
      case 'boolean':
        config[key] = value === true;
        break;
      case 'number': {
        const s = String(value).trim();
        const n = Number(s);
        if (s === '' || !Number.isFinite(n)) fail(key, `${JSON.stringify(String(value))} is not a number.`);
        else config[key] = n;
        break;
      }
      case 'choice': {
        const s = String(value);
        if (!(setting.choices ?? []).includes(s)) fail(key, `Pick one of: ${(setting.choices ?? []).join(', ')}.`);
        else config[key] = s;
        break;
      }
      case 'json-schema': {
        try {
          const parsed: unknown = JSON.parse(String(value));
          if (!isRecord(parsed)) fail(key, 'A JSON Schema is a JSON object, like {"type":"object"}.');
          else config[key] = parsed;
        } catch (err) {
          fail(key, `Not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        }
        break;
      }
      case 'fields': {
        const found: string[] = [];
        config[key] = fieldsFrom(value as FieldRow[], found);
        found.forEach((m) => fail(key, m));
        break;
      }
      case 'conditions': {
        const found: string[] = [];
        config[key] = conditionsFrom(value as ConditionRow[], ops, found);
        found.forEach((m) => fail(key, m));
        break;
      }
      default: {
        // template, text, file
        const s = String(value);
        if (s.trim() === '') fail(key, setting.required ? `${setting.label} is required.` : `${setting.label} is empty: fill it in or remove it.`);
        else config[key] = s;
      }
    }
  }
  return { config, problems };
}

/**
 * `config` with the type's settings replaced by `typed`, and everything the type
 * does NOT own left exactly as it was. A setting the form removed is deleted;
 * an unknown key rides through untouched, so the loader (not a silent drop here)
 * is what refuses it.
 */
export function mergeTypedConfig(
  type: CatalogType,
  config: Record<string, unknown> | undefined,
  typed: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config ?? {})) {
    if (!Object.hasOwn(type.settings, k)) out[k] = v;
  }
  return { ...out, ...typed };
}
