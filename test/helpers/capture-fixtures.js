/**
 * Shared fixtures for the Captures suites (store, sweeper, organizer).
 *
 * The default capture below is where all three suites start. Keeping ONE copy
 * means a change to the fields createCapture demands is made once, not mirrored
 * into three files where two of them can silently rot.
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createCapture } from '../../scripts/dashboard/server/lib/capture-store.js';

/** A temp dir per test. The prefix is required so leftovers name their suite. */
export function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A capture with sensible defaults; override anything per test. */
export function mkCapture(dir, over = {}) {
  return createCapture(dir, {
    deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic', ...over,
  });
}
