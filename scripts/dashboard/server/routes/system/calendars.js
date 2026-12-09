/**
 * Calendar integration routes -- Google Calendar layers + sync.
 */

import { Router } from 'express';

/**
 * @param {import('../../lib/calendar-service.js').CalendarService} calendarService
 */
export default function calendarsRouter(calendarService) {
  const router = Router();

  // GET /config -- return calendars config
  router.get('/config', (_req, res) => {
    try {
      res.json(calendarService.getConfig());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /config -- update calendars config
  router.put('/config', (req, res) => {
    try {
      calendarService.saveConfig(req.body);

      // Handle auto-sync toggle
      if (req.body.autoSyncEnabled) {
        const intervalMs = (req.body.defaultSyncIntervalMinutes || 15) * 60 * 1000;
        calendarService.startAutoSync(intervalMs);
      } else {
        calendarService.stopAutoSync();
      }

      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // GET /accounts -- list authorized Google accounts
  router.get('/accounts', async (_req, res) => {
    try {
      const accounts = await calendarService.listAccounts();
      res.json(accounts);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /google/:account/calendars -- list calendars for a Google account
  router.get('/google/:account/calendars', async (req, res) => {
    try {
      const calendars = await calendarService.listGoogleCalendars(req.params.account);
      res.json(calendars);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /events -- fetch events for all enabled Google layers in range
  router.get('/events', async (req, res) => {
    try {
      const { timeMin, timeMax } = req.query;
      const config = calendarService.getConfig();
      const googleLayers = config.layers.filter(l => l.type === 'google' && l.visible);
      const allEvents = [];

      for (const layer of googleLayers) {
        const events = await calendarService.fetchGoogleEvents(
          layer.account, layer.calendarId, timeMin, timeMax
        );
        allEvents.push(...events.map(e => ({
          ...e,
          layerId: layer.id,
          account: layer.account,
          calendarId: layer.calendarId,
        })));
      }

      res.json(allEvents);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /events -- create event on Google Calendar
  router.post('/events', async (req, res) => {
    try {
      const { account, calendarId, ...eventData } = req.body;
      if (!account || !calendarId) {
        return res.status(400).json({ error: 'account and calendarId are required' });
      }
      const result = await calendarService.createGoogleEvent(account, calendarId, eventData);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /events/:eventId -- update Google Calendar event
  router.put('/events/:eventId', async (req, res) => {
    try {
      const { account, calendarId, ...eventData } = req.body;
      if (!account || !calendarId) {
        return res.status(400).json({ error: 'account and calendarId are required' });
      }
      const result = await calendarService.updateGoogleEvent(account, calendarId, req.params.eventId, eventData);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE /events/:eventId -- delete Google Calendar event
  router.delete('/events/:eventId', async (req, res) => {
    try {
      const { account, calendarId } = req.query;
      if (!account || !calendarId) {
        return res.status(400).json({ error: 'account and calendarId query params required' });
      }
      const result = await calendarService.deleteGoogleEvent(account, calendarId, req.params.eventId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /sync -- force-sync all enabled layers (bypass cache)
  router.post('/sync', async (req, res) => {
    try {
      const { timeMin, timeMax } = req.body;
      const now = new Date();
      const effectiveMin = timeMin || new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const effectiveMax = timeMax || new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const events = await calendarService.syncAll(effectiveMin, effectiveMax);
      res.json({ synced: events.length, events });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
