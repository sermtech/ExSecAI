/**
 * Google Calendar service -- spawn-per-request pattern.
 * Each Google Calendar operation spawns google_cli.py via uv.
 * In-memory cache with file backup reduces CLI calls.
 */

import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { atomicWrite } from '../../../core/file-ops.js';

const CLI_TIMEOUT_MS = 30_000; // 30s per CLI call

export class CalendarService {
  /**
   * @param {string} configDir  - path to CONFIG/
   * @param {string} skillDir   - path to .pi/skills/google-all/
   */
  constructor(configDir, skillDir) {
    this._configDir = configDir;
    this._skillDir = skillDir;
    this._configPath = path.join(configDir, 'calendars-config.json');
    this._cacheDir = path.join(configDir, '.calendar-cache');
    /** @type {Map<string, { lastSync: number, events: Array }>} */
    this._cache = new Map();
    this._autoSyncTimer = null;
  }

  // -----------------------------------------------------------------------
  // Config
  // -----------------------------------------------------------------------

  getConfig() {
    try {
      return JSON.parse(fs.readFileSync(this._configPath, 'utf8'));
    } catch {
      const defaultConfig = {
        layers: [{
          id: 'exsecai-tasks',
          type: 'internal',
          label: 'ExSecAI Tasks',
          color: '#6366f1',
          visible: true,
        }],
        autoSyncEnabled: false,
        defaultSyncIntervalMinutes: 15,
      };
      atomicWrite(this._configPath, JSON.stringify(defaultConfig, null, 2));
      return defaultConfig;
    }
  }

  saveConfig(config) {
    if (!config || !Array.isArray(config.layers)) {
      throw new Error('Invalid config: layers array required');
    }
    atomicWrite(this._configPath, JSON.stringify(config, null, 2));
  }

  // -----------------------------------------------------------------------
  // Google account/calendar discovery
  // -----------------------------------------------------------------------

  async listAccounts() {
    const result = await this._spawnCli(['list-accounts']);
    return result.accounts || [];
  }

  async listGoogleCalendars(account) {
    const result = await this._spawnCli(['calendar-calendars', '--account', account]);
    return result.calendars || [];
  }

  // -----------------------------------------------------------------------
  // Google events (with cache)
  // -----------------------------------------------------------------------

  async fetchGoogleEvents(account, calendarId, timeMin, timeMax) {
    const cacheKey = `${account}::${calendarId}`;
    const cached = this._getCached(cacheKey);
    if (cached) return cached;

    const args = [
      'calendar-list',
      '--account', account,
      '--calendar-id', calendarId,
      '--max-results', '200',
    ];
    if (timeMin) args.push('--time-min', timeMin);
    if (timeMax) args.push('--time-max', timeMax);

    const result = await this._spawnCli(args);
    const events = result.events || [];
    this._setCache(cacheKey, events);
    return events;
  }

  async createGoogleEvent(account, calendarId, eventData) {
    const args = [
      'calendar-create',
      '--account', account,
      '--calendar-id', calendarId,
      '--summary', eventData.summary,
      '--start', eventData.start,
      '--end', eventData.end,
    ];
    if (eventData.description) args.push('--description', eventData.description);
    if (eventData.location) args.push('--location', eventData.location);
    if (eventData.timezone) args.push('--timezone', eventData.timezone);

    const result = await this._spawnCli(args);
    // Invalidate cache for this calendar
    this._cache.delete(`${account}::${calendarId}`);
    this._deleteCacheFile(account, calendarId);
    return result;
  }

  async updateGoogleEvent(account, calendarId, eventId, eventData) {
    const args = [
      'calendar-update',
      '--account', account,
      '--calendar-id', calendarId,
      '--event-id', eventId,
    ];
    if (eventData.summary) args.push('--summary', eventData.summary);
    if (eventData.start) args.push('--start', eventData.start);
    if (eventData.end) args.push('--end', eventData.end);
    if (eventData.description != null) args.push('--description', eventData.description);
    if (eventData.location != null) args.push('--location', eventData.location);
    if (eventData.timezone) args.push('--timezone', eventData.timezone);

    const result = await this._spawnCli(args);
    // Invalidate cache
    this._cache.delete(`${account}::${calendarId}`);
    this._deleteCacheFile(account, calendarId);
    return result;
  }

  async deleteGoogleEvent(account, calendarId, eventId) {
    const result = await this._spawnCli([
      'calendar-delete',
      '--account', account,
      '--calendar-id', calendarId,
      '--event-id', eventId,
    ]);
    // Invalidate cache
    this._cache.delete(`${account}::${calendarId}`);
    this._deleteCacheFile(account, calendarId);
    return result;
  }

