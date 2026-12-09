/**
 * A new chat's random Bible verse (lib/bible-verses.js): the weighted pick, the
 * chapter text, the sentence extension, the fetch-once cache, and the input and
 * upstream failures. No network: fetch is injected. Spec
 * docs/plans/2026-10-29-chat-empty-state-verses.md.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  pickChapter, chapterVerses, extendToSentence, createVerseSource, VerseInputError, VERSE_PRESETS,
} from '../scripts/dashboard/server/lib/bible-verses.js';
import { BIBLE_BOOKS, BIBLE_TRANSLATIONS } from '../scripts/dashboard/server/lib/bible-books.js';

/** Seeded LCG so a pick is reproducible. */
function seeded(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}

// Captured shape of real API answers (2026-10-29): strings, {text, poem}, footnote
// markers {noteId}, and non-verse items (headings, line breaks).
const PRO3 = {
  chapter: {
    number: 3,
    content: [
      { type: 'heading', content: ['Trust in the LORD'] },
      { type: 'verse', number: 5, content: [{ text: 'Trust in the LORD with all your heart,', poem: 1 }, { text: 'and lean not on your own understanding;', poem: 2 }] },
      { type: 'line_break' },
      { type: 'verse', number: 6, content: [{ text: 'in all your ways acknowledge Him,', poem: 1 }, { noteId: 3 }, { text: 'and He will make your paths straight.', poem: 2 }] },
      { type: 'verse', number: 7, content: ['Be not wise in your own eyes;'] },
    ],
  },
};

test('chapterVerses keeps the verse text: strings and {text}, footnote markers and headings dropped', () => {
  assert.deepEqual(chapterVerses(PRO3), [
    { number: 5, text: 'Trust in the LORD with all your heart, and lean not on your own understanding;' },
    { number: 6, text: 'in all your ways acknowledge Him, and He will make your paths straight.' },
    { number: 7, text: 'Be not wise in your own eyes;' },
  ]);
});

test('extendToSentence adds verses until one ends a sentence, at most 3', () => {
  const v = chapterVerses(PRO3);
  assert.deepEqual(extendToSentence(v, 0), { first: 5, last: 6, text: v[0].text + ' ' + v[1].text });
  assert.deepEqual(extendToSentence(v, 1), { first: 6, last: 6, text: v[1].text });
  // The chapter ends mid-sentence: stop at the last verse, never past it.
  assert.equal(extendToSentence(v, 2).last, 7);
  const run = [1, 2, 3, 4, 5].map((n) => ({ number: n, text: `part ${n},` }));
  assert.equal(extendToSentence(run, 0).last, 3, 'capped at 3 verses');
  // A closing quote after the stop still ends the sentence.
  assert.equal(extendToSentence([{ number: 1, text: 'He said, "Go."' }, { number: 2, text: 'x.' }], 0).last, 1);
});

test('pickChapter only picks the chosen books, weighted by verses, and reaches every chapter', () => {
  // ONE generator for the whole run: the first draw of an LCG seeded 0..N is close
  // to linear in the seed, which is not a uniform sample (measured: 87% Proverbs).
  const rng = seeded(42);
  const hits = new Map();
  for (let i = 0; i < 4000; i++) {
    const c = pickChapter(['PRO', 'ECC'], rng);
    assert.ok(c.book === 'PRO' || c.book === 'ECC');
    hits.set(`${c.book} ${c.chapter}`, (hits.get(`${c.book} ${c.chapter}`) ?? 0) + 1);
  }
  assert.equal(hits.size, 31 + 12, 'every chapter of both books');
  // Proverbs has 915 verses and Ecclesiastes 222: Proverbs is picked about 80% of the time.
  const pro = [...hits].filter(([k]) => k.startsWith('PRO')).reduce((n, [, c]) => n + c, 0);
  assert.ok(pro / 4000 > 0.75 && pro / 4000 < 0.86, `Proverbs share ${pro / 4000}`);
});

function fakeFetch(answer = PRO3) {
  const calls = [];
  const impl = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => answer }; };
  return { impl, calls };
}

async function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'bible-cache-'));
}

test('random() fetches a chapter once, caches it on disk, and then never calls out', async () => {
  const dir = await tmpDir();
  const f = fakeFetch();
  const src = createVerseSource({ cacheDir: dir, fetchImpl: f.impl, rng: () => 0 });
  const a = await src.random({ books: ['PRO'], translation: 'BSB' });
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0], /^https:\/\/bible\.helloao\.org\/api\/BSB\/PRO\/1\.json$/);
  assert.deepEqual(Object.keys(a).sort(), ['reference', 'text', 'translation']);
  assert.equal(a.translation, 'BSB');
  assert.match(a.reference, /^Proverbs 1:\d+(-\d+)?$/);
  const cached = await fs.readdir(path.join(dir, 'BSB', 'PRO'));
  assert.deepEqual(cached, ['1.json']);
  // A second source on the same dir (a restart) reads the disk, not the network.
  const g = fakeFetch();
  await createVerseSource({ cacheDir: dir, fetchImpl: g.impl, rng: () => 0 }).random({ books: ['PRO'], translation: 'BSB' });
  assert.equal(g.calls.length, 0);
  await fs.rm(dir, { recursive: true });
});

test('random() refuses unknown books, an empty list and unknown translations', async () => {
  const src = createVerseSource({ cacheDir: await tmpDir(), fetchImpl: fakeFetch().impl });
  await assert.rejects(src.random({ books: ['XYZ'], translation: 'BSB' }), VerseInputError);
  await assert.rejects(src.random({ books: [], translation: 'BSB' }), VerseInputError);
  await assert.rejects(src.random({ books: ['PRO'], translation: 'NIV' }), VerseInputError);
});

test('an upstream failure throws (not a VerseInputError) and caches nothing', async () => {
  const dir = await tmpDir();
  const src = createVerseSource({ cacheDir: dir, fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }), rng: () => 0 });
  await assert.rejects(src.random({ books: ['PRO'], translation: 'BSB' }), (e) => !(e instanceof VerseInputError) && /503/.test(e.message));
  await assert.rejects(fs.readdir(path.join(dir, 'BSB', 'PRO')));
  await fs.rm(dir, { recursive: true });
});

test('the presets name only real books, and the default preset is Proverbs + Ecclesiastes', () => {
  const codes = new Set(BIBLE_BOOKS.map((b) => b.code));
  for (const p of VERSE_PRESETS) for (const b of p.books) assert.ok(codes.has(b), `${p.id}: ${b}`);
  assert.deepEqual(VERSE_PRESETS[0].books, ['PRO', 'ECC']);
  assert.equal(BIBLE_BOOKS.length, 66);
  assert.ok(BIBLE_TRANSLATIONS.some((t) => t.id === 'BSB'));
});
