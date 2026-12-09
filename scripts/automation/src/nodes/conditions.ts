/**
 * Condition evaluation for the `if` and `filter` node types: a data-only subset
 * of n8n's If-v2. `{ combinator: 'and'|'or', conditions: [{ left, op, right? }] }`.
 *
 * PURE. `left` and `right` are values or `{{ }}` templates resolved through
 * `template.ts`; nothing here reads a file, the clock (the scope carries `now`)
 * or the environment, and there is no expression language -- a canvas or a model
 * that writes a condition cannot make it run code.
 *
 * DECISIONS WORTH KNOWING
 *  - EVERY condition is evaluated, `and` or `or`. Short-circuiting would let a
 *    broken reference in the second condition hide behind a first one that
 *    happened to decide, and surface months later when the data changed shape.
 *  - `missing: 'undefined'` is used ONLY for `left` of exists / notExists /
 *    isEmpty / isNotEmpty. Under any other operator a missing reference is a
 *    refusal naming it, never a quiet `false`.
 *  - Comparison operators are forgiving about the STRING/NUMBER/BOOLEAN split
 *    (`"5"` equals `5`) because interpolated templates always produce strings
 *    while an exact reference keeps the raw type; they are strict about
 *    everything else (`gt` on prose throws naming the value).
 *  - Dates are judged as CALENDAR days in the scope's time zone. An instant
 *    (`Z` or an offset) is converted into the zone, a date-only or offset-less
 *    value is taken as already being in it. `withinNextDays N` means today
 *    through today+N inclusive and never the past.
 *
 * Imports only `template.ts`: this subtree may not reach into the rest of `scripts/`.
 */

import { TemplateError, calendarDayOf, resolveValue, type TemplateScope } from './template.ts';

export type Combinator = 'and' | 'or';
export const COMBINATORS: readonly Combinator[] = ['and', 'or'];

export interface Condition {
  readonly left: unknown;
  readonly op: string;
  readonly right?: unknown;
}

/** What a condition's `right` must be. `none` means the key must be absent. */
type RightKind = 'none' | 'any' | 'numeric' | 'regex' | 'days' | 'nth';

export const CONDITION_OPS: Readonly<Record<string, { readonly right: RightKind; readonly label: string }>> = {
  exists: { right: 'none', label: 'exists' },
  notExists: { right: 'none', label: 'does not exist' },
  isEmpty: { right: 'none', label: 'is empty' },
  isNotEmpty: { right: 'none', label: 'is not empty' },
  equals: { right: 'any', label: 'equals' },
  notEquals: { right: 'any', label: 'does not equal' },
  contains: { right: 'any', label: 'contains' },
  notContains: { right: 'any', label: 'does not contain' },
  startsWith: { right: 'any', label: 'starts with' },
  endsWith: { right: 'any', label: 'ends with' },
  matches: { right: 'regex', label: 'matches regex' },
  gt: { right: 'numeric', label: 'is greater than' },
  gte: { right: 'numeric', label: 'is at least' },
  lt: { right: 'numeric', label: 'is less than' },
  lte: { right: 'numeric', label: 'is at most' },
  isTrue: { right: 'none', label: 'is true' },
  isFalse: { right: 'none', label: 'is false' },
  isToday: { right: 'none', label: 'is today' },
  isTomorrow: { right: 'none', label: 'is tomorrow' },
  withinNextDays: { right: 'days', label: 'is within the next N days' },
  anniversaryWithinDays: { right: 'days', label: 'has its anniversary within N days' },
  nthWeekdayOfMonth: { right: 'nth', label: 'is the Nth weekday of its month' },
};

/**
 * What the canvas needs to draw an operator's right-hand side, derived from the
 * same `right` kind the validator uses so the two cannot disagree: `none` shows
 * no input, `number` a number, `numbers` a list of week numbers (1 to 5), and
 * `value` any text or reference.
 */
export type ConditionOperand = 'none' | 'value' | 'number' | 'numbers';

const OPERAND_OF: Readonly<Record<RightKind, ConditionOperand>> = {
  none: 'none',
  any: 'value',
  regex: 'value',
  numeric: 'number',
  days: 'number',
  nth: 'numbers',
};

export function conditionOpCatalog(): { op: string; label: string; operand: ConditionOperand }[] {
  return Object.entries(CONDITION_OPS).map(([op, spec]) => ({ op, label: spec.label, operand: OPERAND_OF[spec.right] }));
}


const TOLERATES_MISSING = new Set(['exists', 'notExists', 'isEmpty', 'isNotEmpty']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isBlank = (v: unknown): boolean => typeof v === 'string' && v.trim() === '';

const isTemplate = (v: unknown): boolean => typeof v === 'string' && v.includes('{{');

const show = (v: unknown): string => {
  const text = typeof v === 'string' ? `"${v}"` : JSON.stringify(v);
  const out = text === undefined ? String(v) : text;
  return out.length > 60 ? `${out.slice(0, 57)}...` : out;
};

// ---- static validation -----------------------------------------------------

/** A whole number from 0 up: a number, or a string of digits. */
function wholeNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null;
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v.trim());
  return null;
}

