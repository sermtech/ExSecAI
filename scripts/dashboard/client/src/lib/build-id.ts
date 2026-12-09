/**
 * Is this tab running the bundle the server serves now?
 *
 * A tab keeps running the JavaScript it loaded, across a server restart and a
 * rebuild, and its sockets reconnect silently. On 2026-10-15 such a tab sent
 * prompts the restarted server refused ("Prompt names no chat"), with nothing on
 * screen saying the page was out of date. `vite build` compiles an id into the
 * bundle and writes the same id to `dist/build-id.json`; the server pushes the
 * served id on the `build` stream topic (server `lib/client-build.js`).
 */

// Replaced at build time by vite.config.ts#buildId.
declare const __BUILD_ID__: string;

/** The id the Vite dev server compiles in. Never stale: dev reloads itself. */
export const DEV_BUILD_ID = 'dev';

/** The id of the bundle running in this tab. */
export const CLIENT_BUILD_ID: string = __BUILD_ID__;

/** `servedId` undefined means the server has not said yet, which is not stale. */
export function isStaleBuild(clientId: string, servedId: string | undefined): boolean {
  if (clientId === DEV_BUILD_ID || servedId === undefined) return false;
  return clientId !== servedId;
}
