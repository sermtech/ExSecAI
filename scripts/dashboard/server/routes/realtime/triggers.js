import { Router } from 'express';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';

/**
 * Trigger routes split into two routers by auth posture:
 *
 *   triggersHookRouter (PUBLIC -- mount BEFORE dashboard Basic Auth):
 *     POST /api/triggers/hook/:token  - PUSH source. External services (Stripe,
 *       GitHub, a Gmail Pub/Sub push subscription, ...) POST here to fire a
 *       `Trigger: webhook` task instantly. The token IS the only credential, so
 *       this endpoint must NOT sit behind the dashboard's Basic Auth (external
 *       callers don't have those creds) -- mirrors the /hooks router.
 *
 *   triggersRouter (PROTECTED -- mount AFTER Basic Auth):
 *     GET  /api/triggers/status         - registry + state (token is masked)
 *     GET  /api/triggers/status/stream  - SSE snapshot on change
 *     POST /api/triggers/reload         - rescan task files for triggers
 */

export function triggersHookRouter(daemon) {
  const router = Router();
  router.post('/:token', (req, res) => {
    const result = daemon.fireByToken(req.params.token, req.body ?? {});
    if (!result.ok) {
      const code = result.reason === 'unknown-token' ? 404 : 409;
      return res.status(code).json(result);
    }
    res.json(result);
  });
  return router;
}

export default function triggersRouter(daemon) {
  const router = Router();

  router.get('/status', (req, res) => {
    res.json(daemon.getStatus());
  });

  router.get('/status/stream', (req, res) => {
    setupSnapshotSSE(req, res, {
      watch: daemon.events,
      event: 'change',
      compute: () => daemon.getStatus(),
    });
  });

  router.post('/reload', async (req, res) => {
    try {
      // Async and serialized with every other runtime reload (trigger-daemon.js).
      await daemon.reloadAllAsync();
      res.json({ ok: true, ...daemon.getStatus() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  return router;
}
