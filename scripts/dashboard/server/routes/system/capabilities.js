/**
 * /api/capabilities -- the HTTP face of the capability registry
 * (docs/plans/2026-09-28-chat-capabilities.md 6.2). Every rule lives in
 * `lib/capabilities/index.js`; this file maps its CapabilityError statuses
 * (400 unknown/invalid, 404 unknown card, 409 not pending, 4xx/502 action failure).
 */
import { Router } from 'express';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';

export default function capabilitiesRouter({ registry } = {}) {
  if (!registry) throw new Error('capabilitiesRouter requires a registry');
  const router = Router();

  const handle = (action, fn) => withErrorHandler(action, async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      handleServiceError(res, err);
    }
  });

  router.get('/', handle('list capabilities', (req, res) => {
    res.json(registry.list());
  }));

  router.post('/invoke', handle('invoke capability', async (req, res) => {
    const { capability, action, params, origin, caller } = req.body || {};
    res.json(await registry.invoke({ capability, action, params, origin, caller }));
  }));

  router.get('/cards/:cardId', handle('read capability card', (req, res) => {
    res.json(registry.getCard(req.params.cardId));
  }));

  router.post('/cards/:cardId/confirm', handle('confirm capability card', async (req, res) => {
    res.json(await registry.confirm(req.params.cardId));
  }));

  router.post('/cards/:cardId/cancel', handle('cancel capability card', (req, res) => {
    res.json(registry.cancel(req.params.cardId));
  }));

  router.post('/cards/:cardId/started', handle('record capability card start', (req, res) => {
    res.json(registry.started(req.params.cardId, (req.body || {}).jobId));
  }));

  return router;
}
