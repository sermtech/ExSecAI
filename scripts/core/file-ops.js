import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomBytes } from 'crypto';
import { DEFAULT_SETTINGS } from './default-settings.js';

export function readJsonFile(filePath, defaultValue = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return defaultValue;
  }
}

const advancedSettingsFile = (projectRoot) => path.join(projectRoot, 'CONFIG', 'advanced-settings.json');

export function readAdvancedSettings(projectRoot) {
  return { ...DEFAULT_SETTINGS, ...readJsonFile(advancedSettingsFile(projectRoot), {}) };
}

/**
 * Async twin of readAdvancedSettings for request paths (no synchronous fs):
 * same file, same merge, same "unreadable or missing means defaults".
 * @param {string} projectRoot
 */
export async function readAdvancedSettingsAsync(projectRoot) {
  let overrides = {};
  try {
    overrides = JSON.parse(await fs.promises.readFile(advancedSettingsFile(projectRoot), 'utf8'));
  } catch { /* same as readJsonFile: unreadable or missing -> defaults */ }
  return { ...DEFAULT_SETTINGS, ...overrides };
}

export function safeReadFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

// Windows refuses a rename over a file another process holds open for an
// instant (antivirus, the search indexer) with one of these codes. One refusal
// lost a chat reply on 2026-10-25; the lock was gone moments later.
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160];

/**
 * Write a file so that a crash or power loss leaves either the old content or
 * the new, never a hole: write a sibling temp file, FLUSH it to disk (fsync),
 * then rename it over the target. Without the fsync NTFS can keep the rename
 * but lose the data -- CONFIG/.chat-activity.json came back as 647 zero bytes
 * after the unexpected shutdown of 2026-12-02 and the dashboard would not start.
 * @param {string} filePath @param {string | Buffer} content
 */
export function atomicWrite(filePath, content) {
  const tmp = filePath + '.tmp.' + process.pid;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      if (!TRANSIENT_RENAME_CODES.has(err.code) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * `atomicWrite` without a synchronous filesystem call, for request paths
 * (test/no-new-sync-io.test.js): the same flushed temp-file-then-rename, the same
 * retry on a transient rename error (a watcher or scanner holding the target for a
 * moment). Each call gets its own temp file, so overlapping saves of one file do
 * not write into each other's temp file; the name still ends in `.tmp.<pid>`
 * (run-outbox.js#HALF_WRITTEN reads that suffix).
 * @param {string} filePath @param {string | Buffer} content
 */
export async function atomicWriteAsync(filePath, content) {
  const tmp = `${filePath}.${randomBytes(4).toString('hex')}.tmp.${process.pid}`;
  const handle = await fs.promises.open(tmp, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(tmp, filePath);
      return;
    } catch (err) {
      if (!TRANSIENT_RENAME_CODES.has(err.code) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => { setTimeout(resolve, RENAME_RETRY_DELAYS_MS[attempt]); });
    }
  }
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}
