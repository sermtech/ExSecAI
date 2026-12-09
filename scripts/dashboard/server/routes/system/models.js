import { Router } from 'express';
import {
  getAllModels,
  getAvailableModels,
  refreshModelCatalog,
} from '../../../../core/model-catalog.js';
import { withErrorHandler } from '../../lib/route-helpers.js';

/**
 * GET  /api/models          -- returns only models with auth configured (default)
 * GET  /api/models?all=true -- returns all known models regardless of auth
 * POST /api/models/refresh  -- rebuild the registry against the world as it is now
 *
 * The refresh exists because a provider can discover its models over the
 * network when extensions load, so the registry holds whatever roster existed
 * at boot (for the hub, the extension's last-known-good cache if the hub was
 * down -- see `core/model-catalog.js#refreshModelCatalog`). It answers
 * with the post-rebuild counts rather than a bare ok, so the caller can see
 * that something actually changed.
 *
 * @param {string} projectRoot
 * @param {object} [deps] - injected for tests; production passes nothing
 * @returns {Router}
 */
export default function modelsRouter(projectRoot, {
  getAll = getAllModels,
  getAvailable = getAvailableModels,
  refresh = refreshModelCatalog,
} = {}) {
  const router = Router();

  router.get('/', (req, res) => {
    const models = req.query.all === 'true' ? getAll() : getAvailable();
    res.json({ models });
  });

  router.post('/refresh', withErrorHandler('refresh models', async (_req, res) => {
    res.json(await refresh(projectRoot));
  }));

  return router;
}
