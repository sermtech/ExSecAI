import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveDataRoot } from '../../../core/data-root.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// lib/ -> server/ -> dashboard/ -> scripts/ -> repo root (CODE_ROOT)
const CODE_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
// The error log is instance data -> DATA_ROOT (defaults to CODE_ROOT when unset).
const ERROR_LOG_PATH = path.join(resolveDataRoot({ codeRoot: CODE_ROOT }), 'CONFIG', 'dashboard-error.log');
const ERROR_LOG_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

export function logError(...args) {
  console.error(...args);
  try {
    const line = `[${new Date().toISOString()}] ${args.map(a => (a instanceof Error ? a.stack || a.message : String(a))).join(' ')}\n`;
    let fd;
    try {
      const stat = fs.statSync(ERROR_LOG_PATH);
      if (stat.size > ERROR_LOG_MAX_BYTES) {
        fd = fs.openSync(ERROR_LOG_PATH, 'w');
      } else {
        fd = fs.openSync(ERROR_LOG_PATH, 'a');
      }
    } catch {
      fd = fs.openSync(ERROR_LOG_PATH, 'a');
    }
    fs.writeSync(fd, line);
    fs.closeSync(fd);
  } catch { /* best effort */ }
}
