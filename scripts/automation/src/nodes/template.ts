/**
 * The `{{ ... }}` resolver: how one node's output reaches another node's
 * settings without anyone writing code.
 *
 * PURE and NOT A LANGUAGE. There is no `eval`, `Function` or `vm` here and no
 * expression grammar beyond a dotted path and a chain of named filters. A
 * reference reaches only what the scope hands it, so a template written on a
 * canvas (or by a model) cannot run anything -- the same reason `uses` is a
 * closed list rather than a policy a body may interpret.
 *
 * REFUSALS ARE THE FEATURE. A reference that quietly resolved to "" would put a
 * blank into a drafted email, so a missing node, key or index throws a
 * `TemplateError` naming the whole reference, the segment that failed and the
 * keys that DO exist there. `missing: 'undefined'` softens exactly one case --
 * an EXACT reference to something absent -- for the `exists` / `is empty`
 * condition operators; it never softens a syntax error, an unknown filter or a
 * scope that is not there at all.
 *
 * Contract: `docs/plans/2026-09-28-visual-automation-builder-phase1-spec.md` 1B.
 * Imports nothing: this subtree may not reach into the rest of `scripts/`.
 */

export interface TemplateScope {
  /** `ctx.event.payload`. */
  readonly trigger: unknown;
  /** Outputs of the completed ancestors, by node id. */
  readonly nodes: Readonly<Record<string, unknown>>;
  /** The current loop or filter element. Absent outside one: `item` then throws. */
  readonly item?: unknown;
  /** The previous run's outputs. Absent means `previous.*` throws. */
  readonly previous?: Readonly<Record<string, unknown>>;
  readonly now: Date;
  /** IANA zone, e.g. America/New_York. Every date the resolver prints is in it. */
  readonly timeZone: string;
  /** Pre-read `file "x"` texts. The resolver never touches a filesystem. */
  readonly files?: Readonly<Record<string, string>>;
  /**
   * The task's Automation Account (`caps.account`). `null` means the task names
   * none, and absent means the caller did not say: `{{ account }}` throws in both,
   * because a blank mailbox in a drafted message is never what anyone meant.
   */
  readonly account?: string | null;
  readonly paths?: { readonly run: string; readonly automation: string };
}

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

/** A path that resolved to nothing. Its own class so `missing: 'undefined'` can catch it and nothing else. */
class MissingValue extends TemplateError {}

export type Missing = 'throw' | 'undefined';

export interface Reference {
  /**
   * A reserved root (`trigger item previous today tomorrow now run automation
   * file account`) or `'node'` for a plain `<nodeId>` reference. A reserved word is
   * reported AS the reserved word even if a node carries the same id, which is
   * how the loader sees the ambiguity and refuses it.
   */
  readonly root: string;
  readonly nodeId?: string;
  readonly path: readonly (string | number)[];
  readonly file?: string;
}

export const RESERVED_ROOTS: readonly string[] = [
  'trigger',
  'item',
  'previous',
  'today',
  'tomorrow',
  'now',
  'run',
  'automation',
  'file',
  'account',
];

// ---- tokenizer -------------------------------------------------------------

type Tok =
  | { readonly t: 'id' | 'str'; readonly v: string }
  | { readonly t: 'int'; readonly v: number }
  | { readonly t: '.' | '[' | ']' | '|' };

const ID_START = /[A-Za-z_]/;
const ID_REST = /[A-Za-z0-9_-]/;

