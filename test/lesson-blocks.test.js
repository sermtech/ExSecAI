// ATDD (RED): per-kind lesson block validation, placement, trust, context table.
// Target: scripts/dashboard/server/lib/lesson-blocks.js (does not exist yet).
// The block model IS the shipped Lesson View design (logic.ts BlockKind minus 'title').
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  validateBlock, placeBlock, resolveTrust, blockContextTable, BLOCK_KINDS,
} from '../scripts/dashboard/server/lib/lesson-blocks.js';

test('BLOCK_KINDS covers the 11 design kinds (no title)', () => {
  const expected = ['paragraph', 'heading', 'callout', 'list', 'keyterms',
    'image', 'video', 'widget', 'quiz', 'flashcard', 'embed'];
  for (const k of expected) assert.ok(BLOCK_KINDS.has(k), `missing kind ${k}`);
  assert.ok(!BLOCK_KINDS.has('title'), 'title is not a block kind');
});

test('validateBlock rejects a non-object and an unknown kind', () => {
  assert.equal(validateBlock(null).ok, false);
  assert.equal(validateBlock({ kind: 'nope' }).ok, false);
});

test('paragraph/heading/callout require non-empty text', () => {
  assert.equal(validateBlock({ kind: 'paragraph', text: 'hi' }).ok, true);
  assert.equal(validateBlock({ kind: 'paragraph', text: '' }).ok, false);
  assert.equal(validateBlock({ kind: 'heading', text: 'H' }).ok, true);
  assert.equal(validateBlock({ kind: 'callout', text: 'C', label: 'TL;DR' }).ok, true);
  assert.equal(validateBlock({ kind: 'callout' }).ok, false);
});

test('list requires a non-empty array of non-empty strings', () => {
  assert.equal(validateBlock({ kind: 'list', items: ['a', 'b'] }).ok, true);
  assert.equal(validateBlock({ kind: 'list', items: [] }).ok, false);
  assert.equal(validateBlock({ kind: 'list', items: ['a', ''] }).ok, false);
  assert.equal(validateBlock({ kind: 'list', items: 'a' }).ok, false);
});

test('keyterms requires a non-empty terms array of {term,def}', () => {
  assert.equal(validateBlock({ kind: 'keyterms', terms: [{ term: 'T', def: 'D' }] }).ok, true);
  assert.equal(validateBlock({ kind: 'keyterms', terms: [] }).ok, false);
  assert.equal(validateBlock({ kind: 'keyterms', terms: [{ term: 'T' }] }).ok, false);
});

test('image and video accept all-optional media fields', () => {
  assert.equal(validateBlock({ kind: 'image' }).ok, true);
  assert.equal(validateBlock({ kind: 'image', src: 'x.png', alt: 'a', caption: 'c' }).ok, true);
  assert.equal(validateBlock({ kind: 'video', title: 'v', duration: '4:12' }).ok, true);
  assert.equal(validateBlock({ kind: 'image', caption: 5 }).ok, false);
});

test('quiz requires a question and >=2 options', () => {
  const good = { kind: 'quiz', question: 'Q?', options: [{ text: 'a', correct: true }, { text: 'b' }] };
  assert.equal(validateBlock(good).ok, true);
  assert.equal(validateBlock({ kind: 'quiz', question: 'Q?', options: [{ text: 'a' }] }).ok, false);
  assert.equal(validateBlock({ kind: 'quiz', options: [{ text: 'a' }, { text: 'b' }] }).ok, false);
});

test('flashcard requires front and back', () => {
  assert.equal(validateBlock({ kind: 'flashcard', front: 'F', back: 'B' }).ok, true);
  assert.equal(validateBlock({ kind: 'flashcard', front: 'F' }).ok, false);
});

test('widget requires html and enforces size caps and trust', () => {
  assert.equal(validateBlock({ kind: 'widget', html: '<h1>hi</h1>' }).ok, true);
  assert.equal(validateBlock({ kind: 'widget', html: '' }).ok, false);
  assert.equal(validateBlock({ kind: 'widget', html: '<b>x</b>', css: 5 }).ok, false);
  assert.equal(validateBlock({ kind: 'widget', html: 'x'.repeat(100001) }).ok, false);
  assert.equal(validateBlock({ kind: 'widget', html: 'x', trust: 'nope' }).ok, false);
  assert.equal(validateBlock({ kind: 'widget', html: 'x', trust: 'untrusted' }).ok, true);
});

test('embed accepts a url OR inline html/css/js, with trust + size caps', () => {
  assert.equal(validateBlock({ kind: 'embed', url: 'https://cboe.com', title: 'CBOE' }).ok, true);
  assert.equal(validateBlock({ kind: 'embed', html: '<iframe src="x"></iframe>', css: 'a{}', js: 'void 0' }).ok, true);
  assert.equal(validateBlock({ kind: 'embed', url: 'javascript:alert(1)' }).ok, false);
  assert.equal(validateBlock({ kind: 'embed' }).ok, false, 'neither url nor html');
  assert.equal(validateBlock({ kind: 'embed', html: '' }).ok, false, 'empty html is not content');
  assert.equal(validateBlock({ kind: 'embed', html: 'x', trust: 'nope' }).ok, false);
  assert.equal(validateBlock({ kind: 'embed', html: 'x'.repeat(100001) }).ok, false);
  assert.equal(validateBlock({ kind: 'embed', html: '<b>x</b>', css: 5 }).ok, false);
});

test('placeBlock assigns a b- id, preserves fields, resolves widget trust + state', () => {
  const p = placeBlock({}, { kind: 'paragraph', text: 'hi' });
  assert.match(p.id, /^b-/);
  assert.equal(p.text, 'hi');
  const w = placeBlock({ trust: 'untrusted' }, { kind: 'widget', html: '<b>x</b>' });
  assert.equal(w.trust, 'untrusted');
  assert.deepEqual(w.state, {});
  const keep = placeBlock({}, { id: 'b-fixed', kind: 'heading', text: 'H' });
  assert.equal(keep.id, 'b-fixed');
});

test('resolveTrust: block > lesson > default trusted', () => {
  assert.equal(resolveTrust('untrusted', 'trusted'), 'untrusted');
  assert.equal(resolveTrust(undefined, 'untrusted'), 'untrusted');
  assert.equal(resolveTrust(undefined, undefined), 'trusted');
});

test('blockContextTable lists every block id with a header', () => {
  const lesson = { blocks: [
    { id: 'b-1', kind: 'paragraph', text: 'the quick brown fox jumps' },
    { id: 'b-2', kind: 'quiz', question: 'What?', options: [{ text: 'a' }, { text: 'b' }] },
  ] };
  const table = blockContextTable(lesson);
  assert.match(table, /Current Lesson Blocks/);
  assert.match(table, /b-1\|paragraph/);
  assert.match(table, /b-2\|quiz/);
});
