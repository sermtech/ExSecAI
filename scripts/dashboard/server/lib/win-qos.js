/**
 * Opt a child process out of Windows 11 EXECUTION_SPEED power throttling.
 *
 * Windows may demote a background process's threads onto the E-cores (measured
 * 2026-10-09: kokoro's ONNX threads on CPU16-19 at 100%, P-cores idle, synthesis
 * 4.3x -> 0.8x realtime). The call itself lives in win_qos.py (single
 * definition, also used by stt-worker.py on itself); this runs its CLI against
 * a pid, asynchronously. Windows only: resolves false elsewhere.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPythonBinary } from './python-binary.js';

const WIN_QOS_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'win_qos.py');

/**
 * @param {number} pid
 * @returns {Promise<boolean>} true when applied, false when not Windows.
 *   Rejects with the CLI's stderr on failure.
 */
export async function applyHighQos(pid) {
  if (process.platform !== 'win32') return false;
  const pythonBin = await findPythonBinary();
  return new Promise((resolve, reject) => {
    const proc = spawn(pythonBin, ['-X', 'utf8', WIN_QOS_SCRIPT, String(pid)], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(true);
      else reject(new Error(`win_qos.py exited ${code}: ${stderr.trim()}`));
    });
  });
}