function tokenize(inner: string, source: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < inner.length) {
    const c = inner.charAt(i);
    if (/\s/.test(c)) {
      i++;
    } else if (c === '.' || c === '[' || c === ']' || c === '|') {
      out.push({ t: c });
      i++;
    } else if (c === '"') {
      let s = '';
      i++;
      for (;;) {
        if (i >= inner.length) throw new TemplateError(`${source}: unterminated string`);
        const d = inner.charAt(i);
        if (d === '\\') {
          const e = inner.charAt(i + 1);
          if (e !== '"' && e !== '\\') throw new TemplateError(`${source}: unsupported escape "\\${e}" in a string (only \\" and \\\\)`);
          s += e;
          i += 2;
        } else if (d === '"') {
          i++;
          break;
        } else {
          s += d;
          i++;
        }
      }
      out.push({ t: 'str', v: s });
    } else if (/[0-9]/.test(c)) {
      let j = i;
      while (j < inner.length && /[0-9]/.test(inner.charAt(j))) j++;
      out.push({ t: 'int', v: Number(inner.slice(i, j)) });
      i = j;
    } else if (ID_START.test(c)) {
      let j = i + 1;
      while (j < inner.length && ID_REST.test(inner.charAt(j))) j++;
      out.push({ t: 'id', v: inner.slice(i, j) });
      i = j;
    } else {
      throw new TemplateError(`${source}: unexpected character "${c}" (a reference is a dotted path and | filters, nothing else)`);
    }
  }
  return out;
}

// ---- parser ----------------------------------------------------------------

type Seg = string | number;

type Expr =
  | { readonly kind: 'trigger' | 'item'; readonly path: Seg[] }
  | { readonly kind: 'previous' | 'node'; readonly nodeId: string; readonly path: Seg[] }
  | { readonly kind: 'today' | 'tomorrow' | 'now' | 'account' }
  | { readonly kind: 'run' | 'automation' }
  | { readonly kind: 'file'; readonly file: string };

interface Filter {
  readonly name: string;
  readonly args: readonly string[];
}

interface Parsed {
  readonly source: string;
  readonly expr: Expr;
  readonly filters: readonly Filter[];
}

/** Filter name -> number of string arguments. The one list both the parser and `applyFilter` answer to. */
export const FILTER_ARITY: Readonly<Record<string, number>> = {
  json: 0,
  join: 1,
  date: 1,
  lines: 0,
  first: 0,
  last: 0,
  length: 0,
  upper: 0,
  lower: 0,
  trim: 0,
  email: 0,
  addMinutes: 1,
  addHours: 1,
  addDays: 1,
  slice: 1,
  pluck: 1,
  truncate: 1,
};

const DATE_ONLY_WORDS = ['today', 'tomorrow', 'now'] as const;

