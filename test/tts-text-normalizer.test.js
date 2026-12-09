import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTextForTts } from '../scripts/dashboard/server/lib/tts-text-normalizer.js';

test('strips markdown emphasis and heading markers', () => {
  const input = '## **Important** update';
  assert.equal(normalizeTextForTts(input), 'Important update');
});

test('simplifies markdown links to visible link text', () => {
  const input = 'Read [the guide](https://example.com/docs) now.';
  assert.equal(normalizeTextForTts(input), 'Read the guide now.');
});

test('removes arrow-like symbols and formatting bullets', () => {
  const input = '* First step → next action => final result';
  assert.equal(normalizeTextForTts(input), 'First step, next action, final result');
});

test('removes backticks but preserves readable code text', () => {
  const input = 'Run `npm run build` before deploy.';
  assert.equal(normalizeTextForTts(input), 'Run npm run build before deploy.');
});

test('replaces raw urls with link placeholder', () => {
  const input = 'Open https://example.com/path?x=1 for details';
  assert.equal(normalizeTextForTts(input), 'Open link for details');
});

test('collapses repeated whitespace and punctuation clutter', () => {
  const input = 'Hello   ***   world   >>>   now';
  assert.equal(normalizeTextForTts(input), 'Hello world now');
});

test('removes fenced code block contents entirely', () => {
  const input = 'Before code ```const x = 1;\nconsole.log(x);``` after code';
  assert.equal(normalizeTextForTts(input), 'Before code after code');
});

test('turns markdown table pipes into readable pauses', () => {
  const input = '| Name | Value |\n| Foo | $500 |';
  assert.equal(normalizeTextForTts(input), 'Name, Value, Foo, $500');
});

test('preserves meaningful tokens like money, percentages, C++, and C#', () => {
  const input = 'Budget is $500, success is 80%, compare C++ with C#.';
  assert.equal(normalizeTextForTts(input), 'Budget is $500, success is 80%, compare C++ with C#.');
});

test('strips common emoji from spoken text', () => {
  const input = 'Great job 🎉 — all set ✅';
  assert.equal(normalizeTextForTts(input), 'Great job — all set');
});

test('converts ampersand to and in natural text', () => {
  const input = 'Research & development';
  assert.equal(normalizeTextForTts(input), 'Research and development');
});

test('normalizes slash phrases like and/or and yes/no', () => {
  const input = 'Choose and/or yes/no later.';
  assert.equal(normalizeTextForTts(input), 'Choose and or yes or no later.');
});
