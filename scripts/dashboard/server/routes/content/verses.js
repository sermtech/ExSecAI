/**
 * Bible verses for a new chat's empty state
 * (docs/plans/2026-10-29-chat-empty-state-verses.md).
 *
 *   GET /random?books=PRO,ECC&translation=BSB -> { text, reference, translation }
 *       400 for an unknown book or translation or no books; 502 when the chapter
 *       could not be fetched (the client then shows no verse -- decoration, not a
 *       feature that fails loudly -- and the server log has the reason).
 *   GET /catalog -> { books: [{code, name}], translations, presets }, the one
 *       definition the Settings section and the chat menu read.
 */
import { Router } from 'express';
import { BIBLE_BOOKS, BIBLE_TRANSLATIONS } from '../../lib/bible-books.js';
import { VERSE_PRESETS, VerseInputError } from '../../lib/bible-verses.js';
import { logError } from '../../lib/log-error.js';

/**
 * @param {{ random: (q: {books: string[], translation: string}) => Promise<{text: string, reference: string, translation: string}> }} source
 * @param {{ log?: (...args: unknown[]) => void }} [opts] - injectable so tests never write the live error log
 */
export default function versesRouter(source, { log = logError } = {}) {
  const router = Router();

  router.get('/random', async (req, res) => {
    const books = typeof req.query.books === 'string' && req.query.books ? req.query.books.split(',') : [];
    const translation = typeof req.query.translation === 'string' ? req.query.translation : '';
    try {
      res.json(await source.random({ books, translation }));
    } catch (err) {
      if (err instanceof VerseInputError) return res.status(400).json({ error: err.message });
      log('[verses] random verse failed:', err);
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/catalog', (req, res) => {
    res.json({
      books: BIBLE_BOOKS.map(({ code, name }) => ({ code, name })),
      translations: BIBLE_TRANSLATIONS,
      presets: VERSE_PRESETS,
    });
  });

  return router;
}