function parseExpression(inner: string, source: string): Parsed {
  const toks = tokenize(inner, source);
  if (toks.length === 0) throw new TemplateError(`${source}: empty reference`);
  let p = 0;
  const peek = (): Tok | undefined => toks[p];
  const fail = (why: string): never => {
    throw new TemplateError(`${source}: ${why}`);
  };

  const head = toks[p++];
  if (head?.t !== 'id') return fail('a reference must start with a name');
  const word = head.v;

  const segments = (): Seg[] => {
    const path: Seg[] = [];
    for (;;) {
      const t = peek();
      if (t?.t === '.') {
        p++;
        const n = toks[p++];
        if (n?.t !== 'id') return fail('expected a name after "."');
        path.push(n.v);
      } else if (t?.t === '[') {
        p++;
        const n = toks[p++];
        if (n?.t !== 'int') return fail('expected a whole number after "["');
        if (toks[p++]?.t !== ']') return fail('expected "]" after the index');
        path.push(n.v);
      } else {
        return path;
      }
    }
  };

  let expr: Expr;
  if ((DATE_ONLY_WORDS as readonly string[]).includes(word)) {
    expr = { kind: word as 'today' | 'tomorrow' | 'now' };
    if (peek()?.t === '.' || peek()?.t === '[') fail(`"${word}" takes no path`);
  } else if (word === 'account') {
    expr = { kind: 'account' };
    if (peek()?.t === '.' || peek()?.t === '[') fail('"account" takes no path');
  } else if (word === 'run' || word === 'automation') {
    if (toks[p++]?.t !== '.') return fail(`"${word}" must be written ${word}.folder`);
    const n = toks[p++];
    if (n?.t !== 'id' || n.v !== 'folder') return fail(`"${word}" has only .folder`);
    expr = { kind: word };
  } else if (word === 'file') {
    const s = toks[p++];
    if (s?.t !== 'str') return fail('file needs a quoted path: file "notes/core.md"');
    expr = { kind: 'file', file: s.v };
  } else if (word === 'previous') {
    if (toks[p++]?.t !== '.') return fail('previous must name a node: previous.<node>');
    const n = toks[p++];
    if (n?.t !== 'id') return fail('previous must name a node: previous.<node>');
    expr = { kind: 'previous', nodeId: n.v, path: segments() };
  } else if (word === 'trigger' || word === 'item') {
    expr = { kind: word, path: segments() };
  } else {
    expr = { kind: 'node', nodeId: word, path: segments() };
  }

  const filters: Filter[] = [];
  while (peek()?.t === '|') {
    p++;
    const n = toks[p++];
    if (n?.t !== 'id') return fail('expected a filter name after "|"');
    const arity = FILTER_ARITY[n.v];
    if (arity === undefined || !Object.hasOwn(FILTER_ARITY, n.v)) {
      return fail(`unknown filter "${n.v}" (known: ${Object.keys(FILTER_ARITY).join(', ')})`);
    }
    const args: string[] = [];
    while (peek()?.t === 'str') {
      const s = toks[p++];
      if (s?.t === 'str') args.push(s.v);
    }
    if (args.length !== arity) fail(`filter "${n.v}" takes ${arity} quoted argument(s), got ${args.length}`);
    filters.push({ name: n.v, args });
  }
  const rest = peek();
  if (rest) fail(`unexpected ${rest.t === 'id' || rest.t === 'str' || rest.t === 'int' ? `"${String(rest.v)}"` : `"${rest.t}"`} after the reference`);
  return { source, expr, filters };
}

// ---- splitting text into literals and references ---------------------------

type Piece = { readonly lit: string } | { readonly ref: Parsed };

/** Finds each `{{ ... }}`; a `}}` inside a quoted string does not close it. A lone `}}` in literal text stays literal (JSON examples end in it). */
function splitText(text: string): Piece[] {
  const pieces: Piece[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{{', i);
    if (open < 0) {
      pieces.push({ lit: text.slice(i) });
      break;
    }
    if (open > i) pieces.push({ lit: text.slice(i, open) });
    let j = open + 2;
    let inStr = false;
    let close = -1;
    while (j < text.length) {
      const c = text.charAt(j);
      if (inStr) {
        if (c === '\\') j++;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
      } else if (c === '}' && text.charAt(j + 1) === '}') {
        close = j;
        break;
      }
      j++;
    }
    if (close < 0) {
      throw new TemplateError(`unterminated "{{" (unbalanced braces) in: ${text.slice(open, open + 60)}`);
    }
    pieces.push({ ref: parseExpression(text.slice(open + 2, close), text.slice(open, close + 2)) });
    i = close + 2;
  }
  return pieces;
}

// ---- resolving -------------------------------------------------------------

const KEY_LIST_CAP = 10;

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return `an array of length ${v.length}`;
  if (typeof v === 'object') return 'an object';
  return typeof v;
}

function keysOf(v: unknown): string {
  if (Array.isArray(v)) return `array of length ${v.length}`;
  if (v === null || typeof v !== 'object') return '(no keys)';
  const keys = Object.keys(v);
  if (keys.length === 0) return 'keys: (none)';
  const shown = keys.slice(0, KEY_LIST_CAP).join(', ');
  return keys.length > KEY_LIST_CAP ? `keys: ${shown} (+${keys.length - KEY_LIST_CAP} more)` : `keys: ${shown}`;
}

function segText(seg: Seg): string {
  return typeof seg === 'number' ? `[${seg}]` : `.${seg}`;
}

function walk(start: unknown, label: string, path: readonly Seg[], source: string): unknown {
  let cur = start;
  let at = label;
  for (const seg of path) {
    const miss = (why: string): never => {
      throw new MissingValue(`${source}: segment "${segText(seg)}" failed at ${at}: ${why}; ${keysOf(cur)}`);
    };
    if (typeof seg === 'number') {
      if (!Array.isArray(cur)) return miss(`expected an array, found ${describe(cur)}`);
      if (seg >= cur.length) return miss(`index ${seg} is out of range`);
      cur = cur[seg];
    } else {
      if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) {
        return miss(`cannot read a key of ${describe(cur)}`);
      }
      if (!Object.hasOwn(cur, seg)) return miss(`no key "${seg}"`);
      cur = (cur as Record<string, unknown>)[seg];
    }
    at += segText(seg);
  }
  return cur;
}

