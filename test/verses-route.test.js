/**
 * GET /api/verses/random and /api/verses/catalog (routes/content/verses.js), and
 * the `chat_verses` settings key. Spec docs/plans/2026-10-29-chat-empty-state-verses.md.
 * No network: the route is given a fake verse source.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import versesRouter from '../scripts/dashboard/server/routes/content/verses.js';
import { createVerseSource, VerseInputError } from '../scripts/dashboard/server/lib/bible-verses.js';
import { validateSettings, DEFAULT_SETTINGS } from '../scripts/dashboard/server/routes/system/settings.js';

async function withServer(source, fn) {
  const app = express();
  app.use('/api/verses', versesRouter(source, { log: () => {} }));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test('random: passes books and translation through and answers the verse', async () => {
  const seen = [];
  const source = { random: async (q) => { seen.push(q); return { text: 'Trust in the LORD.', reference: 'Proverbs 3:5', translation: 'BSB' }; } };
  await withServer(source, async (base) => {
    const res = await fetch(`${base}/api/verses/random?books=PRO,ECC&translation=BSB`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { text: 'Trust in the LORD.', reference: 'Proverbs 3:5', translation: 'BSB' });
    assert.deepEqual(seen, [{ books: ['PRO', 'ECC'], translation: 'BSB' }]);
  });
});

test('random: a bad request is 400 with the reason, through the real source', async () => {
  const source = createVerseSource({ cacheDir: 'unused', fetchImpl: async () => { throw new Error('no network in tests'); } });
  await withServer(source, async (base) => {
    for (const q of ['books=XYZ&translation=BSB', 'books=&translation=BSB', 'books=PRO&translation=NIV', 'translation=BSB']) {
      const res = await fetch(`${base}/api/verses/random?${q}`);
      assert.equal(res.status, 400, q);
      assert.ok((await res.json()).error, q);
    }
  });
});

test('random: an upstream failure is 502, not 500 and not 400', async () => {
  const source = { random: async () => { throw new Error('bible.helloao.org answered 503'); } };
  await withServer(source, async (base) => {
    const res = await fetch(`${base}/api/verses/random?books=PRO&translation=BSB`);
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /503/);
  });
});

test('catalog: the books, translations and presets from the one server definition', async () => {
  await withServer({ random: async () => { throw new VerseInputError('unused'); } }, async (base) => {
    const body = await (await fetch(`${base}/api/verses/catalog`)).json();
    assert.equal(body.books.length, 66);
    assert.deepEqual(Object.keys(body.books[0]).sort(), ['code', 'name']);
    assert.ok(body.translations.some((t) => t.id === 'BSB' && t.label));
    assert.deepEqual(body.presets[0].books, ['PRO', 'ECC']);
  });
});

test('chat_verses: on by default with Proverbs and Ecclesiastes in the BSB', () => {
  assert.deepEqual(DEFAULT_SETTINGS.chat_verses, { enabled: true, books: ['PRO', 'ECC'], translation: 'BSB' });
  assert.equal(validateSettings({ chat_verses: DEFAULT_SETTINGS.chat_verses }), null);
});

test('chat_verses: the validator refuses a bad shape, book, list or translation', () => {
  const ok = { enabled: true, books: ['PRO'], translation: 'BSB' };
  assert.equal(validateSettings({ chat_verses: ok }), null);
  for (const bad of [
    null, [], 'on',
    { ...ok, enabled: 'yes' },
    { ...ok, books: [] },
    { ...ok, books: ['PRO', 'PRO'] },
    { ...ok, books: ['XYZ'] },
    { ...ok, translation: 'NIV' },
    { enabled: true, books: ['PRO'] },
  ]) {
    assert.ok(validateSettings({ chat_verses: bad }), JSON.stringify(bad));
  }
});
