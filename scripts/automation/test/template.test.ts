/**
 * The `{{ ... }}` resolver (Phase 1B of the visual automation builder). It is
 * the one place a node's output can reach another node's settings, so its
 * refusals matter as much as its successes: a reference that quietly resolved
 * to "" would put a blank into an email draft.
 *
 * Fixture shapes are varied on purpose (hyphenated node ids, arrays at the top
 * and in the middle of a path, an exact reference to an array, the same node
 * named like a reserved root) because a set of tests that share one fixture
 * shape counts as one test.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RESERVED_ROOTS,
  TemplateError,
  filesIn,
  referencesIn,
  resolveTemplate,
  resolveValue,
  type TemplateScope,
} from '../src/nodes/template.ts';

const NY = 'America/New_York';

function scope(over: Partial<TemplateScope> = {}): TemplateScope {
  return {
    trigger: { subject: 'Hello', from: { name: 'Ann', addr: 'ann@x.io' }, tags: ['a', 'b'] },
    nodes: {
      'read-inbox': { emails: [{ id: 'm1', subject: 'S1' }, { id: 'm2', subject: 'S2' }], count: 2 },
      plain: 'just text',
      nums: [10, 20, 30],
      flag: false,
      nothing: null,
    },
    now: new Date('2026-06-15T16:45:30.250Z'),
    timeZone: NY,
    ...over,
  };
}

function refused(text: string, s: TemplateScope = scope(), missing?: 'throw' | 'undefined'): Error {
  try {
    resolveTemplate(text, s, missing);
  } catch (e) {
    assert.ok(e instanceof TemplateError, `expected TemplateError, got ${String(e)}`);
    return e;
  }
  assert.fail(`expected ${text} to be refused`);
}

// ---- plain text and exact references ---------------------------------------

test('text with no braces is returned unchanged, including single braces and JSON', () => {
  assert.equal(resolveTemplate('hello world', scope()), 'hello world');
  assert.equal(resolveTemplate('', scope()), '');
  assert.equal(resolveTemplate('{"a": 1}', scope()), '{"a": 1}');
  assert.equal(resolveTemplate('{ not a ref }', scope()), '{ not a ref }');
});

test('an exact reference returns the raw value: arrays and objects stay structured', () => {
  const s = scope();
  assert.deepEqual(resolveTemplate('{{ read-inbox.emails }}', s), (s.nodes['read-inbox'] as { emails: unknown }).emails);
  assert.deepEqual(resolveTemplate('{{trigger.from}}', s), { name: 'Ann', addr: 'ann@x.io' });
  assert.equal(resolveTemplate('{{ read-inbox.count }}', s), 2);
  assert.equal(resolveTemplate('{{ flag }}', s), false);
  assert.equal(resolveTemplate('{{ nothing }}', s), null);
});

test('node ids may contain hyphens and underscores; index segments walk arrays', () => {
  const s = scope({ nodes: { 'a-b_c': { rows: [[1, 2], [3, 4]] } } });
  assert.equal(resolveTemplate('{{ a-b_c.rows[1][0] }}', s), 3);
  assert.equal(resolveTemplate('{{ nums[2] }}', scope()), 30);
  assert.equal(resolveTemplate('{{ read-inbox.emails[1].subject }}', scope()), 'S2');
});

test('whitespace inside the braces is tolerated in every position', () => {
  const s = scope();
  for (const t of ['{{trigger.subject}}', '{{  trigger.subject  }}', '{{ trigger . subject }}', '{{\ttrigger.subject\n}}']) {
    assert.equal(resolveTemplate(t, s), 'Hello', t);
  }
  assert.equal(resolveTemplate('{{trigger.subject|upper}}', s), 'HELLO');
  assert.equal(resolveTemplate('{{ trigger.subject   |   upper   |lower }}', s), 'hello');
  assert.equal(resolveTemplate('{{ trigger.tags | join ", " }}', s), 'a, b');
});

// ---- interpolation ---------------------------------------------------------

test('interpolation joins several references with literal text', () => {
  assert.equal(
    resolveTemplate('Re: {{ trigger.subject }} from {{ trigger.from.name }} ({{ read-inbox.count }} unread)', scope()),
    'Re: Hello from Ann (2 unread)',
  );
});

test('interpolation renders numbers, booleans, objects and arrays', () => {
  const s = scope();
  assert.equal(resolveTemplate('n={{ read-inbox.count }}', s), 'n=2');
  assert.equal(resolveTemplate('f={{ flag }}', s), 'f=false');
  assert.equal(resolveTemplate('o={{ trigger.from }}', s), 'o=' + JSON.stringify({ name: 'Ann', addr: 'ann@x.io' }, null, 2));
  assert.equal(resolveTemplate('a={{ nums }}', s), 'a=' + JSON.stringify([10, 20, 30], null, 2));
});

test('whitespace outside the braces makes it an interpolation, not an exact reference', () => {
  assert.equal(String(resolveTemplate(' {{ nums }}', scope())).startsWith(' ['), true);
  assert.equal(typeof resolveTemplate('{{ read-inbox.count }} ', scope()), 'string');
});

test('null and undefined refuse in interpolation instead of printing a blank', () => {
  assert.match(refused('x{{ nothing }}').message, /null/);
  const s = scope({ nodes: { holder: { v: undefined } } });
  assert.match(refused('x{{ holder.v }}', s).message, /holder\.v/);
});

// ---- scope roots -----------------------------------------------------------

test('item and previous resolve from their scope and refuse when absent', () => {
  const s = scope({ item: { id: 'x9', n: [1, 2] }, previous: { 'read-inbox': { count: 7 } } });
  assert.equal(resolveTemplate('{{ item.id }}', s), 'x9');
  assert.equal(resolveTemplate('{{ item.n[1] }}', s), 2);
  assert.equal(resolveTemplate('{{ previous.read-inbox.count }}', s), 7);
  assert.match(refused('{{ item.id }}').message, /item/);
  assert.match(refused('{{ previous.read-inbox.count }}').message, /previous/);
  // previous present but the node was not there last run
  assert.match(refused('{{ previous.ghost }}', s).message, /ghost/);
});

test('item may be a scalar (a filter or loop over strings)', () => {
  assert.equal(resolveTemplate('{{ item }}', scope({ item: 'abc' })), 'abc');
  assert.equal(resolveTemplate('{{ item | upper }}', scope({ item: 'abc' })), 'ABC');
  assert.equal(resolveTemplate('{{ item }}', scope({ item: 0 })), 0);
});

test('run.folder and automation.folder come from paths and refuse without them', () => {
  const s = scope({ paths: { run: 'AUTOMATIONS/x/_output/runs/r1', automation: 'AUTOMATIONS/x' } });
  assert.equal(resolveTemplate('{{ run.folder }}/out.md', s), 'AUTOMATIONS/x/_output/runs/r1/out.md');
  assert.equal(resolveTemplate('{{ automation.folder }}', s), 'AUTOMATIONS/x');
  assert.match(refused('{{ run.folder }}').message, /run\.folder/);
  assert.match(refused('{{ run.other }}', s).message, /run/);
  assert.match(refused('{{ automation }}', s).message, /automation/);
});

// ---- files -----------------------------------------------------------------

test('file "x" returns the pre-read text; without it the error says it was not pre-read', () => {
  const s = scope({ files: { 'notes/core.md': 'the notes' } });
  assert.equal(resolveTemplate('{{ file "notes/core.md" }}', s), 'the notes');
  assert.equal(resolveTemplate('Notes: {{ file "notes/core.md" | upper }}', s), 'Notes: THE NOTES');
  const e1 = refused('{{ file "other.md" }}', s);
  assert.match(e1.message, /other\.md/);
  assert.match(e1.message, /pre-read/);
  const e2 = refused('{{ file "notes/core.md" }}');
  assert.match(e2.message, /pre-read/);
});

test('a file path may contain characters that look like template syntax', () => {
  const s = scope({ files: { 'a}}b.md': 'odd' } });
  assert.equal(resolveTemplate('{{ file "a}}b.md" }}', s), 'odd');
  assert.deepEqual(filesIn('{{ file "a}}b.md" }}'), ['a}}b.md']);
});

// ---- dates -----------------------------------------------------------------

function day(iso: string, tz = NY): { today: unknown; tomorrow: unknown; now: unknown } {
  const s = scope({ now: new Date(iso), timeZone: tz });
  return {
    today: resolveTemplate('{{ today }}', s),
    tomorrow: resolveTemplate('{{ tomorrow }}', s),
    now: resolveTemplate('{{ now }}', s),
  };
}

test('today/tomorrow follow the zone, not UTC: already the next day in UTC, not in New York', () => {
  // 04:30Z on Mar 8 is 23:30 EST on Mar 7.
  const r = day('2026-03-08T04:30:00Z');
  assert.equal(r.today, '2026-03-07');
  assert.equal(r.tomorrow, '2026-03-08');
  assert.equal(r.now, '2026-03-07T23:30:00-05:00');
  // and the mirror: a zone ahead of UTC is already tomorrow there
  const a = day('2026-06-30T13:00:00Z', 'Pacific/Auckland');
  assert.equal(a.today, '2026-07-01');
  assert.equal(a.now, '2026-07-01T01:00:00+12:00');
});

test('spring forward (2026-03-08 in New York): offsets change, days stay whole', () => {
  const before = day('2026-03-08T06:30:00Z'); // 01:30 EST
  assert.equal(before.now, '2026-03-08T01:30:00-05:00');
  assert.equal(before.today, '2026-03-08');
  assert.equal(before.tomorrow, '2026-03-09');
  const after = day('2026-03-08T07:30:00Z'); // 03:30 EDT, the 02:xx hour never existed
  assert.equal(after.now, '2026-03-08T03:30:00-04:00');
  assert.equal(after.tomorrow, '2026-03-09');
  const late = day('2026-03-09T03:59:00Z'); // 23:59 EDT still Mar 8
  assert.equal(late.today, '2026-03-08');
  assert.equal(late.tomorrow, '2026-03-09');
});

test('fall back (2026-11-01 in New York): the repeated hour and the 25-hour day', () => {
  const first = day('2026-11-01T05:30:00Z'); // 01:30 EDT
  assert.equal(first.now, '2026-11-01T01:30:00-04:00');
  const second = day('2026-11-01T06:30:00Z'); // 01:30 EST
  assert.equal(second.now, '2026-11-01T01:30:00-05:00');
  assert.equal(second.today, '2026-11-01');
  const evening = day('2026-11-02T03:30:00Z'); // 22:30 EST Nov 1
  assert.equal(evening.today, '2026-11-01');
  assert.equal(evening.tomorrow, '2026-11-02');
  const eve = day('2026-11-01T03:59:00Z'); // 23:59 EDT Oct 31
  assert.equal(eve.today, '2026-10-31');
  assert.equal(eve.tomorrow, '2026-11-01');
});

test('tomorrow rolls over month, year and a leap day', () => {
  assert.equal(day('2026-12-31T17:00:00Z').tomorrow, '2027-01-01');
  assert.equal(day('2028-02-28T17:00:00Z').tomorrow, '2028-02-29');
  assert.equal(day('2027-02-28T17:00:00Z').tomorrow, '2027-03-01');
});

test('today and now take no path segments and appear inside text', () => {
  const s = scope();
  assert.equal(resolveTemplate('Brief for {{ today }} (made {{ now }})', s), 'Brief for 2026-06-15 (made 2026-06-15T12:45:30-04:00)');
  assert.match(refused('{{ today.x }}').message, /today/);
  assert.match(refused('{{ now[0] }}').message, /now/);
});

test('an invalid time zone is refused with its name', () => {
  assert.match(refused('{{ today }}', scope({ timeZone: 'Mars/Olympus' })).message, /Mars\/Olympus/);
});

test('date filter: instants convert to the zone, date-only strings do not shift', () => {
  const fmt = '{{ trigger.at | date "EEEE, MMMM dd yyyy HH:mm" }}';
  assert.equal(resolveTemplate(fmt, scope({ trigger: { at: '2026-03-08T15:00:00Z' } })), 'Sunday, March 08 2026 11:00');
  assert.equal(resolveTemplate(fmt, scope({ trigger: { at: '2026-03-08T15:00:00+02:00' } })), 'Sunday, March 08 2026 09:00');
  // date-only is a calendar date: midnight UTC would be Mar 7 evening in New York
  assert.equal(resolveTemplate(fmt, scope({ trigger: { at: '2026-03-08' } })), 'Sunday, March 08 2026 00:00');
  // offset-less datetime is wall time in the zone
  assert.equal(resolveTemplate(fmt, scope({ trigger: { at: '2026-03-08T09:15:00' } })), 'Sunday, March 08 2026 09:15');
  // a Date is an instant: 02:00Z on Mar 9 is 22:00 EDT on Mar 8
  assert.equal(resolveTemplate('{{ trigger.at | date "dd/MM yyyy HH:mm" }}', scope({ trigger: { at: new Date('2026-03-09T02:00:00Z') } })), '08/03 2026 22:00');
  assert.equal(resolveTemplate('{{ today | date "MMMM" }}', scope()), 'June');
});

test('date filter refuses non-dates and impossible dates', () => {
  assert.match(refused('{{ trigger.subject | date "yyyy" }}').message, /date/);
  assert.match(refused('{{ read-inbox.count | date "yyyy" }}').message, /date/);
  assert.match(refused('{{ trigger.at | date "yyyy" }}', scope({ trigger: { at: '2026-02-30' } })).message, /2026-02-30/);
});

// ---- filters ---------------------------------------------------------------

test('json, lines, join, first, last, length', () => {
  const s = scope();
  assert.equal(resolveTemplate('{{ trigger.from | json }}', s), JSON.stringify({ name: 'Ann', addr: 'ann@x.io' }, null, 2));
  assert.equal(resolveTemplate('{{ trigger.tags | lines }}', s), 'a\nb');
  assert.equal(resolveTemplate('{{ nums | join "-" }}', s), '10-20-30');
  assert.equal(resolveTemplate('{{ nums | first }}', s), 10);
  assert.equal(resolveTemplate('{{ nums | last }}', s), 30);
  assert.equal(resolveTemplate('{{ nums | length }}', s), 3);
  assert.equal(resolveTemplate('{{ plain | length }}', s), 9);
  assert.equal(resolveTemplate('{{ read-inbox.emails | length }}', s), 2);
});

test('upper, lower, trim, and filters chain left to right', () => {
  const s = scope({ trigger: { t: '  MiXed  ' } });
  assert.equal(resolveTemplate('{{ trigger.t | trim }}', s), 'MiXed');
  assert.equal(resolveTemplate('{{ trigger.t | trim | upper }}', s), 'MIXED');
  assert.equal(resolveTemplate('{{ trigger.t | lower | trim | length }}', s), 5);
  assert.equal(resolveTemplate('{{ nums | join "," | upper }}', scope()), '10,20,30');
  assert.equal(Number(resolveTemplate('{{ read-inbox.emails | json | length }}', scope())) > 10, true);
});

test('join separators may contain escapes, pipes and braces inside the quotes', () => {
  const s = scope();
  assert.equal(resolveTemplate('{{ nums | join " | " }}', s), '10 | 20 | 30');
  assert.equal(resolveTemplate('{{ nums | join "\\"" }}', s), '10"20"30');
  assert.equal(resolveTemplate('{{ nums | join "}}" }}', s), '10}}20}}30');
});

test('unknown filter, wrong arity and wrong input types are refused, naming the filter', () => {
  assert.match(refused('{{ plain | shout }}').message, /unknown filter "shout"/);
  assert.match(refused('{{ nums | join }}').message, /join/);
  assert.match(refused('{{ nums | first "x" }}').message, /first/);
  assert.match(refused('{{ plain | join "," }}').message, /join/);
  assert.match(refused('{{ nums | upper }}').message, /upper/);
  assert.match(refused('{{ trigger.from | length }}').message, /length/);
  assert.match(refused('{{ trigger.subject | first }}').message, /first/);
  assert.match(refused('{{ nums | date "yyyy" }}').message, /date/);
});

test('first and last of an empty array count as missing', () => {
  const s = scope({ nodes: { empty: [] } });
  assert.match(refused('{{ empty | first }}', s).message, /empty/);
  assert.equal(resolveTemplate('{{ empty | last }}', s, 'undefined'), undefined);
});

// ---- missing values --------------------------------------------------------

test('a missing key names the reference, the failing segment and the keys that exist', () => {
  const e = refused('Hi {{ trigger.from.nmae }}!');
  assert.match(e.message, /\{\{ trigger\.from\.nmae \}\}/);
  assert.match(e.message, /nmae/);
  assert.match(e.message, /name, addr/);
});

test('a missing node names the nodes that do have output', () => {
  const e = refused('{{ read-inbx.emails }}');
  assert.match(e.message, /read-inbx/);
  assert.match(e.message, /read-inbox/);
  assert.match(e.message, /plain/);
});

test('index out of range, index on an object, name on an array, segment on a scalar', () => {
  assert.match(refused('{{ nums[3] }}').message, /\[3\].*length 3|length 3.*\[3\]/);
  assert.match(refused('{{ trigger.from[0] }}').message, /\[0\]/);
  assert.match(refused('{{ nums.first }}').message, /first/);
  assert.match(refused('{{ plain.length }}').message, /string/);
  assert.match(refused('{{ nothing.x }}').message, /null/);
});

test('the key list is capped at ten with a count of the rest', () => {
  const big: Record<string, number> = {};
  for (let i = 0; i < 25; i++) big['k' + String(i)] = i;
  const e = refused('{{ trigger.zzz }}', scope({ trigger: big }));
  assert.match(e.message, /k9\b/);
  assert.doesNotMatch(e.message, /k10\b/);
  assert.match(e.message, /15 more/);
});

test("missing: 'undefined' returns undefined for exact references only", () => {
  const s = scope();
  assert.equal(resolveTemplate('{{ trigger.nope }}', s, 'undefined'), undefined);
  assert.equal(resolveTemplate('{{ ghost.x[4] }}', s, 'undefined'), undefined);
  assert.equal(resolveTemplate('{{ trigger.nope | upper }}', s, 'undefined'), undefined);
  assert.equal(resolveTemplate('{{ trigger.subject }}', s, 'undefined'), 'Hello');
  // interpolation still refuses: a blank inside prose is never wanted
  assert.match(refused('a {{ trigger.nope }}', s, 'undefined').message, /nope/);
  // and undefined mode does not soften a bad filter or a missing scope
  assert.match(refused('{{ trigger.subject | shout }}', s, 'undefined').message, /shout/);
  assert.match(refused('{{ item }}', s, 'undefined').message, /item/);
});

// ---- syntax ----------------------------------------------------------------

test('unbalanced braces, empty references and stray tokens are refused', () => {
  assert.match(refused('hello {{ trigger.subject').message, /unterminated|unbalanced/i);
  assert.match(refused('{{ trigger.subject } }').message, /unterminated|unbalanced/i);
  assert.match(refused('{{ }}').message, /empty/i);
  assert.match(refused('{{ trigger.subject extra }}').message, /extra/);
  assert.match(refused('{{ trigger..subject }}').message, /\./);
  assert.match(refused('{{ nums[ ] }}').message, /\[/);
  assert.match(refused('{{ nums[-1] }}').message, /-/);
  assert.match(refused('{{ trigger.subject | }}').message, /filter/);
  assert.match(refused('{{ trigger.subject | join "x }}').message, /unterminated|string/i);
  assert.match(refused('{{ a + b }}').message, /\+/);
  assert.match(refused('{{ file }}').message, /file/);
  assert.match(refused('{{ file notes }}').message, /file/);
  assert.match(refused('{{ previous }}').message, /previous/);
});

test('there is no expression language: calls, arithmetic and code never run', () => {
  const s = scope();
  for (const t of ['{{ process.exit(1) }}', '{{ trigger.subject.constructor }}', '{{ 1 + 1 }}', '{{ (1) }}', '{{ trigger["subject"] }}', '{{ `x` }}']) {
    refused(t, s);
  }
  // prototype members are not keys
  assert.match(refused('{{ trigger.constructor }}', s).message, /constructor/);
  assert.match(refused('{{ trigger.subject.length }}', s).message, /string/);
  assert.match(refused('{{ toString }}', s).message, /toString/);
});

// ---- resolveValue ----------------------------------------------------------

test('resolveValue walks objects and arrays, resolves strings, passes everything else', () => {
  const s = scope();
  const out = resolveValue(
    {
      to: '{{ trigger.from.addr }}',
      subject: 'Re: {{ trigger.subject }}',
      list: ['{{ nums }}', 5, true, null, { deep: '{{ read-inbox.count }}' }],
      n: 3,
    },
    s,
  );
  assert.deepEqual(out, {
    to: 'ann@x.io',
    subject: 'Re: Hello',
    list: [[10, 20, 30], 5, true, null, { deep: 2 }],
    n: 3,
  });
  assert.equal(resolveValue(42, s), 42);
  assert.equal(resolveValue(null, s), null);
  assert.equal(resolveValue(undefined, s), undefined);
});

test('resolveValue does not mutate its input and threads the missing mode', () => {
  const s = scope();
  const input = { a: ['{{ trigger.nope }}'] };
  const copy = structuredClone(input);
  assert.deepEqual(resolveValue(input, s, 'undefined'), { a: [undefined] });
  assert.deepEqual(input, copy);
  assert.throws(() => resolveValue(input, s), TemplateError);
});

// ---- static analysis -------------------------------------------------------

test('referencesIn lists every reference with its root, node id, path and file', () => {
  const refs = referencesIn({
    a: 'x {{ trigger.from.name }} y {{ read-inbox.emails[0].subject | upper }}',
    b: ['{{ previous.read-inbox.count }}', { c: '{{ item.id }}' }],
    d: '{{ today }}{{ tomorrow }}{{ now }}',
    e: '{{ run.folder }} {{ automation.folder }} {{ file "a/b.md" }}',
    f: 12,
  });
  assert.deepEqual(refs, [
    { root: 'trigger', path: ['from', 'name'] },
    { root: 'node', nodeId: 'read-inbox', path: ['emails', 0, 'subject'] },
    { root: 'previous', nodeId: 'read-inbox', path: ['count'] },
    { root: 'item', path: ['id'] },
    { root: 'today', path: [] },
    { root: 'tomorrow', path: [] },
    { root: 'now', path: [] },
    { root: 'run', path: ['folder'] },
    { root: 'automation', path: ['folder'] },
    { root: 'file', path: [], file: 'a/b.md' },
  ]);
});

test('referencesIn reports a reserved root even when a node is named the same, so the loader can refuse it', () => {
  // `item` here means the loop item, never a node called item: the collision is
  // visible only because the reference is reported as the reserved root.
  const refs = referencesIn('{{ item.subject }}');
  assert.equal(refs.length, 1);
  assert.equal(refs[0]?.root, 'item');
  assert.equal(refs[0]?.nodeId, undefined);
  assert.ok(RESERVED_ROOTS.includes(refs[0]?.root ?? ''));
  const plain = referencesIn('{{ item-list.x }}');
  assert.equal(plain[0]?.root, 'node');
  assert.equal(plain[0]?.nodeId, 'item-list');
  assert.ok(!RESERVED_ROOTS.includes(plain[0]?.nodeId ?? 'trigger'));
});

test('referencesIn refuses bad syntax and unknown filters statically', () => {
  assert.throws(() => referencesIn('{{ a | shout }}'), TemplateError);
  assert.throws(() => referencesIn({ x: ['{{ a'] }), TemplateError);
  assert.deepEqual(referencesIn('no refs here'), []);
  assert.deepEqual(referencesIn(null), []);
});

test('filesIn returns every file path, in order, across strings, arrays and objects', () => {
  assert.deepEqual(
    filesIn({ a: '{{ file "one.md" }} and {{ file "two.md" | upper }}', b: [{ c: '{{ file "one.md" }}' }], d: 'x' }),
    ['one.md', 'two.md', 'one.md'],
  );
  assert.deepEqual(filesIn('none'), []);
});

test('RESERVED_ROOTS lists exactly the documented names', () => {
  assert.deepEqual([...RESERVED_ROOTS].sort(), ['account', 'automation', 'file', 'item', 'now', 'previous', 'run', 'today', 'tomorrow', 'trigger']);
});
