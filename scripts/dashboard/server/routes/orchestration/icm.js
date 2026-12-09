import { Router } from 'express';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';

/**
 * /api/icm -- ICM flows and runs. Every answer comes from `lib/icm-cli.js`,
 * which spawns the skill's `icm.py`; nothing here reads or writes an ICM file.
 * The POSTs spawn `edit`, `write-section`, `refresh`, `new-flow` (`/flows`), `copy-step` and
 * `promote-section` (`/promote`), `delete-flow` and `rename-flow` (`/delete-flow`, `/rename-flow`); all but `edit`, `section` and `refresh` write the skill repo and need `shared: true`; `GET /refs` lists what uses a flow (read-only): 409 conflict (new sha
 * in `current`), 422 invalid or refused (errors in `current`), 500 config error.
 * A section write into the skill repo (a kit FLOW.md or a library piece) needs
 * `shared: true` in the body (`icm-cli.js` refuses it otherwise).
 *
 * @param {ReturnType<typeof import('../../lib/icm-cli.js').createIcmCli>} cli
 */
export default function icmRouter(cli) {
  const router = Router();

  /** Wrap a handler so a ServiceError (bad path 400, CLI failure 502) answers with its status. */
  const handle = (action, fn) => withErrorHandler(action, async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      handleServiceError(res, err);
    }
  });

  router.get('/flows', handle('list ICM flows', () => cli.listFlows()));
  router.get('/inspect', handle('inspect ICM flow', (req) => cli.inspect(req.query.path)));
  router.get('/library', handle('list ICM library', () => cli.library()));
  router.get('/refs', handle('list ICM flow references', (req) => cli.refs({ slug: req.query.slug })));
  router.get('/file', handle('read ICM file', async (req) => ({ text: await cli.readText(req.query.path) })));

  router.post('/edit', handle('edit ICM flow', (req) => cli.edit(req.body ?? {})));
  router.post('/section', handle('write ICM section', (req) => cli.writeSection(req.body ?? {})));
  router.post('/refresh', handle('refresh ICM run', (req) => cli.refresh(req.body ?? {})));
  router.post('/flows', handle('create ICM flow', (req) => cli.newFlow(req.body ?? {})));
  router.post('/copy-step', handle('copy ICM step', (req) => cli.copyStep(req.body ?? {})));
  router.post('/promote', handle('promote ICM section', (req) => cli.promote(req.body ?? {})));
  router.post('/delete-flow', handle('delete ICM flow', (req) => cli.deleteFlow(req.body ?? {})));
  router.post('/rename-flow', handle('rename ICM flow', (req) => cli.renameFlow(req.body ?? {})));

  return router;
}
