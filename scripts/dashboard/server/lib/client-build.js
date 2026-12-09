import fs from 'fs/promises';
import path from 'path';

/**
 * client-build.js -- the `build` stream topic: which client bundle is being served.
 *
 * A browser tab keeps running the JavaScript it loaded, across a server restart
 * and a rebuild, and its sockets reconnect silently. On 2026-10-15 such a tab
 * sent prompts the restarted server refused ("Prompt names no chat"), and nothing
 * had told it it was out of date. `vite build` writes `dist/build-id.json` and
 * compiles the same id into the bundle (client `vite.config.ts#buildId`); the
 * client compares the two and asks for a reload when they differ.
 *
 * The file is read on every compute, never cached at boot: a rebuild without a
 * restart is still a new bundle, and the watcher pushes it to every open tab.
 */

export const BUILD_ID_FILE = 'build-id.json';

/**
 * Read the id of the bundle in `distDir`. Throws naming the file when absent or malformed.
 * @param {string} distDir
 * @returns {Promise<{ buildId: string }>}
 */
export async function readClientBuild(distDir) {
  const file = path.join(distDir, BUILD_ID_FILE);
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${file} (${err.code || err.message}); rebuild the client`);
  }
  const { buildId } = JSON.parse(raw);
  if (typeof buildId !== 'string' || buildId.length === 0) {
    throw new Error(`${file} has no buildId; rebuild the client`);
  }
  return { buildId };
}

/**
 * StreamHub descriptor for the `build` topic over one dist directory.
 * @param {string} distDir
 */
export function clientBuildDescriptor(distDir) {
  return {
    name: 'build',
    compute: () => readClientBuild(distDir),
    watch: [path.join(distDir, BUILD_ID_FILE)],
    // A rebuild deletes the file and writes it again a few seconds later.
    debounceMs: 1000,
  };
}
