/**
 * `publish` -- host a page an automation produced on the owner's local-sites hub
 * and hand back its URLs.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT WRAPS, AND WHAT THE SKILL'S OWN CONTRACT SAYS
 * ---------------------------------------------------------------------------
 *
 * The `local-sites` skill (`<skills>/local-sites/cli.mjs`; its SKILL.md and source
 * were read on 2026-09-28) offers no machine-readable output: `add`, `start` and
 * `status` print prose. What it DOES guarantee, and this module relies on:
 *
 *   - `add <path> --name <slug>` only writes the skill's registry file. It does
 *     NOT need the hub running; the hub notices a new entry within about 5 s.
 *     Re-adding a name REPLACES that entry.
 *   - `start` is idempotent: with the hub already up it prints "Hub already
 *     running" and the same URL block, exit 0; otherwise it starts it. It fails
 *     (exit 1) rather than hopping ports when the port is taken.
 *   - Its URL block is three fixed labels, `Portal:`, `LAN:` and `Tailscale:`,
 *     each followed by a base URL. A static site lives at `<base>/<slug>/`.
 *
 * DECISION: publish runs `add`, then `start`. A URL handed to the owner's phone
 * that answers nothing because the hub is down is worse than starting the hub he
 * installed for exactly this purpose; `start` is a no-op when it is already up.
 * The URLs are built from the URL block `start` prints (parsed by its labels, and
 * refused if there is no Portal line), so nothing here guesses a port or an
 * address. The site can take up to ~5 s to appear on a hub that was already
 * running, so a link sent at once may 404 briefly.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT REFUSES
 * ---------------------------------------------------------------------------
 *
 * Only a path STRICTLY INSIDE the automation's own folder (its runs/ live there
 * too), never the folder itself: that holds `graph.json`, `state/` and `data/`,
 * and the hub has no authentication. A folder is refused if it has no
 * `index.html`, and refused if it holds anything the hub would run as an APP
 * (`package.json`, `local-site.json`, `requirements.txt`, `app.py`, `main.py`,
 * `server.py`): a page an agent wrote must be served, never executed. The name is a
 * slug, and if the CLI reports a different name than the one asked for (it
 * normalises), the call fails rather than return a URL that is not the site.
 *
 * WHERE THE CLI LIVES is decided in ONE place, `resolveLocalSitesCli`: the
 * canonical skills folder `~/.pi/agent/skills` (root AGENTS.md, "Skill
 * Locations"), overridable by the `localSitesCli` option. A missing CLI THROWS at
 * the first publish, naming the path, not when capabilities are built -- an
 * automation that never publishes must not need the skill.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { assertAutomationName, resolveAutomationSplitDir } from '../core/automation-paths.js';
import { resolveWithin } from '../core/safe-path.js';

/** The slug a site is published under. A mirror of the `publish` node's check. */
export const SITE_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Files whose presence makes the hub run a folder as an app instead of serving it. */
export const APP_MARKERS = ['package.json', 'local-site.json', 'requirements.txt', 'app.py', 'main.py', 'server.py'];

const CLI_TIMEOUT_MS = 60_000;

/**
 * THE one place the CLI's location is decided.
 *
 * @param {{ localSitesCli?: string, homedir?: string }} [options]
 * @returns {string} an existing `cli.mjs`
 */
export function resolveLocalSitesCli({ localSitesCli, homedir = os.homedir() } = {}) {
  const cli = localSitesCli ?? path.join(homedir, '.pi', 'agent', 'skills', 'local-sites', 'cli.mjs');
  if (!fs.existsSync(cli)) {
    throw new Error(
      `publish needs the local-sites skill, but its CLI is not at ${cli}. ` +
      'Install the skill in the canonical skills folder (~/.pi/agent/skills/local-sites) or point the host at it.',
    );
  }
  return cli;
}

/**
 * Check what is being published. Shared by the live capability and the preview, so
 * a preview accepts exactly what a live run accepts about the REQUEST; only the
 * existence check is skipped there (nothing has produced the page yet).
 *
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.automation
 * @param {{ path: string, name: string }} args.request - `path` is data-root-relative
 * @param {boolean} args.mustExist
 * @returns {{ absolute: string, name: string }}
 */