function nodeOutput(map: Readonly<Record<string, unknown>>, id: string, what: string, source: string): unknown {
  if (!Object.hasOwn(map, id)) {
    throw new MissingValue(`${source}: no ${what} for node "${id}"; nodes with output: ${Object.keys(map).slice(0, KEY_LIST_CAP).join(', ') || '(none)'}`);
  }
  return map[id];
}

function evaluate(expr: Expr, scope: TemplateScope, source: string): unknown {
  switch (expr.kind) {
    case 'trigger':
      return walk(scope.trigger, 'trigger', expr.path, source);
    case 'item':
      if (scope.item === undefined) throw new TemplateError(`${source}: "item" is only available inside a loop or filter`);
      return walk(scope.item, 'item', expr.path, source);
    case 'previous': {
      if (!scope.previous) throw new TemplateError(`${source}: "previous" is not available (no earlier run recorded for this scope)`);
      const out = nodeOutput(scope.previous, expr.nodeId, 'previous-run output', source);
      return walk(out, `previous.${expr.nodeId}`, expr.path, source);
    }
    case 'node': {
      const out = nodeOutput(scope.nodes, expr.nodeId, 'output', source);
      return walk(out, expr.nodeId, expr.path, source);
    }
    case 'today':
      return zoneDate(scope.now, scope.timeZone, source).iso;
    case 'tomorrow': {
      const d = zoneDate(scope.now, scope.timeZone, source);
      // Calendar arithmetic on the local date; adding 24h to an instant would be wrong on a DST day.
      return new Date(Date.UTC(d.y, d.m - 1, d.d + 1)).toISOString().slice(0, 10);
    }
    case 'now':
      return zoneNow(scope.now, scope.timeZone, source);
    case 'account':
      if (typeof scope.account !== 'string' || scope.account === '') {
        throw new TemplateError(`${source}: "account" is not available (this task names no Automation Account)`);
      }
      return scope.account;
    case 'run':
    case 'automation':
      if (!scope.paths) throw new TemplateError(`${source}: "${expr.kind}.folder" is not available (no paths in scope)`);
      return scope.paths[expr.kind];
    case 'file': {
      const files = scope.files;
      if (!files || !Object.hasOwn(files, expr.file)) {
        throw new TemplateError(`${source}: file "${expr.file}" was not pre-read (files in scope: ${files ? Object.keys(files).slice(0, KEY_LIST_CAP).join(', ') || '(none)' : '(none)'})`);
      }
      return files[expr.file];
    }
  }
}

// ---- dates -----------------------------------------------------------------

interface Fields {
  readonly y: number;
  readonly m: number;
  readonly d: number;
  readonly hh: number;
  readonly mm: number;
  readonly ss: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string, source: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch (e) {
      throw new TemplateError(`${source}: invalid time zone "${timeZone}": ${e instanceof Error ? e.message : String(e)}`);
    }
    formatters.set(timeZone, f);
  }
  return f;
}

