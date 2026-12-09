import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseTerminalNumber, numberTerminals, terminalByNumber, terminalCountLine,
} from '../scripts/core/voice-terminal-number.js';

// The route's own key function: a workspace id, or 'general' for none.
const keyOf = (r) => r.workspaceId ?? 'general';

const rows = [
  { id: 'a', alive: true, workspaceId: null },
  { id: 'b', alive: true, workspaceId: 'w1' },
  { id: 'c', alive: false, workspaceId: null },
  { id: 'd', alive: true, workspaceId: null },
  { id: 'e', alive: true, workspaceId: 'w1' },
];

test('parseTerminalNumber: words, digits, terminal and number prefixes', () => {
  assert.strictEqual(parseTerminalNumber('terminal two'), 2);
  assert.strictEqual(parseTerminalNumber('number three'), 3);
  assert.strictEqual(parseTerminalNumber('terminal number four'), 4);
  assert.strictEqual(parseTerminalNumber('2'), 2);
  assert.strictEqual(parseTerminalNumber('two'), 2);
  assert.strictEqual(parseTerminalNumber('  Two '), 2);
});

test('parseTerminalNumber: a name is not a number', () => {
  assert.strictEqual(parseTerminalNumber('build'), null);
  assert.strictEqual(parseTerminalNumber('terminal build'), null);
  assert.strictEqual(parseTerminalNumber('two things'), null);
  assert.strictEqual(parseTerminalNumber(''), null);
  assert.strictEqual(parseTerminalNumber(undefined), null);
  assert.strictEqual(parseTerminalNumber('constructor'), null);
});

test('numberTerminals skips stopped terminals and other projects, in order', () => {
  assert.deepStrictEqual(numberTerminals(rows, 'general', keyOf), [
    { id: 'a', number: 1 },
    { id: 'd', number: 2 },
  ]);
  assert.deepStrictEqual(numberTerminals(rows, 'w1', keyOf), [
    { id: 'b', number: 1 },
    { id: 'e', number: 2 },
  ]);
  assert.deepStrictEqual(numberTerminals(rows, 'nope', keyOf), []);
});

test('terminalByNumber: a hit and out of range', () => {
  assert.deepStrictEqual(terminalByNumber(rows, 'general', 2, keyOf), { id: 'd', number: 2 });
  assert.deepStrictEqual(terminalByNumber(rows, 'general', 3, keyOf), { error: 'out_of_range', count: 2 });
  assert.deepStrictEqual(terminalByNumber(rows, 'general', 0, keyOf), { error: 'out_of_range', count: 2 });
  assert.deepStrictEqual(terminalByNumber(rows, 'nope', 1, keyOf), { error: 'out_of_range', count: 0 });
});

test('terminalCountLine: none, one, many', () => {
  assert.strictEqual(terminalCountLine(5, 2), 'There is no terminal 5. This project has terminals 1 to 2.');
  assert.strictEqual(terminalCountLine(5, 1), 'There is no terminal 5. This project has 1 terminal.');
  assert.strictEqual(terminalCountLine(1, 0), 'There is no terminal 1. This project has no terminals.');
});
