/**
 * The ONE definition of "which python do we run" for every Python child the
 * dashboard server spawns (stt-service.js, desk-dictation-service.js,
 * turn-service.js, win-qos.js, the todo CLI).
 *
 * EXSECAI_PYTHON (an absolute path to python.exe) names the interpreter. When
 * it is set it is the only candidate: a missing or broken path throws, it never
 * falls back to PATH. On this machine it points at a uv venv built from
 * desk-dictation/requirements.txt and stt-worker-requirements.txt. When it is
 * unset, `python3` then `python` are looked up on PATH.
 */

import { spawn } from 'node:child_process';

/** @type {{ key: string, bin: string } | null} Last working binary and the EXSECAI_PYTHON value it came from */
let cached = null;

/** @param {string} bin @param {NodeJS.ProcessEnv} env @returns {Promise<boolean>} */
function answersVersion(bin, env) {
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn(bin, ['--version'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
        windowsHide: true,
        env,
      });
    } catch {
      // Windows throws synchronously (spawn UNKNOWN) for a file that is not an executable.
      resolve(false);
      return;
    }
    proc.on('close', (code) => resolve(code === 0));
    proc.on('error', () => resolve(false));
  });
}

/**
 * Find a working Python binary (see the file header). Caches successes only.
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Promise<string>}
 */
export async function findPythonBinary({ env = process.env } = {}) {
  const configured = env.EXSECAI_PYTHON || '';
  if (cached && cached.key === configured) return cached.bin;

  if (configured) {
    if (!(await answersVersion(configured, env))) {
      throw new Error(`EXSECAI_PYTHON=${configured} does not run (missing file or not a Python interpreter).`);
    }
    cached = { key: configured, bin: configured };
    return configured;
  }

  for (const bin of ['python3', 'python']) {
    if (await answersVersion(bin, env)) {
      cached = { key: configured, bin };
      return bin;
    }
  }
  throw new Error('Python not found. Set EXSECAI_PYTHON to a python.exe path, or put python3 or python on PATH.');
}
