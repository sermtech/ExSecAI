import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { AskError } from '../../lib/telegram-ask-service.js';

/** Under Node's default request timeouts, with room to spare. */
export const MAX_WAIT_SECONDS = 55;

/**
 * Telegram approval-button asks, mounted at `/api/channels/telegram/asks`
 * (plan docs/plans/2026-10-02-telegram-approval-buttons.md).
 *
 * The one door for every ask caller: the `telegram_ask` agent tools, the automation
 * `ask` capability and the `/telegram` skill, all of which may run in a process that
 * holds no bot. There is deliberately NO route that answers an ask -- dashboard auth
 * is disabled, so a browser answer route would let anyone on the LAN or tailnet
 * approve on the owner's behalf. Only a Telegram tap answers.
 *
 * @param {{ getTelegramAsks: () => (ReturnType<import('../../lib/telegram-ask-service.js').createTelegramAskService>|null) }} deps
 *   LAZY: the service is built after the Telegram bot, after the routes are mounted.
 * @returns {import('express').Router}
 */
export default function telegramAsksRouter({ getTelegramAsks }) {
  const router = Router();

  function refuse(res, err) {
    if (err instanceof AskError) {
      return res.status(err.statusCode).json({ error: err.message, reason: err.reason });
    }
    throw err;
  }

  function service(res) {
    const svc = getTelegramAsks();
    if (!svc) {
      res.status(503).json({ error: 'Telegram asks are not wired on this server', reason: 'telegram-disabled' });
      return null;
    }
    return svc;
  }

  // Whether taps can arrive here. The skill uses it to choose its route ONCE.
  router.get('/route', (req, res) => {
    const svc = getTelegramAsks();
    res.json({ polling: !!svc && svc.isPolling() });
  });

  router.get('/', withErrorHandler('list telegram asks', (req, res) => {
    const svc = service(res);
    if (!svc) return;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json({ asks: svc.list({ status }) });
  }));

  router.post('/', withErrorHandler('create telegram ask', async (req, res) => {
    const svc = service(res);
    if (!svc) return;
    try {
      const { created, ask } = await svc.ask(req.body);
      res.status(created ? 201 : 200).json({ ask });
    } catch (err) {
      refuse(res, err);
    }
  }));

  // Long poll: returns as soon as the ask leaves 'pending', or after waitSeconds.
  router.get('/:id', withErrorHandler('get telegram ask', async (req, res) => {
    const svc = service(res);
    if (!svc) return;
    let waitSeconds = 0;
    if (req.query.waitSeconds !== undefined) {
      waitSeconds = Number(req.query.waitSeconds);
      if (!Number.isInteger(waitSeconds) || waitSeconds < 0) {
        return res.status(400).json({ error: 'waitSeconds must be a non-negative integer' });
      }
      waitSeconds = Math.min(waitSeconds, MAX_WAIT_SECONDS);
    }
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    const ask = await svc.waitFor(req.params.id, waitSeconds * 1000, ac.signal);
    if (res.writableEnded || res.destroyed) return;
    if (!ask) return res.status(404).json({ error: `no ask ${req.params.id}`, reason: 'unknown' });
    res.json({ ask, waitSeconds });
  }));

  router.delete('/:id', withErrorHandler('cancel telegram ask', async (req, res) => {
    const svc = service(res);
    if (!svc) return;
    try {
      res.json({ ask: await svc.cancel(req.params.id) });
    } catch (err) {
      refuse(res, err);
    }
  }));

  return router;
}
