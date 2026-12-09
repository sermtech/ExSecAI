/**
 * Where the Hugging Face weight cache is, by the hub's own precedence. ONE
 * definition: the installer fills this directory and the dashboard hands it to
 * every pocket server as HF_HUB_CACHE. Left to itself the exe derives the cache
 * from HOME, which Git Bash sets and cmd.exe does not, so a dashboard started from
 * cmd missed every cached file (2026-10-30).
 */
import path from 'node:path';

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} home
 */
export function hfHubCacheDir(env, home) {
  if (env.HF_HUB_CACHE) return env.HF_HUB_CACHE;
  if (env.HF_HOME) return path.join(env.HF_HOME, 'hub');
  return path.join(home, '.cache', 'huggingface', 'hub');
}
