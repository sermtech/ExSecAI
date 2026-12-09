import { Router } from 'express';
import { validateFilePath } from '../../lib/path-security.js';

/**
 * REST API for channel-agnostic outbound notifications.
 *
 * Endpoints:
 *   GET  /api/notifications/channels  -- list available notification channels
 *   POST /api/notifications/send      -- send a message or file to a channel
 *
 * @param {string} projectRoot - Absolute path to project root
 * @returns {import('express').Router}
 */
export default function notificationsRouter(projectRoot) {
  const router = Router();

  // GET /api/notifications/channels -- list available channels
  router.get('/channels', (req, res) => {
    const ns = req.app.locals.notificationService;
    if (!ns) return res.json({ channels: [] });
    res.json({ channels: ns.getAvailableChannels() });
  });

  // POST /api/notifications/send -- send message or file to a channel
  router.post('/send', async (req, res) => {
    const ns = req.app.locals.notificationService;
    if (!ns || !ns.isEnabled()) {
      return res.status(503).json({ error: 'No notification channels available' });
    }

    const { channel, chatId, message, filePath, caption } = req.body;

    if (!message && !filePath) {
      return res.status(400).json({ error: 'message or filePath is required' });
    }

    // Path security for file sends
    let resolvedFilePath = null;
    if (filePath) {
      try {
        const validated = validateFilePath(projectRoot, filePath);
        resolvedFilePath = validated.absolute;
      } catch (err) {
        return res.status(400).json({ error: 'Invalid file path: ' + err.message });
      }
    }

    try {
      await ns.send(
        channel || null,
        chatId || null,
        { message, filePath: resolvedFilePath || undefined, caption }
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  return router;
}
