/**
 * agent-check -- validate agent packs (AGENTS/<slug>/agent.md) and print one line
 * per finding. Read-only. Rules: scripts/core/agent-pack-validate.js; format:
 * docs/architecture/agent-pack.md.
 *
 * Output, one line per pack or finding:
 *   <slug>  ok
 *   <slug>  ERROR  agent.md  <key|section>: <message>
 *   <slug>  WARN   agent.md  <key|section>: <message>
 * Exit 0 when no pack has an error (warnings allowed), 1 when any has, 2 on a usage mistake.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';
import fs from 'fs';
import { resolveDataRoot } from './core/data-root.js';
import { readAdvancedSettings } from './core/file-ops.js';
import { listPacks, checkPack } from './core/agent-pack.js';
import { resolveSkillRoots, listSkillsFromRoots } from './core/skill-agent-catalog.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';

const USAGE = `usage: node scripts/agent-check.js [<slug>] [--data-root=<dir>]
  Validate every agent pack under <DATA_ROOT>/AGENTS (or one, by slug).
  Prints "<slug>  ok" or one "<slug>  ERROR|WARN  agent.md  <where>: <message>" line per finding.
  Exit 0: no errors (warnings allowed). Exit 1: at least one error, or no AGENTS folder.
  Exit 2: usage mistake, including a --data-root that does not exist.`;

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);

const flags = args.filter((a) => a.startsWith('-'));
const positional = args.filter((a) => !a.startsWith('-'));
if (flags.some((f) => !f.startsWith('--data-root=')) || positional.length > 1) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dataRoot;
try {
  dataRoot = resolveDataRoot({ codeRoot });
} catch (e) {
  process.stderr.write(`${/** @type {Error} */ (e).message}\n${USAGE}\n`);
  process.exit(2);
}
const ctx = createWorkspaceContext(dataRoot, { codeRoot });
if (!fs.existsSync(ctx.agentsDir)) {
  process.stdout.write(`no AGENTS folder at ${ctx.agentsDir}\n`);
  process.exit(1);
}
const limits = {
  availableSkills: listSkillsFromRoots(resolveSkillRoots({ appSkillDirs: ctx.skillsDirs })).map((s) => s.name),
  maxBodyChars: readAdvancedSettings(dataRoot).agent_role_max_chars,
};

const slugs = positional.length ? positional : await listPacks(ctx.agentsDir);
if (!slugs.length) process.stdout.write(`0 packs in ${ctx.agentsDir}\n`);
let failed = false;
for (const slug of slugs) {
  const findings = await checkPack(ctx.agentsDir, slug, limits);
  if (!findings.length) {
    process.stdout.write(`${slug}  ok\n`);
    continue;
  }
  for (const f of findings) {
    if (f.level === 'error') failed = true;
    process.stdout.write(`${slug}  ${f.level === 'error' ? 'ERROR' : 'WARN'}  ${f.file}  ${f.where}: ${f.message}\n`);
  }
}
process.exit(failed ? 1 : 0);