  // -----------------------------------------------------------------------
  // Bulk sync
  // -----------------------------------------------------------------------

  async syncAll(timeMin, timeMax) {
    const config = this.getConfig();
    const googleLayers = config.layers.filter(l => l.type === 'google' && l.visible);
    const allEvents = [];

    for (const layer of googleLayers) {
      // Clear cache to force fresh fetch
      this._cache.delete(`${layer.account}::${layer.calendarId}`);
      this._deleteCacheFile(layer.account, layer.calendarId);

      const events = await this.fetchGoogleEvents(
        layer.account, layer.calendarId, timeMin, timeMax
      );
      allEvents.push(...events.map(e => ({
        ...e,
        layerId: layer.id,
        account: layer.account,
        calendarId: layer.calendarId,
      })));
    }

    return allEvents;
  }

  startAutoSync(intervalMs) {
    this.stopAutoSync();
    console.log(`[CalendarService] Auto-sync started (every ${Math.round(intervalMs / 60000)}min)`);
    this._autoSyncTimer = setInterval(() => {
      const now = new Date();
      const timeMin = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const timeMax = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
      this.syncAll(timeMin, timeMax).catch(err => {
        console.error('[CalendarService] Auto-sync error:', err.message);
      });
    }, intervalMs);
  }

  stopAutoSync() {
    if (this._autoSyncTimer) {
      clearInterval(this._autoSyncTimer);
      this._autoSyncTimer = null;
      console.log('[CalendarService] Auto-sync stopped');
    }
  }

  // -----------------------------------------------------------------------
  // Private: CLI spawn
  // -----------------------------------------------------------------------

  _spawnCli(args) {
    return new Promise((resolve, reject) => {
      const proc = spawn('uv', [
        '--directory', this._skillDir,
        'run', 'python', '-X', 'utf8',
        'google_cli.py', ...args,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        timeout: CLI_TIMEOUT_MS,
      });

      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (d) => { stdout += d; });
      proc.stderr.on('data', (d) => { stderr += d; });

      proc.on('close', (code) => {
        if (code !== 0) {
          // Try to extract error from JSON stdout first (CLI outputs structured errors)
          try {
            const parsed = JSON.parse(stdout.trim());
            if (parsed.error) return reject(new Error(parsed.error));
          } catch { /* not JSON, fall through */ }
          const msg = stderr.trim() || `CLI exited with code ${code}`;
          return reject(new Error(msg));
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          if (parsed.status === 'error') {
            return reject(new Error(parsed.error || 'CLI returned error'));
          }
          resolve(parsed.data || parsed);
        } catch (e) {
          reject(new Error(`Failed to parse CLI output: ${stdout.slice(0, 200)}`));
        }
      });

      proc.on('error', (err) => {
        reject(new Error(`Failed to spawn CLI: ${err.message}`));
      });
    });
  }

  // -----------------------------------------------------------------------
  // Private: Cache
  // -----------------------------------------------------------------------

  _getCached(key) {
    const entry = this._cache.get(key);
    if (!entry) {
      // Try file fallback
      const filePath = this._cacheFilePath(key);
      if (fs.existsSync(filePath)) {
        try {
          const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          if (Date.now() - data.lastSync < this._getCacheTTL(key)) {
            this._cache.set(key, data);
            return data.events;
          }
        } catch { /* stale or corrupt -- ignore */ }
      }
      return null;
    }
    if (Date.now() - entry.lastSync > this._getCacheTTL(key)) {
      this._cache.delete(key);
      return null;
    }
    return entry.events;
  }

  _setCache(key, events) {
    const entry = { lastSync: Date.now(), events };
    this._cache.set(key, entry);
    // File backup
    try {
      if (!fs.existsSync(this._cacheDir)) {
        fs.mkdirSync(this._cacheDir, { recursive: true });
      }
      atomicWrite(this._cacheFilePath(key), JSON.stringify(entry));
    } catch (err) {
      console.error('[CalendarService] Cache write error:', err.message);
    }
  }

  _getCacheTTL(key) {
    const config = this.getConfig();
    const [account, calendarId] = key.split('::');
    const layer = config.layers.find(l =>
      l.type === 'google' && l.account === account && l.calendarId === calendarId
    );
    const minutes = layer?.syncIntervalMinutes || config.defaultSyncIntervalMinutes || 15;
    return minutes * 60 * 1000;
  }

  _cacheFilePath(key) {
    const safeName = key.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this._cacheDir, `${safeName}.json`);
  }

  _deleteCacheFile(account, calendarId) {
    try {
      const key = `${account}::${calendarId}`;
      const filePath = this._cacheFilePath(key);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch { /* ignore */ }
  }
}