function nthList(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: number[] = [];
  for (const x of v) {
    const n = typeof x === 'string' && /^\d+$/.test(x.trim()) ? Number(x.trim()) : x;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 5) return null;
    out.push(n);
  }
  return out;
}

function regexProblem(source: string): string | null {
  try {
    new RegExp(source);
    return null;
  } catch (e) {
    return `"${source}" is not a valid regular expression: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * Problems with a `conditions` array as WRITTEN, before any data exists: shape,
 * operator names, whether `right` is present where it must be and absent where
 * it may not be, and the type of any literal operand. A templated operand is
 * only knowable at run time and is not judged here. `at` names the setting
 * (`node "x" config.conditions`) so a message says where to look.
 */
export function conditionProblems(conditions: unknown, at: string): string[] {
  if (!Array.isArray(conditions)) return [`${at} must be an array of conditions`];
  if (conditions.length === 0) return [`${at} needs at least one condition`];
  const problems: string[] = [];
  conditions.forEach((c, i) => {
    const here = `${at}[${i}]`;
    if (!isRecord(c)) {
      problems.push(`${here} must be an object {left, op, right?}`);
      return;
    }
    for (const key of Object.keys(c)) {
      if (key !== 'left' && key !== 'op' && key !== 'right') problems.push(`${here} has an unknown key "${key}" (allowed: left, op, right)`);
    }
    if (!Object.hasOwn(c, 'left')) problems.push(`${here} has no "left"`);
    else if (isBlank(c['left'])) problems.push(`${here}: the left side is empty -- say what to test, e.g. {{ trigger.field }}`);
    const op = c['op'];
    if (typeof op !== 'string' || !Object.hasOwn(CONDITION_OPS, op)) {
      problems.push(`${here} has unknown operator ${show(op)} (known: ${Object.keys(CONDITION_OPS).join(', ')})`);
      return;
    }
    const kind = CONDITION_OPS[op]!.right;
    const hasRight = Object.hasOwn(c, 'right');
    if (kind === 'none') {
      if (hasRight) problems.push(`${here}: ${op} takes no right operand`);
      return;
    }
    if (!hasRight) {
      problems.push(`${here}: ${op} needs a right operand`);
      return;
    }
    const right = c['right'];
    if ((kind === 'any' || kind === 'regex') && isBlank(right)) {
      problems.push(`${here}: ${op} needs a value to compare with, and the right side is empty`);
      return;
    }
    if (isTemplate(right) || (Array.isArray(right) && right.some(isTemplate))) return;
    if (kind === 'days' && wholeNumber(right) === null) {
      problems.push(`${here}: ${op} needs a whole number of days (0 or more), got ${show(right)}`);
    } else if (kind === 'nth' && nthList(right) === null) {
      problems.push(`${here}: ${op} needs a list of week numbers, each 1 to 5 (e.g. [2, 4]), got ${show(right)}`);
    } else if (kind === 'regex') {
      const p = typeof right === 'string' ? regexProblem(right) : `needs a regular expression string, got ${show(right)}`;
      if (p !== null) problems.push(`${here}: ${op} ${p}`);
    } else if (kind === 'numeric' && numberOf(right) === null) {
      problems.push(`${here}: ${op} needs a number, got ${show(right)}`);
    }
  });
  return problems;
}

// ---- evaluation ------------------------------------------------------------

function numberOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

const scalar = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

function looseEqual(a: unknown, b: unknown): boolean {
  if (scalar(a) && scalar(b) && typeof a !== typeof b) return String(a) === String(b);
  return deepEqual(a, b);
}

function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (isRecord(v)) return Object.keys(v).length === 0;
  return false;
}

interface Day {
  readonly y: number;
  readonly m: number;
  readonly d: number;
}

const dayNumber = (x: Day): number => Math.round(Date.UTC(x.y, x.m - 1, x.d) / 86_400_000);
const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

const DATE_OPS = new Set(['isToday', 'isTomorrow', 'withinNextDays', 'anniversaryWithinDays', 'nthWeekdayOfMonth']);

const isBlankDate = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** ISO date, ISO datetime or US `MM/dd/yyyy` as a calendar day in the scope's zone; anything else throws naming the value. */
function dayOf(value: unknown, op: string, timeZone: string): Day {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    throw new TemplateError(`${op} needs a date string, got ${show(value)}`);
  }
  let text: Date | string = typeof value === 'string' ? value.trim() : value;
  if (typeof text === 'string') {
    const us = US_DATE.exec(text);
    if (us) text = `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  }
  try {
    return calendarDayOf(text, timeZone);
  } catch (e) {
    throw new TemplateError(
      `${op}: cannot read ${show(value)} as a date (ISO yyyy-MM-dd, an ISO datetime, or MM/dd/yyyy)` +
        `${e instanceof TemplateError && /impossible/.test(e.message) ? ' -- it is not a real calendar date' : ''}`,
    );
  }
}