function fieldsIn(instant: Date, timeZone: string, source: string): Fields {
  const got: Record<string, number> = {};
  for (const part of formatterFor(timeZone, source).formatToParts(instant)) {
    if (part.type !== 'literal') got[part.type] = Number(part.value);
  }
  const at = (k: string): number => {
    const v = got[k];
    if (v === undefined || Number.isNaN(v)) throw new TemplateError(`${source}: could not read "${k}" for zone "${timeZone}"`);
    return v;
  };
  return { y: at('year'), m: at('month'), d: at('day'), hh: at('hour'), mm: at('minute'), ss: at('second') };
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

function zoneDate(instant: Date, timeZone: string, source: string): Fields & { iso: string } {
  const f = fieldsIn(instant, timeZone, source);
  return { ...f, iso: `${pad(f.y, 4)}-${pad(f.m)}-${pad(f.d)}` };
}

function zoneNow(instant: Date, timeZone: string, source: string): string {
  const whole = new Date(Math.floor(instant.getTime() / 1000) * 1000);
  const f = fieldsIn(whole, timeZone, source);
  const asUtc = Date.UTC(f.y, f.m - 1, f.d, f.hh, f.mm, f.ss);
  const offsetMin = Math.round((asUtc - whole.getTime()) / 60000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  return `${pad(f.y, 4)}-${pad(f.m)}-${pad(f.d)}T${pad(f.hh)}:${pad(f.mm)}:${pad(f.ss)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Date-only strings are CALENDAR dates and an offset-less datetime is WALL time
 * in the zone: neither is an instant, so converting either would move the day
 * (midnight UTC is still yesterday in New York). Only a Date, or a string that
 * carries Z or an offset, is an instant and is converted into the zone.
 */
function dateFields(input: unknown, timeZone: string, source: string, who = 'date'): Fields {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) throw new TemplateError(`${source}: filter "${who}" got an invalid Date`);
    return fieldsIn(input, timeZone, source);
  }
  if (typeof input !== 'string') throw new TemplateError(`${source}: filter "${who}" needs an ISO date string or a Date, got ${describe(input)}`);
  const m = DATE_INPUT.exec(input);
  if (!m) throw new TemplateError(`${source}: filter "${who}" cannot read "${input}" as an ISO date or datetime`);
  const [y, mo, d, hh, mi, ss] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number) as [number, number, number, number, number, number];
  const wall = new Date(Date.UTC(y, mo - 1, d, hh, mi, ss));
  if (wall.getUTCFullYear() !== y || wall.getUTCMonth() !== mo - 1 || wall.getUTCDate() !== d || hh > 23 || mi > 59 || ss > 59) {
    throw new TemplateError(`${source}: filter "${who}" got an impossible date "${input}"`);
  }
  const zone = m[7];
  if (zone === undefined) return { y, m: mo, d, hh, mm: mi, ss };
  return fieldsIn(new Date(wall.getTime() - zoneOffsetMinutes(zone) * 60000), timeZone, source);
}

/** `Z`, `+05:30` or `-0400` as minutes east of UTC. */
function zoneOffsetMinutes(zone: string): number {
  if (zone === 'Z') return 0;
  const digits = zone.replace(':', '');
  return (zone.startsWith('-') ? -1 : 1) * (Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5)));
}

function formatDate(f: Fields, format: string): string {
  const weekday = WEEKDAYS[new Date(Date.UTC(f.y, f.m - 1, f.d)).getUTCDay()] ?? '';
  return format.replace(/yyyy|MMMM|EEEE|MM|dd|HH|mm|ss/g, (tok) => {
    switch (tok) {
      case 'yyyy': return pad(f.y, 4);
      case 'MMMM': return MONTHS[f.m - 1] ?? '';
      case 'EEEE': return weekday;
      case 'MM': return pad(f.m);
      case 'dd': return pad(f.d);
      case 'HH': return pad(f.hh);
      case 'ss': return pad(f.ss);
      default: return pad(f.mm);
    }
  });
}


// ---- date arithmetic (addMinutes / addHours / addDays) ---------------------

/** Minutes east of UTC that `timeZone` is at `instant`. */
function offsetMinutesAt(instant: Date, timeZone: string, source: string): number {
  const whole = Math.floor(instant.getTime() / 1000) * 1000;
  const f = fieldsIn(new Date(whole), timeZone, source);
  return Math.round((Date.UTC(f.y, f.m - 1, f.d, f.hh, f.mm, f.ss) - whole) / 60000);
}

/**
 * The instant a WALL clock reading names in `timeZone`. Two readings need a
 * ruling: an hour that happens twice (fall back) takes the FIRST, and an hour
 * that never happens (spring forward) lands after the gap. Both are found by
 * trying the offset in force a day before and a day after, which brackets any
 * single transition.
 */
function wallToInstant(f: Fields, timeZone: string, source: string): Date {
  const wall = Date.UTC(f.y, f.m - 1, f.d, f.hh, f.mm, f.ss);
  const before = offsetMinutesAt(new Date(wall - 86_400_000), timeZone, source);
  const after = offsetMinutesAt(new Date(wall + 86_400_000), timeZone, source);
  const holds = (off: number): boolean => offsetMinutesAt(new Date(wall - off * 60000), timeZone, source) === off;
  const off = holds(before) || !holds(after) ? before : after;
  return new Date(wall - off * 60000);
}

/** What an add* filter starts from: whether the value has a time of day, its wall fields in the zone, and its instant. */
function shiftBase(v: unknown, timeZone: string, who: string, source: string): { timed: boolean; f: Fields; instant: Date } {
  const f = dateFields(v, timeZone, source, who);
  if (v instanceof Date) return { timed: true, f, instant: v };
  const m = DATE_INPUT.exec(v as string);
  const timed = m?.[4] !== undefined;
  const zone = m?.[7];
  // An input that carries an offset IS an instant; only an offset-less one is wall time to be placed.
  const instant = timed && zone !== undefined
    ? new Date(Date.UTC(Number(m?.[1]), Number(m?.[2]) - 1, Number(m?.[3]), Number(m?.[4]), Number(m?.[5]), Number(m?.[6] ?? 0)) - zoneOffsetMinutes(zone) * 60000)
    : wallToInstant(f, timeZone, source);
  return { timed, f, instant };
}

const UNIT_MS = { addMinutes: 60_000, addHours: 3_600_000 } as const;

/**
 * Minutes and hours are ELAPSED time (00:30 + 3h across spring forward is 04:30);
 * days are CALENDAR days (noon stays noon). A date-only value takes only days
 * and stays a date; an hour added to "a day" has no defined answer.
 */
function addToDate(name: 'addMinutes' | 'addHours' | 'addDays', amount: number, v: unknown, timeZone: string, source: string): string {
  const { timed, f, instant } = shiftBase(v, timeZone, name, source);
  const invalid = (): never => {
    throw new TemplateError(`${source}: filter "${name}" moved "${String(v)}" out of the range of dates`);
  };
  if (!timed) {
    if (name !== 'addDays') throw new TemplateError(`${source}: filter "${name}" got a date with no time of day ("${String(v)}"); only addDays applies to a date`);
    const day = new Date(Date.UTC(f.y, f.m - 1, f.d + amount));
    return Number.isNaN(day.getTime()) || day.getUTCFullYear() < 1 || day.getUTCFullYear() > 9999 ? invalid() : day.toISOString().slice(0, 10);
  }
  let moved: Date;
  if (name === 'addDays') {
    const day = new Date(Date.UTC(f.y, f.m - 1, f.d + amount, f.hh, f.mm, f.ss));
    if (Number.isNaN(day.getTime())) return invalid();
    moved = wallToInstant(
      { y: day.getUTCFullYear(), m: day.getUTCMonth() + 1, d: day.getUTCDate(), hh: f.hh, mm: f.mm, ss: f.ss },
      timeZone, source,
    );
  } else {
    moved = new Date(instant.getTime() + amount * UNIT_MS[name]);
  }
  if (Number.isNaN(moved.getTime()) || moved.getUTCFullYear() < 1 || moved.getUTCFullYear() > 9999) return invalid();
  return zoneNow(moved, timeZone, source);
}

const EMAIL = /^[^\s<>@,;"()]+@[^\s<>@,;"()]+$/;
const RANGE = /^\s*(-?\d+)\s*,\s*(-?\d+)\s*$/;

/** A filter's argument as a whole number (negative allowed unless `min` says otherwise). */
function wholeArg(f: Filter, min: number, source: string): number {
  const text = (f.args[0] ?? '').trim();
  const n = Number(text);
  if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(n) || n < min) {
    throw new TemplateError(`${source}: filter "${f.name}" needs a whole number${min === 0 ? ' from 0 up' : ''}, got "${f.args[0] ?? ''}"`);
  }
  return n;
}

/** Never cuts between the two halves of a surrogate pair. */
function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = end > 0 ? text.charCodeAt(end - 1) : 0;
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${text.slice(0, end)}...`;
}

// ---- filters and rendering -------------------------------------------------

function toJson(v: unknown): string {
  return JSON.stringify(v, null, 2);
}

/** How a value reads inside text. null and undefined are refused: a blank inside prose is never what anyone meant. */
function render(v: unknown, source: string): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v === null || v === undefined) throw new MissingValue(`${source}: value is ${describe(v)}, which cannot be written into text`);
  return toJson(v);
}

