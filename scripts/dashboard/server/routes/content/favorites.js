/**
 * Favorites REST API -- read/write the ordered pinned quick-launch list at
 * CONFIG/favorites.json via the core favorites store. Thin: validation and
 * not-found conditions come from the store and translate to 400/404.
 */
import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { addFavorite, updateFavorite, removeFavorite, reorderFavorites, listFavorites } from '../../../../core/favorites.js';

export default function favoritesRouter(configDir) {
  const router = Router();

  router.get('/', withErrorHandler('list favorites', (req, res) => {
    res.json(listFavorites(configDir));
  }));

  router.post('/', withErrorHandler('create favorite', (req, res) => {
    try {
      res.status(201).json(addFavorite(configDir, req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  router.put('/order', withErrorHandler('reorder favorites', (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids)) {
      res.status(400).json({ error: 'ids must be an array' });
      return;
    }
    try {
      res.json(reorderFavorites(configDir, ids));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  router.patch('/:id', withErrorHandler('update favorite', (req, res) => {
    try {
      res.json(updateFavorite(configDir, req.params.id, req.body));
    } catch (err) {
      const code = /not found/i.test(err.message) ? 404 : 400;
      res.status(code).json({ error: err.message });
    }
  }));

  router.delete('/:id', withErrorHandler('remove favorite', (req, res) => {
    try {
      res.json(removeFavorite(configDir, req.params.id));
    } catch (err) {
      const code = /not found/i.test(err.message) ? 404 : 400;
      res.status(code).json({ error: err.message });
    }
  }));

  return router;
}
