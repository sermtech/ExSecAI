/**
 * `show_ui` (docs/plans/2026-10-08-generative-ui.md 4.2-4.3): the ONE component library
 * definition (`scripts/core/ui-library.js`) built server-side with lang-core, and the tool
 * that refuses any program the renderer would not draw exactly as written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { defineComponent, createLibrary } from '@openuidev/lang-core';
import { buildUiLibrary, UI_COMPONENT_NAMES, UI_ROOT } from '../scripts/core/ui-library.js';
import { createShowUiTool } from '../scripts/dashboard/server/lib/show-ui-tool.js';
import { extractUiBlocks, ACTIVITY_CAPS } from '../scripts/core/agent-activity.js';

const GOOD = `root = Stack([c])
c = Card("Inbox", [s, t, b])
s = Stat("Unread", "12", "+3", "warn")
t = Table(["From", "Subject"], [["Ana", "Budget"], ["Bob", 2]])
b = BarChart(["Mon", "Tue"], [{name: "Mail", values: [3, 5]}])`;

const run = (input, id = 'call-1') => createShowUiTool().execute(id, input);

test('the library declares every component and the root, with no renderers on the server', () => {
  const lib = buildUiLibrary({ z, defineComponent, createLibrary });
  assert.deepEqual(Object.keys(lib.components).sort(), [...UI_COMPONENT_NAMES].sort());
  assert.equal(lib.root, UI_ROOT);
  for (const name of UI_COMPONENT_NAMES) assert.equal(lib.components[name].component, null, name);
});

test('the tool description carries the grammar for every component', () => {
  const { description, name } = createShowUiTool();
  assert.equal(name, 'show_ui');
  for (const c of UI_COMPONENT_NAMES) assert.match(description, new RegExp(`\\b${c}\\(`), c);
  assert.doesNotMatch(description, /ENTIRE response must be/, 'the full-response preamble is not ours');
  // The per-turn RICH UI block (core/rich-ui.js) is the switch: no block, no call.
  assert.match(description, /ONLY when .*RICH UI/s);
});

test('a valid program returns a note plus an envelope the activity reducer can read', async () => {
  const res = await run({ title: 'Inbox today', source: GOOD });
  const text = res.content[0].text;
  assert.match(text, /stand on its own/);
  assert.deepEqual(extractUiBlocks(text), [{ v: 1, id: 'ui-call-1', title: 'Inbox today', source: GOOD }]);
});

test('a FileCard (a data-root file, owner 2026-11-01) is accepted at the root and inside a Card', async () => {
  const source = `root = Stack([f, c])
f = FileCard("DOWNLOADS/report.pdf", "Q3 report")
c = Card("Files", [g])
g = FileCard("UPLOADS/photo.png")`;
  const res = await run({ title: 'Files', source });
  assert.equal(extractUiBlocks(res.content[0].text).length, 1);
});

test('an unknown component is refused with the parser\'s own hint', async () => {
  await assert.rejects(run({ title: 'x', source: 'root = Stack([f])\nf = Foo("a")' }),
    /Unknown component "Foo".*Available components/s);
});

test('an orphaned statement is refused (the renderer would silently drop it)', async () => {
  await assert.rejects(run({ title: 'x', source: 'root = Stack([a])\na = Text("hi")\nb = Text("lost")' }),
    /not reachable from root: b/);
});

test('an unresolved reference is refused', async () => {
  await assert.rejects(run({ title: 'x', source: 'root = Stack([a, missing])\na = Text("hi")' }),
    /never defined: missing/);
});

test('a missing required prop is refused', async () => {
  await assert.rejects(run({ title: 'x', source: 'root = Stack([s])\ns = Stat("only a label")' }),
    /missing-required|required/i);
});

test('a program without a Stack root is refused', async () => {
  await assert.rejects(run({ title: 'x', source: 'a = Text("hi")' }), /root/i);
});

test('a blank title is refused', async () => {
  await assert.rejects(run({ title: '  ', source: GOOD }), /title/);
});

test('a result past the activity output cap is refused, naming the limit', async () => {
  const rows = Array.from({ length: 900 }, (_, i) => `["row ${i}", "${'x'.repeat(10)}"]`).join(', ');
  const source = `root = Stack([t])\nt = Table(["A", "B"], [${rows}])`;
  await assert.rejects(run({ title: 'big', source }), new RegExp(String(ACTIVITY_CAPS.outputChars)));
});