function applyFilter(f: Filter, v: unknown, scope: TemplateScope, source: string): unknown {
  const bad = (want: string): never => {
    throw new TemplateError(`${source}: filter "${f.name}" needs ${want}, got ${describe(v)}`);
  };
  const arg = f.args[0] ?? '';
  switch (f.name) {
    case 'json':
      return toJson(v);
    case 'join':
      return Array.isArray(v) ? v.map((x) => render(x, source)).join(arg) : bad('an array');
    case 'lines':
      return Array.isArray(v) ? v.map((x) => render(x, source)).join('\n') : bad('an array');
    case 'date':
      return formatDate(dateFields(v, scope.timeZone, source), arg);
    case 'first':
    case 'last': {
      if (!Array.isArray(v)) return bad('an array');
      if (v.length === 0) throw new MissingValue(`${source}: filter "${f.name}" got an empty array`);
      return f.name === 'first' ? v[0] : v[v.length - 1];
    }
    case 'length':
      return Array.isArray(v) || typeof v === 'string' ? v.length : bad('an array or a string');
    case 'upper':
      return typeof v === 'string' ? v.toUpperCase() : bad('a string');
    case 'lower':
      return typeof v === 'string' ? v.toLowerCase() : bad('a string');
    case 'trim':
      return typeof v === 'string' ? v.trim() : bad('a string');
    case 'email': {
      if (typeof v !== 'string') return bad('a string');
      const angled = /<([^<>]*)>/.exec(v);
      const address = (angled ? (angled[1] ?? '') : v).trim();
      if (!EMAIL.test(address)) throw new TemplateError(`${source}: filter "email" found no address in ${JSON.stringify(v)}`);
      // Lower-cased: a mailbox is compared and queried case-insensitively, and one spelling keeps `from:` queries and `to` fields stable.
      return address.toLowerCase();
    }
    case 'addMinutes':
    case 'addHours':
    case 'addDays':
      return addToDate(f.name, wholeArg(f, -Infinity, source), v, scope.timeZone, source);
    case 'slice': {
      const m = RANGE.exec(arg);
      if (!m) throw new TemplateError(`${source}: filter "slice" takes a range written "a,b" (two whole numbers), got "${arg}"`);
      if (!Array.isArray(v) && typeof v !== 'string') return bad('an array or a string');
      return v.slice(Number(m[1]), Number(m[2]));
    }
    case 'pluck': {
      if (arg === '') throw new TemplateError(`${source}: filter "pluck" needs a field name`);
      if (!Array.isArray(v)) return bad('an array');
      return v.map((el, i) => {
        if (el === null || typeof el !== 'object' || Array.isArray(el) || !Object.hasOwn(el, arg)) {
          throw new TemplateError(`${source}: filter "pluck" found no field "${arg}" in element [${i}] (${describe(el)}; ${keysOf(el)})`);
        }
        return (el as Record<string, unknown>)[arg];
      });
    }
    case 'truncate': {
      const max = wholeArg(f, 0, source);
      return typeof v === 'string' ? truncateText(v, max) : bad('a string');
    }
    default:
      throw new TemplateError(`${source}: unknown filter "${f.name}"`);
  }
}