export function checkPublishRequest({ dataRoot, automation, request, mustExist }) {
  assertAutomationName(automation);
  const name = request?.name;
  if (typeof name !== 'string' || !SITE_NAME_RE.test(name)) {
    throw new Error(`publish: ${JSON.stringify(name)} is not a usable site name (lower case letters, digits and "-", starting with a letter or digit)`);
  }
  const rel = request?.path;
  if (typeof rel !== 'string' || rel.length === 0) throw new Error('publish: a path is required');
  const clean = path.posix.normalize(rel.replaceAll('\\', '/')).replace(/\/$/, '');
  const prefix = `AUTOMATIONS/${automation}/`;
  // `prefix` ends in a slash, so the automation folder itself (whose normalised form has none) never starts with it.
  if (!clean.startsWith(prefix) || clean.split('/').includes('..')) {
    throw new Error(
      `publish: ${JSON.stringify(rel)} is not inside this automation's folder (${prefix}...). ` +
      'A page to publish must live in the automation folder or one of its run folders, and not be the folder itself.',
    );
  }
  // Realpath containment against the AUTOMATION folder: a junction inside it that leaves is refused.
  const absolute = resolveWithin(resolveAutomationSplitDir(dataRoot, automation), clean.slice(prefix.length));

  if (mustExist) {
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch (err) {
      if (err.code === 'ENOENT') throw new Error(`publish: ${rel} does not exist (looked for ${absolute})`);
      throw err;
    }
    if (stat.isFile()) {
      if (!/\.html?$/i.test(absolute)) throw new Error(`publish: ${rel} is a file but not an .html page; publish an .html file or a folder with an index.html`);
    } else {
      if (!fs.existsSync(path.join(absolute, 'index.html'))) throw new Error(`publish: folder ${rel} has no index.html, so there is nothing to show at its address`);
      const marker = APP_MARKERS.find((m) => fs.existsSync(path.join(absolute, m)));
      if (marker !== undefined) {
        throw new Error(`publish: folder ${rel} holds ${marker}, so the hub would RUN it as an app instead of serving it. Publish only static pages.`);
      }
    }
  }
  return { absolute, name };
}

/**
 * The base URLs in `start`'s output, in the order printed (Portal, LAN..., Tailscale).
 * Throws when there is no Portal line: an output this cannot read is not a URL to guess at.
 *
 * @param {string} stdout
 * @returns {string[]}
 */
export function parseHubUrls(stdout) {
  const urls = [];
  for (const m of stdout.matchAll(/^\s*(Portal|LAN|Tailscale):\s+(https?:\/\/\S+)\s*$/gm)) urls.push(m[2]);
  if (!/^\s*Portal:\s+https?:\/\//m.test(stdout)) {
    throw new Error(`publish: the local-sites hub printed no "Portal:" URL, so the site's address is unknown. Output was: ${stdout.slice(0, 300)}`);
  }
  return urls;
}

function runCli(spawnFn, cliPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(process.execPath, [cliPath, ...args], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill?.();
      reject(new Error(`local-sites ${args[0]} did not finish within ${CLI_TIMEOUT_MS / 1000}s`));
    }, CLI_TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`local-sites ${args[0]} exited ${code}: ${(stderr || stdout).trim().slice(0, 300)}`));
      else resolve(stdout);
    });
  });
}

/**
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.automation
 * @param {string} [args.localSitesCli] - the host setting; default is the canonical skills folder
 * @param {Function} [args.spawnFn] - test seam
 * @param {string} [args.homedir] - test seam for the default location
 * @returns {(request: { path: string, name: string }) => Promise<{ name: string, urls: string[] }>}
 */
export function createPublisher({ dataRoot, automation, localSitesCli, spawnFn = spawn, homedir }) {
  return async (request) => {
    const { absolute, name } = checkPublishRequest({ dataRoot, automation, request, mustExist: true });
    const cli = resolveLocalSitesCli({ localSitesCli, homedir });

    const added = await runCli(spawnFn, cli, ['add', absolute, '--name', name]);
    const reported = /^Added '([^']*)'/m.exec(added)?.[1];
    if (reported !== name) {
      throw new Error(
        `publish: local-sites registered the site as ${JSON.stringify(reported)}, not ${JSON.stringify(name)}; ` +
        'its address would not be the one asked for. Use a simpler name.',
      );
    }
    const started = await runCli(spawnFn, cli, ['start']);
    const urls = parseHubUrls(started).map((base) => `${base.replace(/\/+$/, '')}/${name}/`);
    return { name, urls };
  };
}
