/**
 * `graphPlaceholders`: every CHANGE-ME value still sitting in a node's settings.
 * Pure, so the plan printer, the JSON plan and the panels all read one answer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { graphPlaceholders } from '../src/graph/placeholders.ts';
import type { Graph } from '../src/graph/schema.ts';

const graph = (nodes: Graph['nodes']): Graph => ({ id: 'g', label: 'g', nodes, edges: [] });

test('finds a CHANGE-ME string at the top level, nested in objects and in arrays, naming node, label and setting path', () => {
  const found = graphPlaceholders(graph([
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'settings', kind: 'step', label: 'The settings', config: { calendarId: 'CHANGE-ME-CALENDAR-ID', days: 3 } },
    { id: 'deep', kind: 'step', label: 'deep', config: { a: { b: ['fine', 'pick CHANGE-ME first'] } } },
  ]));
  assert.deepEqual(found, [
    { node: 'settings', label: 'The settings', setting: 'calendarId', value: 'CHANGE-ME-CALENDAR-ID' },
    { node: 'deep', label: 'deep', setting: 'a.b[1]', value: 'pick CHANGE-ME first' },
  ]);
});

test('a comparison inside a `conditions` setting is a guard, not a placeholder', () => {
  const found = graphPlaceholders(graph([
    { id: 'ok', kind: 'step', label: 'ok', type: 'guard', config: { conditions: [{ left: '{{ s.id }}', op: 'notContains', right: 'CHANGE-ME' }], message: 'still a placeholder' } },
  ]));
  assert.deepEqual(found, []);
});

test('a graph with no placeholder answers an empty list, and a node with no config is skipped', () => {
  assert.deepEqual(graphPlaceholders(graph([{ id: 'a', kind: 'step', label: 'a' }, { id: 'b', kind: 'step', label: 'b', config: { x: 'ready' } }])), []);
});