function resolveParsed(p: Parsed, scope: TemplateScope): unknown {
  let v = evaluate(p.expr, scope, p.source);
  for (const f of p.filters) v = applyFilter(f, v, scope, p.source);
  return v;
}

// ---- public API ------------------------------------------------------------

export function resolveTemplate(text: string, scope: TemplateScope, missing: Missing = 'throw'): unknown {
  const pieces = splitText(text);
  const only = pieces.length === 1 ? pieces[0] : undefined;
  if (only && 'ref' in only) {
    try {
      return resolveParsed(only.ref, scope);
    } catch (e) {
      if (missing === 'undefined' && e instanceof MissingValue) return undefined;
      throw e;
    }
  }
  let out = '';
  for (const piece of pieces) {
    out += 'lit' in piece ? piece.lit : render(resolveParsed(piece.ref, scope), piece.ref.source);
  }
  return out;
}

export function resolveValue(value: unknown, scope: TemplateScope, missing: Missing = 'throw'): unknown {
  if (typeof value === 'string') return resolveTemplate(value, scope, missing);
  if (Array.isArray(value)) return value.map((x) => resolveValue(x, scope, missing));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveValue(v, scope, missing);
    return out;
  }
  return value;
}

function parsedIn(value: unknown, into: Parsed[]): void {
  if (typeof value === 'string') {
    for (const piece of splitText(value)) if ('ref' in piece) into.push(piece.ref);
  } else if (Array.isArray(value)) {
    for (const x of value) parsedIn(x, into);
  } else if (value !== null && typeof value === 'object') {
    for (const x of Object.values(value)) parsedIn(x, into);
  }
}

