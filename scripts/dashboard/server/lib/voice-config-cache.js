/**
 * voice-config-cache.js -- the voice config, read from disk once and then served
 * from memory, so a speech call no longer re-reads CONFIG/voice.json
 * synchronously on the event loop (11-12 s stalls in the health log).
 *
 * Kept fresh two ways: the voice route calls invalidate() right after its own
 * write, and an fs.watch on the config dir catches every other writer (CLI,
 * other processes).
 */
import fs from 'fs';
import path from 'path';
import { readVoiceConfig, filePath } from '../../../core/voice-config.js';

/**
 * @param {string} configDir
 * @param {{ read?: (configDir: string) => object }} [opts]
 * @returns {{ get: () => object, invalidate: () => void, close: () => void }}
 */
export function createVoiceConfigCache(configDir, { read = readVoiceConfig } = {}) {
  const fileName = path.basename(filePath(configDir));
  let cached = null;
  let watching = true;

  const watcher = fs.watch(configDir, (_event, name) => {
    // A null name means the platform could not say which file: drop to be safe.
    if (!name || name === fileName) cached = null;
  });
  watcher.unref();
  watcher.on('error', (err) => {
    // A dead watcher can no longer tell us about external writes, so stop
    // caching and read through: never serve stale data.
    console.error('[voice-config-cache] watcher failed, reading through:', err.message);
    watching = false;
    cached = null;
    watcher.close();
  });

  return {
    get() {
      if (!watching) return read(configDir);
      return (cached ??= read(configDir));
    },
    invalidate() { cached = null; },
    close() { watcher.close(); },
  };
}
