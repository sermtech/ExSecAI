/**
 * /api/home -- the Home "Today" page (docs/plans/2026-10-28-home-today.md).
 * Every rule lives in lib/home-service.js; this maps it to HTTP:
 * 400 = HomeInputError (bad input), 502 = a write the upstream refused
 * (google-all, the manager CLI). The snapshot is also pushed on the `home`
 * stream topic, so the page rarely calls GET.
 */
import { Router } from 'express';
import { HomeInputError } from '../../lib/home-service.js';

export default function homeRouter({ homeService }) {
  if (!homeService) throw new Error('homeRouter needs homeService');
  const router = Router();

  const fail = (res, err) => res.status(err instanceof HomeInputError ? 400 : 502).json({ error: err.message });

  router.get('/', async (_req, res) => {
    try {
      res.json(await homeService.snapshot());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 202 at once: the read can take a while, and its progress and result arrive
  // on the `home` topic (google.refreshing, then the new asOf times).
  router.post('/refresh', (_req, res) => {
    homeService.refresh().catch((err) => console.error('[home] refresh failed:', err.message));
    res.status(202).json({ refreshing: true });
  });

  router.post('/tasks', async (req, res) => {
    try { res.json({ task: await homeService.createTask(req.body) }); } catch (err) { fail(res, err); }
  });

  router.patch('/tasks/:id', async (req, res) => {
    try { res.json({ task: await homeService.patchTask(req.params.id, req.body) }); } catch (err) { fail(res, err); }
  });

  router.post('/todos', async (req, res) => {
    try {
      await homeService.addTodo(req.body?.text);
      res.json({ todos: (await homeService.snapshot()).todos });
    } catch (err) { fail(res, err); }
  });

  router.patch('/todos', async (req, res) => {
    try {
      await homeService.patchTodo(req.body);
      res.json({ todos: (await homeService.snapshot()).todos });
    } catch (err) { fail(res, err); }
  });

  return router;
}