/** Static, for load-time checks: parses every string, so bad syntax and unknown filters throw here too. */
export function referencesIn(value: unknown): Reference[] {
  const parsed: Parsed[] = [];
  parsedIn(value, parsed);
  return parsed.map(({ expr }): Reference => {
    switch (expr.kind) {
      case 'trigger':
      case 'item':
        return { root: expr.kind, path: expr.path };
      case 'previous':
        return { root: 'previous', nodeId: expr.nodeId, path: expr.path };
      case 'node':
        return { root: 'node', nodeId: expr.nodeId, path: expr.path };
      case 'today':
      case 'tomorrow':
      case 'now':
      case 'account':
        return { root: expr.kind, path: [] };
      case 'run':
      case 'automation':
        return { root: expr.kind, path: ['folder'] };
      case 'file':
        return { root: 'file', path: [], file: expr.file };
    }
  });
}

/** Every `file "x"` path, in order, so the host can pre-read them and declare `file:read`. */
export function filesIn(value: unknown): string[] {
  const out: string[] = [];
  for (const r of referencesIn(value)) if (r.file !== undefined) out.push(r.file);
  return out;
}

/**
 * The calendar day of an ISO date, an ISO datetime or a Date, in `timeZone`, for
 * the condition operators (`conditions.ts`). Exported rather than re-derived so
 * `date "yyyy-MM-dd"` and `isToday` cannot disagree about which day an instant
 * falls on. Throws TemplateError on an unreadable value.
 */
export function calendarDayOf(input: Date | string, timeZone: string): { y: number; m: number; d: number } {
  const f = dateFields(input, timeZone, 'calendarDayOf');
  return { y: f.y, m: f.m, d: f.d };
}
