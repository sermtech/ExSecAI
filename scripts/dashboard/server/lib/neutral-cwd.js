/**
 * A neutral working directory for a claude child that must NOT inherit the
 * project's operating rules.
 *
 * The claude CLI auto-loads CLAUDE.md from its cwd, and no flag suppresses that
 * cleanly without breaking auth -- verified live when council seats needed a
 * none-context mode. Only cwd does it. Any caller running claude for a narrow,
 * tool-free purpose (a council seat with no context, a screen-frame describer)
 * wants an empty directory outside the project.
 *
 * Extracted from council-sessions.js when the vision reader needed the same
 * thing; the label keeps each caller's directory distinct, and keeps the
 * council's own path exactly what it was.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * @param {string} label short suffix identifying the caller
 * @returns {string} an existing empty directory in the OS temp dir
 */
export function neutralCwd(label) {
  const dir = path.join(os.tmpdir(), `exsecai-${label}-neutral`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
