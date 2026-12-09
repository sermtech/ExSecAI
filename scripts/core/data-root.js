import path from 'path';
import fs from 'fs';

/**
 * Resolve the ExSecAI data root. Priority:
 *   1. --data-root=<dir> CLI flag
 *   2. EXSECAI_DATA_DIR environment variable
 *   3. codeRoot (the repo) -- backward-compatible default
 * An EXPLICITLY set root (flag/env) must already exist -- fail fast.
 *
 * @param {object} [opts]
 * @param {string[]} [opts.argv=process.argv]
 * @param {NodeJS.ProcessEnv} [opts.env=process.env]
 * @param {string} [opts.codeRoot] - backward-compat default root (required at runtime)
 * @returns {string}
 */
export function resolveDataRoot({ argv = process.argv, env = process.env, codeRoot } = {}) {
  if (!codeRoot) throw new Error('resolveDataRoot: codeRoot is required');
  const flag = argv.find((a) => a.startsWith('--data-root='));
  const explicit = flag ? flag.slice('--data-root='.length) : env.EXSECAI_DATA_DIR;
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved)) {
      throw new Error(`ExSecAI data root does not exist: ${resolved} (set via ${flag ? '--data-root' : 'EXSECAI_DATA_DIR'})`);
    }
    return resolved;
  }
  return path.resolve(codeRoot);
}
