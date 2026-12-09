/**
 * agent-scorecard -- per agent, the last N ISO weeks: wake runs, suggestions, ASKs, runs skipped by
 * budget, failed runs, the owner's ratings, and the acted-on rate. Read-only. Counting rules:
 * scripts/core/agent-scorecard.js; the measure itself: interviews/agents-as-individuals.md.
 *
 * Output, one block per agent; a `REVIEW: <slug> -- <reason>` line ends the block of an agent whose
 * acted-on rate is under 50% (at least 4 answered suggestions) or whose mean rating is under 3.
 * Exit 0 always (it is a report), 2 on a usage mistake.
 */
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';
import { resolveDataRoot } from './core/data-root.js';
import { listPacks, runsIndexFile, ratingsFile } from './core/agent-pack.js';
import { scoreAgent } from './core/agent-scorecard.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';

const USAGE = `usage: node scripts/agent-scorecard.js [<slug>] [--weeks=4] [--data-root=<dir>]
  Per agent under <DATA_ROOT>/AGENTS (or one, by slug), for the last N ISO weeks (default 4): wake
  runs, suggestions, ASKs, skipped by budget, failed, the owner's ratings and used/total from
  runs/ratings.md, and the acted-on rate (sum used / sum total, or "no answers yet").
  Prints "REVIEW: <slug> -- <reason>" when acted-on is under 50% with at least 4 answered
  suggestions, or the mean rating is under 3. Changes nothing.
  Exit 0 always (a report). Exit 2: usage mistake, including an unknown slug or a --data-root
  that does not exist.`;

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);

/** @param {string} message */
function usageError(message) {
  process.stderr.write(`${message}\n${USAGE}\n`);
  process.exit(2);
}

let weeks = 4;
const positional = [];
for (const a of args) {
  const w = /^--weeks=(.*)$/.exec(a);
  if (w) {
    if (!/^\d+$/.test(w[1]) || Number(w[1]) < 1) usageError(`--weeks must be a whole number of 1 or more, not "${w[1]}"`);
    weeks = Number(w[1]);
  } else if (a.startsWith('--data-root=')) {
    // read by resolveDataRoot below
  } else if (a.startsWith('-')) {
    usageError(`unknown option ${a}`);
  } else {
    positional.push(a);
  }
}
if (positional.length > 1) usageError('at most one agent slug');

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dataRoot;
try {
  dataRoot = resolveDataRoot({ codeRoot });
} catch (e) {
  usageError(/** @type {Error} */ (e).message);
}
const ctx = createWorkspaceContext(dataRoot, { codeRoot });
const packs = await listPacks(ctx.agentsDir);
if (positional.length && !packs.includes(positional[0])) usageError(`no agent pack "${positional[0]}" under ${ctx.agentsDir}`);

/** @param {string} file @returns {Promise<string | null>} */
async function readOrNull(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

const now = new Date();
const blocks = [];
for (const slug of positional.length ? positional : packs) {
  const { lines } = scoreAgent({
    slug,
    indexText: await readOrNull(runsIndexFile(ctx.agentsDir, slug)),
    ratingsText: await readOrNull(ratingsFile(ctx.agentsDir, slug)),
    now,
    weeks,
  });
  blocks.push(lines.join('\n'));
}
if (!blocks.length) process.stdout.write(`0 packs in ${ctx.agentsDir}\n`);
else process.stdout.write(`${blocks.join('\n\n')}\n`);