function daysOperand(op: string, right: unknown): number {
  const n = wholeNumber(right);
  if (n === null) throw new TemplateError(`${op} needs a whole number of days (0 or more), got ${show(right)}`);
  return n;
}

function need(op: string, what: string, v: unknown): never {
  throw new TemplateError(`${op} needs ${what}, got ${show(v)}`);
}

function evaluateOne(c: Condition, scope: TemplateScope): boolean {
  const op = c.op;
  const spec = Object.hasOwn(CONDITION_OPS, op) ? CONDITION_OPS[op] : undefined;
  if (!spec) throw new TemplateError(`unknown condition operator ${show(op)} (known: ${Object.keys(CONDITION_OPS).join(', ')})`);
  const left = resolveValue(c.left, scope, TOLERATES_MISSING.has(op) ? 'undefined' : 'throw');
  const right = spec.right === 'none' ? undefined : resolveValue(c.right, scope);
  const tz = scope.timeZone;

  // An optional date column is blank on most rows: "no date" is false for every
  // date operator, and only a NON-blank value that is not a date throws (in dayOf).
  if (DATE_OPS.has(op) && isBlankDate(left)) return false;

  switch (op) {
    case 'exists': return left !== undefined && left !== null;
    case 'notExists': return left === undefined || left === null;
    case 'isEmpty': return isEmptyValue(left);
    case 'isNotEmpty': return !isEmptyValue(left);
    case 'equals': return looseEqual(left, right);
    case 'notEquals': return !looseEqual(left, right);
    case 'contains':
    case 'notContains': {
      let hit: boolean;
      if (typeof left === 'string') {
        if (typeof right !== 'string') need(op, 'a string on the right of a string', right);
        hit = left.includes(right as string);
      } else if (Array.isArray(left)) {
        hit = left.some((x) => looseEqual(x, right));
      } else {
        return need(op, 'a string or a list on the left', left);
      }
      return op === 'contains' ? hit : !hit;
    }
    case 'startsWith':
    case 'endsWith': {
      if (typeof left !== 'string' || typeof right !== 'string') {
        return need(op, 'strings on both sides', typeof left !== 'string' ? left : right);
      }
      return op === 'startsWith' ? left.startsWith(right) : left.endsWith(right);
    }
    case 'matches': {
      if (typeof left !== 'string') return need(op, 'a string on the left', left);
      if (typeof right !== 'string') return need(op, 'a regular expression string', right);
      const problem = regexProblem(right);
      if (problem !== null) throw new TemplateError(`matches: ${problem}`);
      return new RegExp(right).test(left);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = numberOf(left);
      const b = numberOf(right);
      if (a === null) return need(op, 'a number on the left', left);
      if (b === null) return need(op, 'a number on the right', right);
      return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
    }
    case 'isTrue':
    case 'isFalse':
      if (typeof left !== 'boolean') return need(op, 'a boolean', left);
      return op === 'isTrue' ? left : !left;
    case 'isToday':
    case 'isTomorrow': {
      const today = dayNumber(calendarDayOf(scope.now, tz));
      const day = dayNumber(dayOf(left, op, tz));
      return day - today === (op === 'isToday' ? 0 : 1);
    }
    case 'withinNextDays': {
      const n = daysOperand(op, right);
      const diff = dayNumber(dayOf(left, op, tz)) - dayNumber(calendarDayOf(scope.now, tz));
      return diff >= 0 && diff <= n;
    }
    case 'anniversaryWithinDays': {
      const n = daysOperand(op, right);
      const born = dayOf(left, op, tz);
      const today = calendarDayOf(scope.now, tz);
      const occurrence = (year: number): number => {
        const feb29 = born.m === 2 && born.d === 29 && !isLeap(year);
        return dayNumber({ y: year, m: born.m, d: feb29 ? 28 : born.d });
      };
      const now = dayNumber(today);
      const next = occurrence(today.y) >= now ? occurrence(today.y) : occurrence(today.y + 1);
      return next - now <= n;
    }
    case 'nthWeekdayOfMonth': {
      const wanted = nthList(right);
      if (wanted === null) return need(op, 'a list of week numbers, each 1 to 5', right);
      return wanted.includes(Math.ceil(dayOf(left, op, tz).d / 7));
    }
    default:
      throw new TemplateError(`unhandled condition operator "${op}"`);
  }
}

export function evaluateConditions(combinator: Combinator, conditions: readonly Condition[], scope: TemplateScope): boolean {
  if (!COMBINATORS.includes(combinator)) throw new TemplateError(`combinator must be "and" or "or", got ${show(combinator)}`);
  const results = conditions.map((c) => evaluateOne(c, scope));
  return combinator === 'and' ? results.every(Boolean) : results.some(Boolean);
}
