/**
 * A new chat's random Bible verse (docs/plans/2026-10-29-chat-empty-state-verses.md).
 *
 * A verse is picked uniformly over the chosen books' verses (the chapter is
 * weighted by its verse count from the generated table in bible-books.js), then
 * extended to the end of its sentence. Chapters come from the Free Use Bible API
 * (bible.helloao.org, no key) the FIRST time one is needed and are kept under the
 * cache dir (`<DATA_ROOT>/CONFIG/.bible-cache/<translation>/<BOOK>/<chapter>.json`),
 * so after one use a chapter never leaves the machine again and works offline.
 * Pure except createVerseSource, whose fetch, rng and directory are injectable.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteAsync } from '../../../core/file-ops.js';
import { BIBLE_BOOKS, BIBLE_TRANSLATIONS } from './bible-books.js';

const API = 'https://bible.helloao.org/api';
const MAX_VERSES = 3;
// Sentence end: . ! or ? optionally followed by closing quotes or brackets.
const SENTENCE_END = /[.!?]["'’”)\]]*$/;

const NT_START = BIBLE_BOOKS.findIndex((b) => b.code === 'MAT');

/** Book presets for Settings, first = the default. One definition; the client reads them from /api/verses/catalog. */
export const VERSE_PRESETS = [
  { id: 'proverbs-ecclesiastes', label: 'Proverbs and Ecclesiastes', books: ['PRO', 'ECC'] },
  { id: 'wisdom', label: 'Wisdom books', books: ['JOB', 'PSA', 'PRO', 'ECC', 'SNG'] },
  { id: 'psalms-proverbs', label: 'Psalms and Proverbs', books: ['PSA', 'PRO'] },
  { id: 'gospels', label: 'Gospels', books: ['MAT', 'MRK', 'LUK', 'JHN'] },
  { id: 'new-testament', label: 'New Testament', books: BIBLE_BOOKS.slice(NT_START).map((b) => b.code) },
  { id: 'whole-bible', label: 'Whole Bible', books: BIBLE_BOOKS.map((b) => b.code) },
];

/** A bad request (unknown book or translation, no books): the route answers 400. */
export class VerseInputError extends Error {}

const BOOK_BY_CODE = new Map(BIBLE_BOOKS.map((b) => [b.code, b]));
const TRANSLATION_BY_ID = new Map(BIBLE_TRANSLATIONS.map((t) => [t.id, t]));

/** The message for a bad `{books, translation}`, or null. Shared with the settings validator. */
export function verseInputError(books, translation) {
  if (!Array.isArray(books) || books.length === 0) return 'choose at least one book';
  const unknown = books.filter((b) => !BOOK_BY_CODE.has(b));
  if (unknown.length) return `unknown book ${unknown.join(', ')}`;
  if (new Set(books).size !== books.length) return 'a book is listed twice';
  if (!TRANSLATION_BY_ID.has(translation)) return `unknown translation ${translation}`;
  return null;
}

/** One chapter of the chosen books, weighted by its verse count, so every verse is equally likely. */
export function pickChapter(books, rng = Math.random) {
  const chapters = books.flatMap((code) => BOOK_BY_CODE.get(code).chapters.map((verses, i) => ({ book: code, chapter: i + 1, verses })));
  const total = chapters.reduce((n, c) => n + c.verses, 0);
  let r = rng() * total;
  for (const c of chapters) {
    if (r < c.verses) return { book: c.book, chapter: c.chapter };
    r -= c.verses;
  }
  const last = chapters[chapters.length - 1];
  return { book: last.book, chapter: last.chapter };
}

/** The API's chapter JSON -> `[{number, text}]`: strings and `{text}` kept, footnote markers and headings dropped. */
export function chapterVerses(apiChapter) {
  return apiChapter.chapter.content
    .filter((item) => item.type === 'verse')
    .map((item) => ({
      number: item.number,
      text: item.content
        .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
    .filter((v) => v.text);
}

/** From verses[start], add following verses until one ends a sentence, at most MAX_VERSES, never past the chapter. */
export function extendToSentence(verses, start) {
  let end = start;
  while (!SENTENCE_END.test(verses[end].text) && end - start + 1 < MAX_VERSES && end + 1 < verses.length) end += 1;
  return {
    first: verses[start].number,
    last: verses[end].number,
    text: verses.slice(start, end + 1).map((v) => v.text).join(' '),
  };
}

/**
 * @param {{cacheDir: string, fetchImpl?: typeof fetch, rng?: () => number}} deps
 */
export function createVerseSource({ cacheDir, fetchImpl = fetch, rng = Math.random }) {
  async function loadChapter(translation, book, chapter) {
    const file = path.join(cacheDir, translation, book, `${chapter}.json`);
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const url = `${API}/${translation}/${book}/${chapter}.json`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`bible.helloao.org answered ${res.status} for ${translation} ${book} ${chapter}`);
    const verses = chapterVerses(await res.json());
    if (verses.length === 0) throw new Error(`bible.helloao.org returned no verses for ${translation} ${book} ${chapter}`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Flushed write then rename, so a crash never leaves a half-written chapter to be read as cached.
    await atomicWriteAsync(file, JSON.stringify(verses));
    return verses;
  }

  return {
    /** @returns {Promise<{text: string, reference: string, translation: string}>} */
    async random({ books, translation }) {
      const bad = verseInputError(books, translation);
      if (bad) throw new VerseInputError(bad);
      const { book, chapter } = pickChapter(books, rng);
      const verses = await loadChapter(translation, book, chapter);
      const v = extendToSentence(verses, Math.floor(rng() * verses.length));
      const range = v.first === v.last ? `${v.first}` : `${v.first}-${v.last}`;
      return {
        text: v.text,
        reference: `${BOOK_BY_CODE.get(book).name} ${chapter}:${range}`,
        translation: TRANSLATION_BY_ID.get(translation).short,
      };
    },
  };
}
