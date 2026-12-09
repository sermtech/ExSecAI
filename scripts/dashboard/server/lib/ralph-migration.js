import fs from 'fs';
import path from 'path';
import { atomicWrite, safeReadFile, ensureDir } from '../../../core/file-ops.js';

/**
 * One-time migration: move full configs from CONFIG/ralph-loops/{id}.json
 * into {directory}/ralph-loop.json, leaving thin pointers behind.
 * @param {string} loopsDir - Path to CONFIG/ralph-loops/
 */
export function migrateToSelfContained(loopsDir) {
  if (!fs.existsSync(loopsDir)) return;
  const files = fs.readdirSync(loopsDir).filter(f => f.endsWith('.json'));
  for (const file of files) {
    const id = file.replace('.json', '');
    const raw = safeReadFile(path.join(loopsDir, file));
    if (!raw) continue;
    let data;
    try { data = JSON.parse(raw); } catch { continue; }

    // If it has both 'directory' and 'agent', it is an old-style full config
    if (!data.directory || !data.agent) continue;

    const dir = data.directory;
    ensureDir(dir);

    // Write full config into project directory
    atomicWrite(path.join(dir, 'ralph-loop.json'), JSON.stringify(data, null, 2));

    // Move log file if it exists
    const oldLog = path.join(loopsDir, `${id}.log`);
    const newLog = path.join(dir, 'ralph-loop.log');
    if (fs.existsSync(oldLog)) {
      try {
        // Append to new log if it already exists, otherwise rename
        if (fs.existsSync(newLog)) {
          const existing = fs.readFileSync(oldLog, 'utf8');
          fs.appendFileSync(newLog, existing);
          fs.unlinkSync(oldLog);
        } else {
          fs.renameSync(oldLog, newLog);
        }
      } catch { /* best effort */ }
    }

    // Overwrite CONFIG pointer with thin version
    atomicWrite(path.join(loopsDir, file), JSON.stringify({ id, directory: dir }, null, 2));
    console.log(`[ralph-loops] Migrated ${id} -> ${dir}/ralph-loop.json`);
  }
}
