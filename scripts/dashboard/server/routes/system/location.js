import { Router } from 'express';
import fsp from 'fs/promises';
import path from 'path';
import { atomicWriteAsync, readAdvancedSettings } from '../../../../core/file-ops.js';
import { reverseGeocode as defaultGeocode } from '../../../../core/places.js';

/**
 * The phone's latest position, saved for scheduled prompts.
 *
 * A chat turn already carries a reading, but a scheduled task has no client to
 * ask. The dashboard tab posts here every few minutes while location sharing is
 * on and the tab is visible; this stores ONLY the latest reading, with its
 * receive time, so a reader can judge its age (GET returns `age_seconds`).
 * Gated by the same `location_enabled` setting as the per-turn path.
 */
export const LAST_LOCATION_FILE = 'last-location.json';

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export default function locationRouter({ projectRoot, memoryDir, reverseGeocode = defaultGeocode }) {
  const router = Router();
  const file = path.join(memoryDir, LAST_LOCATION_FILE);

  router.post('/', async (req, res) => {
    if (!readAdvancedSettings(projectRoot).location_enabled) {
      return res.status(403).json({ error: 'location sharing is off' });
    }
    const { latitude, longitude, accuracy } = req.body && typeof req.body === 'object' ? req.body : {};
    if (!finite(latitude) || latitude < -90 || latitude > 90) {
      return res.status(400).json({ error: 'latitude must be a finite number in -90..90' });
    }
    if (!finite(longitude) || longitude < -180 || longitude > 180) {
      return res.status(400).json({ error: 'longitude must be a finite number in -180..180' });
    }
    if (!finite(accuracy) || accuracy < 0) {
      return res.status(400).json({ error: 'accuracy must be a finite number >= 0' });
    }

    // Best-effort, as in the chat path: a missing street name must not lose the fix.
    let place = null;
    try {
      place = (await reverseGeocode(latitude, longitude, { accuracyM: accuracy })) || null;
    } catch (err) {
      console.warn('[Location] reverse geocode failed:', err.message);
    }

    const record = { latitude, longitude, accuracy, place, received_at: new Date().toISOString() };
    try {
      await fsp.mkdir(memoryDir, { recursive: true });
      await atomicWriteAsync(file, JSON.stringify(record, null, 2));
    } catch (err) {
      console.error('[Location] save failed:', err.message);
      return res.status(500).json({ error: `could not save location: ${err.message}` });
    }
    res.json({ ok: true, ...record });
  });

  router.get('/', async (req, res) => {
    let raw;
    try {
      raw = await fsp.readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'no location saved yet' });
      return res.status(500).json({ error: `could not read location: ${err.message}` });
    }
    let record;
    try {
      record = JSON.parse(raw);
    } catch (err) {
      return res.status(500).json({ error: `saved location is corrupt: ${err.message}` });
    }
    const age = Math.max(0, Math.round((Date.now() - Date.parse(record.received_at)) / 1000));
    res.json({ ...record, age_seconds: age });
  });

  return router;
}
