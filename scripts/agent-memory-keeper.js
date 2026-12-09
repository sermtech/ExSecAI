/**
 * agent-memory-keeper -- keep every agent's MEMORY.md inside the memory-schema caps, with no model.
 * Rules and the write path: scripts/core/agent-memory-keeper.js. Dry run unless --apply.
 *
 * Output, one line per pack or finding:
 *   <slug>  ok
 *   <slug>  would move|moved <n> lessons|journal entries to MEMORY/<file>
 *   <slug>  REPORT  <what needs the owner's or the agent's judgment>
 *   <slug>  ERROR  <message>
 * Exit 0 when every pack could be checked (reports are not errors), 1 when any could not, 2 on a usage mistake.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';
import { resolveDataRoot } from './core/data-root.js';
import { listPacks } from './core/agent-pack.js';
import { keepAgentMemory } from './core/agent-memory-keeper.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';

const USAGE = `usage: node scripts/agent-memory-keeper.js [--data-root=<dir>] [--apply]
  For every agent pack under <DATA_ROOT>/AGENTS, check MEMORY.md against the memory-schema caps.
  With --apply, fix what is mechanical: section 3 over 20 entries moves its oldest into
  MEMORY/archive/lessons-<YYYY>.md; section 7 over 10 rolls its oldest into MEMORY/journal/<YYYY-MM>.md.
  Always reports, never fixes: section 5 over 10 active topics, MEMORY.md over 16 KB.
  Takes the same lock as memory_write, and writes only a MEMORY.md that still passes the check.
  Without --apply nothing is written (dry run).
  Exit 0: every pack checked. Exit 1: a pack could not be checked or fixed (printed as ERROR).
  Exit 2: usage mistake, including a --data-root that does not exist.`;

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);

if (args.some((a) => a !== '--apply' && !a.startsWith('--data-root='))) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
const apply = args.includes('--apply');

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dataRoot;
try {
  dataRoot = resolveDataRoot({ codeRoot });
} catch (e) {
  process.stderr.write(`${/** @type {Error} */ (e).message}\n${USAGE}\n`);
  process.exit(2);
}
const ctx = createWorkspaceContext(dataRoot, { codeRoot });

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const slugs = await listPacks(ctx.agentsDir);
if (!slugs.length) process.stdout.write(`0 packs in ${ctx.agentsDir}\n`);
let failed = false;
for (const slug of slugs) {
  let r;
  try {
    r = await keepAgentMemory({ agentsDir: ctx.agentsDir, slug, apply });
  } catch (e) {
    failed = true;
    process.stdout.write(`${slug}  ERROR  ${/** @type {Error} */ (e).message}\n`);
    continue;
  }
  const verb = apply ? 'moved' : 'would move';
  for (const f of r.lessonFiles) process.stdout.write(`${slug}  ${verb} ${plural(f.count, 'lesson', 'lessons')} to MEMORY/archive/lessons-${f.year}.md\n`);
  for (const f of r.journalFiles) process.stdout.write(`${slug}  ${verb} ${plural(f.count, 'journal entry', 'journal entries')} to MEMORY/journal/${f.month}.md\n`);
  for (const text of r.reports) process.stdout.write(`${slug}  REPORT  ${text}\n`);
  if (!r.lessonFiles.length && !r.journalFiles.length && !r.reports.length) process.stdout.write(`${slug}  ok\n`);
}
if (!apply) process.stdout.write('dry run: nothing written; run with --apply to fix\n');
process.exit(failed ? 1 : 0);
